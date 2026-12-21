import {
  MIN_FLIGHTS_PER_DAY,
  MAINTENANCE_LIMITS,
  REASON_CATEGORIES,
  FUNGSI_LABELS,
  DJI_ERROR_CODES,
  classifyMissionCode,
  evaluateDailyCompliance,
  buildRuleBasedAnalysis,
  getHorizonDays,
} from "./rules/ikRules.js";
import {
  SAMPLE_DOCKS,
  SAMPLE_MISSIONS,
  SAMPLE_DETECTIONS,
  SAMPLE_INPUTS,
  SAMPLE_MAINTENANCE,
  SAMPLE_INCIDENTS,
} from "./data/sampleData.js";
import {
  isSupabaseReady,
  getSessionAndProfile,
  signInWithEmail,
  signOut,
  loadLiveDataset,
  upsertDailyInput,
  insertMission,
  insertMaintenanceLog,
  updateDockMetadata,
  triggerFh2Sync,
  generateAiAnalysis,
} from "./services/dataService.js";
import { aggregateWeeklyRows, buildWhatsAppLapsit, exportRowsToCsv } from "./services/reportEngine.js";
import { renderFlightsBarChart, renderTelemetrySvg } from "./components/charts.js";

const VIEW_META = {
  overview: { title: "Ringkasan & Evaluasi", sub: "Analisis operasional, kepatuhan min. 3 penerbangan/hari, dan status DJI Dock 3." },
  inputs: { title: "Input Harian Tim", sub: "Input FDR harian, Confirmed Cases, checklist, alasan kekurangan, remarks, dan log misi pelengkap." },
  compliance: { title: "Kepatuhan Unit DJI Dock 3", sub: "Evaluasi Harian, Mingguan, dan Bulanan: Status Baku IK Rev 03 dan Skor 0-100%." },
  maintenance: { title: "Maintenance, Status & HMS", sub: "Proyeksi baterai 400 cycle, Basic 500 jam, Advanced 1.000 siklus, telemetri, dan error code DJI." },
  reports: { title: "Report Studio", sub: "Paket Laporan Harian PDF (termasuk Peta 11 km & Detection ID), Laporan Mingguan/Bulanan, dan Lapsit WhatsApp." },
  admin: { title: "Master Dock, Sync & Audit", sub: "Sinkronisasi otomatis dari project FlightHub 2 Public Cloud dan tata kelola metadata unit." },
};

const state = {
  view: "overview",
  horizon: "daily",
  date: "2026-12-16",
  region: "ALL",
  dockId: "ALL",
  reportTab: "daily-pkg",
  liveMode: false,
  session: null,
  profile: null,
  docks: structuredClone(SAMPLE_DOCKS),
  missions: structuredClone(SAMPLE_MISSIONS),
  detections: structuredClone(SAMPLE_DETECTIONS),
  inputs: structuredClone(SAMPLE_INPUTS),
  maintenance: structuredClone(SAMPLE_MAINTENANCE),
  incidents: structuredClone(SAMPLE_INCIDENTS),
  auditLogs: [],
  syncRuns: [],
  cachedAnalysis: null,
  leafletMap: null,
};

function escapeHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showFeedback(id, msg, isError = false) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle("error", isError);
  el.classList.remove("hidden");
}

function getFilteredDocks() {
  return state.docks.filter((d) =>
    (state.region === "ALL" || d.region === state.region) &&
    (state.dockId === "ALL" || d.id === state.dockId),
  );
}

