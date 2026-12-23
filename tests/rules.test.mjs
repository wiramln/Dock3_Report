import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyMissionCode,
  evaluateDailyCompliance,
  buildRuleBasedAnalysis,
  computeActiveDays,
  buildDeviceHealthAlerts,
  buildMissionRemarkId,
  getMissionDisplayStatus,
  computeMissionAltitudeFromTrack,
  summarizeMissionIssues,
} from "../js/rules/ikRules.js";
import { aggregateWeeklyRows, buildRegionHeadEmail } from "../js/services/reportEngine.js";
import {
  SAMPLE_DOCKS,
  SAMPLE_MISSIONS,
  SAMPLE_DETECTIONS,
  SAMPLE_INPUTS,
} from "../js/data/sampleData.js";

test("classifyMissionCode detects SC, FP, and falls back to AD_HOC", () => {
  assert.equal(classifyMissionCode("SC-01"), "SECURITY_PATROL");
  assert.equal(classifyMissionCode("SC 01"), "SECURITY_PATROL");
  assert.equal(classifyMissionCode("SC-HS-02"), "SECURITY_PATROL");
  assert.equal(classifyMissionCode("THP6SC01"), "SECURITY_PATROL");
  assert.equal(classifyMissionCode("d3_sc_02"), "SECURITY_PATROL");
  assert.equal(classifyMissionCode("FP-14"), "FIRE_PATROL");
  assert.equal(classifyMissionCode("FP 02"), "FIRE_PATROL");
  assert.equal(classifyMissionCode("FP13"), "FIRE_PATROL");
  assert.equal(classifyMissionCode("THP6FP01"), "FIRE_PATROL");
  assert.equal(classifyMissionCode("", "SUN_1_FP02_261216"), "FIRE_PATROL");
  assert.equal(classifyMissionCode("SCAN-BLOK"), "AD_HOC");
  assert.equal(classifyMissionCode("ADH-DRAIN"), "AD_HOC");
  assert.equal(classifyMissionCode("FLYTO-EAST"), "AD_HOC");
  assert.equal(classifyMissionCode("TEST-RTH"), "AD_HOC");
});

test("NORMAL FDR allows SC and Ad-Hoc to fulfill min 3 flights/day", () => {
  const res = evaluateDailyCompliance({
    fdrLevel: "NORMAL",
    missions: [
      { status: "Selesai", fungsi: "SECURITY_PATROL", takeoff_battery_pct: 98 },
      { status: "RTH", fungsi: "SECURITY_PATROL", takeoff_battery_pct: 96 },
      { status: "Selesai", fungsi: "AD_HOC", takeoff_battery_pct: 97 },
    ],
    checklistDailyDone: true,
    checklistWeeklyDone: true,
  });
  assert.equal(res.targetTotal, 3);
  assert.equal(res.effectiveFlown, 3);
  assert.equal(res.deficitCount, 0);
  assert.equal(res.ikStatus, "Patuh");
  assert.equal(res.scorePct, 91.7);
  assert.equal(res.breakdown.fdr, 35);
  assert.equal(res.breakdown.completion, 16.7);
  assert.equal(res.breakdown.battery, 20);
  assert.equal(res.breakdown.checklist, 20);
});

test("SIAGA_3 requires FP missions only (Ad-Hoc does not replace FP quota)", () => {
  const res = evaluateDailyCompliance({
    fdrLevel: "SIAGA_3",
    missions: [
      { status: "Selesai", fungsi: "FIRE_PATROL", takeoff_battery_pct: 98 },
      { status: "Selesai", fungsi: "FIRE_PATROL", takeoff_battery_pct: 96 },
      { status: "Selesai", fungsi: "AD_HOC", takeoff_battery_pct: 97 },
    ],
    reasonStatus: "DITERIMA",
    checklistDailyDone: true,
    checklistWeeklyDone: true,
  });
  assert.equal(res.targetFp, 3);
  assert.equal(res.effectiveFlown, 2);
  assert.equal(res.deficitCount, 1);
  assert.equal(res.ikStatus, "Kurang - alasan sah");
});

test("Battery take-off < 94% triggers Pelanggaran", () => {
  const res = evaluateDailyCompliance({
    fdrLevel: "NORMAL",
    missions: [
      { status: "Selesai", fungsi: "SECURITY_PATROL", takeoff_battery_pct: 93 },
      { status: "Selesai", fungsi: "SECURITY_PATROL", takeoff_battery_pct: 98 },
      { status: "Selesai", fungsi: "SECURITY_PATROL", takeoff_battery_pct: 97 },
    ],
    checklistDailyDone: true,
    checklistWeeklyDone: true,
  });
  assert.equal(res.batteryViolations, 1);
  assert.equal(res.ikStatus, "Pelanggaran");
  assert.ok(res.scorePct < 100);
});

