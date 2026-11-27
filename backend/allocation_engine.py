"""Clinical triage prioritization, care pathway, bed allocation, and EMS routing engine."""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

IST_TZ = timezone(timedelta(hours=5, minutes=30))

HOSPITAL_SHIFTS = [
    {"id": "morning", "label": "Morning Shift", "hoursLabel": "07:00–15:00"},
    {"id": "evening", "label": "Evening Shift", "hoursLabel": "15:00–23:00"},
    {"id": "night", "label": "Night Shift", "hoursLabel": "23:00–07:00"},
]

ESI_BASE_WEIGHT = {1: 100, 2: 74, 3: 46, 4: 24, 5: 10}


def ist_now() -> datetime:
    return datetime.now(IST_TZ)


def format_ist_short(minutes_ago: int = 0) -> str:
    dt = ist_now() - timedelta(minutes=minutes_ago)
    return dt.strftime("%I:%M %p").lstrip("0")


def format_ist_clock() -> str:
    return ist_now().strftime("%I:%M:%S %p IST").lstrip("0")


def get_current_ist_shift_id() -> str:
    hour = ist_now().hour
    if 7 <= hour < 15:
        return "morning"
    if 15 <= hour < 23:
        return "evening"
    return "night"


def create_care_pathway(
    specialty: str,
    active_protocol: Optional[str] = None,
    completed_count: int = 0,
    completed_stamp: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Build 4 condition-specific clinical stages tailored to the patient's health issue."""
    if specialty == "Cardiology" or active_protocol == "Code STEMI":
        stages = [
            {
                "id": "stg-1",
                "title": "12-Lead ECG & Troponin Panel",
                "shortAction": "ECG & Troponin",
                "detail": "Confirm cardiac rhythm, ST elevation, and baseline troponin.",
            },
            {
                "id": "stg-2",
                "title": "Anticoagulation & Stabilization",
                "shortAction": "Stabilize & Meds",
                "detail": "Administer antiplatelets, heparin, and continuous telemetry.",
            },
            {
                "id": "stg-3",
                "title": "Cath Lab / Cardiology Consult",
                "shortAction": "Cardiology Eval",
                "detail": "Interventional cardiology review for PCI or medical management.",
            },
            {
                "id": "stg-4",
                "title": "Post-Procedure Monitoring & Disposition",
                "shortAction": "Clear Disposition",
                "detail": "Verify hemodynamics for CCU ward admission or transfer.",
            },
        ]
    elif specialty == "Trauma" or active_protocol == "Code Trauma":
        stages = [
            {
                "id": "stg-1",
                "title": "Primary Survey & Hemorrhage Control",
                "shortAction": "Primary Survey",
                "detail": "ATLS airway-breathing-circulation check and IV access.",
            },
            {
                "id": "stg-2",
                "title": "FAST Ultrasound & Trauma CT",
                "shortAction": "FAST & CT Scan",
                "detail": "Screen internal bleeding and skeletal or neuro injuries.",
            },
            {
                "id": "stg-3",
                "title": "Surgical / Ortho Intervention",
                "shortAction": "Trauma Consult",
                "detail": "Coordinate OR readiness, fracture stabilization, or transfusion.",
            },
            {
                "id": "stg-4",
                "title": "Post-Intervention Stabilization",
                "shortAction": "Clear Disposition",
                "detail": "Confirm vitals before Trauma ICU or OR transfer.",
            },
        ]
    elif specialty == "Neurology" or active_protocol == "Code Stroke":
        stages = [
            {
                "id": "stg-1",
                "title": "NIHSS Score & Non-Contrast Head CT",
                "shortAction": "NIHSS & Head CT",
                "detail": "Rule out intracranial hemorrhage within stroke window.",
            },
            {
                "id": "stg-2",
                "title": "Thrombolysis / Thrombectomy Eval",
                "shortAction": "tPA / Neuro Eval",
                "detail": "Neurology sign-off on IV tPA or endovascular intervention.",
            },
            {
                "id": "stg-3",
                "title": "Neuro Checks & BP Control",
                "shortAction": "Neuro Monitoring",
                "detail": "Maintain target systolic BP and serial neuro checks.",
            },
            {
                "id": "stg-4",
                "title": "Stroke Unit Handover Readiness",
                "shortAction": "Clear Disposition",
                "detail": "Finalize inpatient Stroke ICU transfer or ward orders.",
            },
        ]
    elif specialty == "Respiratory" or active_protocol == "Sepsis Bundle":
        stages = [
            {
                "id": "stg-1",
                "title": "ABG, Cultures & Airway Support",
                "shortAction": "ABG & Airway",
                "detail": "Blood gas, lactate, cultures, and oxygen or BiPAP titration.",
            },
            {
                "id": "stg-2",
                "title": "Targeted Antibiotics & IV Fluids",
                "shortAction": "Antibiotics & Fluids",
                "detail": "Administer broad-spectrum antimicrobials and bronchodilators.",
            },
            {
                "id": "stg-3",
                "title": "Respiratory Reassessment & Imaging",
                "shortAction": "Reassess SpO2",
                "detail": "Review chest X-ray, work of breathing, and ventilator weaning.",
            },
            {
                "id": "stg-4",
                "title": "Pulmonary Ward / ICU Disposition",
                "shortAction": "Clear Disposition",
                "detail": "Confirm oxygenation stability for ward transfer or discharge.",
            },
        ]
    else:
        stages = [
            {
                "id": "stg-1",
                "title": "Initial Assessment & Lab Panel",
                "shortAction": "Assessment & Labs",
                "detail": "Focused physician exam, IV access, and baseline labs.",
            },
            {
                "id": "stg-2",
                "title": "Diagnostic Imaging & Symptom Relief",
                "shortAction": "Imaging & Relief",
                "detail": "Targeted imaging, analgesia, or antiemetic therapy.",
            },
            {
                "id": "stg-3",
                "title": "Observation & Re-Evaluation",
                "shortAction": "Re-Evaluate",
                "detail": "Review diagnostic results and response to treatment.",
            },
            {
                "id": "stg-4",
                "title": "Final Disposition Plan",
                "shortAction": "Clear Disposition",
                "detail": "Complete discharge instructions or inpatient admission order.",
            },
        ]

    stamp = completed_stamp or format_ist_short(12)
    result = []
    for idx, stage in enumerate(stages):
        item = dict(stage)
        if idx < completed_count:
            item["completedAt"] = stamp
        result.append(item)
    return result


def get_care_pathway_progress(patient: Dict[str, Any]) -> Dict[str, Any]:
    stages = patient.get("carePathway") or []
    completed_count = sum(1 for s in stages if s.get("completedAt"))
    total_count = len(stages)
    next_stage = next((s for s in stages if not s.get("completedAt")), None)
    return {
        "completedCount": completed_count,
        "totalCount": total_count,
        "nextStage": next_stage,
        "isReadyForDisposition": total_count > 0 and completed_count >= total_count,
    }


def create_protocol_steps(protocol: Optional[str]) -> List[Dict[str, Any]]:
    if protocol == "Code STEMI":
        return [
            {"id": "stemi-1", "label": "12-Lead ECG acquired & interpreted", "targetMin": 10},
            {"id": "stemi-2", "label": "Aspirin 325mg + P2Y12 + Heparin bolus", "targetMin": 15},
            {"id": "stemi-3", "label": "Cath Lab team activated", "targetMin": 20},
            {"id": "stemi-4", "label": "Door-to-Balloon handoff complete", "targetMin": 90},
        ]
    if protocol == "Code Stroke":
        return [
            {"id": "stroke-1", "label": "NIHSS score & Last Known Well verified", "targetMin": 10},
            {"id": "stroke-2", "label": "STAT Non-Contrast Head CT complete", "targetMin": 25},
            {"id": "stroke-3", "label": "Neurology thrombolysis eligibility sign-off", "targetMin": 45},
            {"id": "stroke-4", "label": "IV Thrombolysis / Thrombectomy initiated", "targetMin": 60},
        ]
    if protocol == "Code Trauma":
        return [
            {"id": "trauma-1", "label": "Primary ATLS survey & airway secured", "targetMin": 5},
            {"id": "trauma-2", "label": "eFAST bedside ultrasound complete", "targetMin": 10},
            {"id": "trauma-3", "label": "Massive transfusion / O-Neg blood ready", "targetMin": 15},
            {"id": "trauma-4", "label": "Trauma surgery / OR disposition locked", "targetMin": 30},
        ]
    if protocol == "Sepsis Bundle":
        return [
            {"id": "sepsis-1", "label": "Serum lactate & blood cultures drawn", "targetMin": 15},
            {"id": "sepsis-2", "label": "Broad-spectrum IV antibiotics started", "targetMin": 45},
            {"id": "sepsis-3", "label": "30 mL/kg crystalloid bolus initiated", "targetMin": 60},
            {"id": "sepsis-4", "label": "Vasopressors titrated for MAP >= 65", "targetMin": 90},
        ]
    return []


def compute_vital_instability(vitals: Dict[str, Any]) -> int:
    score = 0
    spo2 = vitals.get("spo2", 98)
    sbp = vitals.get("systolicBp", 120)
    hr = vitals.get("heartRate", 80)
    rr = vitals.get("respRate", 16)

    if spo2 < 88:
        score += 24
    elif spo2 < 92:
        score += 14
    elif spo2 < 95:
        score += 6

    if sbp < 85:
        score += 22
    elif sbp < 95:
        score += 12
    elif sbp > 185:
        score += 10

    if hr > 135 or hr < 45:
        score += 16
    elif hr > 115 or hr < 55:
        score += 8

    if rr > 28 or rr < 10:
        score += 12
    elif rr > 22:
        score += 5

    return min(score, 45)


def compute_dynamic_priority(patient: Dict[str, Any]) -> int:
    esi = int(patient.get("esi", 3))
    base = ESI_BASE_WEIGHT.get(esi, 30)
    instability = compute_vital_instability(patient.get("vitals", {}))
    wait_bonus = min(int(patient.get("waitMinutes", 0)) * (0.45 if esi <= 2 else 0.25), 25)
    vent_bonus = 12 if patient.get("requiresVentilator") else 0
    return round(base + instability + wait_bonus + vent_bonus)


def get_required_bed_tiers(patient: Dict[str, Any]) -> List[str]:
    esi = int(patient.get("esi", 3))
    if esi == 1:
        if patient.get("specialty") == "Trauma":
            return ["Trauma Bay", "ICU"]
        return ["ICU", "Trauma Bay"]
    if esi == 2:
        if patient.get("requiresVentilator"):
            return ["ICU", "Trauma Bay"]
        return ["ICU", "Acute ER", "Trauma Bay"]
    if esi == 3:
        return ["Acute ER", "Fast-Track"]
    return ["Fast-Track", "Acute ER"]


def find_optimal_allocation(
    patient: Dict[str, Any],
    beds: List[Dict[str, Any]],
    staff: List[Dict[str, Any]],
    equipment: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """Match a waiting patient to the highest-suitability available bay and clinician."""
    preferred_tiers = get_required_bed_tiers(patient)
    needs_iso = patient.get("isolation") == "Airborne"
    needs_vent = bool(patient.get("requiresVentilator"))

    vent_pool = next((e for e in equipment if e["id"] == "EQ-01"), None)
    vents_free = (vent_pool["total"] - vent_pool["inUse"]) if vent_pool else 0

    if needs_vent and vents_free <= 0:
        return {
            "bed": None,
            "staff": None,
            "score": 0,
            "reason": "No mechanical ventilators available — regional transfer recommended.",
        }

    eligible_beds = [
        b
        for b in beds
        if b["status"] == "Available"
        and (not needs_vent or b.get("hasVentilator"))
        and (not needs_iso or b.get("isIsolationCapable"))
    ]

    if not eligible_beds:
        reason = (
            "No negative-pressure isolation bays currently free."
            if needs_iso
            else "No matching clinical bays currently available."
        )
        return {"bed": None, "staff": None, "score": 0, "reason": reason}

    def bed_rank(bed: Dict[str, Any]) -> int:
        tier = bed["tier"]
        idx = preferred_tiers.index(tier) if tier in preferred_tiers else len(preferred_tiers) + 2
        # Avoid wasting negative-pressure isolation room when patient does not need isolation
        iso_waste_penalty = 1 if (not needs_iso and bed.get("isIsolationCapable")) else 0
        return idx * 10 + iso_waste_penalty

    eligible_beds.sort(key=bed_rank)
    best_bed = eligible_beds[0]

    eligible_staff = [
        s
        for s in staff
        if s["status"] != "In Surgery" and s["activeCases"] < s["maxCases"]
    ]
    if not eligible_staff:
        return {
            "bed": best_bed,
            "staff": None,
            "score": 0,
            "reason": "All clinical staff are at maximum caseload or in surgery.",
        }

    def staff_rank(member: Dict[str, Any]) -> tuple:
        exact = 0 if member["specialty"] == patient.get("specialty") else 1
        general = 0 if member["specialty"] == "General Emergency" else 1
        return (exact, general, member["activeCases"])

    eligible_staff.sort(key=staff_rank)
    best_staff = eligible_staff[0]

    return {
        "bed": best_bed,
        "staff": best_staff,
        "score": 96 if best_staff["specialty"] == patient.get("specialty") else 84,
        "reason": f"Matched {best_bed['code']} ({best_bed['tier']}) + {best_staff['name']}.",
    }


def evaluate_hospital_routing(
    origin_x: float,
    origin_y: float,
    esi: int,
    specialty: str,
    requires_ventilator: bool,
    hospitals: List[Dict[str, Any]],
    requires_isolation: bool = False,
    traffic_condition: str = "Normal",
) -> List[Dict[str, Any]]:
    """Rank regional hospitals by traffic-adjusted ETA, ICU/isolation capacity, and specialty."""
    traffic_mult = {
        "Normal": 1.0,
        "Peak Traffic": 1.45,
        "Green Corridor": 0.72,
    }.get(traffic_condition, 1.0)

    scored = []
    for h in hospitals:
        dist_units = math.hypot(h["x"] - origin_x, h["y"] - origin_y)
        distance_km = round(max(1.2, dist_units * 0.14), 1)
        base_eta = max(3.5, dist_units * 0.24 + 2.5)
        eta_minutes = max(3, round(base_eta * traffic_mult))

        travel_score = max(10, round(100 - eta_minutes * 3.1))

        icu_ratio = h["icuAvailable"] / max(1, h["icuTotal"])
        er_ratio = h["erAvailable"] / max(1, h["erTotal"])
        capacity_score = round((icu_ratio * 0.65 + er_ratio * 0.35) * 100)
        if esi <= 2 and h["icuAvailable"] <= 0:
            capacity_score = max(0, capacity_score - 35)
        if requires_ventilator and h["ventilatorsAvailable"] <= 0:
            capacity_score = max(0, capacity_score - 45)
        if requires_isolation and h.get("isolationBedsAvailable", 0) <= 0:
            capacity_score = max(0, capacity_score - 45)

        specialty_score = 92 if specialty in h.get("specialties", []) else 45
        if specialty == "Cardiology" and h.get("hasCathLab"):
            specialty_score = min(100, specialty_score + 8)
        elif specialty == "Cardiology" and not h.get("hasCathLab"):
            specialty_score = max(20, specialty_score - 25)
        if specialty == "Neurology" and h.get("hasStrokeCt"):
            specialty_score = min(100, specialty_score + 8)
        if specialty == "Trauma" and h.get("traumaLevel") == "Level I":
            specialty_score = min(100, specialty_score + 8)

        diversion_penalty = (
            -42
            if h["diversionStatus"] == "Diversion"
            else (-10 if h["diversionStatus"] == "Caution" else 0)
        )

        composite = round(
            max(
                0,
                min(
                    100,
                    travel_score * 0.36
                    + capacity_score * 0.36
                    + specialty_score * 0.28
                    + diversion_penalty,
                ),
            )
        )

        reasons = []
        if h["diversionStatus"] == "Diversion":
            reasons.append("On ICU diversion")
        elif h["icuAvailable"] >= 4:
            reasons.append(f"{h['icuAvailable']} ICU beds open")
        else:
            reasons.append(f"{h['icuAvailable']} ICU free")

        if specialty == "Cardiology" and h.get("hasCathLab"):
            reasons.append("24/7 Cath Lab")
        elif specialty == "Neurology" and h.get("hasStrokeCt"):
            reasons.append("24/7 Stroke CT")
        elif specialty == "Trauma" and h.get("traumaLevel") == "Level I":
            reasons.append("Level I Trauma")
        elif specialty in h.get("specialties", []):
            reasons.append(f"{specialty} ready")

        if requires_isolation:
            iso_free = h.get("isolationBedsAvailable", 0)
            reasons.append(f"{iso_free} isolation free" if iso_free > 0 else "No isolation room")

        scored.append(
            {
                "hospital": h,
                "distanceKm": distance_km,
                "etaMinutes": eta_minutes,
                "compositeScore": composite,
                "diversionPenalty": diversion_penalty,
                "rationale": " · ".join(reasons),
                "recommended": False,
            }
        )

    scored.sort(key=lambda item: (-item["compositeScore"], item["etaMinutes"]))
    if scored:
        scored[0]["recommended"] = True
    return scored