function getPeriodRange() {
  const days = getHorizonDays(state.horizon);
  const end = state.date;
  const dt = new Date(`${end}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() - (days - 1));
  const start = dt.toISOString().slice(0, 10);
  return { start, end, days };
}

function computeComplianceByDock(docks) {
  const map = new Map();
  for (const d of docks) {
    const inp = state.inputs.find((i) => i.dock_id === d.id && i.report_date === state.date) || {};
    const msns = state.missions.filter((m) => m.dock_id === d.id && m.mission_date === state.date);
    const evalRes = evaluateDailyCompliance({
      fdrLevel: inp.fdr_level || "NORMAL",
      missions: msns,
      reasonStatus: inp.reason_status || "NONE",
      checklistDailyDone: Boolean(inp.checklist_daily_done),
      checklistDailyLate: Boolean(inp.checklist_daily_late),
      checklistWeeklyDone: inp.checklist_weekly_done !== false,
      checklistWeeklyLate: Boolean(inp.checklist_weekly_late),
      dockStatus: inp.dock_status_override || d.operational_status,
    });
    map.set(d.id, evalRes);
  }
  return map;
}

function buildMetricsPayload(docks, complianceMap) {
  const { start, end, days } = getPeriodRange();
  const dockIds = new Set(docks.map((d) => d.id));
  const msns = state.missions.filter((m) => dockIds.has(m.dock_id) && m.status !== "Suspend");
  const dets = state.detections.filter((x) => dockIds.has(x.dock_id));
  const inps = state.inputs.filter((i) => dockIds.has(i.dock_id));

  const fpFlown = msns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "FIRE_PATROL").length;
  const scFlown = msns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "SECURITY_PATROL").length;
  const adhocFlown = msns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "AD_HOC").length;
  const doneCount = msns.filter((m) => m.status === "Selesai").length;
  const rthCount = msns.filter((m) => m.status === "RTH").length;
  const holdCount = msns.filter((m) => m.status === "Hold").length;
  const cancelCount = msns.filter((m) => m.status === "Cancel").length;
  const batteryViolations = msns.filter((m) => typeof m.takeoff_battery_pct === "number" && m.takeoff_battery_pct < 94).length;

  const targetMinFlights = Array.from(complianceMap.values()).reduce((s, c) => s + c.targetTotal * (days > 1 ? days : 1), 0);
  const effectiveFlown = Array.from(complianceMap.values()).reduce((s, c) => s + c.effectiveFlown, 0);
  const avgScorePct = docks.length
    ? Math.round((Array.from(complianceMap.values()).reduce((s, c) => s + c.scorePct, 0) / docks.length) * 10) / 10
    : 0;

  const aiHotspot = dets.filter((x) => x.object_type === "HOTSPOT").length;
  const aiSecurity = dets.filter((x) => x.object_type !== "HOTSPOT").length;
  const confirmedTotal = inps.reduce(
    (s, i) => s + (i.confirmed_fire_count || 0) + (i.confirmed_vehicle_count || 0) + (i.confirmed_boat_count || 0) + (i.confirmed_human_count || 0),
    0,
  );
  const maxWindMs = Math.max(0, ...msns.map((m) => m.max_wind_ms || 0), ...docks.map((d) => d.last_wind_ms || 0));
  const maxBatteryCycles = Math.max(0, ...docks.map((d) => d.current_battery_cycles || 0));
  const maxFlightHours = Math.max(0, ...docks.map((d) => d.total_flight_hours || 0));

  return {
    horizon: state.horizon,
    periodStart: start,
    periodEnd: end,
    dockId: state.dockId === "ALL" ? null : state.dockId,
    unitLabel: state.dockId === "ALL" ? `${docks.length} unit DJI Dock 3` : `Unit ${docks[0]?.site_code || docks[0]?.fh2_project_name}`,
    days,
    unitCount: docks.length,
    targetMinFlights,
    fpFlown,
    scFlown,
    adhocFlown,
    effectiveFlown,
    totalActive: msns.length,
    doneCount,
    rthCount,
    holdCount,
    cancelCount,
    batteryViolations,
    aiTotal: aiHotspot + aiSecurity,
    aiHotspot,
    aiSecurity,
    confirmedTotal,
    maxWindMs,
    maxBatteryCycles,
    maxFlightHours,
    avgScorePct,
  };
}

function renderAiBox(el, analysis) {
  if (!el || !analysis) return;
  const engineLabel =
    analysis.engine === "LLM_GEMINI" ? "Analisis AI (Gemini)" :
    analysis.engine === "LLM_OPENAI" ? "Analisis AI (OpenAI)" :
    "Analisis Otomatis (Rule-Based Fallback)";
  const findings = (analysis.key_findings_json || []).map((f) => `<li>${escapeHtml(f)}</li>`).join("");
  const actions = (analysis.action_items_json || []).map((a) => `<li>${escapeHtml(a)}</li>`).join("");
  el.innerHTML = `
    <div class="ai-box-meta">${engineLabel}</div>
    <h3>Apa yang Terjadi &amp; Apa yang Perlu Dilakukan</h3>
    <p>${escapeHtml(analysis.what_happened)}</p>
    <div class="ai-cols">
      <div>
        <h4>Temuan Utama</h4>
        <ul>${findings}</ul>
      </div>
      <div>
        <h4>Tindakan yang Perlu Dilakukan</h4>
        <ul>${actions}</ul>
      </div>
    </div>
    <p class="legend-note" style="margin:10px 0 0;"><strong>Catatan Kepatuhan:</strong> ${escapeHtml(analysis.compliance_note)}</p>
  `;
}

function populateSelects() {
  const regionAllowed = state.docks.filter((d) => state.region === "ALL" || d.region === state.region);
  if (state.dockId !== "ALL" && !regionAllowed.some((d) => d.id === state.dockId)) {
    state.dockId = "ALL";
  }

  const filterDock = document.getElementById("filter-dock");
  filterDock.innerHTML = `<option value="ALL">Semua Dock (${regionAllowed.length})</option>` +
    regionAllowed.map((d) => `<option value="${d.id}">${escapeHtml(d.site_code || d.fh2_project_name)} (${escapeHtml(d.pt_name || "-")})</option>`).join("");
  filterDock.value = state.dockId;

  const dockOptions = state.docks.map((d) => `<option value="${d.id}">${escapeHtml(d.site_code || d.fh2_project_name)} (${escapeHtml(d.pt_name || "-")})</option>`).join("");
  ["inp-dock", "msn-dock", "mnt-dock", "meta-dock-id"].forEach((id) => {
    const sel = document.getElementById(id);
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = dockOptions;
    if (prev && state.docks.some((d) => d.id === prev)) sel.value = prev;
  });

  const reasonSel = document.getElementById("inp-reason-cat");
  if (reasonSel && !reasonSel.options.length) {
    reasonSel.innerHTML = `<option value="">-- Tidak ada --</option>` +
      REASON_CATEGORIES.map((r) => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join("");
  }

  ["inp-date", "msn-date", "mnt-date"].forEach((id) => {
    const el = document.getElementById(id);
    if (el && !el.value) el.value = state.date;
  });
}

function renderOverview(docks, complianceMap, metrics, analysis) {
  const online = docks.filter((d) => d.operational_status === "ONLINE").length;
  const kpis = [
    { label: "Target Min. (3/hari)", value: metrics.targetMinFlights, sub: `Memenuhi: ${metrics.effectiveFlown}` },
    { label: "Skor Evaluasi", value: `${metrics.avgScorePct}%`, sub: `Rata-rata ${docks.length} unit` },
    { label: "FP / SC / Ad-Hoc", value: `${metrics.fpFlown} / ${metrics.scFlown} / ${metrics.adhocFlown}`, sub: `Selesai: ${metrics.doneCount}, RTH: ${metrics.rthCount}` },
    { label: "Baterai <94%", value: metrics.batteryViolations, sub: metrics.batteryViolations ? "Pelanggaran IK" : "Aman" },
    { label: "Deteksi AI", value: metrics.aiTotal, sub: `Api ${metrics.aiHotspot} | Keamanan ${metrics.aiSecurity}` },
    { label: "Unit Online", value: `${online}/${docks.length}`, sub: online === docks.length ? "Semua aktif" : "Ada offline/maint." },
  ];
  document.getElementById("kpi-strip").innerHTML = kpis.map((k) => `
    <div>
      <div class="kpi-label">${escapeHtml(k.label)}</div>
      <div class="kpi-value tabular-nums">${escapeHtml(k.value)}</div>
      <div class="kpi-sub">${escapeHtml(k.sub)}</div>
    </div>
  `).join("");

  renderAiBox(document.getElementById("overview-ai-box"), analysis);

  // Chart series per Dock (shows horizontal line at min 3 flights/day * days).
  const { days } = getPeriodRange();
  const minLine = MIN_FLIGHTS_PER_DAY * days;
  const series = docks.map((d) => {
    const msns = state.missions.filter((m) => m.dock_id === d.id && m.status !== "Suspend");
    return {
      label: d.site_code || d.fh2_project_name.slice(0, 6),
      sc: msns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "SECURITY_PATROL").length,
      fp: msns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "FIRE_PATROL").length,
      adhoc: msns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "AD_HOC").length,
      fail: msns.filter((m) => m.status === "Hold" || m.status === "Cancel").length,
    };
  });
  document.getElementById("chart-sub").textContent =
    `Garis merah putus-putus menunjukkan batas minimum ${MIN_FLIGHTS_PER_DAY} penerbangan/hari (${minLine} untuk ${days} hari per unit).`;
  renderFlightsBarChart(document.getElementById("overview-chart"), series, minLine, `Min. ${minLine} (${MIN_FLIGHTS_PER_DAY}/hari)`);

  // Radar tindak lanjut
  const alerts = [];
  for (const d of docks) {
    const c = complianceMap.get(d.id);
    if (d.operational_status !== "ONLINE") {
      alerts.push({ title: `${d.site_code}: ${d.operational_status}`, detail: "Perbarui log status & maintenance hingga unit kembali online." });
    }
    if (c && c.batteryViolations > 0) {
      alerts.push({ title: `${d.site_code}: Pelanggaran Baterai <94%`, detail: `${c.batteryViolations} penerbangan tercatat di bawah 94% pada ${state.date}.` });
    }
    if (c && c.deficitCount > 0) {
      alerts.push({ title: `${d.site_code}: Kurang ${c.deficitCount} penerbangan`, detail: `Realisasi ${c.effectiveFlown} dari target ${c.targetTotal} (${c.ikStatus}).` });
    }
    if (d.current_battery_cycles >= 340) {
      alerts.push({ title: `${d.site_code}: Baterai ${d.current_battery_cycles}/400 cycle`, detail: `${400 - d.current_battery_cycles} cycle tersisa menuju penggantian.` });
    }
    if (d.total_flight_hours >= 420) {
      alerts.push({ title: `${d.site_code}: Servis Basic ${d.total_flight_hours}/500 j`, detail: "Jadwalkan lockout dan inspeksi mekanik 6 bulan." });
    }
  }
  if (!alerts.length) {
    alerts.push({ title: "Operasional Normal", detail: "Tidak ada unit dengan peringatan kritis pada filter saat ini." });
  }
  document.getElementById("radar-list").innerHTML = alerts.slice(0, 7).map((a) => `
    <li>
      <div style="font-size:13px;font-weight:600;">${escapeHtml(a.title)}</div>
      <div class="text-muted" style="font-size:12px;">${escapeHtml(a.detail)}</div>
    </li>
  `).join("");
}

function renderCompliance(docks, complianceMap) {
  document.getElementById("compliance-title").textContent =
    `Evaluasi Kepatuhan (${state.horizon.toUpperCase()}) per Unit DJI Dock 3`;
  const tbody = document.getElementById("compliance-tbody");
  tbody.innerHTML = docks.map((d) => {
    const c = complianceMap.get(d.id);
    const statusCls = c.ikStatus === "Patuh" ? "text-ok" : c.ikStatus === "Pelanggaran" ? "text-err" : "text-warn";
    return `<tr>
      <td><strong>${escapeHtml(d.site_code || d.fh2_project_name)}</strong><div class="text-muted" style="font-size:12px;">${escapeHtml(d.pt_name || "-")} | ${escapeHtml(d.region || "-")}</div></td>
      <td>${escapeHtml(c.fdrLevel)}</td>
      <td class="num">${c.targetTotal}</td>
      <td class="num">${c.fpFlown}</td>
      <td class="num">${c.scFlown}</td>
      <td class="num">${c.adhocFlown}</td>
      <td class="num"><strong>${c.effectiveFlown}</strong></td>
      <td class="num ${c.batteryViolations > 0 ? "text-err" : ""}">${c.batteryViolations}</td>
      <td class="${statusCls}">${escapeHtml(c.ikStatus)}</td>
      <td class="num"><strong>${c.scorePct}%</strong></td>
      <td style="font-size:12px;" class="text-muted">FDR ${c.breakdown.fdr} | Sls ${c.breakdown.completion} | Bat ${c.breakdown.battery} | Ck ${c.breakdown.checklist}</td>
    </tr>`;
  }).join("");
}

function renderMaintenance(docks) {
  const fList = document.getElementById("maintenance-forecast-list");
  fList.innerHTML = docks.map((d) => {
    const bPct = Math.min(100, Math.round((d.current_battery_cycles / MAINTENANCE_LIMITS.batteryCycles) * 100));
    const hPct = Math.min(100, Math.round((d.total_flight_hours / MAINTENANCE_LIMITS.basicHours) * 100));
    const bCls = d.current_battery_cycles >= 380 ? "fill-err" : d.current_battery_cycles >= 340 ? "fill-warn" : "";
    const hCls = d.total_flight_hours >= 480 ? "fill-err" : d.total_flight_hours >= 420 ? "fill-warn" : "";
    return `<div class="progress-row">
      <div style="display:flex;justify-content:space-between;gap:8px;font-size:12px;">
        <span><strong>${escapeHtml(d.site_code || d.fh2_project_name)}</strong> (${escapeHtml(d.operational_status)})</span>
        <span class="tabular-nums text-muted">Baterai ${d.current_battery_cycles}/400 cycle | Basic ${d.total_flight_hours}/500 j</span>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
        <div class="progress-track" title="Siklus baterai ${bPct}%"><div class="progress-fill ${bCls}" style="width:${bPct}%"></div></div>
        <div class="progress-track" title="Jam terbang Basic ${hPct}%"><div class="progress-fill ${hCls}" style="width:${hPct}%"></div></div>
      </div>
    </div>`;
  }).join("");

  renderTelemetrySvg(document.getElementById("telemetry-chart"));

  const dockMap = new Map(state.docks.map((d) => [d.id, d]));
  document.getElementById("mnt-history-tbody").innerHTML = state.maintenance.map((m) => `
    <tr>
      <td class="tabular-nums">${escapeHtml(m.performed_at)}</td>
      <td>${escapeHtml(dockMap.get(m.dock_id)?.site_code || "-")}</td>
      <td>${escapeHtml(m.tier)}</td>
      <td>${escapeHtml(m.status)}</td>
      <td>${escapeHtml(m.summary)}</td>
    </tr>
  `).join("") || `<tr><td colspan="5" class="empty-state">Belum ada log maintenance.</td></tr>`;

  document.getElementById("incidents-tbody").innerHTML = state.incidents.map((inc) => {
    const dict = inc.dji_error_code ? DJI_ERROR_CODES[inc.dji_error_code] : null;
    const sevCls = inc.severity === "CRITICAL" ? "text-err" : inc.severity === "HIGH" || inc.severity === "MEDIUM" ? "text-warn" : "";
    return `<tr>
      <td class="tabular-nums" style="white-space:nowrap;">${escapeHtml((inc.occurred_at || "").slice(0, 16).replace("T", " "))}</td>
      <td><strong>${escapeHtml(dockMap.get(inc.dock_id)?.site_code || "-")}</strong></td>
      <td class="tabular-nums">${escapeHtml(inc.dji_error_code || "-")}</td>
      <td class="${sevCls}">${escapeHtml(inc.severity)}</td>
      <td>${escapeHtml(inc.summary)}${dict ? `<div class="text-muted" style="font-size:12px;">${escapeHtml(dict.meaning)}</div>` : ""}</td>
      <td>${escapeHtml(inc.corrective_action || "-")}</td>
      <td style="font-size:12px;">${escapeHtml(inc.owner_name || "-")}<div class="text-muted tabular-nums">${escapeHtml(inc.due_date || "-")}</div></td>
    </tr>`;
  }).join("") || `<tr><td colspan="7" class="empty-state">Belum ada insiden atau error code tercatat.</td></tr>`;
}

function renderReports(docks, complianceMap, metrics, analysis) {
  const { start, end } = getPeriodRange();
  const primaryDock = docks[0];
  const dailyMsns = state.missions.filter((m) =>
    docks.some((d) => d.id === m.dock_id) && m.mission_date === state.date,
  );
  const dailyDets = state.detections.filter((x) =>
    docks.some((d) => d.id === x.dock_id) && (x.detected_at || "").startsWith(state.date),
  );
  const dailyMnt = state.maintenance.filter((m) => docks.some((d) => d.id === m.dock_id));
  const lastDateDt = new Date(`${state.date}T00:00:00Z`);
  lastDateDt.setUTCDate(lastDateDt.getUTCDate() - 1);
  const lastReportDate = lastDateDt.toISOString().slice(0, 10);

  // Page 1: Daily Report Package (adopted from PDF + AI Analysis + Maintenance/Status + Compliance)
  const serial = `${primaryDock?.site_code || "FLEET"}_1/2026/${state.date.slice(8, 10)}`;
  const dailyHtml = `
    <div class="report-meta-bar">
      <div>
        <div class="text-muted">DJI Report | KPN Plantation, Plantation Technology Division</div>
        <div class="report-meta-title">Laporan Harian Patroli DJI Dock 3</div>
        <div>PT: <strong>${escapeHtml(docks.length === 1 ? primaryDock.pt_name || "-" : "Multi-PT")}</strong> &nbsp;|&nbsp; Station ID: <strong>${escapeHtml(docks.length === 1 ? primaryDock.station_id || primaryDock.site_code : `${docks.length} Unit Dock`)}</strong> &nbsp;|&nbsp; Tanggal: <strong>${escapeHtml(state.date)}</strong></div>
      </div>
      <div style="text-align:right;" class="tabular-nums">
        <div>Report Serial Number: <strong>${escapeHtml(serial)}</strong></div>
        <div>Last Report Date: <strong>${escapeHtml(lastReportDate)}</strong></div>
        <div>Jumlah Temuan: <strong>${dailyDets.length}</strong></div>
      </div>
    </div>

    <div class="ai-box" id="report-daily-ai"></div>

    <div class="table-wrap">
      <table class="kpn-table">
        <thead>
          <tr>
            <th rowspan="2">No</th>
            <th rowspan="2">Mission ID</th>
            <th rowspan="2">Waktu</th>
            <th rowspan="2">Fungsi</th>
            <th rowspan="2">Durasi (Min)</th>
            <th rowspan="2">Rute</th>
            <th rowspan="2">Jarak (km)</th>
            <th rowspan="2">Tinggi (m)</th>
            <th rowspan="2">Status</th>
            <th colspan="2">Baterai (%)</th>
            <th rowspan="2">Temuan</th>
            <th rowspan="2">Keterangan</th>
          </tr>
          <tr>
            <th>Take Off</th>
            <th>Landing</th>
          </tr>
        </thead>
        <tbody>
          ${dailyMsns.map((m, i) => {
            const detCount = dailyDets.filter((x) => x.mission_id === m.mission_id).length;
            const battErr = typeof m.takeoff_battery_pct === "number" && m.takeoff_battery_pct < 94;
            return `<tr>
              <td class="num">${i + 1}</td>
              <td class="tabular-nums">${escapeHtml(m.mission_id)}</td>
              <td class="tabular-nums">${escapeHtml(m.start_time || "-")} - ${escapeHtml(m.end_time || "-")}</td>
              <td>${escapeHtml(FUNGSI_LABELS[m.fungsi] || m.fungsi)}</td>
              <td class="num">${m.duration_min ?? "-"}</td>
              <td>${escapeHtml(m.route_code || "-")}</td>
              <td class="num">${m.distance_km ?? "-"}</td>
              <td class="num">${m.altitude_m ?? "-"}</td>
              <td>${escapeHtml(m.status)}</td>
              <td class="num ${battErr ? "text-err" : ""}">${m.takeoff_battery_pct ?? "-"}</td>
              <td class="num">${m.landing_battery_pct ?? "-"}</td>
              <td class="num">${detCount}</td>
              <td>${escapeHtml(m.remarks || "")}</td>
            </tr>`;
          }).join("") || `<tr><td colspan="13" class="empty-state">Tidak ada log misi pada tanggal ${escapeHtml(state.date)}.</td></tr>`}
        </tbody>
      </table>
    </div>

    <div>
      <h3 style="margin:6px 0 8px;font-size:14px;">Status, Maintenance &amp; Kepatuhan Unit (${escapeHtml(state.date)})</h3>
      <div class="table-wrap">
        <table class="kpn-table" style="min-width:640px;">
          <thead>
            <tr>
              <th>Unit</th>
              <th>Status Unit</th>
              <th>Target FDR</th>
              <th>Realisasi</th>
              <th>Status IK</th>
              <th>Skor</th>
              <th>Status Maintenance / Baterai</th>
            </tr>
          </thead>
          <tbody>
            ${docks.map((d) => {
              const c = complianceMap.get(d.id);
              const mLatest = dailyMnt.find((x) => x.dock_id === d.id);
              return `<tr>
                <td><strong>${escapeHtml(d.site_code || d.fh2_project_name)}</strong></td>
                <td>${escapeHtml(d.operational_status)}</td>
                <td>${escapeHtml(c.fdrLevel)} (min. ${c.targetTotal})</td>
                <td class="num">${c.effectiveFlown} (FP ${c.fpFlown}, SC ${c.scFlown}, AdH ${c.adhocFlown})</td>
                <td>${escapeHtml(c.ikStatus)}</td>
                <td class="num"><strong>${c.scorePct}%</strong></td>
                <td>${escapeHtml(mLatest ? `${mLatest.tier}: ${mLatest.summary}` : `Baterai ${d.current_battery_cycles}/400 cycle, ${d.total_flight_hours}/500 j`)}</td>
              </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>
    </div>

    <div class="page-break">
      <h3 style="margin:10px 0 6px;font-size:15px;">Halaman 2: Peta Penerbangan &amp; Radius Operasional 11 km</h3>
      <p class="panel-note" style="margin-bottom:8px;">Titik DJI Dock 3, batas radius 11 km, dan koordinat deteksi AI (data ilustratif pada Mode Preview).</p>
      <div id="daily-leaflet-map" class="map-container"></div>
    </div>

    ${dailyDets.map((det) => {
      const isFire = det.patrol_type === "FIRE_PATROL";
      const dObj = state.docks.find((d) => d.id === det.dock_id);
      const headerTitle = isFire ? "FIRE PATROL REPORT" : "SECURITY PATROL REPORT";
      const statusText = isFire
        ? `Status: Terdeteksi Hotspot ${det.max_temp_c ? `${det.max_temp_c} C` : "> 90 C"}`
        : `Status: Terdeteksi 1 ${det.object_type}`;
      return `<article class="patrol-sheet">
        <div class="patrol-sheet-head">
          <h3>${headerTitle}</h3>
          <p>${escapeHtml(det.warning_type || "DJI FlightHub 2 AI")} | Station: ${escapeHtml(dObj?.station_id || dObj?.site_code || "-")}</p>
        </div>
        <div class="patrol-status-bar ${isFire ? "fire" : ""}">${escapeHtml(statusText)}</div>
        <div class="patrol-body">
          <div>
            <div style="font-size:12px;font-weight:600;margin-bottom:6px;">Aerial Imagery (4 Slot S3 / FlightHub 2)</div>
            <div class="photo-grid">
              <div class="photo-slot">${det.photo_ir_url ? `<img src="${escapeHtml(det.photo_ir_url)}" alt="Infrared" />` : "Infrared Camera<br/>(sinkron via S3 / FH2)"}</div>
              <div class="photo-slot">${det.photo_vis_url ? `<img src="${escapeHtml(det.photo_vis_url)}" alt="Visible" />` : "Visible Camera<br/>(sinkron via S3 / FH2)"}</div>
              <div class="photo-slot">${det.photo_zoom_ir_url ? `<img src="${escapeHtml(det.photo_zoom_ir_url)}" alt="Zoom Infrared" />` : "Zoom Infrared<br/>(sinkron via S3 / FH2)"}</div>
              <div class="photo-slot">${det.photo_zoom_vis_url ? `<img src="${escapeHtml(det.photo_zoom_vis_url)}" alt="Zoom Visible" />` : "Zoom Visible<br/>(sinkron via S3 / FH2)"}</div>
            </div>
          </div>
          <div>
            <div style="font-size:12px;font-weight:600;margin-bottom:6px;">Detection Details</div>
            <table class="kpn-table" style="min-width:0;">
              <tbody>
                <tr><th>Detection ID</th><td class="tabular-nums">${escapeHtml(det.detection_id)}</td></tr>
                <tr><th>Time</th><td class="tabular-nums">${escapeHtml((det.detected_at || "").replace("T", " ").slice(0, 19))}</td></tr>
                <tr><th>Object</th><td>${escapeHtml(det.object_type)}</td></tr>
                <tr><th>Aircraft Location</th><td class="tabular-nums">${det.lat ?? "-"}, ${det.lon ?? "-"}</td></tr>
                <tr><th>Tilt / Tinggi / Kec.</th><td class="tabular-nums">${det.tilt_deg ?? -35} deg / ${det.altitude_m ?? 120} m / ${det.speed_ms ?? 10} m/s</td></tr>
                <tr><th>Blok</th><td>${escapeHtml(det.block_code || "-")}</td></tr>
                <tr><th>Email Alert Sent</th><td class="tabular-nums">${escapeHtml(det.email_sent_at ? det.email_sent_at.replace("T", " ").slice(0, 19) : "-")}</td></tr>
                <tr><th>Catatan</th><td>${escapeHtml(det.field_notes || "-")}</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </article>`;
    }).join("")}
  `;
  const dailyContainer = document.getElementById("rtab-daily-pkg");
  dailyContainer.innerHTML = dailyHtml;
  renderAiBox(document.getElementById("report-daily-ai"), analysis);

  // Page 2 Leaflet Map rendering (safe if CDN blocked or offline).
  initDailyMap(docks, dailyDets);

  // Weekly / Monthly / 2-Monthly / Yearly Report Table (adopted from image.png + Maintenance & Compliance)
  const wRows = aggregateWeeklyRows(docks, state.missions, state.detections, state.inputs, complianceMap);
  const sum = (k) => wRows.reduce((s, r) => s + r[k], 0);
  const totFlights = sum("total");
  const weeklyContainer = document.getElementById("rtab-weekly-tbl");
  weeklyContainer.innerHTML = `
    <div class="report-meta-bar">
      <div>
        <div class="text-muted">KPN Plantation | Plantation Technology Division</div>
        <div class="report-meta-title">Laporan ${escapeHtml(state.horizon.toUpperCase())} Operasional &amp; Kepatuhan DJI Dock 3</div>
        <div>Periode: <strong>${escapeHtml(start)} s.d. ${escapeHtml(end)}</strong> | Cakupan: <strong>${docks.length} Unit Dock</strong></div>
      </div>
      <div style="text-align:right;">
        <div>Acuan: IK 001/plantech/IK/V/2026 Rev 03</div>
        <div>Mode: ${state.liveMode ? "Live Supabase" : "Data Ilustratif"}</div>
      </div>
    </div>

    <div class="ai-box" id="report-weekly-ai"></div>

    <div class="table-wrap">
      <table class="kpn-table">
        <thead>
          <tr>
            <th rowspan="2">Site</th>
            <th colspan="4">Flights</th>
            <th colspan="6">Completion</th>
            <th colspan="5">AI Detections</th>
            <th colspan="5">Confirmed Cases</th>
            <th colspan="2">Kepatuhan</th>
            <th rowspan="2">Remarks / Status</th>
          </tr>
          <tr>
            <th>Total</th><th>SC</th><th>FP</th><th>Ad-Hoc</th>
            <th>Done</th><th>%</th><th>RTH</th><th>%</th><th>Cancel</th><th>%</th>
            <th>&gt;90C</th><th>Veh</th><th>Boat</th><th>Hum</th><th>Tot</th>
            <th>&gt;90C</th><th>Veh</th><th>Boat</th><th>Hum</th><th>Tot</th>
            <th>Status</th><th>Skor</th>
          </tr>
        </thead>
        <tbody>
          ${wRows.map((r) => `<tr>
            <td><strong>${escapeHtml(r.site)}</strong></td>
            <td class="num">${r.total}</td><td class="num">${r.security}</td><td class="num">${r.hotspot}</td><td class="num">${r.adhoc}</td>
            <td class="num">${r.done}</td><td class="num">${r.donePct}%</td><td class="num">${r.rth}</td><td class="num">${r.rthPct}%</td><td class="num">${r.cancel}</td><td class="num">${r.cancelPct}%</td>
            <td class="num">${r.aiTemp}</td><td class="num">${r.aiVehicle}</td><td class="num">${r.aiBoat}</td><td class="num">${r.aiHuman}</td><td class="num"><strong>${r.aiTotal}</strong></td>
            <td class="num">${r.confTemp}</td><td class="num">${r.confVehicle}</td><td class="num">${r.confBoat}</td><td class="num">${r.confHuman}</td><td class="num"><strong>${r.confTotal}</strong></td>
            <td>${escapeHtml(r.ikStatus)}</td><td class="num"><strong>${r.scorePct}%</strong></td>
            <td>${escapeHtml(r.remarks)}</td>
          </tr>`).join("")}
        </tbody>
        <tfoot>
          <tr>
            <td>Total</td>
            <td class="num">${totFlights}</td><td class="num">${sum("security")}</td><td class="num">${sum("hotspot")}</td><td class="num">${sum("adhoc")}</td>
            <td class="num">${sum("done")}</td><td class="num">${totFlights ? Math.round((sum("done") / totFlights) * 100) : 0}%</td>
            <td class="num">${sum("rth")}</td><td class="num">${totFlights ? Math.round((sum("rth") / totFlights) * 100) : 0}%</td>
            <td class="num">${sum("cancel")}</td><td class="num">${totFlights ? Math.round((sum("cancel") / totFlights) * 100) : 0}%</td>
            <td class="num">${sum("aiTemp")}</td><td class="num">${sum("aiVehicle")}</td><td class="num">${sum("aiBoat")}</td><td class="num">${sum("aiHuman")}</td><td class="num">${sum("aiTotal")}</td>
            <td class="num">${sum("confTemp")}</td><td class="num">${sum("confVehicle")}</td><td class="num">${sum("confBoat")}</td><td class="num">${sum("confHuman")}</td><td class="num">${sum("confTotal")}</td>
            <td>-</td><td class="num">${metrics.avgScorePct}%</td>
            <td>-</td>
          </tr>
        </tfoot>
      </table>
    </div>
  `;
  renderAiBox(document.getElementById("report-weekly-ai"), analysis);

  // WhatsApp Lapsit
  document.getElementById("wa-preview").textContent = buildWhatsAppLapsit({
    title: `Lapsit ${state.horizon} DJI Dock 3`,
    periodLabel: `${start} s.d. ${end}`,
    scopeLabel: `${docks.length} unit (${state.region === "ALL" ? "Semua Region" : state.region})`,
    metrics,
    analysis,
  });
}

function initDailyMap(docks, detections) {
  const el = document.getElementById("daily-leaflet-map");
  if (!el) return;
  if (typeof window.L === "undefined") {
    el.innerHTML = `<div class="empty-state">Peta interaktif Leaflet memerlukan akses internet CDN. Titik Dock tersedia: ${docks.map((d) => escapeHtml(d.site_code)).join(", ")}.</div>`;
    return;
  }
  if (state.leafletMap) {
    state.leafletMap.remove();
    state.leafletMap = null;
  }
  const withCoords = docks.filter((d) => typeof d.latitude === "number" && typeof d.longitude === "number");
  if (!withCoords.length) {
    el.innerHTML = `<div class="empty-state">Koordinat latitude/longitude Dock belum terisi. Lengkapi di menu Master Dock &amp; Sync.</div>`;
    return;
  }
  const center = [withCoords[0].latitude, withCoords[0].longitude];
  const map = window.L.map(el).setView(center, withCoords.length > 1 ? 6 : 12);
  window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap",
    maxZoom: 18,
  }).addTo(map);

  for (const d of withCoords) {
    window.L.marker([d.latitude, d.longitude])
      .bindPopup(`<strong>${escapeHtml(d.site_code || d.fh2_project_name)}</strong><br/>Status: ${escapeHtml(d.operational_status)}`)
      .addTo(map);
    window.L.circle([d.latitude, d.longitude], {
      radius: 11000,
      color: "#7E22CE",
      weight: 1.5,
      fillOpacity: 0.04,
    }).addTo(map);
  }
  for (const det of detections) {
    if (typeof det.lat !== "number" || typeof det.lon !== "number") continue;
    window.L.circleMarker([det.lat, det.lon], {
      radius: 6,
      color: det.object_type === "HOTSPOT" ? "#B91C1C" : "#0F766E",
      fillOpacity: 0.85,
    }).bindPopup(`<strong>${escapeHtml(det.detection_id)}</strong><br/>${escapeHtml(det.object_type)}`).addTo(map);
  }
  state.leafletMap = map;
  setTimeout(() => map.invalidateSize(), 150);
}

function fillDockMetadataForm() {
  const sel = document.getElementById("meta-dock-id");
  const d = state.docks.find((x) => x.id === sel?.value);
  if (!d) return;
  document.getElementById("meta-site-code").value = d.site_code || "";
  document.getElementById("meta-station-id").value = d.station_id || d.fh2_project_name || "";
  document.getElementById("meta-pt").value = d.pt_name || "";
  document.getElementById("meta-estate").value = d.estate_name || "";
  document.getElementById("meta-region").value = d.region || "";
  document.getElementById("meta-pilot-name").value = d.active_pilot_name || "";
  document.getElementById("meta-pilot-nik").value = d.pilot_nik || "";
  document.getElementById("meta-pilot-type").value = d.pilot_employment_type || "";
  document.getElementById("meta-pilot-status").value = d.pilot_status_label || "";
  document.getElementById("meta-pilot-remark").value = d.pilot_remark || "";
  document.getElementById("meta-rollcall").value = (d.roll_call_time || "07:00").slice(0, 5);
  document.getElementById("meta-pilot-assistant").checked = Boolean(d.pilot_doubles_as_assistant);
}

function renderAdmin() {
  const rosterBody = document.getElementById("roster-tbody");
  if (rosterBody) {
    rosterBody.innerHTML = state.docks.map((d) => `
      <tr>
        <td><strong>${escapeHtml(d.site_code || "-")}</strong><div class="text-muted tabular-nums" style="font-size:12px;">${escapeHtml(d.station_id || d.fh2_project_name)}</div></td>
        <td>${escapeHtml(d.pt_name || "-")}<div class="text-muted" style="font-size:12px;">${escapeHtml(d.estate_name || "-")}</div></td>
        <td>${escapeHtml(d.region || "-")}</td>
        <td>${escapeHtml(d.active_pilot_name || "-")}</td>
        <td class="tabular-nums">${escapeHtml(d.pilot_nik || "-")}</td>
        <td>${escapeHtml(d.pilot_employment_type || "-")}</td>
        <td>${escapeHtml(d.pilot_status_label || "-")}</td>
        <td style="font-size:12px;" class="text-muted">${escapeHtml(d.pilot_remark || "-")}</td>
        <td class="${d.pilot_doubles_as_assistant ? "text-warn" : "text-muted"}">${d.pilot_doubles_as_assistant ? "Ya (GEM)" : "Tidak"}</td>
      </tr>
    `).join("") || `<tr><td colspan="9" class="empty-state">Belum ada unit DJI Dock 3.</td></tr>`;
  }

  const el = document.getElementById("audit-container");
  if (!state.auditLogs.length && !state.syncRuns.length) {
    el.className = "empty-state";
    el.innerHTML = state.liveMode
      ? "Belum ada catatan audit atau sinkronisasi."
      : "Pada Mode Preview, perubahan dicatat sementara di sesi browser. Masuk dengan akun Supabase setelah menjalankan migrasi SQL untuk audit permanen di tabel <code>audit_logs</code>.";
    return;
  }
  el.className = "table-wrap";
  const rows = [
    ...state.syncRuns.map((s) => ({ time: s.started_at, type: s.source, status: s.status, desc: s.message })),
    ...state.auditLogs.map((a) => ({ time: a.created_at, type: `${a.table_name}:${a.action}`, status: "OK", desc: a.reason || a.record_id })),
  ];
  el.innerHTML = `<table class="data-table">
    <thead><tr><th>Waktu</th><th>Sumber / Aksi</th><th>Status</th><th>Detail</th></tr></thead>
    <tbody>${rows.slice(0, 25).map((r) => `<tr><td class="tabular-nums">${escapeHtml(String(r.time || "").slice(0, 19).replace("T", " "))}</td><td>${escapeHtml(r.type)}</td><td>${escapeHtml(r.status)}</td><td>${escapeHtml(r.desc || "-")}</td></tr>`).join("")}</tbody>
  </table>`;
}

function renderAll() {
  const meta = VIEW_META[state.view];
  document.getElementById("page-title").textContent = meta.title;
  document.getElementById("page-sub").textContent = meta.sub;

  ["overview", "inputs", "compliance", "maintenance", "reports", "admin"].forEach((v) => {
    document.getElementById(`view-${v}`).classList.toggle("hidden", state.view !== v);
  });
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    if (btn.dataset.view === state.view) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });
  document.querySelectorAll(".chip-btn[data-horizon]").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.horizon === state.horizon));
  });
  document.querySelectorAll(".subtab[data-rtab]").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.rtab === state.reportTab));
  });
  ["daily-pkg", "weekly-tbl", "whatsapp"].forEach((t) => {
    document.getElementById(`rtab-${t}`).classList.toggle("hidden", state.reportTab !== t);
  });

  const dot = document.getElementById("mode-dot");
  const label = document.getElementById("mode-label");
  if (state.liveMode) {
    dot.className = "status-dot dot-ok";
    label.textContent = `Live Supabase (${state.profile?.role || "TIM_ANALIS"})`;
  } else {
    dot.className = "status-dot dot-warn";
    label.textContent = "Mode Preview (Data Ilustratif)";
  }

  document.getElementById("session-summary").textContent = state.session
    ? `${state.profile?.full_name || state.session.user.email} (${state.profile?.role || "TIM_ANALIS"})`
    : "Mode: Preview Ilustratif";
  document.getElementById("btn-auth-toggle").textContent = state.session ? "Keluar" : "Masuk Akun Tim";

  const docks = getFilteredDocks();
  const complianceMap = computeComplianceByDock(docks);
  const metrics = buildMetricsPayload(docks, complianceMap);
  const analysis = state.cachedAnalysis || buildRuleBasedAnalysis(metrics);

  renderOverview(docks, complianceMap, metrics, analysis);
  renderCompliance(docks, complianceMap);
  renderMaintenance(docks);
  if (state.view === "reports") renderReports(docks, complianceMap, metrics, analysis);
  renderAdmin();
}