test("Suspend missions are excluded from active count", () => {
  const res = evaluateDailyCompliance({
    fdrLevel: "NORMAL",
    missions: [
      { status: "Suspend", fungsi: "FIRE_PATROL", takeoff_battery_pct: null },
      { status: "Selesai", fungsi: "SECURITY_PATROL", takeoff_battery_pct: 98 },
      { status: "Selesai", fungsi: "SECURITY_PATROL", takeoff_battery_pct: 97 },
      { status: "Selesai", fungsi: "SECURITY_PATROL", takeoff_battery_pct: 96 },
    ],
    checklistDailyDone: true,
    checklistWeeklyDone: true,
  });
  assert.equal(res.totalActive, 3);
  assert.equal(res.ikStatus, "Patuh");
});

test("buildRuleBasedAnalysis returns Indonesian summary without em dash", () => {
  const out = buildRuleBasedAnalysis({
    horizon: "daily",
    periodStart: "2026-12-16",
    periodEnd: "2026-12-16",
    unitLabel: "Unit SUN",
    targetMinFlights: 3,
    fpFlown: 1,
    scFlown: 4,
    adhocFlown: 0,
    effectiveFlown: 5,
    totalActive: 5,
    doneCount: 5,
    rthCount: 0,
    holdCount: 0,
    cancelCount: 0,
    batteryViolations: 0,
    aiTotal: 4,
    aiHotspot: 1,
    aiSecurity: 3,
    confirmedTotal: 0,
    maxWindMs: 7.4,
    maxBatteryCycles: 356,
    maxFlightHours: 428,
    avgScorePct: 100,
  });
  assert.equal(out.engine, "RULE_BASED_FALLBACK");
  assert.ok(out.what_happened.includes("Unit SUN"));
  assert.ok(out.action_items_json.length >= 2);
  assert.equal(out.what_happened.includes("—"), false);
});

test("aggregateWeeklyRows counts sample flights and detections accurately", () => {
  const cmap = new Map(SAMPLE_DOCKS.map((d) => [d.id, { ikStatus: "Patuh", scorePct: 95 }]));
  const rows = aggregateWeeklyRows(SAMPLE_DOCKS, SAMPLE_MISSIONS, SAMPLE_DETECTIONS, SAMPLE_INPUTS, cmap);
  const sun = rows.find((r) => r.site === "SUN");
  assert.ok(sun);
  assert.equal(sun.total, 5); // 1 Suspend excluded from SUN's 6 sample entries
  assert.equal(sun.done, 5);
  assert.equal(sun.aiTotal, 4);
  assert.ok(sun.activityNote);
});

test("computeActiveDays prefers explicit override and computes from activation date", () => {
  assert.equal(computeActiveDays("2026-12-01", 99, "2026-12-16"), 99);
  assert.equal(computeActiveDays("2026-12-01", null, "2026-12-16"), 15);
  assert.equal(computeActiveDays(null, null, "2026-12-16"), null);
});

test("buildDeviceHealthAlerts flags inactive Dock and Relay, ignores docked Drone", () => {
  const alerts = buildDeviceHealthAlerts({
    id: "d-1",
    site_code: "GAN3",
    dock_active_status: "AKTIF",
    drone_active_status: "TIDAK_AKTIF",
    drone_active_note: "Link terputus",
    relay_present: true,
    relay_active_status: "TIDAK_AKTIF",
    relay_active_note: "Relay offline",
  });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].device, "Relay");
});

test("buildRuleBasedAnalysis supports overall and region scopes with deviceAlerts", () => {
  const out = buildRuleBasedAnalysis({
    scope: "overall",
    horizon: "weekly",
    periodStart: "2026-12-10",
    periodEnd: "2026-12-16",
    unitLabel: "10 unit DJI Dock 3",
    targetMinFlights: 210,
    fpFlown: 10,
    scFlown: 40,
    adhocFlown: 5,
    effectiveFlown: 55,
    totalActive: 58,
    doneCount: 54,
    rthCount: 1,
    holdCount: 0,
    cancelCount: 3,
    batteryViolations: 0,
    aiTotal: 4,
    aiHotspot: 1,
    aiSecurity: 3,
    confirmedTotal: 0,
    avgScorePct: 86,
    deviceAlerts: [{ site: "GAN3", device: "Relay", status: "TIDAK_AKTIF", note: "Offline" }],
  });
  assert.equal(out.scope, "overall");
  assert.ok(out.compliance_note.includes("operasional seluruh armada"));
  assert.ok(out.key_findings_json.some((f) => f.includes("Relay")));
});

