/* TriageGrid — Pure Vanilla JavaScript Frontend connected to Python Backend API */

const PICKUP_ZONES = [
  { id: "SEC-N", name: "North Industrial Corridor", x: 34, y: 14 },
  { id: "SEC-C", name: "Central Railway & Transit Hub", x: 52, y: 52 },
  { id: "SEC-E", name: "East Ring Expressway", x: 86, y: 54 },
  { id: "SEC-S", name: "South Outer Highway", x: 58, y: 86 },
  { id: "SEC-W", name: "Westside Residential Ring", x: 14, y: 58 },
];

const ui = {
  state: null,
  activeNav: "command",
  selectedShiftId: null,
  queueTab: "Waiting",
  resourceTab: "beds",
  drawerPatientId: null,
  // Regional EMS Routing UI state
  routingMode: "field",
  selectedZoneId: "SEC-W",
  customPin: null,
  esi: 1,
  specialty: "Cardiology",
  requiresVentilator: false,
  requiresIsolation: false,
  trafficCondition: "Normal",
  selectedTransferPatientId: "",
  chosenHospitalId: null,
  inspectedTarget: { type: "hospital", id: "HOSP-01" },
  routingBoardTab: "inbound",
  hospitalFilterId: "all",
  scoredCandidates: [],
};

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function urgencyLabel(esi) {
  if (esi === 1) return "Critical (ESI-1)";
  if (esi === 2) return "Emergent (ESI-2)";
  if (esi === 3) return "Urgent (ESI-3)";
  return `Standard (ESI-${esi})`;
}

function hospitalStatusLabel(status) {
  if (status === "Diversion") return "On Diversion";
  if (status === "Caution") return "Busy / Low Beds";
  return "Open & Accepting";
}

function ambulanceMapPos(dispatch, targetHospital) {
  if (!targetHospital) {
    return { x: dispatch.originX, y: dispatch.originY, progress: 0.5 };
  }
  const initial = Math.max(dispatch.initialEtaMinutes || 10, dispatch.etaMinutes + 1, 4);
  const progress = Math.min(0.8, Math.max(0.24, 1 - dispatch.etaMinutes / initial));
  return {
    x: dispatch.originX + (targetHospital.x - dispatch.originX) * progress,
    y: dispatch.originY + (targetHospital.y - dispatch.originY) * progress,
    progress,
  };
}

function showBanner(message) {
  if (!message) return;
  const banner = document.getElementById("action-banner");
  const text = document.getElementById("action-banner-text");
  text.textContent = message;
  banner.classList.remove("hidden");
}

async function apiGet(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  return res.json();
}

async function apiPost(path, payload = {}) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (data.state) {
    ui.state = data.state;
  }
  if (data.message) {
    showBanner(data.message);
  }
  return data;
}

function getActiveOrigin() {
  if (ui.routingMode === "transfer") {
    const home = ui.state.hospitals.find((h) => h.id === "HOSP-01");
    return {
      name: "Metro Central Trauma Center",
      x: home ? home.x : 48,
      y: home ? home.y : 48,
    };
  }
  if (ui.customPin) {
    return { name: "Pinned Map Location", x: ui.customPin.x, y: ui.customPin.y };
  }
  const zone = PICKUP_ZONES.find((z) => z.id === ui.selectedZoneId) || PICKUP_ZONES[0];
  return { name: zone.name, x: zone.x, y: zone.y };
}

function getSelectedTransferPatient() {
  const waiting = ui.state.patients
    .filter((p) => p.status === "Waiting")
    .sort((a, b) => b.priorityScore - a.priorityScore);
  if (ui.routingMode !== "transfer" || waiting.length === 0) return null;
  return waiting.find((p) => p.id === ui.selectedTransferPatientId) || waiting[0];
}

async function refreshRoutingCandidates() {
  if (!ui.state) return;
  const origin = getActiveOrigin();
  const transferPatient = getSelectedTransferPatient();
  const payload = {
    mode: ui.routingMode,
    originX: origin.x,
    originY: origin.y,
    esi: transferPatient ? transferPatient.esi : ui.esi,
    specialty: transferPatient ? transferPatient.specialty : ui.specialty,
    requiresVentilator: transferPatient
      ? Boolean(transferPatient.requiresVentilator)
      : ui.requiresVentilator,
    requiresIsolation: transferPatient
      ? transferPatient.isolation === "Airborne"
      : ui.requiresIsolation,
    trafficCondition: ui.trafficCondition,
  };
  const data = await apiPost("/api/routing/evaluate", payload);
  ui.scoredCandidates = data.candidates || [];
}

function updateChrome() {
  if (!ui.state) return;
  if (!ui.selectedShiftId) ui.selectedShiftId = ui.state.liveShiftId;

  const waitingCount = ui.state.patients.filter((p) => p.status === "Waiting").length;
  const enRouteCount = ui.state.activeDispatches.filter((d) => d.status === "En Route").length;
  document.getElementById("nav-waiting-count").textContent = String(waitingCount);
  document.getElementById("nav-enroute-count").textContent = String(enRouteCount);
  document.getElementById("ist-clock").textContent = ui.state.istClock;

  const activeShift =
    ui.state.shifts.find((s) => s.id === ui.selectedShiftId) || ui.state.shifts[0];
  document.getElementById("sidebar-shift-name").textContent = activeShift.label;
  document.getElementById("sidebar-shift-hours").textContent = `${activeShift.hoursLabel} IST`;

  const titles = {
    command: "Command Overview",
    routing: "Regional EMS Routing",
    analytics: "Emergency Department Analytics",
  };
  document.getElementById("topbar-title").textContent = titles[ui.activeNav] || "TriageGrid";

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.nav === ui.activeNav);
  });
}

