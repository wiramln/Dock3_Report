import {
  DATA_START_DATE,
  MIN_FLIGHTS_PER_DAY,
  MAINTENANCE_LIMITS,
  REASON_CATEGORIES,
  FUNGSI_LABELS,
  DJI_ERROR_CODES,
  classifyMissionCode,
  evaluateDailyCompliance,
  buildRuleBasedAnalysis,
  computeActiveDays,
  buildDeviceHealthAlerts,
  buildMissionRemarkId,
  getMissionDisplayStatus,
  summarizeMissionIssues,
  getHorizonDays,
} from "./rules/ikRules.js";
import {
  SAMPLE_DOCKS,
  SAMPLE_REGION_HEADS,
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
  saveActivityNoteAndReason,
  insertMission,
  insertMaintenanceLog,
  updateDockMetadata,
  upsertRegionHead,
  triggerFh2Sync,
  saveAiAnalysisReport,
  generateAiAnalysis,
  sendAiChatMessage,
} from "./services/dataService.js";
import {
  aggregateWeeklyRows,
  buildRegionHeadEmail,
  buildWhatsAppLapsit,
  exportRowsToCsv,
} from "./services/reportEngine.js";
import { renderFlightsBarChart, renderTelemetrySvg } from "./components/charts.js";
import { escapeHtml, formatWib, showFeedback, formatChatMarkdown } from "./utils/format.js";
import {
  loadPersistedPrefs,
  savePersistedPrefs,
  loadChatHistory,
  saveChatHistory,
  clearChatHistory,
} from "./state/store.js";

const VIEW_META = {
  overview: { title: "Ringkasan & Evaluasi", sub: "Analisis operasional, kepatuhan min. 3 penerbangan/hari, dan status DJI Dock 3." },
  inputs: { title: "Input Harian Tim", sub: "Input FDR harian, Confirmed Cases, checklist, alasan kekurangan, remarks, dan log misi pelengkap." },
  compliance: { title: "Kepatuhan Unit DJI Dock 3", sub: "Evaluasi Harian, Mingguan, dan Bulanan: Catatan Kegiatan, Alasan / Keterangan, dan Skor 0-100%." },
  maintenance: { title: "Maintenance, Status & HMS", sub: "Catatan Device Maintenance FH2, cycle baterai, jam terbang, hari aktif Dock/Drone, dan status aktif Dock/Drone/Relay." },
  chat: { title: "Asisten Data AI", sub: "Tanya bebas mengenai seluruh data operasional, tren, perbandingan unit/region, dan analisis laporan DJI Dock 3." },
  reports: { title: "Report Studio", sub: "Paket Laporan Harian PDF, Laporan Mingguan/Bulanan, Email Region Head, Summary AI Keseluruhan, dan Lapsit WhatsApp." },
  admin: { title: "Master Dock, Sync & Audit", sub: "Sinkronisasi FlightHub 2 Public Cloud, referensi AirData MQTT, dan tata kelola metadata unit." },
};

const state = {
  view: "overview",
  horizon: "daily",
  date: "2026-12-16",
  region: "ALL",
  dockId: "ALL",
  reportTab: "daily-pkg",
  aiSummaryHorizon: "daily",
  emailRegion: "Region 1 THIP Sumatera",
  dailyStatusFilter: "ALL",
  dailySearchQuery: "",
  mntSearchQuery: "",
  incidentSearchQuery: "",
  liveMode: false,
  liveLoading: false,
  liveError: "",
  session: null,
  profile: null,
  docks: structuredClone(SAMPLE_DOCKS),
  regionHeads: structuredClone(SAMPLE_REGION_HEADS),
  missions: structuredClone(SAMPLE_MISSIONS),
  detections: structuredClone(SAMPLE_DETECTIONS),
  inputs: structuredClone(SAMPLE_INPUTS),
  maintenance: structuredClone(SAMPLE_MAINTENANCE),
  incidents: structuredClone(SAMPLE_INCIDENTS),
  auditLogs: [],
  syncRuns: [],
  chatMessages: [],
  chatBusy: false,
  aiReports: [],
  cachedAnalysis: null,
  cachedOverallSummaries: { daily: null, weekly: null, monthly: null },
  cachedRegionEmailAnalysis: {},
  lastEmailPackage: null,
  lastFetchedAt: null,
  leafletMap: null,
};

function persistPrefs() {
  savePersistedPrefs({
    view: state.view,
    horizon: state.horizon,
    reportTab: state.reportTab,
    date: state.date,
    region: state.region,
    dockId: state.dockId,
  });
}

function setGlobalStatus(mode, message = "") {
  const banner = document.getElementById("global-status-banner");
  const textEl = document.getElementById("global-status-text");
  const retryBtn = document.getElementById("btn-retry-live");
  if (!banner || !textEl || !retryBtn) return;
  banner.classList.remove("hidden", "is-loading", "is-error");
  if (mode === "loading") {
    banner.classList.add("is-loading");
    textEl.textContent = message || "Memuat data terbaru dari Supabase...";
    retryBtn.classList.add("hidden");
  } else if (mode === "error") {
    banner.classList.add("is-error");
    textEl.textContent = message || "Gagal memuat data live dari Supabase. Menampilkan data terakhir/preview.";
    retryBtn.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
    textEl.textContent = "";
    retryBtn.classList.add("hidden");
  }
}

function getLatestSyncTimestamp() {
  const candidates = [];
  for (const s of state.syncRuns || []) {
    if (s.finished_at) candidates.push(s.finished_at);
    else if (s.started_at) candidates.push(s.started_at);
  }
  for (const d of state.docks || []) {
    if (d.last_synced_at) candidates.push(d.last_synced_at);
  }
  if (!candidates.length) return state.lastFetchedAt;
  return candidates.sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0];
}

function getFilteredDocks() {
  return state.docks.filter((d) =>
    (state.region === "ALL" || d.region === state.region) &&
    (state.dockId === "ALL" || d.id === state.dockId),
  );
}