test("buildRegionHeadEmail includes filtered table, Catatan Kegiatan, Alasan, and analysis", () => {
  const regionDocks = SAMPLE_DOCKS.filter((d) => d.region === "Region Kalbar B");
  const cmap = new Map(regionDocks.map((d) => [d.id, { ikStatus: "Patuh", scorePct: 90 }]));
  const rows = aggregateWeeklyRows(regionDocks, SAMPLE_MISSIONS, SAMPLE_DETECTIONS, SAMPLE_INPUTS, cmap);
  const analysis = {
    what_happened: "Operasional Region Kalbar B berjalan stabil.",
    key_findings_json: ["Relay GAN3 perlu dicek."],
    action_items_json: ["Verifikasi konektor relay GAN3."],
  };
  const pkg = buildRegionHeadEmail({
    region: "Region Kalbar B",
    head: { head_name: "Bapak RH Kalbar B", head_email: "rh@kpnplantation.com", cc_emails: "gm@kpnplantation.com" },
    periodLabel: "2026-12-10 s.d. 2026-12-16",
    rows,
    analysis,
  });
  assert.ok(pkg.subject.includes("Region Kalbar B"));
  assert.ok(pkg.htmlBody.includes("Catatan Kegiatan"));
  assert.ok(pkg.htmlBody.includes("Alasan / Keterangan"));
  assert.ok(pkg.htmlBody.includes("GAN3"));
  assert.ok(!pkg.htmlBody.includes("D3-THP6-1-Kantor"));
  assert.ok(pkg.emlContent.includes("MIME-Version: 1.0"));
  assert.ok(pkg.mailtoUrl.startsWith("mailto:rh%40kpnplantation.com"));
  assert.ok(pkg.htmlBody.includes(">PT</th>"));
});

test("buildMissionRemarkId generates Indonesian reasons for RTH, Cancel, Suspend, Hold", () => {
  assert.equal(buildMissionRemarkId({ status: "Selesai", remarks: "FH2 Task: SC-01" }), "");
  assert.equal(
    buildMissionRemarkId({ status: "Selesai", remarks: "Catatan manual analis" }),
    "Catatan manual analis",
  );
  assert.ok(
    buildMissionRemarkId({ status: "RTH", max_wind_ms: 14, remarks: "FH2 Task: FP-01" }).includes("angin kencang"),
  );
  assert.ok(
    buildMissionRemarkId({ status: "RTH", landing_battery_pct: 18, remarks: "FH2 Task: FP-02" }).includes("baterai rendah"),
  );
  assert.ok(
    buildMissionRemarkId({ status: "RTH", remarks: "FH2 Task: FP-03" }).includes("partially_done"),
  );
  assert.ok(
    buildMissionRemarkId({ status: "Cancel", raw_payload: { status: 1 }, remarks: "FH2 Task: SC-02" }).includes("starting_failure"),
  );
  assert.ok(
    buildMissionRemarkId({ status: "Cancel", raw_payload: { status: 4 }, remarks: "FH2 Task: SC-03" }).includes("terminated"),
  );
  assert.ok(
    buildMissionRemarkId({ status: "Suspend", remarks: "" }).includes("ditunda"),
  );
  assert.ok(
    buildMissionRemarkId({ status: "Hold", raw_payload: { status: 3 }, remarks: "" }).includes("dijeda"),
  );
});

test("aggregateWeeklyRows includes ptName from dock record", () => {
  const cmap = new Map(SAMPLE_DOCKS.map((d) => [d.id, { ikStatus: "Patuh", scorePct: 95 }]));
  const rows = aggregateWeeklyRows(SAMPLE_DOCKS, SAMPLE_MISSIONS, SAMPLE_DETECTIONS, SAMPLE_INPUTS, cmap);
  const sun = rows.find((r) => r.site === "SUN");
  assert.ok(sun);
  assert.equal(sun.ptName, sun.dock.pt_name || "-");
});