/* ==================== VIEW 1: COMMAND OVERVIEW ==================== */
function renderOverview() {
  const s = ui.state;
  const waiting = s.patients
    .filter((p) => p.status === "Waiting")
    .sort((a, b) => b.priorityScore - a.priorityScore);
  const allocated = s.patients.filter((p) => p.status === "Allocated");
  const history = s.patients.filter(
    (p) => p.status === "Discharged" || p.status === "Diverted"
  );

  const criticalBeds = s.beds.filter((b) => b.tier === "ICU" || b.tier === "Trauma Bay");
  const criticalOcc = criticalBeds.filter((b) => b.status === "Occupied").length;
  const freeBeds = s.beds.filter((b) => b.status === "Available").length;
  const ventPool = s.equipment.find((e) => e.id === "EQ-01");
  const ventsFree = ventPool ? ventPool.total - ventPool.inUse : 0;
  const meanWait = waiting.length
    ? Math.round(waiting.reduce((sum, p) => sum + p.waitMinutes, 0) / waiting.length)
    : 0;

  const bedById = Object.fromEntries(s.beds.map((b) => [b.id, b]));
  const patientById = Object.fromEntries(s.patients.map((p) => [p.id, p]));

  const shiftsHtml = s.shifts
    .map((shift) => {
      const isSelected = shift.id === ui.selectedShiftId;
      const isLive = shift.id === s.liveShiftId;
      return `
        <button type="button" class="shift-card ${isSelected ? "active" : ""}" data-shift="${esc(shift.id)}">
          <div class="shift-card-top">
            <span>${esc(shift.label)}</span>
            ${isLive ? `<span class="mono text-xs">${isSelected ? "Current" : "Live"}</span>` : ""}
          </div>
          <div class="mono text-xs tabular" style="margin-top:4px;opacity:0.78">${esc(shift.hoursLabel)} IST</div>
        </button>
      `;
    })
    .join("");

  let queueRowsHtml = "";
  if (ui.queueTab === "Inbound") {
    queueRowsHtml = s.incomingAmbulances.length
      ? s.incomingAmbulances
          .map(
            (amb) => `
          <tr>
            <td>
              <strong>${esc(amb.unitCode)}</strong> · ${esc(amb.patientName)} (${amb.age}${esc(amb.sex)})
              <div class="muted text-xs">${esc(amb.chiefComplaint)}</div>
            </td>
            <td class="mono tabular">${esc(urgencyLabel(amb.esi))} · ${esc(amb.specialty)}</td>
            <td class="mono tabular text-amber">ETA ${amb.etaMinutes} min · ${esc(amb.originSector)}</td>
            <td class="text-right">
              <button type="button" class="btn-primary btn-sm" data-checkin-amb="${esc(amb.id)}">
                Check In to Queue
              </button>
            </td>
          </tr>`
          )
          .join("")
      : `<tr><td colspan="4" class="muted">No incoming ambulances pending check-in.</td></tr>`;
  } else {
    const list =
      ui.queueTab === "Waiting"
        ? waiting
        : ui.queueTab === "Allocated"
          ? allocated
          : history;
    queueRowsHtml = list.length
      ? list
          .map((p) => {
            const prog = p.pathwayProgress || { completedCount: 0, totalCount: 4, isReadyForDisposition: false };
            const bed = p.assignedBedId ? bedById[p.assignedBedId] : null;
            let actionHtml = "";
            if (p.status === "Waiting") {
              actionHtml = `
                <button type="button" class="btn-primary btn-sm" data-allocate="${esc(p.id)}">Admit to Bay</button>
                <button type="button" class="btn-outline btn-sm" data-open-drawer="${esc(p.id)}">Chart</button>
              `;
            } else if (p.status === "Allocated") {
              if (!prog.isReadyForDisposition && prog.nextStage) {
                actionHtml = `
                  <button type="button" class="btn-primary btn-sm" data-advance-step="${esc(p.id)}">
                    Next: ${esc(prog.nextStage.shortAction)} →
                  </button>
                  <button type="button" class="btn-outline btn-sm" data-open-drawer="${esc(p.id)}">Chart</button>
                `;
              } else {
                actionHtml = `
                  <button type="button" class="btn-primary btn-sm" data-disposition="${esc(p.id)}" data-outcome="Admitted to Inpatient Ward">Admit Ward</button>
                  <button type="button" class="btn-outline btn-sm" data-disposition="${esc(p.id)}" data-outcome="Discharged Home">Discharge</button>
                `;
              }
            } else {
              actionHtml = `<span class="text-xs muted">${esc(p.dispositionOutcome || (p.divertedToHospital ? `Transferred → ${p.divertedToHospital}` : p.status))}</span>`;
            }

            return `
              <tr>
                <td>
                  <strong>${esc(p.name)}</strong> <span class="mono muted">(${esc(p.id)})</span>
                  <div class="muted text-xs">${esc(p.chiefComplaint)}</div>
                </td>
                <td class="mono tabular">
                  <span class="${p.esi === 1 ? "text-crimson" : p.esi === 2 ? "text-amber" : ""}">${esc(urgencyLabel(p.esi))}</span>
                  <div class="muted text-xs">${esc(p.specialty)}${p.isolation !== "None" ? ` · ${esc(p.isolation)} Iso` : ""}</div>
                </td>
                <td class="mono tabular">
                  ${
                    p.status === "Allocated"
                      ? `<strong>${esc(bed ? bed.code : "Assigned")}</strong> · ${prog.completedCount}/${prog.totalCount} steps`
                      : `Priority ${p.priorityScore} · ${p.waitMinutes}m wait`
                  }
                  <div class="muted text-xs">SpO₂ ${p.vitals.spo2}% · HR ${p.vitals.heartRate} · BP ${p.vitals.systolicBp}</div>
                </td>
                <td class="text-right">
                  <div class="row-actions" style="justify-content:flex-end">${actionHtml}</div>
                </td>
              </tr>`;
          })
          .join("")
      : `<tr><td colspan="4" class="muted">No patients in this view.</td></tr>`;
  }

  let resourceHtml = "";
  if (ui.resourceTab === "beds") {
    resourceHtml = `<div class="bed-grid">${s.beds
      .map((bed) => {
        const patient = bed.patientId ? patientById[bed.patientId] : null;
        const prog = patient?.pathwayProgress;
        let body = "";
        let footer = "";
        if (bed.status === "Occupied" && patient) {
          const pct = prog ? Math.round((prog.completedCount / Math.max(1, prog.totalCount)) * 100) : 0;
          body = `
            <div>
              <strong>${esc(patient.name)}</strong>
              <div class="muted text-xs">${esc(patient.specialty)} · ${esc(urgencyLabel(patient.esi))}</div>
            </div>
            <div>
              <div class="text-xs ${prog?.isReadyForDisposition ? "text-emerald" : "muted"}">
                ${
                  prog?.isReadyForDisposition
                    ? "All clinical steps complete — ready for disposition"
                    : `Step ${(prog?.completedCount || 0) + 1}/${prog?.totalCount || 4}: ${esc(prog?.nextStage?.shortAction || "")}`
                }
              </div>
              <div class="progress-track" style="margin-top:5px">
                <div class="progress-fill" style="width:${pct}%"></div>
              </div>
            </div>
          `;
          footer = prog?.isReadyForDisposition
            ? `
              <div class="row-actions">
                <button type="button" class="btn-primary btn-sm" data-disposition="${esc(patient.id)}" data-outcome="Admitted to Inpatient Ward">Admit Ward</button>
                <button type="button" class="btn-outline btn-sm" data-disposition="${esc(patient.id)}" data-outcome="Discharged Home">Discharge</button>
              </div>`
            : `
              <div class="row-actions">
                <button type="button" class="btn-primary btn-sm" data-advance-step="${esc(patient.id)}">Done: ${esc(prog?.nextStage?.shortAction || "Step")} →</button>
                <button type="button" class="btn-outline btn-sm" data-open-drawer="${esc(patient.id)}">Chart</button>
              </div>`;
        } else if (bed.status === "Sanitizing") {
          body = `<div class="text-xs text-amber">Room cleaning &amp; sanitization pending</div>`;
          footer = `<button type="button" class="btn-outline btn-sm" data-sanitize="${esc(bed.id)}">Sanitization Complete</button>`;
        } else {
          body = `<div class="text-xs text-emerald">Available · ${bed.hasVentilator ? "Ventilator ready" : "Standard monitor"}${bed.isIsolationCapable ? " · Neg-Pressure Iso" : ""}</div>`;
          footer = `<span class="text-xs muted">${esc(bed.ward)}</span>`;
        }

        return `
          <div class="bed-tile">
            <div class="row-between">
              <span class="mono" style="font-weight:600">${esc(bed.code)}</span>
              <span class="text-xs muted">${esc(bed.tier)}</span>
            </div>
            ${body}
            ${footer}
          </div>`;
      })
      .join("")}</div>`;
  } else if (ui.resourceTab === "staff") {
    resourceHtml = `<div class="table-wrap"><table>
      <thead><tr><th>Clinician</th><th>Specialty</th><th>Caseload</th><th>Status</th><th class="text-right">Action</th></tr></thead>
      <tbody>${s.staff
        .map(
          (st) => `
        <tr>
          <td><strong>${esc(st.name)}</strong><div class="muted text-xs">${esc(st.role)}</div></td>
          <td>${esc(st.specialty)}</td>
          <td class="mono tabular">${st.activeCases}/${st.maxCases}</td>
          <td class="${st.status === "In Surgery" ? "text-crimson" : st.status === "Available" ? "text-emerald" : "text-amber"}">${esc(st.status)}</td>
          <td class="text-right">
            <button type="button" class="btn-outline btn-sm" data-toggle-surgery="${esc(st.id)}">
              ${st.status === "In Surgery" ? "Return to Floor" : "Mark In Surgery"}
            </button>
          </td>
        </tr>`
        )
        .join("")}</tbody></table></div>`;
  } else {
    resourceHtml = `<div class="table-wrap"><table>
      <thead><tr><th>Equipment / Supply</th><th>Category</th><th>Available</th><th class="text-right">Issue / Return</th></tr></thead>
      <tbody>${s.equipment
        .map(
          (eq) => `
        <tr>
          <td><strong>${esc(eq.name)}</strong></td>
          <td class="muted">${esc(eq.category)}</td>
          <td class="mono tabular">${eq.total - eq.inUse}/${eq.total} ${esc(eq.unit)} free</td>
          <td class="text-right">
            <div class="row-actions" style="justify-content:flex-end">
              <button type="button" class="btn-outline btn-sm" data-eq="${esc(eq.id)}" data-delta="-1" ${eq.inUse <= 0 ? "disabled" : ""}>Return 1</button>
              <button type="button" class="btn-primary btn-sm" data-eq="${esc(eq.id)}" data-delta="1" ${eq.inUse >= eq.total ? "disabled" : ""}>Issue 1</button>
            </div>
          </td>
        </tr>`
        )
        .join("")}</tbody></table></div>`;
  }

  return `
    <section class="panel">
      <div class="panel-body">
        <div class="row-between">
          <div>
            <div class="text-xs muted">Metro Central Trauma Center</div>
            <h1 style="font-size:26px;margin-top:4px">Emergency Resource Allocation Command</h1>
            <p class="muted text-xs" style="margin:6px 0 0">
              Real-time triage queue, condition-specific clinical next steps, isolation &amp; ventilator matching, and inbound EMS readiness.
            </p>
          </div>
          <button type="button" class="btn-primary" id="auto-allocate-btn">
            Auto-Allocate Top Priority
          </button>
        </div>
        <div class="shift-grid">${shiftsHtml}</div>
      </div>
    </section>

    <section class="panel kpi-grid">
      <div class="kpi-cell">
        <div class="text-xs muted">Waiting in Queue</div>
        <div class="kpi-value tabular">${waiting.length}</div>
        <div class="kpi-sub">Mean wait ${meanWait} min · ${waiting.filter((p) => p.esi <= 2).length} critical/emergent</div>
      </div>
      <div class="kpi-cell">
        <div class="text-xs muted">Critical Bays Occupied</div>
        <div class="kpi-value tabular">${criticalOcc}/${criticalBeds.length}</div>
        <div class="kpi-sub">${freeBeds} total ER &amp; ICU beds open</div>
      </div>
      <div class="kpi-cell">
        <div class="text-xs muted">Available Ventilators</div>
        <div class="kpi-value tabular text-emerald">${ventsFree}</div>
        <div class="kpi-sub">${ventPool ? `${ventPool.inUse}/${ventPool.total} currently deployed` : ""}</div>
      </div>
      <div class="kpi-cell">
        <div class="text-xs muted">Inbound EMS Alerts</div>
        <div class="kpi-value tabular text-amber">${s.incomingAmbulances.length}</div>
        <div class="kpi-sub">${s.incomingAmbulances[0] ? `Next: ${esc(s.incomingAmbulances[0].unitCode)} in ${s.incomingAmbulances[0].etaMinutes}m` : "No incoming EMS"}</div>
      </div>
    </section>

    <section class="panel">
      <div class="panel-header">
        <div>
          <h3>Patient Queue &amp; Clinical Next Steps</h3>
          <p class="muted text-xs" style="margin:2px 0 0">Admitted patients progress through condition-specific clinical stages before ward admission or discharge</p>
        </div>
        <div class="tabs">
          <button type="button" class="tab-btn ${ui.queueTab === "Waiting" ? "active" : ""}" data-qtab="Waiting">Waiting (${waiting.length})</button>
          <button type="button" class="tab-btn ${ui.queueTab === "Inbound" ? "active" : ""}" data-qtab="Inbound">Inbound EMS (${s.incomingAmbulances.length})</button>
          <button type="button" class="tab-btn ${ui.queueTab === "Allocated" ? "active" : ""}" data-qtab="Allocated">Allocated (${allocated.length})</button>
          <button type="button" class="tab-btn ${ui.queueTab === "History" ? "active" : ""}" data-qtab="History">History (${history.length})</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Patient &amp; Presentation</th>
              <th>Acuity &amp; Specialty</th>
              <th>Status / Clinical Progress</th>
              <th class="text-right">Next Action</th>
            </tr>
          </thead>
          <tbody>${queueRowsHtml}</tbody>
        </table>
      </div>
    </section>

    <section class="panel">
      <div class="panel-header">
        <div>
          <h3>Department Resources</h3>
          <p class="muted text-xs" style="margin:2px 0 0">Live bay progression, housekeeping sanitization, clinician load, and critical equipment</p>
        </div>
        <div class="tabs">
          <button type="button" class="tab-btn ${ui.resourceTab === "beds" ? "active" : ""}" data-rtab="beds">Beds &amp; Bays (${s.beds.length})</button>
          <button type="button" class="tab-btn ${ui.resourceTab === "staff" ? "active" : ""}" data-rtab="staff">Staff (${s.staff.length})</button>
          <button type="button" class="tab-btn ${ui.resourceTab === "equipment" ? "active" : ""}" data-rtab="equipment">Equipment &amp; Blood</button>
        </div>
      </div>
      <div class="panel-body">${resourceHtml}</div>
    </section>
  `;
}