function getPeriodRange() {
  const end = state.date && state.date >= DATA_START_DATE ? state.date : DATA_START_DATE;
  if (state.horizon === "monthly" || state.horizon === "bimonthly" || state.horizon === "yearly") {
    const start = state.horizon === "monthly" && `${end.slice(0, 7)}-01` >= DATA_START_DATE
      ? `${end.slice(0, 7)}-01`
      : DATA_START_DATE;
    const sDt = new Date(`${start}T00:00:00Z`);
    const eDt = new Date(`${end}T00:00:00Z`);
    const days = Math.max(1, Math.floor((eDt.getTime() - sDt.getTime()) / 86400000) + 1);
    return { start, end, days };
  }
  const targetDays = getHorizonDays(state.horizon);
  const dt = new Date(`${end}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() - (targetDays - 1));
  const rawStart = dt.toISOString().slice(0, 10);
  const start = rawStart < DATA_START_DATE ? DATA_START_DATE : rawStart;
  const sDt = new Date(`${start}T00:00:00Z`);
  const eDt = new Date(`${end}T00:00:00Z`);
  const days = Math.max(1, Math.floor((eDt.getTime() - sDt.getTime()) / 86400000) + 1);
  return { start, end, days };
}

function getDataInPeriod(start, end) {
  const missions = state.missions.filter((m) => m.mission_date >= start && m.mission_date <= end);
  const detections = state.detections.filter((x) => {
    const d = String(x.detected_at || "").slice(0, 10);
    return d >= start && d <= end;
  });
  const inputs = state.inputs.filter((i) => i.report_date >= start && i.report_date <= end);
  return { missions, detections, inputs };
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

function buildMetricsPayload(docks, complianceMap, overrides = {}) {
  const { start, end, days } = overrides.horizon
    ? (() => {
      const hDays = getHorizonDays(overrides.horizon);
      const dt = new Date(`${state.date}T00:00:00Z`);
      dt.setUTCDate(dt.getUTCDate() - (hDays - 1));
      return { start: dt.toISOString().slice(0, 10), end: state.date, days: hDays };
    })()
    : getPeriodRange();

  const dockIds = new Set(docks.map((d) => d.id));
  const periodData = getDataInPeriod(start, end);
  const msns = periodData.missions.filter((m) => dockIds.has(m.dock_id) && m.status !== "Suspend");
  const dets = periodData.detections.filter((x) => dockIds.has(x.dock_id));
  const inps = periodData.inputs.filter((i) => dockIds.has(i.dock_id));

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
  const deviceAlerts = docks.flatMap((d) => buildDeviceHealthAlerts(d));
  const allPeriodMsns = periodData.missions.filter((m) => dockIds.has(m.dock_id));
  const missionIssues = summarizeMissionIssues(allPeriodMsns);
  const analystNotes = inps
    .map((i) => [i.activity_note, i.activity_reason, i.non_compliance_reason_detail].filter(Boolean).join(": "))
    .filter(Boolean);
  const incidentCount = (state.incidents || []).filter((inc) => {
    if (!dockIds.has(inc.dock_id)) return false;
    const dt = String(inc.occurred_at || "").slice(0, 10);
    return !dt || (dt >= start && dt <= end);
  }).length;

  return {
    scope: overrides.scope || (state.dockId === "ALL" ? "overall" : "unit"),
    horizon: overrides.horizon || state.horizon,
    periodStart: start,
    periodEnd: end,
    dockId: overrides.dockId !== undefined ? overrides.dockId : (overrides.scope === "overall" ? null : (state.dockId === "ALL" ? null : state.dockId)),
    unitLabel: overrides.unitLabel || (state.dockId === "ALL" ? `${docks.length} unit DJI Dock 3` : `Unit ${docks[0]?.site_code || docks[0]?.fh2_project_name}`),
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
    deviceAlerts,
    missionIssues,
    analystNotes,
    incidentCount,
  };
}

const UI_ICONS = {
  target: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/></svg>`,
  award: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 12l2 2 4-4"/><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`,
  plane: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/></svg>`,
  battery: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="2" y="7" width="18" height="10" rx="2"/><path d="M22 11v2"/><path d="M7 10v4"/></svg>`,
  radar: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14"/></svg>`,
  server: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="2" y="4" width="20" height="6" rx="1"/><rect x="2" y="14" width="20" height="6" rx="1"/><path d="M6 7h.01M6 17h.01"/></svg>`,
  spark: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3z"/></svg>`,
  alert: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 9v4m0 4h.01"/><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>`,
};

function renderAiBox(el, analysis) {
  if (!el || !analysis) return;
  const isLlm = analysis.engine === "LLM_GEMINI" || analysis.engine === "LLM_OPENAI";
  const engineLabel =
    analysis.engine === "LLM_GEMINI" ? "Analisis AI (Gemini)" :
    analysis.engine === "LLM_OPENAI" ? "Analisis AI (OpenAI)" :
    "Analisis Otomatis (Rule-Based Fallback)";
  const findings = (analysis.key_findings_json || []).map((f) => `<li>${escapeHtml(f)}</li>`).join("");
  const actions = (analysis.action_items_json || []).map((a) => `<li>${escapeHtml(a)}</li>`).join("");
  el.innerHTML = `
    <div class="ai-box-meta">
      <span class="ai-engine-badge ${isLlm ? "" : "is-fallback"}">${UI_ICONS.spark}<span>${engineLabel}</span></span>
    </div>
    <h3>Ringkasan Operasional &amp; Rencana Tindak Lanjut</h3>
    <p>${escapeHtml(analysis.what_happened)}</p>
    <div class="ai-cols">
      <div class="ai-subcard is-findings">
        <div class="ai-subcard-title">${UI_ICONS.alert}<span>Temuan Utama</span></div>
        <ul>${findings}</ul>
      </div>
      <div class="ai-subcard">
        <div class="ai-subcard-title">${UI_ICONS.check}<span>Rencana Tindak Lanjut Kami</span></div>
        <ul>${actions}</ul>
      </div>
    </div>
    <p class="legend-note" style="margin:12px 0 0;"><strong>Kesimpulan:</strong> ${escapeHtml(analysis.compliance_note)}</p>
  `;
}

function renderOverallAiBox(el, contextPrefix) {
  if (!el) return;
  const h = state.aiSummaryHorizon;
  const allDocks = state.docks;
  const cmap = computeComplianceByDock(allDocks);
  const overallMetrics = buildMetricsPayload(allDocks, cmap, {
    scope: "overall",
    horizon: h,
    unitLabel: `Keseluruhan Operasional (${allDocks.length} unit DJI Dock 3)`,
  });
  const saved = state.cachedOverallSummaries[h]
    || state.aiReports.find((r) => r.horizon === h && !r.dock_id)
    || null;
  const summary = saved || buildRuleBasedAnalysis(overallMetrics);
  const isLlm = summary.engine === "LLM_GEMINI" || summary.engine === "LLM_OPENAI";
  const engineLabel =
    summary.engine === "LLM_GEMINI" ? "AI Gemini" :
    summary.engine === "LLM_OPENAI" ? "AI OpenAI" :
    "Rule-Based Fallback";
  const genTime = summary.generated_at ? formatWib(summary.generated_at) : "Siap di-generate";
  const findings = (summary.key_findings_json || []).map((f) => `<li>${escapeHtml(f)}</li>`).join("");
  const actions = (summary.action_items_json || []).map((a) => `<li>${escapeHtml(a)}</li>`).join("");
  el.innerHTML = `
    <div class="ai-header-bar">
      <div>
        <div class="ai-box-meta" style="margin-bottom:5px;">
          <span class="ai-engine-badge ${isLlm ? "" : "is-fallback"}">${UI_ICONS.spark}<span>${escapeHtml(engineLabel)}</span></span>
          <span class="text-muted tabular-nums" style="font-size:11px;font-weight:500;">${escapeHtml(genTime)}</span>
        </div>
        <h3 style="margin:0;">Ringkasan ${escapeHtml(h === "daily" ? "Harian" : h === "weekly" ? "Mingguan" : "Bulanan")} Seluruh Armada</h3>
      </div>
      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
        <div class="ai-horizon-tabs" role="group" aria-label="Horizon summary keseluruhan">
          <button type="button" class="chip-btn js-overall-ai-tab" data-h="daily" aria-pressed="${h === "daily"}">Harian</button>
          <button type="button" class="chip-btn js-overall-ai-tab" data-h="weekly" aria-pressed="${h === "weekly"}">Mingguan</button>
          <button type="button" class="chip-btn js-overall-ai-tab" data-h="monthly" aria-pressed="${h === "monthly"}">Bulanan</button>
        </div>
        <button type="button" class="btn btn-accent btn-sm js-gen-overall-ai" data-prefix="${escapeHtml(contextPrefix)}">${UI_ICONS.spark.replace('viewBox="0 0 24 24"', 'width="14" height="14" viewBox="0 0 24 24"')}<span>Generate / Regenerate AI</span></button>
      </div>
    </div>
    <p>${escapeHtml(summary.what_happened)}</p>
    <div class="ai-cols">
      <div class="ai-subcard is-findings">
        <div class="ai-subcard-title">${UI_ICONS.alert}<span>Temuan Utama &amp; Status Perangkat</span></div>
        <ul>${findings}</ul>
      </div>
      <div class="ai-subcard">
        <div class="ai-subcard-title">${UI_ICONS.check}<span>Rencana Tindak Lanjut Kami</span></div>
        <ul>${actions}</ul>
      </div>
    </div>
    <p class="legend-note" style="margin:12px 0 0;"><strong>Catatan Keseluruhan:</strong> ${escapeHtml(summary.compliance_note)}</p>
  `;
}

function getDeviceStatusPill(status, label) {
  const s = status || "AKTIF";
  if (s === "AKTIF") return `<span class="status-pill pill-ok">${escapeHtml(label)}: Aktif</span>`;
  if (s === "MAINTENANCE") return `<span class="status-pill pill-warn">${escapeHtml(label)}: Maintenance</span>`;
  if (s === "TIDAK_TERPASANG") return `<span class="status-pill pill-muted">${escapeHtml(label)}: Tidak Terpasang</span>`;
  return `<span class="status-pill pill-err">${escapeHtml(label)}: Tidak Aktif</span>`;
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
  ["inp-dock", "msn-dock", "mnt-dock", "meta-dock-id", "dh-dock"].forEach((id) => {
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

function renderOverview(docks, complianceMap, metrics) {
  // Device active/inactive warning banner (Dock, Drone, Relay)
  const devAlerts = docks.flatMap((d) => buildDeviceHealthAlerts(d));
  const banner = document.getElementById("device-health-banner");
  if (banner) {
    if (devAlerts.length > 0) {
      banner.classList.remove("hidden");
      banner.innerHTML = `<strong>Peringatan Status Perangkat (${devAlerts.length}):</strong> Terdapat Dock, Drone, atau Relay yang tidak aktif.
        <ul class="alert-banner-list">
          ${devAlerts.slice(0, 6).map((a) => `<li><strong>${escapeHtml(a.site)} - ${escapeHtml(a.device)}</strong>: ${escapeHtml(a.note)}</li>`).join("")}
        </ul>`;
    } else {
      banner.classList.add("hidden");
    }
  }

  const online = docks.filter((d) => d.operational_status === "ONLINE").length;
  const targetPct = metrics.targetMinFlights > 0 ? Math.min(100, Math.round((metrics.effectiveFlown / metrics.targetMinFlights) * 100)) : 0;
  const scorePct = Math.min(100, Math.max(0, Math.round(metrics.avgScorePct || 0)));
  const flightTotal = metrics.fpFlown + metrics.scFlown + metrics.adhocFlown;
  const doneRate = flightTotal > 0 ? Math.min(100, Math.round((metrics.doneCount / flightTotal) * 100)) : 0;
  const onlinePct = docks.length > 0 ? Math.min(100, Math.round((online / docks.length) * 100)) : 0;
  const battOk = metrics.batteryViolations === 0;

  const kpis = [
    {
      label: "Target Min. (3/hari)",
      value: metrics.targetMinFlights,
      sub: `Memenuhi: ${metrics.effectiveFlown} (${targetPct}%)`,
      icon: UI_ICONS.target,
      iconTone: targetPct >= 80 ? "tone-ok" : targetPct >= 50 ? "tone-warn" : "tone-err",
      badge: targetPct >= 80 ? "Tercapai" : "Monitor",
      badgeCls: targetPct >= 80 ? "pill-ok" : "pill-warn",
      meterPct: targetPct,
      meterTone: targetPct >= 80 ? "tone-ok" : targetPct >= 50 ? "tone-warn" : "tone-err",
    },
    {
      label: "Skor Evaluasi",
      value: `${metrics.avgScorePct}%`,
      sub: `Rata-rata ${docks.length} unit`,
      icon: UI_ICONS.award,
      iconTone: scorePct >= 80 ? "tone-teal" : scorePct >= 60 ? "tone-warn" : "tone-err",
      badge: scorePct >= 80 ? "Baik" : scorePct >= 60 ? "Cukup" : "Perhatian",
      badgeCls: scorePct >= 80 ? "pill-teal" : scorePct >= 60 ? "pill-warn" : "pill-err",
      meterPct: scorePct,
      meterTone: scorePct >= 80 ? "" : scorePct >= 60 ? "tone-warn" : "tone-err",
    },
    {
      label: "FP / SC / Ad-Hoc",
      value: `${metrics.fpFlown}/${metrics.scFlown}/${metrics.adhocFlown}`,
      sub: `Selesai ${metrics.doneCount}, RTH ${metrics.rthCount}${metrics.holdCount ? `, Proses ${metrics.holdCount}` : ""}`,
      icon: UI_ICONS.plane,
      iconTone: "",
      badge: `${doneRate}% Sls`,
      badgeCls: "pill-muted",
      meterPct: doneRate,
      meterTone: "tone-slate",
    },
    {
      label: "Baterai <94%",
      value: metrics.batteryViolations,
      sub: battOk ? "Sesuai ambang aman" : "Perlu tindak lanjut",
      icon: UI_ICONS.battery,
      iconTone: battOk ? "tone-ok" : "tone-err",
      badge: battOk ? "Aman" : "Pelanggaran",
      badgeCls: battOk ? "pill-ok" : "pill-err",
      meterPct: battOk ? 100 : Math.min(100, metrics.batteryViolations * 20),
      meterTone: battOk ? "tone-ok" : "tone-err",
    },
    {
      label: "Deteksi AI",
      value: metrics.aiTotal,
      sub: `Api ${metrics.aiHotspot} | Keamanan ${metrics.aiSecurity}`,
      icon: UI_ICONS.radar,
      iconTone: metrics.aiHotspot > 0 ? "tone-warn" : "tone-teal",
      badge: metrics.aiHotspot > 0 ? `${metrics.aiHotspot} Api` : "Terkendali",
      badgeCls: metrics.aiHotspot > 0 ? "pill-warn" : "pill-teal",
      meterPct: metrics.aiTotal > 0 ? 100 : 0,
      meterTone: metrics.aiHotspot > 0 ? "tone-warn" : "",
    },
    {
      label: "Unit Online",
      value: `${online}/${docks.length}`,
      sub: devAlerts.length ? `${devAlerts.length} peringatan perangkat` : "Seluruh Dock & Relay aktif",
      icon: UI_ICONS.server,
      iconTone: devAlerts.length > 0 ? "tone-err" : "tone-ok",
      badge: devAlerts.length > 0 ? "Peringatan" : "Normal",
      badgeCls: devAlerts.length > 0 ? "pill-err" : "pill-ok",
      meterPct: onlinePct,
      meterTone: devAlerts.length > 0 ? "tone-err" : "tone-ok",
    },
  ];
  document.getElementById("kpi-strip").innerHTML = kpis.map((k) => `
    <article class="kpi-card">
      <div class="kpi-card-top">
        <span class="kpi-icon ${k.iconTone}">${k.icon}</span>
        <span class="status-pill ${k.badgeCls}">${escapeHtml(k.badge)}</span>
      </div>
      <div>
        <div class="kpi-label">${escapeHtml(k.label)}</div>
        <div class="kpi-value tabular-nums">${escapeHtml(k.value)}</div>
        <div class="kpi-sub">${escapeHtml(k.sub)}</div>
      </div>
      <div class="kpi-meter" aria-hidden="true"><div class="kpi-meter-fill ${k.meterTone}" style="width:${k.meterPct}%"></div></div>
    </article>
  `).join("");

  renderOverallAiBox(document.getElementById("overview-ai-box"), "overview");

  // Chart series per Dock (shows horizontal line at min 3 flights/day * days).
  const { start: chartStart, end: chartEnd, days } = getPeriodRange();
  const chartData = getDataInPeriod(chartStart, chartEnd);
  const minLine = MIN_FLIGHTS_PER_DAY * days;
  const series = docks.map((d) => {
    const msns = chartData.missions.filter((m) => m.dock_id === d.id && m.status !== "Suspend");
    return {
      label: d.site_code || d.fh2_project_name.slice(0, 6),
      sc: msns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "SECURITY_PATROL").length,
      fp: msns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "FIRE_PATROL").length,
      adhoc: msns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "AD_HOC").length,
      fail: msns.filter((m) => m.status === "Hold" || m.status === "Cancel").length,
    };
  });
  document.getElementById("chart-sub").textContent =
    `Garis merah putus-putus menunjukkan batas minimum ${MIN_FLIGHTS_PER_DAY} penerbangan/hari (${minLine} untuk ${days} hari per unit). Arahkan kursor atau tekan Tab pada batang untuk rincian.`;
  renderFlightsBarChart(document.getElementById("overview-chart"), series, minLine, `Min. ${minLine} (${MIN_FLIGHTS_PER_DAY}/hari)`);

  // Radar tindak lanjut
  const alerts = [...devAlerts.map((a) => ({ title: `${a.site}: ${a.device} Tidak Aktif`, detail: a.note, sev: "sev-err" }))];
  for (const d of docks) {
    const c = complianceMap.get(d.id);
    if (c && c.batteryViolations > 0) {
      alerts.push({ title: `${d.site_code}: Pelanggaran Baterai <94%`, detail: `${c.batteryViolations} penerbangan tercatat di bawah 94% pada ${state.date}.`, sev: "sev-err" });
    }
    if (c && c.deficitCount > 0) {
      alerts.push({ title: `${d.site_code}: Kurang ${c.deficitCount} penerbangan`, detail: `Realisasi ${c.effectiveFlown} dari target ${c.targetTotal} (${c.ikStatus}).`, sev: "sev-warn" });
    }
    if (d.current_battery_cycles >= 340) {
      alerts.push({ title: `${d.site_code}: Baterai ${d.current_battery_cycles}/400 cycle`, detail: `${400 - d.current_battery_cycles} cycle tersisa menuju penggantian.`, sev: d.current_battery_cycles >= 380 ? "sev-err" : "sev-warn" });
    }
    if (d.total_flight_hours >= 420) {
      alerts.push({ title: `${d.site_code}: Servis Basic ${d.total_flight_hours}/500 j`, detail: "Jadwalkan lockout dan inspeksi mekanik 6 bulan.", sev: d.total_flight_hours >= 480 ? "sev-err" : "sev-warn" });
    }
  }
  if (!alerts.length) {
    alerts.push({ title: "Operasional Normal", detail: "Tidak ada unit dengan peringatan kritis pada filter saat ini.", sev: "sev-ok" });
  }
  document.getElementById("radar-list").innerHTML = alerts.slice(0, 8).map((a) => `
    <li class="radar-item">
      <span class="radar-dot ${a.sev || "sev-warn"}" aria-hidden="true"></span>
      <div>
        <div style="font-size:13px;font-weight:600;line-height:1.3;">${escapeHtml(a.title)}</div>
        <div class="text-muted" style="font-size:12px;margin-top:2px;">${escapeHtml(a.detail)}</div>
      </div>
    </li>
  `).join("");
}

function renderCompliance(docks, complianceMap) {
  document.getElementById("compliance-title").textContent =
    `Evaluasi Kepatuhan (${state.horizon.toUpperCase()}) per Unit DJI Dock 3`;
  const tbody = document.getElementById("compliance-tbody");
  tbody.innerHTML = docks.map((d) => {
    const c = complianceMap.get(d.id);
    const inp = state.inputs.find((i) => i.dock_id === d.id && i.report_date === state.date) || {};
    const activityNote = inp.activity_note || c.ikStatus;
    const activityReason = inp.activity_reason || inp.non_compliance_reason_detail || "";
    const statusCls = c.ikStatus === "Patuh" ? "text-ok" : c.ikStatus === "Pelanggaran" ? "text-err" : "text-warn";
    return `<tr data-dock-id="${escapeHtml(d.id)}">
      <td><strong>${escapeHtml(d.site_code || d.fh2_project_name)}</strong><div class="text-muted" style="font-size:12px;">${escapeHtml(d.pt_name || "-")} | ${escapeHtml(d.region || "-")}</div></td>
      <td>${escapeHtml(c.fdrLevel)}</td>
      <td class="num">${c.targetTotal}</td>
      <td class="num">${c.fpFlown}</td>
      <td class="num">${c.scFlown}</td>
      <td class="num">${c.adhocFlown}</td>
      <td class="num"><strong>${c.effectiveFlown}</strong></td>
      <td class="num ${c.batteryViolations > 0 ? "text-err" : ""}">${c.batteryViolations}</td>
      <td>
        <div class="inline-reason-wrap">
          <span class="${statusCls}" style="font-size:11px;">Ref: ${escapeHtml(c.ikStatus)}</span>
          <input type="text" class="input inline-input js-activity-note" data-dock="${escapeHtml(d.id)}" value="${escapeHtml(activityNote)}" placeholder="Catatan kegiatan..." />
        </div>
      </td>
      <td>
        <div class="inline-reason-wrap">
          <input type="text" class="input inline-input js-activity-reason" data-dock="${escapeHtml(d.id)}" value="${escapeHtml(activityReason)}" placeholder="Input alasan jika ada..." />
          <button type="button" class="btn btn-sm js-save-activity" data-dock="${escapeHtml(d.id)}">Simpan</button>
        </div>
      </td>
      <td class="num"><strong>${c.scorePct}%</strong></td>
      <td style="font-size:12px;" class="text-muted">FDR ${c.breakdown.fdr} | Sls ${c.breakdown.completion} | Bat ${c.breakdown.battery} | Ck ${c.breakdown.checklist}</td>
    </tr>`;
  }).join("");
}

function fillDeviceHealthForm() {
  const sel = document.getElementById("dh-dock");
  const d = state.docks.find((x) => x.id === sel?.value);
  if (!d) return;
  document.getElementById("dh-flight-hours").value = d.total_flight_hours ?? 0;
  document.getElementById("dh-batt-cycles").value = d.current_battery_cycles ?? 0;
  const dockDays = computeActiveDays(d.dock_activated_at, d.dock_active_days, state.date);
  const droneDays = computeActiveDays(d.drone_activated_at, d.drone_active_days, state.date);
  document.getElementById("dh-dock-days").value = dockDays ?? "";
  document.getElementById("dh-drone-days").value = droneDays ?? "";
  document.getElementById("dh-next-date").value = d.device_maintenance_next_date || "";
  document.getElementById("dh-batt-note").value = d.battery_cycle_note || "";
  document.getElementById("dh-mnt-note").value = d.device_maintenance_note || "";
  document.getElementById("dh-dock-status").value = d.dock_active_status || (d.operational_status === "OFFLINE" ? "TIDAK_AKTIF" : d.operational_status === "MAINTENANCE" ? "MAINTENANCE" : "AKTIF");
  document.getElementById("dh-dock-note").value = d.dock_active_note || "";
  document.getElementById("dh-drone-status").value = d.drone_active_status || "AKTIF";
  document.getElementById("dh-drone-note").value = d.drone_active_note || "";
  document.getElementById("dh-relay-status").value = d.relay_present === false ? "TIDAK_TERPASANG" : (d.relay_active_status || "AKTIF");
  document.getElementById("dh-relay-note").value = d.relay_active_note || "";
}

function renderMaintenance(docks) {
  const fList = document.getElementById("maintenance-forecast-list");
  const mntQ = String(state.mntSearchQuery || "").trim().toLowerCase();
  const visibleDocks = mntQ
    ? docks.filter((d) =>
      `${d.site_code || ""} ${d.station_id || ""} ${d.fh2_project_name || ""} ${d.pt_name || ""}`
        .toLowerCase()
        .includes(mntQ),
    )
    : docks;
  fList.innerHTML = visibleDocks.map((d) => {
    const bPct = Math.min(100, Math.round(((d.current_battery_cycles || 0) / MAINTENANCE_LIMITS.batteryCycles) * 100));
    const hPct = Math.min(100, Math.round(((d.total_flight_hours || 0) / MAINTENANCE_LIMITS.basicHours) * 100));
    const bCls = (d.current_battery_cycles || 0) >= 380 ? "fill-err" : (d.current_battery_cycles || 0) >= 340 ? "fill-warn" : "";
    const hCls = (d.total_flight_hours || 0) >= 480 ? "fill-err" : (d.total_flight_hours || 0) >= 420 ? "fill-warn" : "";
    const dockDays = computeActiveDays(d.dock_activated_at, d.dock_active_days, state.date);
    const droneDays = computeActiveDays(d.drone_activated_at, d.drone_active_days, state.date);
    const nextDate = d.device_maintenance_next_date || "-";
    const dockStatus = d.dock_active_status || (d.operational_status === "OFFLINE" ? "TIDAK_AKTIF" : d.operational_status === "MAINTENANCE" ? "MAINTENANCE" : "AKTIF");
    const droneStatus = d.drone_active_status || "AKTIF";
    const relayStatus = d.relay_present === false ? "TIDAK_TERPASANG" : (d.relay_active_status || "AKTIF");
    return `<div class="asset-card">
      <div class="asset-card-head">
        <div>
          <strong>${escapeHtml(d.site_code || d.fh2_project_name)}</strong>
          <span class="text-muted" style="font-size:12px;"> (${escapeHtml(d.station_id || d.fh2_project_name)})</span>
        </div>
        <span class="text-muted" style="font-size:12px;">Proyeksi Maint.: <strong>${escapeHtml(nextDate)}</strong></span>
      </div>
      <div class="asset-device-pills">
        ${getDeviceStatusPill(dockStatus, "Dock")}
        ${getDeviceStatusPill(droneStatus, "Drone")}
        ${getDeviceStatusPill(relayStatus, "Relay")}
      </div>
      <div class="asset-metrics-grid">
        <div class="asset-metric-box"><div class="asset-metric-label">Jam Terbang Drone</div><div class="asset-metric-val">${d.total_flight_hours ?? 0} jam</div></div>
        <div class="asset-metric-box"><div class="asset-metric-label">Cycle Baterai</div><div class="asset-metric-val">${d.current_battery_cycles ?? 0} / 400</div></div>
        <div class="asset-metric-box"><div class="asset-metric-label">Hari Aktif Dock</div><div class="asset-metric-val">${dockDays !== null ? `${dockDays} hari` : "-"}</div></div>
        <div class="asset-metric-box"><div class="asset-metric-label">Hari Aktif Drone</div><div class="asset-metric-val">${droneDays !== null ? `${droneDays} hari` : "-"}</div></div>
      </div>
      <div class="asset-progress-grid">
        <div>
          <div class="progress-meta"><span>Cycle Baterai</span><span class="tabular-nums">${bPct}%</span></div>
          <div class="progress-track" title="Siklus baterai ${bPct}%"><div class="progress-fill ${bCls}" style="width:${bPct}%"></div></div>
        </div>
        <div>
          <div class="progress-meta"><span>Jam Terbang Basic (500 j)</span><span class="tabular-nums">${hPct}%</span></div>
          <div class="progress-track" title="Jam terbang Basic ${hPct}%"><div class="progress-fill ${hCls}" style="width:${hPct}%"></div></div>
        </div>
      </div>
      <div class="asset-notes">
        <div><strong>Device Maint.:</strong> ${escapeHtml(d.device_maintenance_note || "-")}</div>
        <div><strong>Baterai:</strong> ${escapeHtml(d.battery_cycle_note || "-")}</div>
        <div><strong>Status:</strong> Dock (${escapeHtml(d.dock_active_note || "-")}) | Drone (${escapeHtml(d.drone_active_note || "-")}) | Relay (${escapeHtml(d.relay_active_note || "-")})</div>
      </div>
    </div>`;
  }).join("") || `<div class="empty-state">Tidak ada unit yang cocok dengan pencarian.</div>`;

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

  const incQ = String(state.incidentSearchQuery || "").trim().toLowerCase();
  const visibleIncidents = incQ
    ? state.incidents.filter((inc) => {
      const site = dockMap.get(inc.dock_id)?.site_code || "";
      const dict = inc.dji_error_code ? DJI_ERROR_CODES[inc.dji_error_code] : null;
      return `${site} ${inc.dji_error_code || ""} ${inc.severity || ""} ${inc.summary || ""} ${dict?.meaning || ""} ${inc.corrective_action || ""}`
        .toLowerCase()
        .includes(incQ);
    })
    : state.incidents;

  document.getElementById("incidents-tbody").innerHTML = visibleIncidents.map((inc) => {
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
  }).join("") || `<tr><td colspan="7" class="empty-state">${incQ ? "Tidak ada insiden atau kode error yang cocok." : "Belum ada insiden atau error code tercatat."}</td></tr>`;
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

  // Daily table header & rows: Catatan Kegiatan + Alasan / Keterangan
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

    <div class="filter-toolbar-inline no-print">
      <select id="daily-status-filter" class="select" aria-label="Filter status misi harian">
        <option value="ALL" ${state.dailyStatusFilter === "ALL" ? "selected" : ""}>Semua Status</option>
        <option value="Selesai" ${state.dailyStatusFilter === "Selesai" ? "selected" : ""}>Selesai</option>
        <option value="RTH" ${state.dailyStatusFilter === "RTH" ? "selected" : ""}>RTH</option>
        <option value="Batal" ${state.dailyStatusFilter === "Batal" ? "selected" : ""}>Batal</option>
        <option value="ACTIVE" ${state.dailyStatusFilter === "ACTIVE" ? "selected" : ""}>Terjadwal / Berjalan</option>
      </select>
      <input id="daily-search-input" type="search" class="input" value="${escapeHtml(state.dailySearchQuery)}" placeholder="Cari rute / keterangan..." aria-label="Cari rute atau keterangan misi" />
    </div>

    ${(() => {
      const dq = String(state.dailySearchQuery || "").trim().toLowerCase();
      const filteredDailyMsns = dailyMsns.filter((m) => {
        const disp = getMissionDisplayStatus(m);
        if (state.dailyStatusFilter === "Selesai" && disp !== "Selesai") return false;
        if (state.dailyStatusFilter === "RTH" && disp !== "RTH") return false;
        if (state.dailyStatusFilter === "Batal" && disp !== "Batal") return false;
        if (state.dailyStatusFilter === "ACTIVE" && !["Terjadwal", "Persiapan", "Berjalan", "Hold"].includes(disp)) return false;
        if (dq) {
          const hay = `${m.route_code || ""} ${buildMissionRemarkId(m)} ${FUNGSI_LABELS[m.fungsi] || m.fungsi || ""} ${disp}`.toLowerCase();
          if (!hay.includes(dq)) return false;
        }
        return true;
      });
      const grouped = new Map();
      for (const m of filteredDailyMsns) {
        const dObj = state.docks.find((d) => d.id === m.dock_id);
        const stId = dObj?.station_id || dObj?.fh2_project_name || dObj?.site_code || "Tanpa Station ID";
        if (!grouped.has(stId)) grouped.set(stId, []);
        grouped.get(stId).push(m);
      }
      const stationEntries = Array.from(grouped.entries()).sort(([a], [b]) => a.localeCompare(b));
      if (!stationEntries.length) {
        return `<div class="table-wrap">
          <table class="kpn-table">
            <tbody>
              <tr><td class="empty-state">${dailyMsns.length ? "Tidak ada misi yang cocok dengan filter status/pencarian." : `Tidak ada log misi pada tanggal ${escapeHtml(state.date)}.`}</td></tr>
            </tbody>
          </table>
        </div>`;
      }
      const batchBtn = stationEntries.length > 1
        ? `<div style="display:flex;justify-content:flex-end;margin-bottom:8px;">
            <button type="button" class="btn btn-primary btn-sm js-gen-all-daily-ai">Generate Semua AI Harian (${stationEntries.length} Station)</button>
          </div>`
        : "";
      return batchBtn + stationEntries.map(([stId, rawMsns]) => {
        const msns = [...rawMsns].sort((a, b) => {
          const ta = String(a.start_time || "").trim() || (a.started_at ? String(a.started_at).slice(11, 19) : "99:99:99");
          const tb = String(b.start_time || "").trim() || (b.started_at ? String(b.started_at).slice(11, 19) : "99:99:99");
          if (ta !== tb) return ta.localeCompare(tb);
          return String(a.mission_id || "").localeCompare(String(b.mission_id || ""));
        });
        const dObj = docks.find((d) => (d.station_id || d.fh2_project_name || d.site_code) === stId)
          || state.docks.find((d) => (d.station_id || d.fh2_project_name || d.site_code) === stId);
        const stDocks = dObj ? [dObj] : [];
        const stCmap = dObj ? new Map([[dObj.id, complianceMap.get(dObj.id) || computeComplianceByDock([dObj]).get(dObj.id)]]) : new Map();
        const stMetrics = dObj ? buildMetricsPayload(stDocks, stCmap, {
          scope: "unit",
          horizon: "daily",
          dockId: dObj.id,
          unitLabel: `Station ID ${stId}`,
        }) : null;
        const savedAi = dObj
          ? state.aiReports.find((r) => r.dock_id === dObj.id && r.horizon === "daily" && r.period_start === state.date)
          : null;
        const stAnalysis = savedAi || (stMetrics ? buildRuleBasedAnalysis(stMetrics) : null);
        const engineBadge = savedAi
          ? (savedAi.engine === "LLM_GEMINI" ? "Analisis AI (Gemini)" : savedAi.engine === "LLM_OPENAI" ? "Analisis AI (OpenAI)" : "Analisis Tersimpan (Rule-Based)")
          : "Analisis Otomatis (Rule-Based)";
        const tsWib = savedAi?.generated_at ? ` | ${formatWib(savedAi.generated_at)}` : "";
        const stFindings = (stAnalysis?.key_findings_json || []).map((f) => `<li>${escapeHtml(f)}</li>`).join("");
        const stActions = (stAnalysis?.action_items_json || []).map((a) => `<li>${escapeHtml(a)}</li>`).join("");
        const isStLlm = savedAi && (savedAi.engine === "LLM_GEMINI" || savedAi.engine === "LLM_OPENAI");
        const stAiHtml = stAnalysis ? `
          <div class="ai-box" style="margin-top:10px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
              <div class="ai-box-meta" style="margin:0;">
                <span class="ai-engine-badge ${isStLlm ? "" : "is-fallback"}">${UI_ICONS.spark}<span>${escapeHtml(engineBadge)}</span></span>
                <span class="text-muted tabular-nums" style="font-size:11px;font-weight:500;">${escapeHtml(stId)}${escapeHtml(tsWib)}</span>
              </div>
              ${dObj ? `<button type="button" class="btn btn-sm no-print js-gen-unit-ai" data-dock-id="${escapeHtml(dObj.id)}" data-station-id="${escapeHtml(stId)}">Generate / Regenerate AI</button>` : ""}
            </div>
            <p style="margin:4px 0 10px;">${escapeHtml(stAnalysis.what_happened)}</p>
            <div class="ai-cols">
              <div class="ai-subcard is-findings">
                <div class="ai-subcard-title">${UI_ICONS.alert}<span>Temuan Utama &amp; Pola Masalah</span></div>
                <ul>${stFindings}</ul>
              </div>
              <div class="ai-subcard">
                <div class="ai-subcard-title">${UI_ICONS.check}<span>Rencana Tindak Lanjut Kami</span></div>
                <ul>${stActions}</ul>
              </div>
            </div>
          </div>` : "";
        return `
        <div style="margin-bottom:20px;">
          <h3 style="margin:6px 0 8px;font-size:14px;">Station ID: ${escapeHtml(stId)} <span class="text-muted" style="font-weight:400;">(${msns.length} misi)</span></h3>
          <div class="table-wrap">
            <table class="kpn-table">
              <thead>
                <tr>
                  <th rowspan="2">No</th>
                  <th rowspan="2">Waktu</th>
                  <th rowspan="2">Fungsi</th>
                  <th rowspan="2">Durasi (Min)</th>
                  <th rowspan="2">Rute</th>
                  <th rowspan="2">Jarak (km)</th>
                  <th rowspan="2">ALT (m)</th>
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
                ${msns.map((m, i) => {
                  const detCount = dailyDets.filter((x) => x.mission_id === m.mission_id).length;
                  const battErr = typeof m.takeoff_battery_pct === "number" && m.takeoff_battery_pct < 94;
                  const ketText = buildMissionRemarkId(m);
                  return `<tr>
                    <td class="num">${i + 1}</td>
                    <td class="tabular-nums">${escapeHtml(m.start_time || "-")} - ${escapeHtml(m.end_time || "-")}</td>
                    <td>${escapeHtml(FUNGSI_LABELS[m.fungsi] || m.fungsi)}</td>
                    <td class="num">${m.duration_min ?? "-"}</td>
                    <td>${escapeHtml(m.route_code || "-")}</td>
                    <td class="num">${m.distance_km ?? "-"}</td>
                    <td class="num">${m.altitude_m ?? "-"}</td>
                    <td>${escapeHtml(getMissionDisplayStatus(m))}</td>
                    <td class="num ${battErr ? "text-err" : ""}">${m.takeoff_battery_pct ?? "-"}</td>
                    <td class="num">${m.landing_battery_pct ?? "-"}</td>
                    <td class="num">${detCount}</td>
                    <td>${escapeHtml(ketText)}</td>
                  </tr>`;
                }).join("")}
              </tbody>
            </table>
          </div>
          ${stAiHtml}
        </div>`;
      }).join("");
    })()}

    <div>
      <h3 style="margin:6px 0 8px;font-size:14px;">Status Perangkat, Maintenance &amp; Catatan Kegiatan (${escapeHtml(state.date)})</h3>
      <div class="table-wrap">
        <table class="kpn-table" style="min-width:780px;">
          <thead>
            <tr>
              ${docks.length > 1 ? `<th>PT</th>` : ""}
              <th>Unit</th>
              <th>Status Dock / Drone / Relay</th>
              <th>Target FDR</th>
              <th>Realisasi</th>
              <th>Catatan Kegiatan</th>
              <th>Alasan / Keterangan</th>
              <th>Skor</th>
              <th>Catatan Device Maintenance</th>
            </tr>
          </thead>
          <tbody>
            ${docks.map((d) => {
              const c = complianceMap.get(d.id);
              const inp = state.inputs.find((i) => i.dock_id === d.id && i.report_date === state.date) || {};
              const mLatest = dailyMnt.find((x) => x.dock_id === d.id);
              const actNote = inp.activity_note || c.ikStatus;
              const actReason = inp.activity_reason || inp.non_compliance_reason_detail || "-";
              const devStatus = `D:${d.dock_active_status || d.operational_status} | Dr:${d.drone_active_status || "AKTIF"} | R:${d.relay_present === false ? "N/A" : (d.relay_active_status || "AKTIF")}`;
              return `<tr>
                ${docks.length > 1 ? `<td>${escapeHtml(d.pt_name || "-")}</td>` : ""}
                <td><strong>${escapeHtml(d.site_code || d.fh2_project_name)}</strong></td>
                <td style="font-size:11px;">${escapeHtml(devStatus)}</td>
                <td>${escapeHtml(c.fdrLevel)} (min. ${c.targetTotal})</td>
                <td class="num">${c.effectiveFlown} (FP ${c.fpFlown}, SC ${c.scFlown}, AdH ${c.adhocFlown})</td>
                <td>${escapeHtml(actNote)}</td>
                <td>${escapeHtml(actReason)}</td>
                <td class="num"><strong>${c.scorePct}%</strong></td>
                <td>${escapeHtml(d.device_maintenance_note || (mLatest ? `${mLatest.tier}: ${mLatest.summary}` : `Baterai ${d.current_battery_cycles}/400 cycle, ${d.total_flight_hours} jam`))}</td>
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
                <tr><th>Tilt / ALT / Kec.</th><td class="tabular-nums">${det.tilt_deg ?? -35} deg / ${det.altitude_m ?? 120} m / ${det.speed_ms ?? 10} m/s</td></tr>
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
  renderOverallAiBox(document.getElementById("reports-ai-box"), "reports");

  // Page 2 Leaflet Map rendering (safe if CDN blocked or offline).
  initDailyMap(docks, dailyDets);

  // Weekly / Monthly / 2-Monthly / Yearly Report Table
  const periodData = getDataInPeriod(start, end);
  const wRows = aggregateWeeklyRows(docks, periodData.missions, periodData.detections, periodData.inputs, complianceMap);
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
            <th rowspan="2">PT</th>
            <th rowspan="2">Site</th>
            <th colspan="4">Flights</th>
            <th colspan="6">Completion</th>
            <th colspan="5">AI Detections</th>
            <th colspan="5">Confirmed Cases</th>
            <th colspan="3">Evaluasi Kegiatan</th>
            <th rowspan="2">Remarks / Perangkat</th>
          </tr>
          <tr>
            <th>Total</th><th>SC</th><th>FP</th><th>Ad-Hoc</th>
            <th>Done</th><th>%</th><th>RTH</th><th>%</th><th>Cancel</th><th>%</th>
            <th>&gt;90C</th><th>Veh</th><th>Boat</th><th>Hum</th><th>Tot</th>
            <th>&gt;90C</th><th>Veh</th><th>Boat</th><th>Hum</th><th>Tot</th>
            <th>Catatan Kegiatan</th><th>Alasan / Keterangan</th><th>Skor</th>
          </tr>
        </thead>
        <tbody>
          ${wRows.map((r) => `<tr>
            <td>${escapeHtml(r.ptName || r.dock?.pt_name || "-")}</td>
            <td><strong>${escapeHtml(r.site)}</strong></td>
            <td class="num">${r.total}</td><td class="num">${r.security}</td><td class="num">${r.hotspot}</td><td class="num">${r.adhoc}</td>
            <td class="num">${r.done}</td><td class="num">${r.donePct}%</td><td class="num">${r.rth}</td><td class="num">${r.rthPct}%</td><td class="num">${r.cancel}</td><td class="num">${r.cancelPct}%</td>
            <td class="num">${r.aiTemp}</td><td class="num">${r.aiVehicle}</td><td class="num">${r.aiBoat}</td><td class="num">${r.aiHuman}</td><td class="num"><strong>${r.aiTotal}</strong></td>
            <td class="num">${r.confTemp}</td><td class="num">${r.confVehicle}</td><td class="num">${r.confBoat}</td><td class="num">${r.confHuman}</td><td class="num"><strong>${r.confTotal}</strong></td>
            <td>${escapeHtml(r.activityNote)}</td>
            <td>${escapeHtml(r.activityReason || "-")}</td>
            <td class="num"><strong>${r.scorePct}%</strong></td>
            <td>${escapeHtml(r.remarks)}<div class="text-muted" style="font-size:11px;">${escapeHtml(r.deviceStatusSummary)}</div></td>
          </tr>`).join("")}
        </tbody>
        <tfoot>
          <tr>
            <td>-</td>
            <td>Total</td>
            <td class="num">${totFlights}</td><td class="num">${sum("security")}</td><td class="num">${sum("hotspot")}</td><td class="num">${sum("adhoc")}</td>
            <td class="num">${sum("done")}</td><td class="num">${totFlights ? Math.round((sum("done") / totFlights) * 100) : 0}%</td>
            <td class="num">${sum("rth")}</td><td class="num">${totFlights ? Math.round((sum("rth") / totFlights) * 100) : 0}%</td>
            <td class="num">${sum("cancel")}</td><td class="num">${totFlights ? Math.round((sum("cancel") / totFlights) * 100) : 0}%</td>
            <td class="num">${sum("aiTemp")}</td><td class="num">${sum("aiVehicle")}</td><td class="num">${sum("aiBoat")}</td><td class="num">${sum("aiHuman")}</td><td class="num">${sum("aiTotal")}</td>
            <td class="num">${sum("confTemp")}</td><td class="num">${sum("confVehicle")}</td><td class="num">${sum("confBoat")}</td><td class="num">${sum("confHuman")}</td><td class="num">${sum("confTotal")}</td>
            <td>-</td><td>-</td><td class="num">${metrics.avgScorePct}%</td>
            <td>-</td>
          </tr>
        </tfoot>
      </table>
    </div>
  `;
  renderAiBox(document.getElementById("report-weekly-ai"), analysis);

  // Region Head Weekly Email Preview
  renderRegionEmailTab();

  // WhatsApp Lapsit
  document.getElementById("wa-preview").textContent = buildWhatsAppLapsit({
    title: `Lapsit ${state.horizon} DJI Dock 3`,
    periodLabel: `${start} s.d. ${end}`,
    scopeLabel: `${docks.length} unit (${state.region === "ALL" ? "Semua Region" : state.region})`,
    metrics,
    analysis,
  });
}

function renderRegionEmailTab() {
  const regionSel = document.getElementById("rh-region");
  if (!regionSel) return;
  const region = state.emailRegion || regionSel.value;
  regionSel.value = region;

  const head = state.regionHeads.find((h) => h.region === region) || { region, head_name: "", head_email: "", cc_emails: "" };
  document.getElementById("rh-name").value = head.head_name || "";
  document.getElementById("rh-email").value = head.head_email || "";
  document.getElementById("rh-cc").value = head.cc_emails || "";

  const dt = new Date(`${state.date}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() - 6);
  const rawWStart = dt.toISOString().slice(0, 10);
  const wStart = rawWStart < DATA_START_DATE ? DATA_START_DATE : rawWStart;
  const periodLabel = `${wStart} s.d. ${state.date}`;

  const regionDocks = state.docks.filter((d) => d.region === region);
  const regionCmap = computeComplianceByDock(regionDocks);
  const regionPeriod = getDataInPeriod(wStart, state.date);
  const regionRows = aggregateWeeklyRows(regionDocks, regionPeriod.missions, regionPeriod.detections, regionPeriod.inputs, regionCmap);
  const regionMetrics = buildMetricsPayload(regionDocks, regionCmap, {
    scope: "region",
    horizon: "weekly",
    unitLabel: region,
  });
  const regionAnalysis = state.cachedRegionEmailAnalysis[region] || buildRuleBasedAnalysis(regionMetrics);

  const emailPkg = buildRegionHeadEmail({
    region,
    head,
    periodLabel,
    rows: regionRows,
    analysis: regionAnalysis,
  });
  state.lastEmailPackage = { ...emailPkg, region, periodLabel };
  document.getElementById("email-subject-preview").textContent = emailPkg.subject;
  document.getElementById("region-email-preview").innerHTML = emailPkg.htmlBody;
  document.getElementById("btn-mailto-region").setAttribute("href", emailPkg.mailtoUrl);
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

  const airdataBody = document.getElementById("airdata-tbody");
  if (airdataBody) {
    airdataBody.innerHTML = state.docks.map((d) => `
      <tr>
        <td><strong>${escapeHtml(d.site_code || "-")}</strong></td>
        <td class="tabular-nums text-muted" style="font-size:12px;">${escapeHtml(d.station_id || d.fh2_project_name)}</td>
        <td><input type="text" class="input inline-input js-airdata-label" data-dock="${escapeHtml(d.id)}" value="${escapeHtml(d.airdata_pilot_label || "")}" placeholder="email/nama akun pilot AirData" /></td>
        <td>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
            <input type="checkbox" class="js-airdata-enabled" data-dock="${escapeHtml(d.id)}" ${d.airdata_sync_enabled ? "checked" : ""} />
            <span>${d.airdata_sync_enabled ? "Forwarding Aktif" : "Belum Aktif"}</span>
          </label>
        </td>
        <td><button type="button" class="btn btn-sm js-save-airdata" data-dock="${escapeHtml(d.id)}">Simpan</button></td>
      </tr>
    `).join("") || `<tr><td colspan="5" class="empty-state">Belum ada unit DJI Dock 3.</td></tr>`;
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
    <thead><tr><th>Waktu (WIB)</th><th>Sumber / Aksi</th><th>Status</th><th>Detail</th></tr></thead>
    <tbody>${rows.slice(0, 25).map((r) => `<tr><td class="tabular-nums">${escapeHtml(formatWib(r.time))}</td><td>${escapeHtml(r.type)}</td><td>${escapeHtml(r.status)}</td><td>${escapeHtml(r.desc || "-")}</td></tr>`).join("")}</tbody>
  </table>`;
}

function buildLocalChatReply(question, docks) {
  const { end } = getPeriodRange();
  const periodData = getDataInPeriod(DATA_START_DATE, end);
  const dockIds = new Set(docks.map((d) => d.id));
  const msns = periodData.missions.filter((m) => dockIds.has(m.dock_id) && m.status !== "Suspend");
  const dets = periodData.detections.filter((x) => dockIds.has(x.dock_id));
  const done = msns.filter((m) => m.status === "Selesai").length;
  const rth = msns.filter((m) => m.status === "RTH").length;
  const cancel = msns.filter((m) => m.status === "Cancel").length;
  const issues = summarizeMissionIssues(periodData.missions.filter((m) => dockIds.has(m.dock_id)));
  const finalCnt = done + rth + cancel;
  const pct = finalCnt > 0 ? Math.round((done / finalCnt) * 100) : 0;
  const q = String(question || "").toLowerCase();

  const lines = [
    `**Periode Data:** ${DATA_START_DATE} s.d. ${end} (${docks.length} unit DJI Dock 3)`,
    `Total misi aktif: **${msns.length}** (${done} selesai, ${rth} RTH, ${cancel} batal; rasio selesai **${pct}%**; ${dets.length} deteksi AI).`,
  ];

  if (/region|wilayah|banding/.test(q)) {
    const regMap = new Map();
    for (const d of docks) {
      const reg = d.region || "-";
      if (!regMap.has(reg)) regMap.set(reg, { units: 0, total: 0, selesai: 0, rth: 0, batal: 0 });
      const r = regMap.get(reg);
      const uMsns = msns.filter((m) => m.dock_id === d.id);
      r.units += 1;
      r.total += uMsns.length;
      r.selesai += uMsns.filter((m) => m.status === "Selesai").length;
      r.rth += uMsns.filter((m) => m.status === "RTH").length;
      r.batal += uMsns.filter((m) => m.status === "Cancel").length;
    }
    lines.push("\n**Perbandingan per Region:**");
    for (const [reg, r] of regMap.entries()) {
      lines.push(`- **${reg}** (${r.units} unit): ${r.total} misi, ${r.selesai} selesai, ${r.rth} RTH, ${r.batal} batal`);
    }
  } else if (/baterai|cycle|servis|maintenance|jam terbang/.test(q)) {
    const sorted = [...docks].sort((a, b) => (b.current_battery_cycles || 0) - (a.current_battery_cycles || 0));
    lines.push("\n**Kondisi Baterai & Jam Terbang (diurutkan cycle tertinggi):**");
    for (const d of sorted.slice(0, 6)) {
      lines.push(`- **${d.site_code || d.fh2_project_name}**: ${d.current_battery_cycles ?? "-"}/400 cycle, ${d.total_flight_hours ?? "-"}/500 jam terbang`);
    }
  } else if (/batal|rth|kendala|masalah|error|gagal/.test(q) && issues.length) {
    lines.push("\n**Kendala Teratas:**");
    for (const iss of issues.slice(0, 6)) {
      lines.push(`- **${iss.count}x** ${iss.reason}${iss.routes?.length ? ` (rute: ${iss.routes.slice(0, 4).join(", ")})` : ""}`);
    }
  } else {
    lines.push("\n**Ringkasan per Unit:**");
    for (const d of docks.slice(0, 10)) {
      const u = msns.filter((m) => m.dock_id === d.id);
      lines.push(`- **${d.site_code || d.fh2_project_name}**: ${u.length} misi (${u.filter((m) => m.status === "Selesai").length} selesai, ${u.filter((m) => m.status === "RTH").length} RTH, ${u.filter((m) => m.status === "Cancel").length} batal)`);
    }
  }
  lines.push("\n*(Ringkasan lokal dari data yang sudah dimuat di browser. Deploy Edge Function `ai-chat` untuk analisis bebas penuh dengan Gemini.)*");
  return lines.join("\n");
}

function renderChat(docks) {
  const badge = document.getElementById("chat-scope-badge");
  const { end } = getPeriodRange();
  if (badge) {
    const scopeTxt = state.region !== "ALL" ? ` | ${state.region}` : "";
    badge.textContent = `Rentang: ${DATA_START_DATE} s.d. ${end}${scopeTxt} (${docks.length} unit)`;
  }
  const box = document.getElementById("chat-messages");
  if (!box) return;
  if (!state.chatMessages.length) {
    box.innerHTML = `<div class="chat-msg assistant">
      <div class="chat-msg-meta">
        <span class="chat-avatar-badge">${UI_ICONS.spark}</span>
        <span>Asisten Analis Data</span>
        <span class="status-pill pill-teal">Siap</span>
      </div>
      <div class="chat-msg-body"><p>Halo, saya siap membantu menganalisis data operasional <strong>DJI Dock 3</strong> dari database sejak <strong>${DATA_START_DATE}</strong>. Silakan pilih contoh pertanyaan di atas atau ketik pertanyaan Anda sendiri.</p></div>
    </div>`;
    return;
  }
  box.innerHTML = state.chatMessages.map((msg) => {
    const isUser = msg.role === "user";
    if (isUser) {
      return `<div class="chat-msg user">
        <div class="chat-msg-meta">Anda | ${escapeHtml(formatWib(msg.at))}</div>
        <div class="chat-msg-body"><p>${escapeHtml(msg.content).replace(/\n/g, "<br/>")}</p></div>
      </div>`;
    }
    const isLlm = msg.engine === "LLM_GEMINI" || msg.engine === "LLM_OPENAI";
    const engineLabel = msg.engine === "LLM_GEMINI" ? "Gemini" : msg.engine === "LLM_OPENAI" ? "OpenAI" : "Analisis Lokal";
    return `<div class="chat-msg assistant">
      <div class="chat-msg-meta">
        <span class="chat-avatar-badge">${UI_ICONS.spark}</span>
        <span class="status-pill ${isLlm ? "pill-teal" : "pill-muted"}">${engineLabel}</span>
        <span class="tabular-nums">${escapeHtml(formatWib(msg.at))}</span>
      </div>
      <div class="chat-msg-body">${formatChatMarkdown(msg.content)}</div>
    </div>`;
  }).join("") + (state.chatBusy
    ? `<div class="chat-msg assistant"><div class="chat-msg-meta"><span class="chat-avatar-badge">${UI_ICONS.spark}</span><span class="status-pill pill-teal">Menganalisis database...</span></div><div class="chat-msg-body"><p>Mohon tunggu sebentar, kami sedang membaca dan menghitung data terkait.</p></div></div>`
    : "");
  box.scrollTop = box.scrollHeight;
}

async function handleChatSend(rawQuestion) {
  const question = String(rawQuestion || "").trim();
  if (!question || state.chatBusy) return;
  const inputEl = document.getElementById("chat-input");
  const sendBtn = document.getElementById("btn-chat-send");
  if (inputEl) inputEl.value = "";

  const historyPayload = state.chatMessages.slice(-8).map((m) => ({ role: m.role, content: m.content }));
  state.chatMessages.push({ role: "user", content: question, at: new Date().toISOString() });
  state.chatBusy = true;
  if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = "Menganalisis..."; }
  renderChat(getFilteredDocks());

  const { end } = getPeriodRange();
  const docks = getFilteredDocks();
  try {
    const res = await sendAiChatMessage({
      question,
      history: historyPayload,
      periodStart: DATA_START_DATE,
      periodEnd: end,
      region: state.region,
      dockId: state.dockId,
    }, state.liveMode);

    if (res?.reply) {
      state.chatMessages.push({
        role: "assistant",
        content: res.reply,
        engine: res.engine || "LLM_GEMINI",
        at: res.generated_at || new Date().toISOString(),
      });
    } else {
      state.chatMessages.push({
        role: "assistant",
        content: buildLocalChatReply(question, docks),
        engine: "LOCAL_ANALYTICS",
        at: new Date().toISOString(),
      });
    }
    saveChatHistory(state.chatMessages);
  } finally {
    state.chatBusy = false;
    if (sendBtn) { sendBtn.disabled = false; sendBtn.textContent = "Kirim"; }
    renderChat(getFilteredDocks());
  }
}

function renderAll() {
  const meta = VIEW_META[state.view];
  document.getElementById("page-title").textContent = meta.title;
  document.getElementById("page-sub").textContent = meta.sub;

  ["overview", "inputs", "compliance", "maintenance", "chat", "reports", "admin"].forEach((v) => {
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
  ["daily-pkg", "weekly-tbl", "region-email", "whatsapp"].forEach((t) => {
    const tabEl = document.getElementById(`rtab-${t}`);
    if (tabEl) tabEl.classList.toggle("hidden", state.reportTab !== t);
  });

  const dot = document.getElementById("mode-dot");
  const label = document.getElementById("mode-label");
  const lastUpdEl = document.getElementById("last-updated-label");
  if (state.liveMode) {
    dot.className = "status-dot dot-ok";
    label.textContent = `Live Supabase (${state.profile?.role || "TIM_ANALIS"})`;
    if (lastUpdEl) {
      const ts = getLatestSyncTimestamp();
      lastUpdEl.textContent = ts ? `Data ditarik terakhir: ${formatWib(ts)}` : "Data ditarik terakhir: belum ada sync";
    }
  } else {
    dot.className = "status-dot dot-warn";
    label.textContent = "Mode Preview (Data Ilustratif)";
    if (lastUpdEl) {
      lastUpdEl.textContent = "Data ditarik terakhir: Preview Ilustratif";
    }
  }

  document.getElementById("session-summary").textContent = state.session
    ? `${state.profile?.full_name || state.session.user.email} (${state.profile?.role || "TIM_ANALIS"})`
    : "Mode: Preview Ilustratif";
  document.getElementById("btn-auth-toggle").textContent = state.session ? "Keluar" : "Masuk Akun Tim";

  const docks = getFilteredDocks();
  const complianceMap = computeComplianceByDock(docks);

  if (state.view === "overview") {
    const metrics = buildMetricsPayload(docks, complianceMap);
    renderOverview(docks, complianceMap, metrics);
  } else if (state.view === "compliance") {
    renderCompliance(docks, complianceMap);
  } else if (state.view === "maintenance") {
    renderMaintenance(docks);
    fillDeviceHealthForm();
  } else if (state.view === "chat") {
    renderChat(docks);
  } else if (state.view === "reports") {
    const metrics = buildMetricsPayload(docks, complianceMap);
    const analysis = state.cachedAnalysis || buildRuleBasedAnalysis(metrics);
    renderReports(docks, complianceMap, metrics, analysis);
  } else if (state.view === "admin") {
    renderAdmin();
  }
}

async function refreshLiveIfAuthed() {
  if (!isSupabaseReady()) return;
  state.liveLoading = true;
  state.liveError = "";
  setGlobalStatus("loading", "Memuat data terbaru dari Supabase...");
  try {
    const { session, profile } = await getSessionAndProfile();
    state.session = session;
    state.profile = profile;
    if (session) {
      if (!state.liveMode && state.date === "2026-12-16") {
        const wibToday = new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Jakarta",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date());
        state.date = wibToday;
        state.horizon = "monthly";
        const filterDateEl = document.getElementById("filter-date");
        if (filterDateEl) filterDateEl.value = wibToday;
      }
      const { end } = getPeriodRange();
      const live = await loadLiveDataset(DATA_START_DATE, end);
      state.docks = live.docks;
      state.missions = live.missions;
      state.detections = live.detections;
      state.inputs = live.inputs;
      state.maintenance = live.maintenance;
      state.incidents = live.incidents;
      state.auditLogs = live.auditLogs;
      state.syncRuns = live.syncRuns;
      if (live.regionHeads && live.regionHeads.length) state.regionHeads = live.regionHeads;
      state.aiReports = live.aiReports || [];
      state.lastFetchedAt = new Date().toISOString();
      state.liveMode = true;
    }
    setGlobalStatus("hidden");
  } catch (err) {
    state.liveError = err?.message || "Koneksi Supabase bermasalah.";
    setGlobalStatus("error", `Gagal memuat data live dari Supabase (${state.liveError}). Menampilkan data terakhir/preview.`);
    if (!state.lastFetchedAt) state.liveMode = false;
  } finally {
    state.liveLoading = false;
  }
}

function wireEvents() {
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.view = btn.dataset.view;
      persistPrefs();
      document.getElementById("sidebar").classList.remove("mobile-open");
      document.getElementById("btn-mobile-menu").setAttribute("aria-expanded", "false");
      renderAll();
      window.scrollTo({ top: 0 });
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
      persistPrefs();
      await refreshLiveIfAuthed();
      renderAll();
    });
  });

  document.getElementById("filter-date").addEventListener("change", async (e) => {
    state.date = e.target.value || state.date;
    state.cachedAnalysis = null;
    persistPrefs();
    await refreshLiveIfAuthed();
    renderAll();
  });

  document.getElementById("filter-region").addEventListener("change", (e) => {
    state.region = e.target.value;
    state.cachedAnalysis = null;
    persistPrefs();
    populateSelects();
    renderAll();
  });

  document.getElementById("filter-dock").addEventListener("change", (e) => {
    state.dockId = e.target.value;
    state.cachedAnalysis = null;
    persistPrefs();
    renderAll();
  });

  document.querySelectorAll(".subtab[data-rtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.reportTab = btn.dataset.rtab;
      persistPrefs();
      renderAll();
    });
  });

  // Global Retry button when Supabase live fetch fails
  document.getElementById("btn-retry-live")?.addEventListener("click", async () => {
    await refreshLiveIfAuthed();
    populateSelects();
    fillDockMetadataForm();
    fillDeviceHealthForm();
    renderAll();
  });

  // Quick search inputs for Maintenance & HMS
  document.getElementById("mnt-search")?.addEventListener("input", (e) => {
    state.mntSearchQuery = e.target.value || "";
    renderMaintenance(getFilteredDocks());
  });
  document.getElementById("incident-search")?.addEventListener("input", (e) => {
    state.incidentSearchQuery = e.target.value || "";
    renderMaintenance(getFilteredDocks());
  });

  // Delegated listeners for Daily Report status filter & search
  document.addEventListener("change", (e) => {
    if (e.target && e.target.id === "daily-status-filter") {
      state.dailyStatusFilter = e.target.value || "ALL";
      renderAll();
    }
  });
  document.addEventListener("input", (e) => {
    if (e.target && e.target.id === "daily-search-input") {
      const val = e.target.value || "";
      const pos = e.target.selectionStart;
      state.dailySearchQuery = val;
      renderAll();
      const restored = document.getElementById("daily-search-input");
      if (restored) {
        restored.focus();
        if (typeof pos === "number") restored.setSelectionRange(pos, pos);
      }
    }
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
  document.getElementById("btn-sync-fh2").addEventListener("click", async (e) => {
    if (!state.liveMode) {
      showFeedback("sync-feedback", "Login akun Supabase dan deploy Edge Function fh2-sync terlebih dahulu untuk sinkronisasi live.", true);
      return;
    }
    const btn = e.currentTarget;
    const origText = btn.textContent;
    const fb = document.getElementById("sync-feedback");
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner" aria-hidden="true"></span>Menyinkronkan...`;
    if (fb) {
      fb.classList.remove("hidden", "error");
      fb.classList.add("info");
      fb.innerHTML = `<span class="spinner" aria-hidden="true"></span>Menarik project, device state, rute, misi, dan deteksi AI dari FlightHub 2...`;
    }
    try {
      const out = await triggerFh2Sync();
      const warnCount = Array.isArray(out?.warnings) ? out.warnings.length : 0;
      const warnMsg = warnCount ? ` | Peringatan (${warnCount}): ${out.warnings.slice(0, 2).join("; ")}` : "";
      if (fb) fb.classList.remove("info");
      showFeedback(
        "sync-feedback",
        `Sinkronisasi selesai: ${out?.projects ?? 0} project, ${out?.missionsSynced ?? 0} misi, ${out?.alertsSynced ?? 0} deteksi AI.${warnMsg}`,
        warnCount > 0,
      );
      await refreshLiveIfAuthed();
      populateSelects();
      renderAll();
    } catch (err) {
      if (fb) fb.classList.remove("info");
      showFeedback("sync-feedback", `Sync gagal: ${err.message}`, true);
    } finally {
      btn.disabled = false;
      btn.textContent = origText;
    }
  });

  // Device Maintenance & Dock/Drone/Relay status form
  document.getElementById("dh-dock")?.addEventListener("change", fillDeviceHealthForm);
  document.getElementById("form-device-health")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("dh-dock").value;
    const dockDaysRaw = document.getElementById("dh-dock-days").value;
    const droneDaysRaw = document.getElementById("dh-drone-days").value;
    const relayStatus = document.getElementById("dh-relay-status").value;
    const patch = {
      total_flight_hours: Number(document.getElementById("dh-flight-hours").value || 0),
      current_battery_cycles: Number(document.getElementById("dh-batt-cycles").value || 0),
      dock_active_days: dockDaysRaw === "" ? null : Number(dockDaysRaw),
      drone_active_days: droneDaysRaw === "" ? null : Number(droneDaysRaw),
      device_maintenance_next_date: document.getElementById("dh-next-date").value || null,
      battery_cycle_note: document.getElementById("dh-batt-note").value.trim(),
      device_maintenance_note: document.getElementById("dh-mnt-note").value.trim(),
      dock_active_status: document.getElementById("dh-dock-status").value,
      dock_active_note: document.getElementById("dh-dock-note").value.trim(),
      drone_active_status: document.getElementById("dh-drone-status").value,
      drone_active_note: document.getElementById("dh-drone-note").value.trim(),
      relay_present: relayStatus !== "TIDAK_TERPASANG",
      relay_active_status: relayStatus,
      relay_active_note: document.getElementById("dh-relay-note").value.trim(),
    };
    try {
      if (state.liveMode) await updateDockMetadata(id, patch);
      const target = state.docks.find((d) => d.id === id);
      if (target) Object.assign(target, patch);
      showFeedback("dh-feedback", state.liveMode ? "Catatan Device Maintenance & status tersimpan ke Supabase." : "Tersimpan di sesi Preview.");
      renderAll();
    } catch (err) {
      showFeedback("dh-feedback", `Gagal menyimpan: ${err.message}`, true);
    }
  });

  // Inline save Catatan Kegiatan & Alasan / Keterangan in Kepatuhan table
  document.getElementById("compliance-tbody").addEventListener("click", async (e) => {
    const btn = e.target.closest(".js-save-activity");
    if (!btn) return;
    const dockId = btn.dataset.dock;
    const row = btn.closest("tr");
    const activityNote = row.querySelector(".js-activity-note")?.value.trim() || "";
    const activityReason = row.querySelector(".js-activity-reason")?.value.trim() || "";
    btn.disabled = true;
    const origLabel = btn.textContent;
    btn.textContent = "Menyimpan...";
    try {
      if (state.liveMode) {
        await saveActivityNoteAndReason(dockId, state.date, {
          activity_note: activityNote,
          activity_reason: activityReason,
        });
      }
      const idx = state.inputs.findIndex((i) => i.dock_id === dockId && i.report_date === state.date);
      if (idx >= 0) {
        state.inputs[idx].activity_note = activityNote;
        state.inputs[idx].activity_reason = activityReason;
      } else {
        state.inputs.push({
          dock_id: dockId,
          report_date: state.date,
          fdr_level: "NORMAL",
          activity_note: activityNote,
          activity_reason: activityReason,
        });
      }
      btn.textContent = "Tersimpan";
      setTimeout(() => { btn.textContent = origLabel; btn.disabled = false; }, 1200);
    } catch (err) {
      btn.textContent = "Gagal";
      btn.title = err.message;
      setTimeout(() => { btn.textContent = origLabel; btn.disabled = false; }, 1800);
    }
  });

  // Delegated click handlers for Overall AI Summary tabs & Generate / Regenerate buttons
  document.addEventListener("click", async (e) => {
    const tabBtn = e.target.closest(".js-overall-ai-tab");
    if (tabBtn) {
      state.aiSummaryHorizon = tabBtn.dataset.h;
      renderAll();
      return;
    }

    const genBtn = e.target.closest(".js-gen-overall-ai");
    if (genBtn) {
      genBtn.disabled = true;
      genBtn.textContent = "Menganalisis...";
      const h = state.aiSummaryHorizon;
      const allDocks = state.docks;
      const overallMetrics = buildMetricsPayload(allDocks, computeComplianceByDock(allDocks), {
        scope: "overall",
        horizon: h,
        unitLabel: `Keseluruhan Operasional (${allDocks.length} unit DJI Dock 3)`,
      });
      const res = await generateAiAnalysis(overallMetrics, state.liveMode);
      state.cachedOverallSummaries[h] = res;
      if (state.liveMode) {
        const saved = await saveAiAnalysisReport({
          horizon: h,
          dock_id: null,
          period_start: overallMetrics.periodStart,
          period_end: overallMetrics.periodEnd,
          ...res,
        });
        if (saved) state.aiReports.unshift(saved);
      }
      genBtn.disabled = false;
      genBtn.textContent = "Generate / Regenerate AI";
      renderAll();
      return;
    }

    const unitAiBtn = e.target.closest(".js-gen-unit-ai");
    if (unitAiBtn) {
      const dockId = unitAiBtn.dataset.dockId;
      const stId = unitAiBtn.dataset.stationId || "Station";
      const dObj = state.docks.find((d) => d.id === dockId);
      if (!dObj) return;
      unitAiBtn.disabled = true;
      unitAiBtn.textContent = "Menganalisis...";
      try {
        const stCmap = computeComplianceByDock([dObj]);
        const stMetrics = buildMetricsPayload([dObj], stCmap, {
          scope: "unit",
          horizon: "daily",
          dockId: dObj.id,
          unitLabel: `Station ID ${stId}`,
        });
        const res = await generateAiAnalysis(stMetrics, state.liveMode);
        const rec = {
          horizon: "daily",
          dock_id: dObj.id,
          period_start: state.date,
          period_end: state.date,
          generated_at: res.generated_at || new Date().toISOString(),
          ...res,
        };
        state.aiReports = [
          rec,
          ...state.aiReports.filter((r) => !(r.dock_id === dObj.id && r.horizon === "daily" && r.period_start === state.date)),
        ];
      } finally {
        unitAiBtn.disabled = false;
        unitAiBtn.textContent = "Generate / Regenerate AI";
        renderAll();
      }
      return;
    }

    const allDailyBtn = e.target.closest(".js-gen-all-daily-ai");
    if (allDailyBtn) {
      const docks = getFilteredDocks();
      const activeDocks = docks.filter((d) => state.missions.some((m) => m.dock_id === d.id && m.mission_date === state.date));
      if (!activeDocks.length) return;
      allDailyBtn.disabled = true;
      let done = 0;
      allDailyBtn.textContent = `Menganalisis 0/${activeDocks.length}...`;
      try {
        for (const dObj of activeDocks) {
          const stId = dObj.station_id || dObj.fh2_project_name || dObj.site_code;
          const stCmap = computeComplianceByDock([dObj]);
          const stMetrics = buildMetricsPayload([dObj], stCmap, {
            scope: "unit",
            horizon: "daily",
            dockId: dObj.id,
            unitLabel: `Station ID ${stId}`,
          });
          const res = await generateAiAnalysis(stMetrics, state.liveMode);
          const rec = {
            horizon: "daily",
            dock_id: dObj.id,
            period_start: state.date,
            period_end: state.date,
            generated_at: res.generated_at || new Date().toISOString(),
            ...res,
          };
          state.aiReports = [
            rec,
            ...state.aiReports.filter((r) => !(r.dock_id === dObj.id && r.horizon === "daily" && r.period_start === state.date)),
          ];
          done += 1;
          allDailyBtn.textContent = `Menganalisis ${done}/${activeDocks.length}...`;
        }
      } finally {
        allDailyBtn.disabled = false;
        allDailyBtn.textContent = `Generate Semua AI Harian (${activeDocks.length} Station)`;
        renderAll();
      }
    }
  });

  // Save AirData forwarding label & toggle per unit
  document.getElementById("airdata-tbody")?.addEventListener("click", async (e) => {
    const btn = e.target.closest(".js-save-airdata");
    if (!btn) return;
    const dockId = btn.dataset.dock;
    const row = btn.closest("tr");
    const label = row.querySelector(".js-airdata-label")?.value.trim() || "";
    const enabled = Boolean(row.querySelector(".js-airdata-enabled")?.checked);
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "Menyimpan...";
    try {
      if (state.liveMode) {
        await updateDockMetadata(dockId, { airdata_pilot_label: label, airdata_sync_enabled: enabled });
      }
      const target = state.docks.find((d) => d.id === dockId);
      if (target) {
        target.airdata_pilot_label = label;
        target.airdata_sync_enabled = enabled;
      }
      btn.textContent = "Tersimpan";
      setTimeout(() => { btn.textContent = orig; btn.disabled = false; renderAdmin(); }, 900);
    } catch (err) {
      btn.textContent = "Gagal";
      btn.title = err.message;
      setTimeout(() => { btn.textContent = orig; btn.disabled = false; }, 1600);
    }
  });

  // Region Head email controls
  document.getElementById("rh-region")?.addEventListener("change", (e) => {
    state.emailRegion = e.target.value;
    renderRegionEmailTab();
  });

  document.getElementById("form-region-head")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const region = document.getElementById("rh-region").value;
    const payload = {
      head_name: document.getElementById("rh-name").value.trim(),
      head_email: document.getElementById("rh-email").value.trim(),
      cc_emails: document.getElementById("rh-cc").value.trim(),
    };
    try {
      if (state.liveMode) await upsertRegionHead(region, payload);
      const idx = state.regionHeads.findIndex((h) => h.region === region);
      if (idx >= 0) state.regionHeads[idx] = { ...state.regionHeads[idx], ...payload };
      else state.regionHeads.push({ region, ...payload });
      showFeedback("rh-feedback", state.liveMode ? "Penerima Region Head tersimpan ke Supabase." : "Tersimpan di sesi Preview.");
      renderRegionEmailTab();
    } catch (err) {
      showFeedback("rh-feedback", `Gagal menyimpan penerima: ${err.message}`, true);
    }
  });

  document.getElementById("btn-gen-region-ai")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "Menganalisis...";
    const region = state.emailRegion;
    const regionDocks = state.docks.filter((d) => d.region === region);
    const regionMetrics = buildMetricsPayload(regionDocks, computeComplianceByDock(regionDocks), {
      scope: "region",
      horizon: "weekly",
      unitLabel: region,
    });
    state.cachedRegionEmailAnalysis[region] = await generateAiAnalysis(regionMetrics, state.liveMode);
    btn.disabled = false;
    btn.textContent = "Generate Analisis Region";
    renderRegionEmailTab();
  });

  document.getElementById("btn-copy-email-html")?.addEventListener("click", async () => {
    if (!state.lastEmailPackage) return;
    try {
      if (window.ClipboardItem) {
        await navigator.clipboard.write([
          new window.ClipboardItem({
            "text/html": new Blob([state.lastEmailPackage.htmlBody], { type: "text/html" }),
            "text/plain": new Blob([state.lastEmailPackage.textBody], { type: "text/plain" }),
          }),
        ]);
      } else {
        await navigator.clipboard.writeText(state.lastEmailPackage.htmlBody);
      }
      showFeedback("rh-feedback", "Email HTML (dengan tabel) disalin ke clipboard.");
    } catch {
      showFeedback("rh-feedback", "Clipboard dibatasi browser. Gunakan tombol Unduh .eml untuk membuka di Outlook.", true);
    }
  });

  document.getElementById("btn-copy-email-text")?.addEventListener("click", async () => {
    if (!state.lastEmailPackage) return;
    try {
      await navigator.clipboard.writeText(state.lastEmailPackage.textBody);
      showFeedback("rh-feedback", "Teks email berhasil disalin ke clipboard.");
    } catch {
      showFeedback("rh-feedback", "Clipboard dibatasi browser. Gunakan tombol Unduh .eml.", true);
    }
  });

  document.getElementById("btn-download-eml")?.addEventListener("click", () => {
    if (!state.lastEmailPackage) return;
    const blob = new Blob([state.lastEmailPackage.emlContent], { type: "message/rfc822;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `Dock3_Weekly_${state.lastEmailPackage.region.replace(/\s+/g, "_")}_${state.date}.eml`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  // AI Analysis refresh (header button in Report Studio)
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
      ["Site", "PT", "Region", "FDR", "TargetMin", "FP", "SC", "AdHoc", "Effective", "BatteryLT94", "CatatanKegiatan", "AlasanKeterangan", "ScorePct"],
      docks.map((d) => {
        const c = cmap.get(d.id);
        const inp = state.inputs.find((i) => i.dock_id === d.id && i.report_date === state.date) || {};
        return [d.site_code, d.pt_name, d.region, c.fdrLevel, c.targetTotal, c.fpFlown, c.scFlown, c.adhocFlown, c.effectiveFlown, c.batteryViolations, inp.activity_note || c.ikStatus, inp.activity_reason || inp.non_compliance_reason_detail || "", c.scorePct];
      }),
    );
  });

  document.getElementById("btn-export-report-csv").addEventListener("click", () => {
    const docks = getFilteredDocks();
    const cmap = computeComplianceByDock(docks);
    const { start, end } = getPeriodRange();
    const pd = getDataInPeriod(start, end);
    const rows = aggregateWeeklyRows(docks, pd.missions, pd.detections, pd.inputs, cmap);
    exportRowsToCsv(
      `Dock3_Report_${state.horizon}_${state.date}.csv`,
      ["PT", "Site", "Total", "SC", "FP", "AdHoc", "Done", "DonePct", "RTH", "RTHPct", "Cancel", "CancelPct", "AI_Hotspot", "AI_Vehicle", "AI_Boat", "AI_Human", "AI_Total", "Conf_Total", "CatatanKegiatan", "AlasanKeterangan", "ScorePct", "StatusPerangkat", "Remarks"],
      rows.map((r) => [r.ptName || r.dock?.pt_name || "-", r.site, r.total, r.security, r.hotspot, r.adhoc, r.done, r.donePct, r.rth, r.rthPct, r.cancel, r.cancelPct, r.aiTemp, r.aiVehicle, r.aiBoat, r.aiHuman, r.aiTotal, r.confTotal, r.activityNote, r.activityReason, r.scorePct, r.deviceStatusSummary, r.remarks]),
    );
  });

  // Print PDF
  document.getElementById("btn-print-pdf").addEventListener("click", () => {
    if (state.reportTab === "whatsapp" || state.reportTab === "region-email") state.reportTab = "daily-pkg";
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
  const authToggleBtn = document.getElementById("btn-auth-toggle");
  const closeAuthModal = () => {
    if (!authModal.classList.contains("hidden")) {
      authModal.classList.add("hidden");
      authToggleBtn?.focus();
    }
  };
  authToggleBtn.addEventListener("click", async () => {
    if (state.session) {
      await signOut();
      state.session = null;
      state.profile = null;
      state.liveMode = false;
      state.docks = structuredClone(SAMPLE_DOCKS);
      state.regionHeads = structuredClone(SAMPLE_REGION_HEADS);
      state.missions = structuredClone(SAMPLE_MISSIONS);
      state.detections = structuredClone(SAMPLE_DETECTIONS);
      state.inputs = structuredClone(SAMPLE_INPUTS);
      state.maintenance = structuredClone(SAMPLE_MAINTENANCE);
      state.incidents = structuredClone(SAMPLE_INCIDENTS);
      state.aiReports = [];
      state.cachedOverallSummaries = { daily: null, weekly: null, monthly: null };
      state.cachedRegionEmailAnalysis = {};
      populateSelects();
      fillDockMetadataForm();
      fillDeviceHealthForm();
      renderAll();
    } else {
      authModal.classList.remove("hidden");
      document.getElementById("login-email")?.focus();
    }
  });
  document.getElementById("btn-close-auth").addEventListener("click", closeAuthModal);
  document.getElementById("btn-use-preview").addEventListener("click", closeAuthModal);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !authModal.classList.contains("hidden")) {
      closeAuthModal();
    }
  });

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
      fillDeviceHealthForm();
      closeAuthModal();
      renderAll();
    } catch (err) {
      showFeedback("login-feedback", `Gagal masuk: ${err.message}`, true);
    }
  });

  // AI Data Analyst Chat handlers
  document.getElementById("form-chat")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const inputEl = document.getElementById("chat-input");
    await handleChatSend(inputEl?.value || "");
  });
  document.getElementById("chat-input")?.addEventListener("keydown", async (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      await handleChatSend(e.currentTarget.value);
    }
  });
  document.getElementById("btn-chat-clear")?.addEventListener("click", () => {
    state.chatMessages = [];
    clearChatHistory();
    renderChat(getFilteredDocks());
  });
  document.querySelectorAll(".js-chat-prompt").forEach((btn) => {
    btn.addEventListener("click", () => handleChatSend(btn.dataset.q || btn.textContent));
  });
}

(async function bootstrap() {
  const saved = loadPersistedPrefs();
  if (saved.view) state.view = saved.view;
  if (saved.horizon) state.horizon = saved.horizon;
  if (saved.reportTab) state.reportTab = saved.reportTab;
  if (saved.date && saved.date >= DATA_START_DATE) state.date = saved.date;
  if (saved.region) state.region = saved.region;
  if (saved.dockId) state.dockId = saved.dockId;
  state.chatMessages = loadChatHistory();

  const filterDateEl = document.getElementById("filter-date");
  if (filterDateEl) filterDateEl.value = state.date;
  const filterRegionEl = document.getElementById("filter-region");
  if (filterRegionEl && state.region) filterRegionEl.value = state.region;

  populateSelects();
  wireEvents();
  await refreshLiveIfAuthed();
  populateSelects();
  const filterDockEl = document.getElementById("filter-dock");
  if (filterDockEl) {
    const exists = Array.from(filterDockEl.options).some((o) => o.value === state.dockId);
    if (!exists) state.dockId = "ALL";
    filterDockEl.value = state.dockId;
  }
  fillDockMetadataForm();
  fillDeviceHealthForm();
  renderAll();
})();