test("getMissionDisplayStatus distinguishes Terjadwal, Persiapan, Berjalan, Hold, and Batal", () => {
  assert.equal(getMissionDisplayStatus({ status: "Hold", raw_payload: { status: 0 } }), "Terjadwal");
  assert.equal(getMissionDisplayStatus({ status: "Hold", raw_payload: { status: 9 } }), "Persiapan");
  assert.equal(getMissionDisplayStatus({ status: "Hold", raw_payload: { status: 2 } }), "Berjalan");
  assert.equal(getMissionDisplayStatus({ status: "Hold", raw_payload: { status: 3 } }), "Hold");
  assert.equal(getMissionDisplayStatus({ status: "Hold", raw_payload: { status: "waiting" } }), "Terjadwal");
  assert.equal(getMissionDisplayStatus({ status: "Hold", raw_payload: { status: "queue_for_takeoff" } }), "Terjadwal");
  assert.equal(getMissionDisplayStatus({ status: "Hold", raw_payload: { status: "preparing" } }), "Persiapan");
  assert.equal(getMissionDisplayStatus({ status: "Hold", raw_payload: { status: "executing" } }), "Berjalan");
  assert.equal(getMissionDisplayStatus({ status: "Hold", raw_payload: { status: "paused" } }), "Hold");
  assert.equal(getMissionDisplayStatus({ status: "Cancel", raw_payload: { status: 4 } }), "Batal");
  assert.equal(getMissionDisplayStatus({ status: "Selesai", raw_payload: { status: 5 } }), "Selesai");
  assert.equal(getMissionDisplayStatus({ status: "RTH", raw_payload: { status: 8 } }), "RTH");
  const excRemark = buildMissionRemarkId({
    status: "RTH",
    raw_payload: { status: "partially_done", exceptions: [{ code: 219105, message: "Angin tinggi" }] },
  });
  assert.ok(excRemark.includes("Angin tinggi"));
  assert.ok(!excRemark.includes("219105"));
  assert.ok(
    buildMissionRemarkId({
      status: "Cancel",
      raw_payload: { status: "timeout" },
    }).includes("timeout"),
  );
  const r321775 = buildMissionRemarkId({
    status: "Cancel",
    remarks: "Batal: [321775]",
  });
  assert.ok(r321775.includes("Sinyal drone terputus"));
  assert.ok(!r321775.includes("321775"));
  const r321513 = buildMissionRemarkId({
    status: "Cancel",
    remarks: "Batal: [321513]",
  });
  assert.ok(r321513.includes("batas ketinggian"));
  assert.ok(!r321513.includes("321513"));
  const rHms = buildMissionRemarkId({
    status: "Cancel",
    remarks: "Batal: [328001]",
  });
  assert.ok(rHms.includes("HMS"));
  assert.ok(rHms.includes("328001"));
  const rUnknown = buildMissionRemarkId({
    status: "Cancel",
    remarks: "Batal: [999123]",
  });
  assert.ok(rUnknown.includes("999123"));
});

test("computeMissionAltitudeFromTrack uses mission cruising altitude instead of RTH height", () => {
  const pts = [
    { height: 0 }, { height: 10 }, { height: 40 },
    ...Array.from({ length: 20 }, (_, i) => ({ height: 80 + (i % 3 === 0 ? 0.4 : -0.3) })),
    ...Array.from({ length: 6 }, () => ({ height: 130 })),
    { height: 50 }, { height: 12 }, { height: 0 },
  ];
  assert.equal(computeMissionAltitudeFromTrack(pts), 80);
  assert.equal(computeMissionAltitudeFromTrack([{ height: 0 }, { height: 5 }]), null);
  assert.equal(computeMissionAltitudeFromTrack([]), null);
});