async function refreshLiveIfAuthed() {
  if (!isSupabaseReady()) return;
  try {
    const { session, profile } = await getSessionAndProfile();
    state.session = session;
    state.profile = profile;
    if (session) {
      const { start, end } = getPeriodRange();
      const live = await loadLiveDataset(start, end);
      state.docks = live.docks;
      state.missions = live.missions;
      state.detections = live.detections;
      state.inputs = live.inputs;
      state.maintenance = live.maintenance;
      state.incidents = live.incidents;
      state.auditLogs = live.auditLogs;
      state.syncRuns = live.syncRuns;
      state.liveMode = true;
    }
  } catch {
    state.liveMode = false;
  }
}

function wireEvents() {
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.view = btn.dataset.view;
      document.getElementById("sidebar").classList.remove("mobile-open");
      document.getElementById("btn-mobile-menu").setAttribute("aria-expanded", "false");
      renderAll();
    });
  });

  document.getElementById("btn-mobile-menu").addEventListener("click", (e) => {
    const sb = document.getElementById("sidebar");
    const open = sb.classList.toggle("mobile-open");
    e.currentTarget.setAttribute("aria-expanded", String(open));
  });

  document.getElementById("btn-collapse").addEventListener("click", (e) => {
    const c = document.getElementById("sidebar").classList.toggle("collapsed");
    e.currentTarget.innerHTML = c ? "&raquo;" : "&laquo;";
  });

  document.querySelectorAll(".chip-btn[data-horizon]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.horizon = btn.dataset.horizon;
      state.cachedAnalysis = null;
      await refreshLiveIfAuthed();
      renderAll();
    });
  });

  document.getElementById("filter-date").addEventListener("change", async (e) => {
    state.date = e.target.value || state.date;
    state.cachedAnalysis = null;
    await refreshLiveIfAuthed();
    renderAll();
  });

  document.getElementById("filter-region").addEventListener("change", (e) => {
    state.region = e.target.value;
    state.cachedAnalysis = null;
    populateSelects();
    renderAll();
  });

  document.getElementById("filter-dock").addEventListener("change", (e) => {
    state.dockId = e.target.value;
    state.cachedAnalysis = null;
    renderAll();
  });

  document.querySelectorAll(".subtab[data-rtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.reportTab = btn.dataset.rtab;
      renderAll();
    });
  });

  // Auto-classify SC / FP / Ad-Hoc while typing route code or mission ID.
  const updateRouteClassification = () => {
    const code = classifyMissionCode(
      document.getElementById("msn-route").value,
      document.getElementById("msn-id").value,
    );
    document.getElementById("msn-detected-label").value = FUNGSI_LABELS[code] || code;
  };
  document.getElementById("msn-route").addEventListener("input", updateRouteClassification);
  document.getElementById("msn-id").addEventListener("input", updateRouteClassification);

  // Daily analyst input submit
  document.getElementById("form-daily-input").addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      dock_id: document.getElementById("inp-dock").value,
      report_date: document.getElementById("inp-date").value,
      fdr_level: document.getElementById("inp-fdr").value,
      confirmed_fire_count: Number(document.getElementById("inp-conf-fire").value || 0),
      confirmed_vehicle_count: Number(document.getElementById("inp-conf-vehicle").value || 0),
      confirmed_boat_count: Number(document.getElementById("inp-conf-boat").value || 0),
      confirmed_human_count: Number(document.getElementById("inp-conf-human").value || 0),
      non_compliance_reason_category: document.getElementById("inp-reason-cat").value || null,
      reason_status: document.getElementById("inp-reason-status").value,
      dock_status_override: document.getElementById("inp-dock-override").value || null,
      checklist_daily_done: document.getElementById("inp-ck-daily").checked,
      checklist_weekly_done: document.getElementById("inp-ck-weekly").checked,
      remarks: document.getElementById("inp-remarks").value.trim(),
    };
    try {
      if (state.liveMode) await upsertDailyInput(payload);
      const idx = state.inputs.findIndex((i) => i.dock_id === payload.dock_id && i.report_date === payload.report_date);
      if (idx >= 0) state.inputs[idx] = { ...state.inputs[idx], ...payload };
      else state.inputs.push(payload);
      state.cachedAnalysis = null;
      showFeedback("daily-input-feedback", state.liveMode ? "Tersimpan ke Supabase." : "Tersimpan di sesi Preview.");
      renderAll();
    } catch (err) {
      showFeedback("daily-input-feedback", `Gagal menyimpan: ${err.message}`, true);
    }
  });

  // Add mission submit
  document.getElementById("form-add-mission").addEventListener("submit", async (e) => {
    e.preventDefault();
    const routeCode = document.getElementById("msn-route").value.trim();
    const missionId = document.getElementById("msn-id").value.trim();
    const payload = {
      dock_id: document.getElementById("msn-dock").value,
      mission_date: document.getElementById("msn-date").value,
      route_code: routeCode,
      mission_id: missionId,
      fungsi: classifyMissionCode(routeCode, missionId),
      status: document.getElementById("msn-status").value,
      takeoff_battery_pct: Number(document.getElementById("msn-batt-to").value || 0),
      landing_battery_pct: Number(document.getElementById("msn-batt-ld").value || 0),
      max_wind_ms: Number(document.getElementById("msn-wind").value || 0),
      duration_min: 20,
      distance_km: 15,
      altitude_m: 120,
      remarks: document.getElementById("msn-remarks").value.trim(),
    };
    try {
      if (state.liveMode) await insertMission(payload);
      state.missions.unshift(payload);
      state.cachedAnalysis = null;
      showFeedback("mission-feedback", `Misi ditambahkan sebagai ${FUNGSI_LABELS[payload.fungsi]}.`);
      renderAll();
    } catch (err) {
      showFeedback("mission-feedback", `Gagal menambahkan misi: ${err.message}`, true);
    }
  });

  // Add maintenance log
  document.getElementById("form-maintenance").addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      dock_id: document.getElementById("mnt-dock").value,
      tier: document.getElementById("mnt-tier").value,
      performed_at: document.getElementById("mnt-date").value,
      status: document.getElementById("mnt-status").value,
      downtime_hours: Number(document.getElementById("mnt-downtime").value || 0),
      technician_name: document.getElementById("mnt-tech").value.trim(),
      summary: document.getElementById("mnt-summary").value.trim(),
    };
    try {
      if (state.liveMode) await insertMaintenanceLog(payload);
      state.maintenance.unshift({ id: `local-${Date.now()}`, ...payload });
      showFeedback("mnt-feedback", state.liveMode ? "Log maintenance tersimpan ke Supabase." : "Log maintenance ditambahkan di sesi Preview.");
      e.target.reset();
      document.getElementById("mnt-date").value = state.date;
      renderAll();
    } catch (err) {
      showFeedback("mnt-feedback", `Gagal menyimpan: ${err.message}`, true);
    }
  });

  // Dock metadata autofill & update
  document.getElementById("meta-dock-id").addEventListener("change", fillDockMetadataForm);
  document.getElementById("form-dock-meta").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("meta-dock-id").value;
    const patch = {
      site_code: document.getElementById("meta-site-code").value.trim() || undefined,
      station_id: document.getElementById("meta-station-id").value.trim() || undefined,
      pt_name: document.getElementById("meta-pt").value.trim() || undefined,
      estate_name: document.getElementById("meta-estate").value.trim() || undefined,
      region: document.getElementById("meta-region").value || undefined,
      active_pilot_name: document.getElementById("meta-pilot-name").value.trim() || undefined,
      pilot_nik: document.getElementById("meta-pilot-nik").value.trim() || undefined,
      pilot_employment_type: document.getElementById("meta-pilot-type").value || undefined,
      pilot_status_label: document.getElementById("meta-pilot-status").value.trim() || undefined,
      pilot_remark: document.getElementById("meta-pilot-remark").value.trim() || undefined,
      roll_call_time: document.getElementById("meta-rollcall").value || undefined,
      pilot_doubles_as_assistant: document.getElementById("meta-pilot-assistant").checked,
    };
    const cleanPatch = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    try {
      if (state.liveMode) await updateDockMetadata(id, cleanPatch);
      const target = state.docks.find((d) => d.id === id);
      if (target) Object.assign(target, cleanPatch);
      populateSelects();
      fillDockMetadataForm();
      showFeedback("meta-feedback", "Metadata unit & pilot diperbarui.");
      renderAll();
    } catch (err) {
      showFeedback("meta-feedback", `Gagal memperbarui: ${err.message}`, true);
    }
  });

  // Sync OpenAPI V2.0
  document.getElementById("btn-sync-fh2").addEventListener("click", async () => {
    if (!state.liveMode) {
      showFeedback("sync-feedback", "Login akun Supabase dan deploy Edge Function fh2-sync terlebih dahulu untuk sinkronisasi live.", true);
      return;
    }
    try {
      const out = await triggerFh2Sync();
      showFeedback("sync-feedback", `Sinkronisasi selesai: ${out?.projects ?? 0} project diproses.`);
      await refreshLiveIfAuthed();
      populateSelects();
      renderAll();
    } catch (err) {
      showFeedback("sync-feedback", `Sync gagal: ${err.message}`, true);
    }
  });

  // AI Analysis refresh
  document.getElementById("btn-run-ai").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "Menganalisis...";
    const docks = getFilteredDocks();
    const metrics = buildMetricsPayload(docks, computeComplianceByDock(docks));
    state.cachedAnalysis = await generateAiAnalysis(metrics, state.liveMode);
    btn.disabled = false;
    btn.textContent = "Perbarui Analisis AI";
    renderAll();
  });

  // Export CSV buttons
  document.getElementById("btn-export-compliance").addEventListener("click", () => {
    const docks = getFilteredDocks();
    const cmap = computeComplianceByDock(docks);
    exportRowsToCsv(
      `Dock3_Kepatuhan_${state.horizon}_${state.date}.csv`,
      ["Site", "PT", "Region", "FDR", "TargetMin", "FP", "SC", "AdHoc", "Effective", "BatteryLT94", "StatusIK", "ScorePct"],
      docks.map((d) => {
        const c = cmap.get(d.id);
        return [d.site_code, d.pt_name, d.region, c.fdrLevel, c.targetTotal, c.fpFlown, c.scFlown, c.adhocFlown, c.effectiveFlown, c.batteryViolations, c.ikStatus, c.scorePct];
      }),
    );
  });

  document.getElementById("btn-export-report-csv").addEventListener("click", () => {
    const docks = getFilteredDocks();
    const cmap = computeComplianceByDock(docks);
    const rows = aggregateWeeklyRows(docks, state.missions, state.detections, state.inputs, cmap);
    exportRowsToCsv(
      `Dock3_Report_${state.horizon}_${state.date}.csv`,
      ["Site", "Total", "SC", "FP", "AdHoc", "Done", "DonePct", "RTH", "RTHPct", "Cancel", "CancelPct", "AI_Hotspot", "AI_Vehicle", "AI_Boat", "AI_Human", "AI_Total", "Conf_Total", "StatusIK", "ScorePct", "Remarks"],
      rows.map((r) => [r.site, r.total, r.security, r.hotspot, r.adhoc, r.done, r.donePct, r.rth, r.rthPct, r.cancel, r.cancelPct, r.aiTemp, r.aiVehicle, r.aiBoat, r.aiHuman, r.aiTotal, r.confTotal, r.ikStatus, r.scorePct, r.remarks]),
    );
  });

  // Print PDF
  document.getElementById("btn-print-pdf").addEventListener("click", () => {
    if (state.reportTab === "whatsapp") state.reportTab = "daily-pkg";
    renderAll();
    setTimeout(() => window.print(), 250);
  });

  // Copy WhatsApp Lapsit
  document.getElementById("btn-copy-wa").addEventListener("click", async () => {
    const txt = document.getElementById("wa-preview").textContent;
    try {
      await navigator.clipboard.writeText(txt);
      showFeedback("wa-feedback", "Teks Lapsit berhasil disalin ke clipboard.");
    } catch {
      showFeedback("wa-feedback", "Browser membatasi clipboard otomatis. Blok teks di atas lalu tekan Ctrl+C.", true);
    }
  });

  // Auth modal
  const authModal = document.getElementById("auth-modal");
  document.getElementById("btn-auth-toggle").addEventListener("click", async () => {
    if (state.session) {
      await signOut();
      state.session = null;
      state.profile = null;
      state.liveMode = false;
      state.docks = structuredClone(SAMPLE_DOCKS);
      state.missions = structuredClone(SAMPLE_MISSIONS);
      state.detections = structuredClone(SAMPLE_DETECTIONS);
      state.inputs = structuredClone(SAMPLE_INPUTS);
      state.maintenance = structuredClone(SAMPLE_MAINTENANCE);
      state.incidents = structuredClone(SAMPLE_INCIDENTS);
      populateSelects();
      renderAll();
    } else {
      authModal.classList.remove("hidden");
    }
  });
  document.getElementById("btn-close-auth").addEventListener("click", () => authModal.classList.add("hidden"));
  document.getElementById("btn-use-preview").addEventListener("click", () => authModal.classList.add("hidden"));

  document.getElementById("form-login").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await signInWithEmail(
        document.getElementById("login-email").value.trim(),
        document.getElementById("login-password").value,
      );
      await refreshLiveIfAuthed();
      populateSelects();
      fillDockMetadataForm();
      authModal.classList.add("hidden");
      renderAll();
    } catch (err) {
      showFeedback("login-feedback", `Gagal masuk: ${err.message}`, true);
    }
  });
}

(async function bootstrap() {
  populateSelects();
  wireEvents();
  await refreshLiveIfAuthed();
  populateSelects();
  fillDockMetadataForm();
  renderAll();
})();
