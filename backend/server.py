"""Zero-dependency Python 3 REST API and static frontend server for TriageGrid."""

from __future__ import annotations

import json
import mimetypes
import os
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, Optional
from urllib.parse import urlparse

from allocation_engine import (
    HOSPITAL_SHIFTS,
    compute_dynamic_priority,
    create_care_pathway,
    create_protocol_steps,
    evaluate_hospital_routing,
    find_optimal_allocation,
    format_ist_clock,
    format_ist_short,
    get_care_pathway_progress,
    get_current_ist_shift_id,
)
from seed_data import build_initial_state

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"

STATE_LOCK = threading.Lock()
STATE: Dict[str, Any] = build_initial_state()


def build_analytics_summary(state: Dict[str, Any]) -> Dict[str, Any]:
    patients = state["patients"]
    hourly = state["hourlyAnalytics"]

    live_admitted = sum(
        1
        for p in patients
        if p["status"] == "Allocated"
        or p.get("dispositionOutcome")
        in ("Admitted to Inpatient Ward", "Transferred to OR / Cath Lab")
    )
    live_diverted = sum(1 for p in patients if p["status"] == "Diverted")
    live_waiting = sum(1 for p in patients if p["status"] == "Waiting")

    total_arrivals = sum(d["arrivals"] for d in hourly) + len(patients)
    total_admissions = sum(d["admissions"] for d in hourly) + live_admitted
    total_diversions = sum(d["diversions"] for d in hourly) + live_diverted
    avg_wait = round(sum(d["meanWait"] for d in hourly) / max(1, len(hourly)))
    admission_rate = round((total_admissions / max(1, total_arrivals)) * 100)
    discharged_count = max(0, total_arrivals - total_admissions - live_waiting)

    return {
        "totalArrivals": total_arrivals,
        "totalAdmissions": total_admissions,
        "dischargedCount": discharged_count,
        "liveWaiting": live_waiting,
        "admissionRate": admission_rate,
        "totalDiversions": total_diversions,
        "avgWait": avg_wait,
        "hourly": hourly,
        "departmentReferrals": state["departmentReferrals"],
        "esiSla": state["esiSla"],
    }


def serialize_state() -> Dict[str, Any]:
    with STATE_LOCK:
        enriched_patients = []
        for p in STATE["patients"]:
            item = dict(p)
            item["priorityScore"] = compute_dynamic_priority(p)
            item["pathwayProgress"] = get_care_pathway_progress(p)
            enriched_patients.append(item)

        return {
            "istClock": format_ist_clock(),
            "liveShiftId": get_current_ist_shift_id(),
            "shifts": HOSPITAL_SHIFTS,
            "patients": enriched_patients,
            "beds": STATE["beds"],
            "staff": STATE["staff"],
            "equipment": STATE["equipment"],
            "hospitals": STATE["hospitals"],
            "incomingAmbulances": STATE["incomingAmbulances"],
            "activeDispatches": STATE["activeDispatches"],
            "analytics": build_analytics_summary(STATE),
        }


def allocate_patient_locked(patient_id: str) -> Dict[str, Any]:
    patient = next((p for p in STATE["patients"] if p["id"] == patient_id), None)
    if not patient or patient["status"] != "Waiting":
        return {"ok": False, "message": "Patient is not waiting in queue."}

    match = find_optimal_allocation(
        patient, STATE["beds"], STATE["staff"], STATE["equipment"]
    )
    if not match["bed"] or not match["staff"]:
        return {"ok": False, "message": match["reason"]}

    bed = match["bed"]
    clinician = match["staff"]

    patient["status"] = "Allocated"
    patient["assignedBedId"] = bed["id"]
    patient["assignedStaffId"] = clinician["id"]

    bed["status"] = "Occupied"
    bed["patientId"] = patient["id"]

    clinician["activeCases"] = min(clinician["maxCases"], clinician["activeCases"] + 1)
    if clinician["activeCases"] >= clinician["maxCases"]:
        clinician["status"] = "Assigned"

    if patient.get("requiresVentilator"):
        vent = next((e for e in STATE["equipment"] if e["id"] == "EQ-01"), None)
        if vent:
            vent["inUse"] = min(vent["total"], vent["inUse"] + 1)

    return {
        "ok": True,
        "message": f"Admitted {patient['name']} to {bed['code']} with {clinician['name']}.",
    }


class TriageGridHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        return

    def _send_json(self, payload: Any, status: int = HTTPStatus.OK) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _read_json_body(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
            return data if isinstance(data, dict) else {}
        except json.JSONDecodeError:
            return {}

    def _serve_static(self, rel_path: str) -> None:
        clean = rel_path.lstrip("/") or "index.html"
        target = (FRONTEND_DIR / clean).resolve()
        if not str(target).startswith(str(FRONTEND_DIR.resolve())) or not target.is_file():
            target = (FRONTEND_DIR / "index.html").resolve()
        mime, _ = mimetypes.guess_type(str(target))
        content = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", f"{mime or 'application/octet-stream'}")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/state":
            self._send_json(serialize_state())
            return

        if path == "/api/health":
            self._send_json({"status": "ok", "istClock": format_ist_clock()})
            return

        self._serve_static(path)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        body = self._read_json_body()

        if path == "/api/patients":
            name = str(body.get("name", "")).strip()
            complaint = str(body.get("chiefComplaint", "")).strip()
            if not name or not complaint:
                self._send_json(
                    {"ok": False, "message": "Patient name and chief complaint are required."},
                    HTTPStatus.BAD_REQUEST,
                )
                return

            esi = max(1, min(5, int(body.get("esi", 3))))
            specialty = str(body.get("specialty", "General Emergency"))
            protocol = body.get("activeProtocol") or None
            with STATE_LOCK:
                new_id = f"PT-{4100 + len(STATE['patients'])}"
                patient = {
                    "id": new_id,
                    "name": name,
                    "age": max(1, min(120, int(body.get("age", 40)))),
                    "sex": "F" if body.get("sex") == "F" else "M",
                    "chiefComplaint": complaint,
                    "esi": esi,
                    "specialty": specialty,
                    "requiresVentilator": bool(body.get("requiresVentilator")),
                    "waitMinutes": 0,
                    "arrivalTime": format_ist_short(0),
                    "vitals": {
                        "heartRate": int(body.get("heartRate", 96)),
                        "spo2": int(body.get("spo2", 97)),
                        "systolicBp": int(body.get("systolicBp", 122)),
                        "respRate": int(body.get("respRate", 18)),
                    },
                    "status": "Waiting",
                    "carePathway": create_care_pathway(specialty, protocol, 0),
                    "allergies": [
                        a.strip() for a in str(body.get("allergies", "")).split(",") if a.strip()
                    ],
                    "bloodType": str(body.get("bloodType", "Unknown")),
                    "isolation": str(body.get("isolation", "None")),
                    "activeProtocol": protocol,
                    "protocolSteps": create_protocol_steps(protocol),
                    "clinicalNotes": [],
                }
                STATE["patients"].insert(0, patient)
            self._send_json(
                {
                    "ok": True,
                    "message": f"Registered {name} ({new_id}) into priority queue.",
                    "state": serialize_state(),
                }
            )
            return

        if path == "/api/patients/auto-allocate":
            with STATE_LOCK:
                waiting = sorted(
                    [p for p in STATE["patients"] if p["status"] == "Waiting"],
                    key=compute_dynamic_priority,
                    reverse=True,
                )
                if not waiting:
                    result = {"ok": False, "message": "No waiting patients in queue."}
                else:
                    result = allocate_patient_locked(waiting[0]["id"])
            self._send_json({**result, "state": serialize_state()})
            return

        if path.startswith("/api/patients/") and path.endswith("/allocate"):
            pid = path.split("/")[3]
            with STATE_LOCK:
                result = allocate_patient_locked(pid)
            self._send_json({**result, "state": serialize_state()})
            return

        if path.startswith("/api/patients/") and path.endswith("/advance-step"):
            pid = path.split("/")[3]
            with STATE_LOCK:
                patient = next((p for p in STATE["patients"] if p["id"] == pid), None)
                if not patient:
                    self._send_json({"ok": False, "message": "Patient not found."}, HTTPStatus.NOT_FOUND)
                    return
                next_stage = next(
                    (s for s in patient.get("carePathway", []) if not s.get("completedAt")),
                    None,
                )
                if not next_stage:
                    msg = f"All clinical steps already completed for {patient['name']}."
                else:
                    stamp = format_ist_short(0)
                    next_stage["completedAt"] = stamp
                    patient["clinicalNotes"].insert(
                        0,
                        {
                            "id": f"NT-{int(time.time() * 1000)}",
                            "timestamp": stamp,
                            "author": "Bedside Care Team",
                            "text": f"Completed clinical step: {next_stage['title']}.",
                        },
                    )
                    msg = f"Completed '{next_stage['shortAction']}' for {patient['name']}."
            self._send_json({"ok": True, "message": msg, "state": serialize_state()})
            return

        if path.startswith("/api/patients/") and path.endswith("/disposition"):
            pid = path.split("/")[3]
            outcome = str(body.get("disposition", "Admitted to Inpatient Ward"))
            with STATE_LOCK:
                patient = next((p for p in STATE["patients"] if p["id"] == pid), None)
                if not patient:
                    self._send_json({"ok": False, "message": "Patient not found."}, HTTPStatus.NOT_FOUND)
                    return
                progress = get_care_pathway_progress(patient)
                if not progress["isReadyForDisposition"]:
                    self._send_json(
                        {
                            "ok": False,
                            "message": "Complete all required clinical steps before final disposition.",
                            "state": serialize_state(),
                        },
                        HTTPStatus.BAD_REQUEST,
                    )
                    return

                patient["status"] = "Discharged"
                patient["dispositionOutcome"] = outcome
                bed_id = patient.get("assignedBedId")
                staff_id = patient.get("assignedStaffId")

                if bed_id:
                    bed = next((b for b in STATE["beds"] if b["id"] == bed_id), None)
                    if bed:
                        bed["status"] = "Sanitizing"
                        bed.pop("patientId", None)

                if staff_id:
                    member = next((s for s in STATE["staff"] if s["id"] == staff_id), None)
                    if member:
                        member["activeCases"] = max(0, member["activeCases"] - 1)
                        if member["status"] != "In Surgery":
                            member["status"] = "Available"

                if patient.get("requiresVentilator"):
                    vent = next((e for e in STATE["equipment"] if e["id"] == "EQ-01"), None)
                    if vent:
                        vent["inUse"] = max(0, vent["inUse"] - 1)

                msg = f"{patient['name']} — {outcome}. Bay sent for room sanitization."
            self._send_json({"ok": True, "message": msg, "state": serialize_state()})
            return

        if path.startswith("/api/patients/") and path.endswith("/notes"):
            pid = path.split("/")[3]
            text = str(body.get("text", "")).strip()
            if not text:
                self._send_json({"ok": False, "message": "Note cannot be empty."}, HTTPStatus.BAD_REQUEST)
                return
            with STATE_LOCK:
                patient = next((p for p in STATE["patients"] if p["id"] == pid), None)
                if patient:
                    patient["clinicalNotes"].insert(
                        0,
                        {
                            "id": f"NT-{int(time.time() * 1000)}",
                            "timestamp": format_ist_short(0),
                            "author": "ED Clinician",
                            "text": text,
                        },
                    )
            self._send_json({"ok": True, "message": "Clinical note saved.", "state": serialize_state()})
            return

        if path.startswith("/api/patients/") and path.endswith("/protocol-step"):
            pid = path.split("/")[3]
            step_id = str(body.get("stepId", ""))
            with STATE_LOCK:
                patient = next((p for p in STATE["patients"] if p["id"] == pid), None)
                if patient:
                    for step in patient.get("protocolSteps", []):
                        if step["id"] == step_id:
                            if step.get("completedAt"):
                                step.pop("completedAt", None)
                            else:
                                step["completedAt"] = format_ist_short(0)
                            break
            self._send_json({"ok": True, "state": serialize_state()})
            return

        if path.startswith("/api/beds/") and path.endswith("/sanitize-complete"):
            bed_id = path.split("/")[3]
            with STATE_LOCK:
                bed = next((b for b in STATE["beds"] if b["id"] == bed_id), None)
                if bed:
                    bed["status"] = "Available"
                    msg = f"Bay {bed['code']} sanitization complete and ready for next patient."
                else:
                    msg = "Bay not found."
            self._send_json({"ok": True, "message": msg, "state": serialize_state()})
            return

        if path.startswith("/api/ambulances/") and path.endswith("/checkin"):
            amb_id = path.split("/")[3]
            with STATE_LOCK:
                amb = next((a for a in STATE["incomingAmbulances"] if a["id"] == amb_id), None)
                if not amb:
                    self._send_json({"ok": False, "message": "Ambulance not found."}, HTTPStatus.NOT_FOUND)
                    return
                STATE["incomingAmbulances"] = [
                    a for a in STATE["incomingAmbulances"] if a["id"] != amb_id
                ]
                new_pid = f"PT-{4100 + len(STATE['patients'])}"
                patient = {
                    "id": new_pid,
                    "name": amb["patientName"],
                    "age": amb["age"],
                    "sex": amb["sex"],
                    "chiefComplaint": amb["chiefComplaint"],
                    "esi": amb["esi"],
                    "specialty": amb["specialty"],
                    "requiresVentilator": amb["requiresVentilator"],
                    "waitMinutes": 0,
                    "arrivalTime": format_ist_short(0),
                    "vitals": amb["vitals"],
                    "status": "Waiting",
                    "carePathway": create_care_pathway(
                        amb["specialty"], amb.get("activeProtocol"), 0
                    ),
                    "allergies": amb.get("allergies", []),
                    "bloodType": amb.get("bloodType", "Unknown"),
                    "isolation": amb.get("isolation", "None"),
                    "activeProtocol": amb.get("activeProtocol"),
                    "protocolSteps": create_protocol_steps(amb.get("activeProtocol")),
                    "clinicalNotes": [],
                }
                STATE["patients"].insert(0, patient)
                for d in STATE["activeDispatches"]:
                    if d["unitCode"] == amb["unitCode"] and d["status"] == "En Route":
                        d["status"] = "Arrived"
                msg = f"Checked in {amb['patientName']} from {amb['unitCode']} into triage queue."
            self._send_json({"ok": True, "message": msg, "state": serialize_state()})
            return

        if path.startswith("/api/staff/") and path.endswith("/toggle-surgery"):
            staff_id = path.split("/")[3]
            with STATE_LOCK:
                member = next((s for s in STATE["staff"] if s["id"] == staff_id), None)
                if member:
                    if member["status"] == "In Surgery":
                        member["status"] = (
                            "Assigned"
                            if member["activeCases"] >= member["maxCases"]
                            else "Available"
                        )
                    else:
                        member["status"] = "In Surgery"
            self._send_json({"ok": True, "state": serialize_state()})
            return

        if path.startswith("/api/equipment/") and path.endswith("/adjust"):
            eq_id = path.split("/")[3]
            delta = int(body.get("delta", 0))
            with STATE_LOCK:
                eq = next((e for e in STATE["equipment"] if e["id"] == eq_id), None)
                if eq:
                    eq["inUse"] = max(0, min(eq["total"], eq["inUse"] + delta))
            self._send_json({"ok": True, "state": serialize_state()})
            return

        if path == "/api/routing/evaluate":
            with STATE_LOCK:
                mode = body.get("mode", "field")
                candidates = (
                    [h for h in STATE["hospitals"] if h["id"] != "HOSP-01"]
                    if mode == "transfer"
                    else STATE["hospitals"]
                )
                scored = evaluate_hospital_routing(
                    origin_x=float(body.get("originX", 48)),
                    origin_y=float(body.get("originY", 48)),
                    esi=int(body.get("esi", 1)),
                    specialty=str(body.get("specialty", "Cardiology")),
                    requires_ventilator=bool(body.get("requiresVentilator")),
                    hospitals=candidates,
                    requires_isolation=bool(body.get("requiresIsolation")),
                    traffic_condition=str(body.get("trafficCondition", "Normal")),
                )
            self._send_json({"ok": True, "candidates": scored})
            return

        if path == "/api/routing/dispatch":
            target_id = str(body.get("targetHospitalId", ""))
            esi = max(1, min(5, int(body.get("esi", 1))))
            specialty = str(body.get("specialty", "Cardiology"))
            sector_name = str(body.get("sectorName", "Metro Corridor"))
            origin_x = float(body.get("originX", 48))
            origin_y = float(body.get("originY", 48))
            eta_minutes = max(3, int(body.get("etaMinutes", 8)))
            requires_vent = bool(body.get("requiresVentilator"))
            requires_iso = bool(body.get("requiresIsolation"))
            traffic = str(body.get("trafficCondition", "Normal"))
            transfer_pid: Optional[str] = body.get("transferPatientId") or None

            with STATE_LOCK:
                dest = next((h for h in STATE["hospitals"] if h["id"] == target_id), None)
                if not dest:
                    self._send_json({"ok": False, "message": "Destination hospital not found."}, HTTPStatus.NOT_FOUND)
                    return

                if esi <= 2:
                    dest["icuAvailable"] = max(0, dest["icuAvailable"] - 1)
                else:
                    dest["erAvailable"] = max(0, dest["erAvailable"] - 1)
                if requires_iso:
                    dest["isolationBedsAvailable"] = max(0, dest["isolationBedsAvailable"] - 1)

                occ_ratio = 1 - dest["icuAvailable"] / max(1, dest["icuTotal"])
                dest["diversionStatus"] = (
                    "Diversion"
                    if occ_ratio >= 0.92
                    else ("Caution" if occ_ratio >= 0.8 else "Accepting")
                )

                if transfer_pid:
                    patient = next((p for p in STATE["patients"] if p["id"] == transfer_pid), None)
                    if patient:
                        patient["status"] = "Diverted"
                        patient["divertedToHospital"] = dest["name"]
                    label = (
                        f"{patient['name']} ({patient['id']}) · {patient['specialty']}"
                        if patient
                        else f"ER Transfer · {specialty}"
                    )
                    unit_code = f"XFR-{10 + len(STATE['activeDispatches'])}"
                    mode_label = "Inter-Hospital Transfer"
                else:
                    label = f"{specialty} Emergency · {sector_name}"
                    unit_code = f"EMS-{20 + len(STATE['activeDispatches'])}"
                    mode_label = "Field EMS"

                STATE["activeDispatches"].insert(
                    0,
                    {
                        "id": f"DSP-{int(time.time() * 1000)}",
                        "unitCode": unit_code,
                        "mode": mode_label,
                        "patientLabel": label,
                        "originLabel": sector_name,
                        "originX": origin_x,
                        "originY": origin_y,
                        "targetHospitalId": dest["id"],
                        "targetHospitalName": dest["name"],
                        "esi": esi,
                        "specialty": specialty,
                        "etaMinutes": eta_minutes,
                        "initialEtaMinutes": max(eta_minutes + 2, 6),
                        "requiresVentilator": requires_vent,
                        "requiresIsolation": requires_iso,
                        "trafficCondition": traffic,
                        "dispatchedAt": format_ist_short(0),
                        "status": "En Route",
                    },
                )
                msg = f"Dispatched {unit_code} heading to {dest['name']} (ETA {eta_minutes} min)."
            self._send_json({"ok": True, "message": msg, "state": serialize_state()})
            return

        if path.startswith("/api/dispatches/") and path.endswith("/arrive"):
            did = path.split("/")[3]
            with STATE_LOCK:
                dispatch = next((d for d in STATE["activeDispatches"] if d["id"] == did), None)
                if dispatch:
                    dispatch["status"] = "Arrived"
                    msg = f"{dispatch['unitCode']} marked arrived at {dispatch['targetHospitalName']}."
                else:
                    msg = "Dispatch not found."
            self._send_json({"ok": True, "message": msg, "state": serialize_state()})
            return

        if path.startswith("/api/dispatches/") and path.endswith("/reroute"):
            did = path.split("/")[3]
            new_hosp_id = str(body.get("newHospitalId", ""))
            new_eta = max(3, int(body.get("newEta", 8)))
            with STATE_LOCK:
                dispatch = next((d for d in STATE["activeDispatches"] if d["id"] == did), None)
                new_hosp = next((h for h in STATE["hospitals"] if h["id"] == new_hosp_id), None)
                if not dispatch or not new_hosp:
                    self._send_json({"ok": False, "message": "Invalid re-route request."}, HTTPStatus.BAD_REQUEST)
                    return
                old_hosp = next(
                    (h for h in STATE["hospitals"] if h["id"] == dispatch["targetHospitalId"]),
                    None,
                )
                initial = max(dispatch.get("initialEtaMinutes", 10), dispatch["etaMinutes"] + 1, 4)
                progress = min(0.78, max(0.25, 1 - dispatch["etaMinutes"] / initial))
                if old_hosp:
                    dispatch["originX"] = round(
                        dispatch["originX"] + (old_hosp["x"] - dispatch["originX"]) * progress
                    )
                    dispatch["originY"] = round(
                        dispatch["originY"] + (old_hosp["y"] - dispatch["originY"]) * progress
                    )
                dispatch["originLabel"] = f"Re-routed en route ({dispatch['originLabel']})"
                dispatch["targetHospitalId"] = new_hosp["id"]
                dispatch["targetHospitalName"] = new_hosp["name"]
                dispatch["etaMinutes"] = new_eta
                dispatch["initialEtaMinutes"] = max(new_eta + 2, 6)
                msg = f"Re-routed {dispatch['unitCode']} to {new_hosp['name']} (ETA {new_eta} min)."
            self._send_json({"ok": True, "message": msg, "state": serialize_state()})
            return

        if path.startswith("/api/hospitals/") and path.endswith("/diversion"):
            hid = path.split("/")[3]
            with STATE_LOCK:
                hosp = next((h for h in STATE["hospitals"] if h["id"] == hid), None)
                if hosp:
                    hosp["diversionStatus"] = (
                        "Accepting" if hosp["diversionStatus"] == "Diversion" else "Diversion"
                    )
            self._send_json({"ok": True, "state": serialize_state()})
            return

        if path.startswith("/api/hospitals/") and path.endswith("/icu"):
            hid = path.split("/")[3]
            delta = int(body.get("delta", 0))
            with STATE_LOCK:
                hosp = next((h for h in STATE["hospitals"] if h["id"] == hid), None)
                if hosp:
                    hosp["icuAvailable"] = max(
                        0, min(hosp["icuTotal"], hosp["icuAvailable"] + delta)
                    )
                    occ = 1 - hosp["icuAvailable"] / max(1, hosp["icuTotal"])
                    if hosp["diversionStatus"] != "Diversion" or delta > 0:
                        hosp["diversionStatus"] = (
                            "Diversion"
                            if occ >= 0.92
                            else ("Caution" if occ >= 0.8 else "Accepting")
                        )
            self._send_json({"ok": True, "state": serialize_state()})
            return

        self._send_json({"ok": False, "message": "Endpoint not found."}, HTTPStatus.NOT_FOUND)


def run_server(port: int = 8000) -> None:
    server = ThreadingHTTPServer(("0.0.0.0", port), TriageGridHandler)
    print(f"TriageGrid Python backend + HTML/CSS/JS frontend running at http://localhost:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down TriageGrid server...")
    finally:
        server.server_close()


if __name__ == "__main__":
    run_server(int(os.environ.get("PORT", "8000")))