test("summarizeMissionIssues groups recurring Cancel reasons with routes, times, and recommendations", () => {
  const sample = [
    { status: "Selesai", route_code: "SC-01", start_time: "07:00" },
    { status: "Hold", raw_payload: { status: "waiting" }, route_code: "SC-02", start_time: "18:00" },
    { status: "Cancel", route_code: "FP-01", start_time: "08:00", remarks: "Batal: [321513]" },
    { status: "Cancel", route_code: "FP-01", start_time: "10:00", remarks: "Batal: [321513]" },
    { status: "Cancel", route_code: "SC-03", start_time: "12:00", remarks: "Batal: [321775]" },
  ];
  const issues = summarizeMissionIssues(sample);
  assert.equal(issues.length, 2);
  assert.equal(issues[0].count, 2);
  assert.equal(issues[0].recurring, true);
  assert.ok(issues[0].reason.includes("batas ketinggian"));
  assert.deepEqual(issues[0].routes, ["FP-01"]);
  assert.deepEqual(issues[0].times, ["08:00", "10:00"]);
  assert.ok(issues[0].recommendation.toLowerCase().includes("ketinggian"));
  assert.ok(issues[1].recommendation.toLowerCase().includes("link o4 / relay"));

  const analysis = buildRuleBasedAnalysis({
    scope: "unit",
    horizon: "daily",
    periodStart: "2026-12-21",
    periodEnd: "2026-12-21",
    unitLabel: "Station ID D3-THP6-1-Kantor",
    targetMinFlights: 3,
    fpFlown: 0,
    scFlown: 1,
    adhocFlown: 0,
    effectiveFlown: 1,
    totalActive: 4,
    doneCount: 1,
    rthCount: 0,
    holdCount: 0,
    cancelCount: 3,
    batteryViolations: 0,
    aiTotal: 0,
    aiHotspot: 0,
    aiSecurity: 0,
    confirmedTotal: 0,
    avgScorePct: 40,
    missionIssues: issues,
    analystNotes: ["Catatan: Angin kencang siang hari"],
    incidentCount: 2,
  });
  assert.ok(analysis.key_findings_json.some((f) => f.includes("2x") && f.includes("berulang") && f.includes("FP-01")));
  assert.ok(analysis.key_findings_json.some((f) => f.includes("insiden/HMS")));
  assert.ok(analysis.action_items_json.some((a) => a.toLowerCase().includes("ketinggian")));
});

test("format utils escape HTML/SVG and render safe chat markdown", async () => {
  const { escapeHtml, escapeSvg, formatChatMarkdown } = await import("../js/utils/format.js");
  assert.equal(escapeHtml(`<img src=x onerror="alert(1)">`), "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  assert.equal(escapeSvg(`'test'`), "&#39;test&#39;");
  const html = formatChatMarkdown("**Ringkasan**\n- <script>x</script>\n- `code`");
  assert.ok(html.includes("<strong>Ringkasan</strong>"));
  assert.ok(html.includes("&lt;script&gt;x&lt;/script&gt;"));
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("<code>code</code>"));
});

test("state store handles missing localStorage safely and persists valid entries", async () => {
  const {
    loadPersistedPrefs,
    savePersistedPrefs,
    loadChatHistory,
    saveChatHistory,
    clearChatHistory,
  } = await import("../js/state/store.js");

  assert.deepEqual(loadPersistedPrefs(), {});
  assert.deepEqual(loadChatHistory(), []);
  assert.equal(savePersistedPrefs({ view: "reports" }), false);

  const mem = new Map();
  const mockStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };

  assert.equal(savePersistedPrefs({
    view: "reports",
    horizon: "monthly",
    reportTab: "daily-pkg",
    date: "2026-12-23",
    region: "Region Kalbar A",
    dockId: "d-1",
  }, mockStorage), true);
  const loaded = loadPersistedPrefs(mockStorage);
  assert.equal(loaded.view, "reports");
  assert.equal(loaded.horizon, "monthly");
  assert.equal(loaded.date, "2026-12-23");

  const msgs = Array.from({ length: 45 }, (_, i) => ({
    role: i % 2 === 0 ? "user" : "assistant",
    content: `msg-${i}`,
    at: "2026-12-23T00:00:00Z",
  }));
  assert.equal(saveChatHistory(msgs, mockStorage), true);
  const loadedChat = loadChatHistory(mockStorage);
  assert.equal(loadedChat.length, 40);
  assert.equal(loadedChat[0].content, "msg-5");

  assert.equal(clearChatHistory(mockStorage), true);
  assert.deepEqual(loadChatHistory(mockStorage), []);
});

test("dataService loads cleanly offline without static CDN import and falls back to rule-based analysis", async () => {
  const { isSupabaseReady, generateAiAnalysis } = await import("../js/services/dataService.js");
  assert.equal(isSupabaseReady(), false);
  const res = await generateAiAnalysis({
    horizon: "daily",
    periodStart: "2026-12-23",
    periodEnd: "2026-12-23",
    unitLabel: "10 unit DJI Dock 3",
    targetMinFlights: 30,
    fpFlown: 5,
    scFlown: 15,
    adhocFlown: 0,
    effectiveFlown: 20,
    totalActive: 22,
    doneCount: 20,
    rthCount: 1,
    holdCount: 0,
    cancelCount: 1,
    batteryViolations: 0,
    aiTotal: 2,
    aiHotspot: 0,
    aiSecurity: 2,
    confirmedTotal: 0,
    avgScorePct: 80,
  }, false);
  assert.equal(res.engine, "RULE_BASED_FALLBACK");
  assert.ok(res.what_happened);
  assert.ok(res.generated_at);
});