/* ==================== VIEW 2: REGIONAL EMS ROUTING ==================== */
function renderRouting() {
  const s = ui.state;
  const hospitalById = Object.fromEntries(s.hospitals.map((h) => [h.id, h]));
  const enRoute = s.activeDispatches
    .filter((d) => d.status === "En Route")
    .sort((a, b) => a.etaMinutes - b.etaMinutes);

  const inboundByHosp = {};
  for (const d of enRoute) {
    inboundByHosp[d.targetHospitalId] = inboundByHosp[d.targetHospitalId] || [];
    inboundByHosp[d.targetHospitalId].push(d);
  }

  const origin = getActiveOrigin();
  const transferPatient = getSelectedTransferPatient();
  const waiting = s.patients
    .filter((p) => p.status === "Waiting")
    .sort((a, b) => b.priorityScore - a.priorityScore);

  const selectedCandidate =
    ui.scoredCandidates.find((c) => c.hospital.id === ui.chosenHospitalId) ||
    ui.scoredCandidates[0] ||
    null;

  // Check if any en-route ambulance is heading to a hospital currently on Diversion
  const divertedAlert = enRoute
    .map((d) => ({ dispatch: d, dest: hospitalById[d.targetHospitalId] }))
    .find((x) => x.dest && x.dest.diversionStatus === "Diversion");

  const openFallback = s.hospitals.find(
    (h) => h.diversionStatus !== "Diversion" && (!divertedAlert || h.id !== divertedAlert.dest.id)
  );

  const openCount = s.hospitals.filter((h) => h.diversionStatus !== "Diversion").length;
  const totalIcuFree = s.hospitals.reduce((sum, h) => sum + h.icuAvailable, 0);

  // SVG Map layers
  const plannedLineSvg =
    selectedCandidate && (ui.routingMode === "field" || transferPatient)
      ? (() => {
          const midX = (origin.x + selectedCandidate.hospital.x) / 2;
          const midY = (origin.y + selectedCandidate.hospital.y) / 2;
          return `
            <g opacity="0.88">
              <line x1="${origin.x}" y1="${origin.y}" x2="${selectedCandidate.hospital.x}" y2="${selectedCandidate.hospital.y}"
                stroke="#1B6B52" stroke-width="0.95" stroke-dasharray="2.2 1.4" marker-end="url(#planned-arrow)" />
              <rect x="${midX - 11.5}" y="${midY - 2.1}" width="23" height="3.9" rx="0.8" fill="#1B6B52" fill-opacity="0.94" />
              <text x="${midX}" y="${midY + 0.55}" text-anchor="middle" font-size="1.95" fill="#fff" font-family="JetBrains Mono, monospace" font-weight="600">
                Plan: ${selectedCandidate.etaMinutes}m · ${selectedCandidate.distanceKm}km
              </text>
            </g>`;
        })()
      : "";

  const liveAmbulancesSvg = enRoute
    .map((d) => {
      const target = hospitalById[d.targetHospitalId];
      if (!target) return "";
      const pos = ambulanceMapPos(d, target);
      const isDiv = target.diversionStatus === "Diversion";
      const color = isDiv ? "#C83228" : "#D97706";
      const isFocused = ui.inspectedTarget.type === "dispatch" && ui.inspectedTarget.id === d.id;
      return `
        <g data-inspect-dispatch="${esc(d.id)}" style="cursor:pointer">
          <line x1="${d.originX}" y1="${d.originY}" x2="${pos.x}" y2="${pos.y}" stroke="${color}" stroke-width="0.7" stroke-opacity="0.32" />
          <line x1="${pos.x}" y1="${pos.y}" x2="${target.x}" y2="${target.y}" stroke="${color}" stroke-width="${isFocused ? 1.45 : 1.15}"
            stroke-dasharray="2.8 1.5" class="ems-route-flow" marker-end="${isDiv ? "url(#diverted-ems-arrow)" : "url(#live-ems-arrow)"}" />
          ${isFocused ? `<circle cx="${pos.x}" cy="${pos.y}" r="4.2" fill="none" stroke="${color}" stroke-width="0.65" />` : ""}
          <circle cx="${pos.x}" cy="${pos.y}" r="2.4" fill="${color}" stroke="#ffffff" stroke-width="0.65" />
          <path d="M ${pos.x - 1.05} ${pos.y} H ${pos.x + 1.05} M ${pos.x} ${pos.y - 1.05} V ${pos.y + 1.05}" stroke="#ffffff" stroke-width="0.65" stroke-linecap="round" />
          <rect x="${pos.x - 10.2}" y="${pos.y - 6.6}" width="20.4" height="3.5" rx="0.7" fill="${isDiv ? "#C83228" : "#141413"}" fill-opacity="0.94" />
          <text x="${pos.x}" y="${pos.y - 4.25}" text-anchor="middle" font-size="1.95" fill="#ffffff" font-family="JetBrains Mono, monospace" font-weight="600">
            ${esc(d.unitCode)} · ${d.etaMinutes}m →
          </text>
        </g>`;
    })
    .join("");

  const hospitalNodesSvg = s.hospitals
    .map((h) => {
      const incoming = inboundByHosp[h.id] || [];
      const hasInbound = incoming.length > 0;
      const isFocused = ui.inspectedTarget.type === "hospital" && ui.inspectedTarget.id === h.id;
      const fill =
        h.diversionStatus === "Diversion"
          ? "#C83228"
          : h.diversionStatus === "Caution"
            ? "#B4690E"
            : "#1B6B52";
      return `
        <g data-inspect-hospital="${esc(h.id)}" style="cursor:pointer">
          ${
            isFocused || hasInbound
              ? `<circle cx="${h.x}" cy="${h.y}" r="${isFocused ? 5.4 : 4.7}" fill="none" stroke="${hasInbound && h.diversionStatus === "Diversion" ? "#C83228" : hasInbound ? "#D97706" : "#1B6B52"}" stroke-width="${isFocused ? 0.85 : 0.6}" />`
              : ""
          }
          <rect x="${h.x - 2.8}" y="${h.y - 2.8}" width="5.6" height="5.6" rx="1.0" fill="${fill}" stroke="#ffffff" stroke-width="0.7" />
          <text x="${h.x}" y="${h.y + 0.95}" text-anchor="middle" font-size="2.75" fill="#ffffff" font-family="JetBrains Mono, monospace" font-weight="600">H</text>
          <rect x="${h.x - 11.4}" y="${h.y - 7.6}" width="22.8" height="3.8" rx="0.7" fill="#141413" fill-opacity="0.92" />
          <text x="${h.x}" y="${h.y - 5.05}" text-anchor="middle" font-size="2.0" fill="#F5F4F0" font-family="JetBrains Mono, monospace" font-weight="600">
            ${esc(h.shortCode)} · ${h.icuAvailable} ICU
          </text>
          ${
            hasInbound
              ? `<rect x="${h.x - 12.2}" y="${h.y + 3.6}" width="24.4" height="3.6" rx="0.7" fill="${h.diversionStatus === "Diversion" ? "#C83228" : "#B4690E"}" fill-opacity="0.96" />
                 <text x="${h.x}" y="${h.y + 6.05}" text-anchor="middle" font-size="1.9" fill="#ffffff" font-family="JetBrains Mono, monospace" font-weight="600">
                   ${incoming.length} inbound · ${incoming[0].etaMinutes}m
                 </text>`
              : ""
          }
        </g>`;
    })
    .join("");

  // Quick Inspector below map
  let inspectorHtml = "";
  const inspectedDispatch =
    ui.inspectedTarget.type === "dispatch"
      ? enRoute.find((d) => d.id === ui.inspectedTarget.id)
      : null;

  if (inspectedDispatch) {
    const altHosp = s.hospitals.find(
      (h) => h.id !== inspectedDispatch.targetHospitalId && h.diversionStatus !== "Diversion"
    );
    inspectorHtml = `
      <div class="divider-top row-between">
        <div>
          <strong class="mono text-amber">${esc(inspectedDispatch.unitCode)}</strong> · <strong>${esc(inspectedDispatch.patientLabel)}</strong>
          <div class="text-xs muted">Heading to <strong>${esc(inspectedDispatch.targetHospitalName)}</strong> · ETA ${inspectedDispatch.etaMinutes} min</div>
        </div>
        <div class="row-actions">
          ${
            altHosp
              ? `<button type="button" class="btn-outline btn-sm" data-reroute="${esc(inspectedDispatch.id)}" data-target="${esc(altHosp.id)}" data-eta="8">Re-route to ${esc(altHosp.shortCode)}</button>`
              : ""
          }
          <button type="button" class="btn-primary btn-sm" data-arrive="${esc(inspectedDispatch.id)}">Mark Arrived</button>
        </div>
      </div>`;
  } else {
    const h = hospitalById[ui.inspectedTarget.id] || s.hospitals[0];
    const incoming = inboundByHosp[h.id] || [];
    inspectorHtml = `
      <div class="divider-top row-between">
        <div>
          <strong>${esc(h.name)}</strong> <span class="text-xs ${h.diversionStatus === "Diversion" ? "text-crimson" : h.diversionStatus === "Caution" ? "text-amber" : "text-emerald"}">· ${esc(hospitalStatusLabel(h.diversionStatus))}</span>
          <div class="text-xs mono muted">ICU ${h.icuAvailable}/${h.icuTotal} · ER ${h.erAvailable}/${h.erTotal} · Vents ${h.ventilatorsAvailable} · ${esc(h.transferContact)}</div>
          <div class="text-xs ${incoming.length ? "text-amber" : "muted"}" style="margin-top:3px">
            ${
              incoming.length
                ? `${incoming.length} ambulance(s) heading here: ${incoming.map((u) => `${esc(u.unitCode)} (${u.etaMinutes}m)`).join(", ")}`
                : "No ambulances currently heading to this hospital"
            }
          </div>
        </div>
        <div class="row-actions">
          <button type="button" class="btn-outline btn-sm" data-icu-hosp="${esc(h.id)}" data-delta="-1" ${h.icuAvailable <= 0 ? "disabled" : ""}>- ICU</button>
          <button type="button" class="btn-outline btn-sm" data-icu-hosp="${esc(h.id)}" data-delta="1" ${h.icuAvailable >= h.icuTotal ? "disabled" : ""}>+ ICU</button>
          <button type="button" class="btn-outline btn-sm" data-divert-hosp="${esc(h.id)}">
            ${h.diversionStatus === "Diversion" ? "Reopen Hospital" : "Set Diversion"}
          </button>
        </div>
      </div>`;
  }

  const filteredInbound =
    ui.hospitalFilterId === "all"
      ? enRoute
      : enRoute.filter((d) => d.targetHospitalId === ui.hospitalFilterId);

  const boardHtml =
    ui.routingBoardTab === "inbound"
      ? filteredInbound.length
        ? `<div class="table-wrap"><table>
            <thead><tr><th>Unit &amp; Case</th><th>Route Heading To</th><th>Arrival Progress</th><th class="text-right">Action</th></tr></thead>
            <tbody>${filteredInbound
              .map((d) => {
                const dest = hospitalById[d.targetHospitalId];
                const isDiv = dest && dest.diversionStatus === "Diversion";
                const pos = ambulanceMapPos(d, dest);
                const pct = Math.round(pos.progress * 100);
                const alt = s.hospitals.find(
                  (h) => h.id !== d.targetHospitalId && h.diversionStatus !== "Diversion"
                );
                return `
                  <tr data-inspect-dispatch="${esc(d.id)}" style="cursor:pointer">
                    <td>
                      <strong class="mono">${esc(d.unitCode)}</strong> · ${esc(d.patientLabel)}
                      <div class="text-xs ${d.esi === 1 ? "text-crimson" : "muted"}">${esc(urgencyLabel(d.esi))} · ${esc(d.mode)}</div>
                    </td>
                    <td>
                      <span class="muted">${esc(d.originLabel)}</span> → <strong>${esc(d.targetHospitalName)}</strong>
                      ${isDiv ? `<div class="text-xs text-crimson">Destination on Diversion</div>` : ""}
                    </td>
                    <td style="min-width:170px">
                      <div class="mono text-xs tabular">ETA ${d.etaMinutes} min</div>
                      <div class="progress-track" style="margin-top:4px">
                        <div class="progress-fill ${isDiv ? "crimson" : "amber"}" style="width:${pct}%"></div>
                      </div>
                    </td>
                    <td class="text-right">
                      <div class="row-actions" style="justify-content:flex-end">
                        ${
                          alt
                            ? `<button type="button" class="${isDiv ? "btn-danger" : "btn-outline"} btn-sm" data-reroute="${esc(d.id)}" data-target="${esc(alt.id)}" data-eta="8">Re-route ${esc(alt.shortCode)}</button>`
                            : ""
                        }
                        <button type="button" class="btn-primary btn-sm" data-arrive="${esc(d.id)}">Mark Arrived</button>
                      </div>
                    </td>
                  </tr>`;
              })
              .join("")}</tbody></table></div>`
        : `<div class="panel-body muted text-xs">No ambulances currently heading to the selected hospital.</div>`
      : `<div class="table-wrap"><table>
          <thead><tr><th>Hospital &amp; Capabilities</th><th>Incoming Ambulances</th><th>Available Beds</th><th class="text-right">Est. Travel</th><th class="text-right">Actions</th></tr></thead>
          <tbody>${s.hospitals
            .map((h) => {
              const incoming = inboundByHosp[h.id] || [];
              const match = ui.scoredCandidates.find((c) => c.hospital.id === h.id);
              return `
                <tr>
                  <td>
                    <strong>${esc(h.name)}</strong>
                    <span class="${h.diversionStatus === "Diversion" ? "text-crimson" : h.diversionStatus === "Caution" ? "text-amber" : "text-emerald"}"> · ${esc(hospitalStatusLabel(h.diversionStatus))}</span>
                    <div class="muted text-xs">${esc(h.traumaLevel)}${h.hasCathLab ? " · Cath Lab" : ""}${h.hasStrokeCt ? " · Stroke CT" : ""} · ${esc(h.transferContact)}</div>
                  </td>
                  <td>
                    ${
                      incoming.length
                        ? `<strong class="${h.diversionStatus === "Diversion" ? "text-crimson" : "text-amber"}">${incoming.length} heading here</strong><div class="mono text-xs muted">${incoming.map((u) => `${esc(u.unitCode)} (${u.etaMinutes}m)`).join(", ")}</div>`
                        : `<span class="muted">None en route</span>`
                    }
                  </td>
                  <td class="mono tabular">ICU ${h.icuAvailable}/${h.icuTotal} · ER ${h.erAvailable}/${h.erTotal}<div class="muted text-xs">Vents ${h.ventilatorsAvailable} · Iso ${h.isolationBedsAvailable}</div></td>
                  <td class="text-right mono tabular">${match ? `<strong>${match.etaMinutes} min</strong><div class="muted text-xs">${match.distanceKm} km</div>` : `<span class="muted">Origin</span>`}</td>
                  <td class="text-right">
                    <div class="row-actions" style="justify-content:flex-end">
                      <button type="button" class="btn-outline btn-sm" data-divert-hosp="${esc(h.id)}">${h.diversionStatus === "Diversion" ? "Reopen" : "Divert"}</button>
                      ${
                        match
                          ? `<button type="button" class="btn-primary btn-sm" data-dispatch-hosp="${esc(h.id)}" data-dispatch-eta="${match.etaMinutes}" ${ui.routingMode === "transfer" && !transferPatient ? "disabled" : ""}>${ui.routingMode === "transfer" ? "Transfer" : "Send Here"}</button>`
                          : ""
                      }
                    </div>
                  </td>
                </tr>`;
            })
            .join("")}</tbody></table></div>`;

  return `
    ${
      divertedAlert && openFallback
        ? `<div class="alert-banner">
            <div><strong class="text-crimson">Diversion Alert:</strong> <span class="mono">${esc(divertedAlert.dispatch.unitCode)}</span> (${divertedAlert.dispatch.etaMinutes}m ETA) is heading to <strong>${esc(divertedAlert.dest.name)}</strong>, which is on diversion.</div>
            <button type="button" class="btn-danger btn-sm" data-reroute="${esc(divertedAlert.dispatch.id)}" data-target="${esc(openFallback.id)}" data-eta="8">
              Re-route to ${esc(openFallback.shortCode)}
            </button>
          </div>`
        : ""
    }

    <section class="panel kpi-grid">
      <div class="kpi-cell">
        <div class="text-xs muted">Ambulances Heading to Hospitals</div>
        <div class="kpi-value tabular text-amber">${enRoute.length}</div>
        <div class="kpi-sub">${enRoute[0] ? `Next arrival in ${enRoute[0].etaMinutes} min` : "None in transit"}</div>
      </div>
      <div class="kpi-cell">
        <div class="text-xs muted">Open Hospitals</div>
        <div class="kpi-value tabular">${openCount}/${s.hospitals.length}</div>
        <div class="kpi-sub">${s.hospitals.length - openCount} currently on diversion</div>
      </div>
      <div class="kpi-cell">
        <div class="text-xs muted">Available Critical Beds</div>
        <div class="kpi-value tabular text-emerald">${totalIcuFree}</div>
        <div class="kpi-sub">Free ICU beds across network</div>
      </div>
      <div class="kpi-cell">
        <div class="text-xs muted" style="margin-bottom:8px">Road Traffic Condition</div>
        <div class="tabs" style="width:100%">
          ${["Normal", "Peak Traffic", "Green Corridor"]
            .map(
              (t) =>
                `<button type="button" class="tab-btn ${ui.trafficCondition === t ? "active" : ""}" style="flex:1" data-traffic="${esc(t)}">${t === "Peak Traffic" ? "Heavy" : t}</button>`
            )
            .join("")}
        </div>
      </div>
    </section>

    <div class="split-grid-7-5">
      <section class="panel">
        <div class="panel-header">
          <div>
            <h3>Live Regional Map &amp; Incoming Ambulances</h3>
            <p class="muted text-xs" style="margin:2px 0 0">Click any hospital or moving ambulance to inspect · Click open map area to pin pickup</p>
          </div>
          <span class="mono text-xs text-amber">${enRoute.length} live moving</span>
        </div>
        <div class="panel-body stack-sm">
          <div class="map-frame">
            <svg viewBox="0 0 100 100" class="map-svg" id="regional-map-svg">
              <defs>
                <marker id="planned-arrow" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="4.2" markerHeight="4.2" orient="auto-start-reverse"><path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#1B6B52" /></marker>
                <marker id="live-ems-arrow" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="4.2" markerHeight="4.2" orient="auto-start-reverse"><path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#D97706" /></marker>
                <marker id="diverted-ems-arrow" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="4.2" markerHeight="4.2" orient="auto-start-reverse"><path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#C83228" /></marker>
              </defs>
              ${plannedLineSvg}
              ${liveAmbulancesSvg}
              ${
                ui.routingMode === "field"
                  ? `<g><circle cx="${origin.x}" cy="${origin.y}" r="2.8" fill="#1B6B52" fill-opacity="0.2" /><circle cx="${origin.x}" cy="${origin.y}" r="1.4" fill="#1B6B52" stroke="#ffffff" stroke-width="0.5" /></g>`
                  : ""
              }
              ${hospitalNodesSvg}
            </svg>
          </div>
          <div class="row-between text-xs muted">
            <span><strong class="text-emerald">Green:</strong> Open · <strong class="text-amber">Amber:</strong> Busy / Ambulance En Route · <strong class="text-crimson">Red:</strong> Diversion</span>
            <span>Pickup: ${esc(origin.name)}</span>
          </div>
          ${inspectorHtml}
        </div>
      </section>

      <section class="panel">
        <div class="panel-header">
          <div>
            <h3>Send Ambulance or Transfer Patient</h3>
            <p class="muted text-xs" style="margin:2px 0 0">3 simple steps: case details, hospital pick, dispatch</p>
          </div>
          <div class="tabs" style="width:100%">
            <button type="button" class="tab-btn ${ui.routingMode === "field" ? "active" : ""}" style="flex:1" data-rmode="field">Dispatch Ambulance</button>
            <button type="button" class="tab-btn ${ui.routingMode === "transfer" ? "active" : ""}" style="flex:1" data-rmode="transfer">Transfer ER Patient (${waiting.length})</button>
          </div>
        </div>
        <div class="panel-body stack-sm">
          <strong class="text-xs">1. Emergency Details</strong>
          ${
            ui.routingMode === "transfer"
              ? waiting.length
                ? `<label class="field"><span>Select Waiting Patient</span>
                    <select id="rt-transfer-patient">
                      ${waiting.map((p) => `<option value="${esc(p.id)}" ${transferPatient && transferPatient.id === p.id ? "selected" : ""}>${esc(p.name)} — ${esc(urgencyLabel(p.esi))} · ${esc(p.specialty)}</option>`).join("")}
                    </select></label>`
                : `<p class="muted text-xs">No waiting patients available to transfer.</p>`
              : `<label class="field"><span>Pickup Area</span>
                  <select id="rt-zone">
                    ${PICKUP_ZONES.map((z) => `<option value="${esc(z.id)}" ${z.id === ui.selectedZoneId ? "selected" : ""}>${esc(z.name)}</option>`).join("")}
                  </select></label>
                 <div class="form-grid-2">
                   <label class="field"><span>Urgency Level</span>
                     <select id="rt-esi">
                       <option value="1" ${ui.esi === 1 ? "selected" : ""}>Critical (ESI-1)</option>
                       <option value="2" ${ui.esi === 2 ? "selected" : ""}>Emergent (ESI-2)</option>
                       <option value="3" ${ui.esi === 3 ? "selected" : ""}>Urgent (ESI-3)</option>
                       <option value="4" ${ui.esi === 4 ? "selected" : ""}>Standard (ESI-4)</option>
                     </select></label>
                   <label class="field"><span>Care Needed</span>
                     <select id="rt-specialty">
                       ${["Cardiology", "Trauma", "Neurology", "Respiratory", "General Emergency"]
                         .map((sp) => `<option value="${esc(sp)}" ${ui.specialty === sp ? "selected" : ""}>${esc(sp)}</option>`)
                         .join("")}
                     </select></label>
                 </div>
                 <div class="row-actions">
                   <label class="checkbox-row"><input type="checkbox" id="rt-vent" ${ui.requiresVentilator ? "checked" : ""} /> Needs Ventilator</label>
                   <label class="checkbox-row"><input type="checkbox" id="rt-iso" ${ui.requiresIsolation ? "checked" : ""} /> Needs Isolation Room</label>
                 </div>`
          }

          ${
            selectedCandidate && (ui.routingMode === "field" || transferPatient)
              ? `<div class="divider-top stack-sm">
                  <strong class="text-xs">2. Choose Receiving Hospital</strong>
                  ${ui.scoredCandidates
                    .slice(0, 3)
                    .map((c, idx) => {
                      const sel = selectedCandidate.hospital.id === c.hospital.id;
                      const cnt = (inboundByHosp[c.hospital.id] || []).length;
                      return `
                        <button type="button" class="option-card ${sel ? "selected" : ""}" data-choose-hosp="${esc(c.hospital.id)}">
                          <div class="row-between text-xs">
                            <span><strong>${esc(c.hospital.name)}</strong>${idx === 0 ? ` <span class="text-emerald">· Best Match</span>` : ""}</span>
                            <span class="mono tabular"><strong>${c.etaMinutes} min</strong> · ${c.distanceKm} km</span>
                          </div>
                          <div class="muted text-xs" style="margin-top:4px">${esc(c.rationale)}${cnt ? ` · <span class="text-amber">${cnt} en route</span>` : ""}</div>
                        </button>`;
                    })
                    .join("")}
                  <button type="button" class="btn-primary" data-dispatch-hosp="${esc(selectedCandidate.hospital.id)}" data-dispatch-eta="${selectedCandidate.etaMinutes}">
                    ${
                      ui.routingMode === "transfer" && transferPatient
                        ? `Transfer ${esc(transferPatient.name)} to ${esc(selectedCandidate.hospital.shortCode)} (${selectedCandidate.etaMinutes} min)`
                        : `Send Ambulance to ${esc(selectedCandidate.hospital.shortCode)} (${selectedCandidate.etaMinutes} min)`
                    }
                  </button>
                </div>`
              : ""
          }
        </div>
      </section>
    </div>

    <section class="panel">
      <div class="panel-header">
        <div class="tabs">
          <button type="button" class="tab-btn ${ui.routingBoardTab === "inbound" ? "active" : ""}" data-btab="inbound">Ambulances Heading to Hospitals (${enRoute.length})</button>
          <button type="button" class="tab-btn ${ui.routingBoardTab === "hospitals" ? "active" : ""}" data-btab="hospitals">All Hospitals &amp; Beds (${s.hospitals.length})</button>
        </div>
        ${
          ui.routingBoardTab === "inbound"
            ? `<select id="rt-hosp-filter" style="padding:6px 10px;border-radius:6px;border:1px solid var(--border-strong);background:var(--surface);color:var(--text);font-size:12px">
                <option value="all" ${ui.hospitalFilterId === "all" ? "selected" : ""}>All Hospitals (${enRoute.length} en route)</option>
                ${s.hospitals.map((h) => `<option value="${esc(h.id)}" ${ui.hospitalFilterId === h.id ? "selected" : ""}>${esc(h.name)} (${(inboundByHosp[h.id] || []).length} incoming)</option>`).join("")}
              </select>`
            : ""
        }
      </div>
      ${boardHtml}
    </section>
  `;
}

/* ==================== VIEW 3: ER ANALYTICS (SYNCED TO 47 ARRIVALS) ==================== */
function renderAnalytics() {
  const a = ui.state.analytics;
  const maxArrivals = Math.max(...a.hourly.map((d) => d.arrivals), 8);
  const maxWait = Math.max(...a.hourly.map((d) => d.meanWait), 30);
  const maxDept = Math.max(...a.departmentReferrals.map((d) => d.volume), 15);

  const barsSvg = a.hourly
    .map((d, i) => {
      const x = 36 + i * 52;
      const barH = Math.round((d.arrivals / maxArrivals) * 125);
      const y = 155 - barH;
      return `
        <rect x="${x}" y="${y}" width="24" height="${barH}" rx="3" fill="#1B6B52" fill-opacity="0.88" />
        <text x="${x + 12}" y="${y - 5}" text-anchor="middle" font-size="10" fill="currentColor" font-family="JetBrains Mono, monospace">${d.arrivals}</text>
        <text x="${x + 12}" y="172" text-anchor="middle" font-size="10" fill="#78716C" font-family="JetBrains Mono, monospace">${esc(d.hour)}</text>
      `;
    })
    .join("");

  const waitPoints = a.hourly
    .map((d, i) => {
      const x = 48 + i * 52;
      const y = Math.round(155 - (d.meanWait / maxWait) * 120);
      return `${x},${y}`;
    })
    .join(" ");

  const deptHtml = a.departmentReferrals
    .map((d) => {
      const pct = Math.round((d.volume / maxDept) * 100);
      return `
        <div class="stack-sm" style="gap:4px">
          <div class="row-between text-xs">
            <strong>${esc(d.department)}</strong>
            <span class="mono tabular">${d.volume} cases · ${d.admitRate}% admit</span>
          </div>
          <div class="progress-track" style="height:8px">
            <div class="progress-fill" style="width:${pct}%"></div>
          </div>
        </div>`;
    })
    .join("");

  return `
    <div>
      <h2>Emergency Department Operational Analytics</h2>
      <p class="muted text-xs" style="margin:4px 0 0">Hourly arrival volume, inpatient admission mix, and Door-to-Provider SLA compliance</p>
    </div>

    <section class="panel kpi-grid">
      <div class="kpi-cell">
        <div class="text-xs muted">Daily Arrival Volume</div>
        <div class="kpi-value tabular">${a.totalArrivals}</div>
        <div class="kpi-sub">Peak congestion window: 15:00–20:00</div>
      </div>
      <div class="kpi-cell">
        <div class="text-xs muted">Mean Door-to-Bed Wait</div>
        <div class="kpi-value tabular">${a.avgWait} <span class="text-xs muted">min</span></div>
        <div class="kpi-sub text-emerald">Priority-ranked intake active</div>
      </div>
      <div class="kpi-cell">
        <div class="text-xs muted">Inpatient Admission Rate</div>
        <div class="kpi-value tabular">${a.admissionRate}%</div>
        <div class="kpi-sub tabular">${a.totalAdmissions} admitted · ${a.dischargedCount} discharged · ${a.liveWaiting} waiting</div>
      </div>
      <div class="kpi-cell">
        <div class="text-xs muted">Network Diversions</div>
        <div class="kpi-value tabular">${a.totalDiversions}</div>
        <div class="kpi-sub">Zero ESI-1 resuscitation rejections</div>
      </div>
    </section>

    <div class="split-grid-2">
      <section class="panel">
        <div class="panel-header">
          <div>
            <h3>Hourly Arrival Volume vs. Mean Wait Time</h3>
            <p class="muted text-xs" style="margin:2px 0 0">Green bars = arrivals per block · Red line = wait time (min)</p>
          </div>
        </div>
        <div class="panel-body">
          <svg viewBox="0 0 460 185" style="width:100%;height:auto">
            <line x1="24" y1="155" x2="446" y2="155" stroke="#A8A29E" stroke-opacity="0.35" />
            ${barsSvg}
            <polyline fill="none" stroke="#C83228" stroke-width="2.2" points="${waitPoints}" />
          </svg>
        </div>
      </section>

      <section class="panel">
        <div class="panel-header">
          <div>
            <h3>Department Referral Volume (${a.totalArrivals} Daily Cases)</h3>
            <p class="muted text-xs" style="margin:2px 0 0">Specialty referral mix synced to daily ER arrivals</p>
          </div>
        </div>
        <div class="panel-body stack-sm">${deptHtml}</div>
      </section>
    </div>

    <section class="panel">
      <div class="panel-header">
        <div>
          <h3>Door-to-Provider SLA Compliance by ESI Level</h3>
          <p class="muted text-xs" style="margin:2px 0 0">Observed time-to-bed against Emergency Severity Index clinical targets</p>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>ESI Classification</th>
              <th class="text-right">Cases</th>
              <th class="text-right">Target SLA</th>
              <th class="text-right">Observed Mean</th>
              <th class="text-right">SLA Compliance</th>
              <th style="width:160px">Performance</th>
            </tr>
          </thead>
          <tbody>
            ${a.esiSla
              .map(
                (row) => `
              <tr>
                <td><strong>${esc(row.level)}</strong></td>
                <td class="text-right mono tabular">${row.volume}</td>
                <td class="text-right mono tabular muted">${row.targetMin === 0 ? "Immediate" : `≤ ${row.targetMin} min`}</td>
                <td class="text-right mono tabular">${row.actualMin} min</td>
                <td class="text-right mono tabular ${row.compliance >= 90 ? "text-emerald" : "text-amber"}"><strong>${row.compliance}%</strong></td>
                <td><div class="progress-track"><div class="progress-fill ${row.compliance >= 90 ? "" : "amber"}" style="width:${row.compliance}%"></div></div></td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

/* ==================== PATIENT CHART DRAWER ==================== */
function renderDrawer() {
  const backdrop = document.getElementById("patient-drawer");
  if (!ui.drawerPatientId || !ui.state) {
    backdrop.classList.add("hidden");
    return;
  }
  const p = ui.state.patients.find((x) => x.id === ui.drawerPatientId);
  if (!p) {
    backdrop.classList.add("hidden");
    return;
  }

  document.getElementById("drawer-patient-name").textContent = `${p.name} (${p.id})`;
  document.getElementById("drawer-patient-meta").textContent =
    `${p.age}${p.sex} · ${urgencyLabel(p.esi)} · ${p.specialty} · Blood ${p.bloodType}`;

  const prog = p.pathwayProgress || { completedCount: 0, totalCount: 4, isReadyForDisposition: false };
  const stagesHtml = (p.carePathway || [])
    .map(
      (stg, idx) => `
      <div class="row-between" style="padding:8px 10px;border:1px solid var(--border);border-radius:6px">
        <div>
          <strong class="text-xs">${idx + 1}. ${esc(stg.title)}</strong>
          <div class="muted text-xs">${esc(stg.detail)}</div>
        </div>
        <span class="mono text-xs ${stg.completedAt ? "text-emerald" : "muted"}">
          ${stg.completedAt ? `Done ${esc(stg.completedAt)}` : "Pending"}
        </span>
      </div>`
    )
    .join("");

  const notesHtml = (p.clinicalNotes || []).length
    ? p.clinicalNotes
        .map(
          (n) =>
            `<div style="padding:8px 10px;border:1px solid var(--border);border-radius:6px">
              <div class="text-xs muted mono">${esc(n.timestamp)} · ${esc(n.author)}</div>
              <div class="text-xs" style="margin-top:2px">${esc(n.text)}</div>
            </div>`
        )
        .join("")
    : `<div class="muted text-xs">No bedside notes logged yet.</div>`;

  document.getElementById("drawer-content").innerHTML = `
    <div class="stack-sm">
      <div class="text-xs"><strong>Chief Complaint:</strong> ${esc(p.chiefComplaint)}</div>
      <div class="mono text-xs muted">SpO₂ ${p.vitals.spo2}% · HR ${p.vitals.heartRate} bpm · BP ${p.vitals.systolicBp} · RR ${p.vitals.respRate}</div>
      ${p.allergies.length ? `<div class="text-xs text-crimson"><strong>Allergies:</strong> ${esc(p.allergies.join(", "))}</div>` : ""}
    </div>

    <div class="divider-top stack-sm">
      <div class="row-between">
        <strong class="text-xs">Clinical Care Pathway (${prog.completedCount}/${prog.totalCount})</strong>
        ${
          p.status === "Allocated" && !prog.isReadyForDisposition && prog.nextStage
            ? `<button type="button" class="btn-primary btn-sm" data-advance-step="${esc(p.id)}">Complete: ${esc(prog.nextStage.shortAction)} →</button>`
            : ""
        }
      </div>
      ${stagesHtml}
      ${
        p.status === "Allocated" && prog.isReadyForDisposition
          ? `<div class="row-actions" style="padding-top:4px">
              <button type="button" class="btn-primary btn-sm" data-disposition="${esc(p.id)}" data-outcome="Admitted to Inpatient Ward">Admit to Ward</button>
              <button type="button" class="btn-outline btn-sm" data-disposition="${esc(p.id)}" data-outcome="Transferred to OR / Cath Lab">Transfer to OR / Cath</button>
              <button type="button" class="btn-outline btn-sm" data-disposition="${esc(p.id)}" data-outcome="Discharged Home">Discharge Home</button>
            </div>`
          : ""
      }
    </div>

    <div class="divider-top stack-sm">
      <strong class="text-xs">Bedside Clinical Notes</strong>
      <form id="drawer-note-form" class="row-actions">
        <input type="text" name="note" placeholder="Add bedside update..." style="flex:1;padding:7px 10px;border:1px solid var(--border-strong);border-radius:6px;background:var(--surface);color:var(--text);font-size:12px" />
        <button type="submit" class="btn-outline btn-sm">Add Note</button>
      </form>
      ${notesHtml}
    </div>
  `;

  backdrop.classList.remove("hidden");

  const noteForm = document.getElementById("drawer-note-form");
  if (noteForm) {
    noteForm.onsubmit = async (ev) => {
      ev.preventDefault();
      const input = noteForm.querySelector("input[name='note']");
      const text = input.value.trim();
      if (!text) return;
      await apiPost(`/api/patients/${encodeURIComponent(p.id)}/notes`, { text });
      renderAll();
    };
  }
}

/* ==================== RENDER & EVENT BINDING ==================== */
function renderAll() {
  if (!ui.state) return;
  updateChrome();
  const root = document.getElementById("view-root");
  if (ui.activeNav === "command") {
    root.innerHTML = renderOverview();
  } else if (ui.activeNav === "routing") {
    root.innerHTML = renderRouting();
  } else {
    root.innerHTML = renderAnalytics();
  }
  renderDrawer();
}

document.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-nav], [data-shift], [data-qtab], [data-rtab], [data-allocate], [data-advance-step], [data-disposition], [data-sanitize], [data-open-drawer], [data-checkin-amb], [data-toggle-surgery], [data-eq], [data-traffic], [data-rmode], [data-choose-hosp], [data-dispatch-hosp], [data-btab], [data-arrive], [data-reroute], [data-divert-hosp], [data-icu-hosp], [data-inspect-hospital], [data-inspect-dispatch], #auto-allocate-btn");
  if (!btn) return;

  if (btn.dataset.nav) {
    ui.activeNav = btn.dataset.nav;
    document.getElementById("sidebar").classList.remove("open");
    if (ui.activeNav === "routing") await refreshRoutingCandidates();
    renderAll();
    return;
  }

  if (btn.dataset.shift) {
    ui.selectedShiftId = btn.dataset.shift;
    renderAll();
    return;
  }

  if (btn.dataset.qtab) {
    ui.queueTab = btn.dataset.qtab;
    renderAll();
    return;
  }

  if (btn.dataset.rtab) {
    ui.resourceTab = btn.dataset.rtab;
    renderAll();
    return;
  }

  if (btn.id === "auto-allocate-btn") {
    await apiPost("/api/patients/auto-allocate");
    renderAll();
    return;
  }

  if (btn.dataset.allocate) {
    await apiPost(`/api/patients/${encodeURIComponent(btn.dataset.allocate)}/allocate`);
    renderAll();
    return;
  }

  if (btn.dataset.advanceStep) {
    await apiPost(`/api/patients/${encodeURIComponent(btn.dataset.advanceStep)}/advance-step`);
    renderAll();
    return;
  }

  if (btn.dataset.disposition) {
    await apiPost(`/api/patients/${encodeURIComponent(btn.dataset.disposition)}/disposition`, {
      disposition: btn.dataset.outcome,
    });
    renderAll();
    return;
  }

  if (btn.dataset.sanitize) {
    await apiPost(`/api/beds/${encodeURIComponent(btn.dataset.sanitize)}/sanitize-complete`);
    renderAll();
    return;
  }

  if (btn.dataset.openDrawer) {
    ui.drawerPatientId = btn.dataset.openDrawer;
    renderDrawer();
    return;
  }

  if (btn.dataset.checkinAmb) {
    await apiPost(`/api/ambulances/${encodeURIComponent(btn.dataset.checkinAmb)}/checkin`);
    renderAll();
    return;
  }

  if (btn.dataset.toggleSurgery) {
    await apiPost(`/api/staff/${encodeURIComponent(btn.dataset.toggleSurgery)}/toggle-surgery`);
    renderAll();
    return;
  }

  if (btn.dataset.eq) {
    await apiPost(`/api/equipment/${encodeURIComponent(btn.dataset.eq)}/adjust`, {
      delta: Number(btn.dataset.delta),
    });
    renderAll();
    return;
  }

  if (btn.dataset.traffic) {
    ui.trafficCondition = btn.dataset.traffic;
    await refreshRoutingCandidates();
    renderAll();
    return;
  }

  if (btn.dataset.rmode) {
    ui.routingMode = btn.dataset.rmode;
    ui.chosenHospitalId = null;
    await refreshRoutingCandidates();
    renderAll();
    return;
  }

  if (btn.dataset.chooseHosp) {
    ui.chosenHospitalId = btn.dataset.chooseHosp;
    ui.inspectedTarget = { type: "hospital", id: btn.dataset.chooseHosp };
    renderAll();
    return;
  }

  if (btn.dataset.dispatchHosp) {
    const origin = getActiveOrigin();
    const transferPatient = getSelectedTransferPatient();
    await apiPost("/api/routing/dispatch", {
      targetHospitalId: btn.dataset.dispatchHosp,
      esi: transferPatient ? transferPatient.esi : ui.esi,
      specialty: transferPatient ? transferPatient.specialty : ui.specialty,
      sectorName: origin.name,
      originX: origin.x,
      originY: origin.y,
      etaMinutes: Number(btn.dataset.dispatchEta || 8),
      requiresVentilator: transferPatient ? transferPatient.requiresVentilator : ui.requiresVentilator,
      requiresIsolation: transferPatient ? transferPatient.isolation === "Airborne" : ui.requiresIsolation,
      trafficCondition: ui.trafficCondition,
      transferPatientId: transferPatient ? transferPatient.id : undefined,
    });
    ui.chosenHospitalId = null;
    ui.routingBoardTab = "inbound";
    await refreshRoutingCandidates();
    renderAll();
    return;
  }

  if (btn.dataset.btab) {
    ui.routingBoardTab = btn.dataset.btab;
    renderAll();
    return;
  }

  if (btn.dataset.arrive) {
    e.stopPropagation();
    await apiPost(`/api/dispatches/${encodeURIComponent(btn.dataset.arrive)}/arrive`);
    renderAll();
    return;
  }

  if (btn.dataset.reroute) {
    e.stopPropagation();
    await apiPost(`/api/dispatches/${encodeURIComponent(btn.dataset.reroute)}/reroute`, {
      newHospitalId: btn.dataset.target,
      newEta: Number(btn.dataset.eta || 8),
    });
    renderAll();
    return;
  }

  if (btn.dataset.divertHosp) {
    e.stopPropagation();
    await apiPost(`/api/hospitals/${encodeURIComponent(btn.dataset.divertHosp)}/diversion`);
    await refreshRoutingCandidates();
    renderAll();
    return;
  }

  if (btn.dataset.icuHosp) {
    e.stopPropagation();
    await apiPost(`/api/hospitals/${encodeURIComponent(btn.dataset.icuHosp)}/icu`, {
      delta: Number(btn.dataset.delta),
    });
    await refreshRoutingCandidates();
    renderAll();
    return;
  }

  if (btn.dataset.inspectHospital) {
    e.stopPropagation();
    ui.inspectedTarget = { type: "hospital", id: btn.dataset.inspectHospital };
    renderAll();
    return;
  }

  if (btn.dataset.inspectDispatch) {
    e.stopPropagation();
    ui.inspectedTarget = { type: "dispatch", id: btn.dataset.inspectDispatch };
    renderAll();
  }
});

// Map click to pin custom pickup location in Field Dispatch mode
document.addEventListener("click", async (e) => {
  const svg = e.target.closest("#regional-map-svg");
  if (!svg || ui.routingMode !== "field") return;
  if (e.target.closest("[data-inspect-hospital], [data-inspect-dispatch]")) return;
  const rect = svg.getBoundingClientRect();
  const x = Math.max(8, Math.min(92, Math.round(((e.clientX - rect.left) / rect.width) * 100)));
  const y = Math.max(10, Math.min(90, Math.round(((e.clientY - rect.top) / rect.height) * 100)));
  ui.customPin = { x, y };
  ui.chosenHospitalId = null;
  await refreshRoutingCandidates();
  renderAll();
});

// Routing form inputs
document.addEventListener("change", async (e) => {
  const el = e.target;
  if (el.id === "rt-zone") {
    ui.selectedZoneId = el.value;
    ui.customPin = null;
    ui.chosenHospitalId = null;
    await refreshRoutingCandidates();
    renderAll();
  } else if (el.id === "rt-esi") {
    ui.esi = Number(el.value);
    ui.chosenHospitalId = null;
    await refreshRoutingCandidates();
    renderAll();
  } else if (el.id === "rt-specialty") {
    ui.specialty = el.value;
    ui.chosenHospitalId = null;
    await refreshRoutingCandidates();
    renderAll();
  } else if (el.id === "rt-vent") {
    ui.requiresVentilator = el.checked;
    ui.chosenHospitalId = null;
    await refreshRoutingCandidates();
    renderAll();
  } else if (el.id === "rt-iso") {
    ui.requiresIsolation = el.checked;
    ui.chosenHospitalId = null;
    await refreshRoutingCandidates();
    renderAll();
  } else if (el.id === "rt-transfer-patient") {
    ui.selectedTransferPatientId = el.value;
    ui.chosenHospitalId = null;
    await refreshRoutingCandidates();
    renderAll();
  } else if (el.id === "rt-hosp-filter") {
    ui.hospitalFilterId = el.value;
    renderAll();
  }
});

// Modal, Drawer, Theme & Mobile Menu controls
document.getElementById("theme-toggle").addEventListener("click", () => {
  const root = document.documentElement;
  const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
  root.setAttribute("data-theme", next);
  document.getElementById("theme-label").textContent = next === "dark" ? "Dark" : "Light";
});

document.getElementById("mobile-menu-btn").addEventListener("click", () => {
  document.getElementById("sidebar").classList.toggle("open");
});

document.getElementById("dismiss-banner-btn").addEventListener("click", () => {
  document.getElementById("action-banner").classList.add("hidden");
});

const intakeModal = document.getElementById("intake-modal");
document.getElementById("open-intake-btn").addEventListener("click", () => {
  intakeModal.classList.remove("hidden");
});
document.getElementById("close-intake-btn").addEventListener("click", () => {
  intakeModal.classList.add("hidden");
});
document.getElementById("cancel-intake-btn").addEventListener("click", () => {
  intakeModal.classList.add("hidden");
});

document.getElementById("close-drawer-btn").addEventListener("click", () => {
  ui.drawerPatientId = null;
  renderDrawer();
});

document.getElementById("intake-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  await apiPost("/api/patients", {
    name: fd.get("name"),
    age: Number(fd.get("age")),
    sex: fd.get("sex"),
    chiefComplaint: fd.get("chiefComplaint"),
    esi: Number(fd.get("esi")),
    specialty: fd.get("specialty"),
    activeProtocol: fd.get("activeProtocol") || null,
    isolation: fd.get("isolation"),
    heartRate: Number(fd.get("heartRate")),
    spo2: Number(fd.get("spo2")),
    systolicBp: Number(fd.get("systolicBp")),
    respRate: Number(fd.get("respRate")),
    bloodType: fd.get("bloodType"),
    allergies: fd.get("allergies"),
    requiresVentilator: fd.get("requiresVentilator") === "on",
  });
  e.target.reset();
  intakeModal.classList.add("hidden");
  ui.activeNav = "command";
  ui.queueTab = "Waiting";
  renderAll();
});

async function init() {
  ui.state = await apiGet("/api/state");
  await refreshRoutingCandidates();
  renderAll();

  // Live IST clock refresh every second
  setInterval(async () => {
    try {
      const h = await apiGet("/api/health");
      document.getElementById("ist-clock").textContent = h.istClock;
    } catch {
      // ignore transient poll hiccup
    }
  }, 1000);
}

init();
