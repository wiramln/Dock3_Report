import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyMissionCode,
  evaluateDailyCompliance,
  buildRuleBasedAnalysis,
} from "../js/rules/ikRules.js";
import { aggregateWeeklyRows } from "../js/services/reportEngine.js";
import {
  SAMPLE_DOCKS,
  SAMPLE_MISSIONS,
  SAMPLE_DETECTIONS,
  SAMPLE_INPUTS,
} from "../js/data/sampleData.js";

test("classifyMissionCode detects SC, FP, and falls back to AD_HOC", () => {
  assert.equal(classifyMissionCode("SC-01"), "SECURITY_PATROL");
  assert.equal(classifyMissionCode("d3_sc_02"), "SECURITY_PATROL");
  assert.equal(classifyMissionCode("FP-14"), "FIRE_PATROL");
  assert.equal(classifyMissionCode("FP13"), "FIRE_PATROL");
  assert.equal(classifyMissionCode("", "SUN_1_FP02_261216"), "FIRE_PATROL");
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
});
