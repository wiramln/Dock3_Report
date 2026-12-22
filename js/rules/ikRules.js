// Single source of truth for Dock3_Report business rules (IK 001/plantech/IK/V/2026 Rev 03
// plus KPN operational update: on FDR NORMAL, min. 3 flights/day may use SC and/or Ad-Hoc).

export const DATA_START_DATE = "2026-12-01";
export const MIN_FLIGHTS_PER_DAY = 3;
export const MIN_TAKEOFF_BATTERY_PCT = 94;
export const MAX_WIND_MS = 10;
export const RTH_BATTERY_PCT = 20;
export const OPERATIONAL_RADIUS_KM = 11;

export const OFFICIAL_REGIONS = [
  "Region 1 THIP Sumatera",
  "Region 2 THIP Sumatera",
  "Region 1 Non-THIP Sumatera",
  "Region Kalbar A",
  "Region Kalbar B",
];

export const MAINTENANCE_LIMITS = {
  batteryCycles: 400,
  basicHours: 500,
  advancedCycles: 1000,
};

export const FDR_TARGETS = {
  NORMAL: { label: "Normal", fp: 0, total: 3, allowAdhocForMin: true },
  SIAGA_3: { label: "Siaga 3 (Waspada)", fp: 3, total: 3, allowAdhocForMin: false },
  SIAGA_2: { label: "Siaga 2 (Siaga)", fp: 5, total: 5, allowAdhocForMin: false },
  SIAGA_1: { label: "Siaga 1 (Awas)", fp: 12, total: 12, allowAdhocForMin: false },
};

export const REASON_CATEGORIES = [
  "Cuaca",
  "Dock/drone rusak atau offline",
  "Starlink putus",
  "Maintenance",
  "Ruang udara tidak aman",
  "Instruksi EM/GEM",
  "Lainnya",
];

export const FUNGSI_LABELS = {
  FIRE_PATROL: "Fire Patrol",
  SECURITY_PATROL: "Security Patrol",
  AD_HOC: "Ad-Hoc",
};

export const DJI_ERROR_CODES = {
  "219014": { category: "Task Library", meaning: "Device tidak terdaftar pada project yang memanggil tugas.", action: "Periksa pemetaan X-Project-Uuid dan serial number Dock di FlightHub 2." },
  "219018": { category: "Task Library", meaning: "Dock tidak merespons tugas dalam batas waktu 1 jam.", action: "Periksa daya AC, Starlink, dan tarik log Dock untuk eskalasi." },
  "219032": { category: "Task Library", meaning: "Gagal membaca properti pesawat (link Dock dan pesawat terputus).", action: "Pastikan pesawat berada di landing pad, baterai terpasang, lalu restart Dock." },
  "219102": { category: "Task Library", meaning: "Dock offline saat jadwal misi akan dijalankan.", action: "Periksa catu daya, stabilizer/UPS, dan konektivitas Starlink." },
  "219105": { category: "Task Library", meaning: "Timeout pengiriman perintah kontrol (10 detik).", action: "Cek latensi jaringan dan pantau jika berulang untuk tiket ke DJI Support." },
  "RTH-2": { category: "Exit RTH", meaning: "Behavior tree initialization failed.", action: "Catat sebagai near-miss dan periksa log misi di FlightHub 2." },
  "RTH-3": { category: "Exit RTH", meaning: "Surrounded by obstacles.", action: "Tinjau koridor rute dan ketinggian RTH 120 m AGL." },
  "RTH-4": { category: "Exit RTH", meaning: "Flight restriction triggered.", action: "Verifikasi batas geofence bersama GIS HO." },
  "RTH-5": { category: "Exit RTH", meaning: "Obstacle too close.", action: "Bersihkan area radius 15 m di sekitar Dock atau perbarui peta rintangan." },
  "RTH-6": { category: "Exit RTH", meaning: "No GPS signal.", action: "Periksa kualitas RTK/GNSS dan catat untuk evaluasi 2-bulanan." },
  "RTH-7": { category: "Exit RTH", meaning: "GPS dan VIO position output flags bernilai false.", action: "Lakukan kalibrasi/inspeksi sensor optik dan GNSS sebelum terbang ulang." },
  "RTH-8": { category: "Exit RTH", meaning: "GPS dan VIO fused position error terlalu besar.", action: "Tahan misi hingga deviasi posisi kembali normal dan lapor GIS HO." },
};

/**
 * Classifies mission type from route/mission code:
 * SC = SECURITY_PATROL, FP = FIRE_PATROL, anything else = AD_HOC.
 */
export function classifyMissionCode(routeCode = "", missionId = "") {
  const rxSc = /(^|[^A-Z])SC([^A-Z]|$)|SC[0-9]|[0-9]SC/;
  const rxFp = /(^|[^A-Z])FP([^A-Z]|$)|FP[0-9]|[0-9]FP/;
  const r = String(routeCode || "").toUpperCase();
  const m = String(missionId || "").toUpperCase();
  if (rxSc.test(r) || rxSc.test(m)) return "SECURITY_PATROL";
  if (rxFp.test(r) || rxFp.test(m)) return "FIRE_PATROL";
  return "AD_HOC";
}

export function getFdrTarget(fdrLevel = "NORMAL") {
  return FDR_TARGETS[fdrLevel] || FDR_TARGETS.NORMAL;
}

/**
 * Evaluates daily compliance per unit across both dimensions:
 * 1) IK Rev 03 status label
 * 2) Weighted evaluation score 0-100%
 */
export function evaluateDailyCompliance({
  fdrLevel = "NORMAL",
  missions = [],
  reasonStatus = "NONE",
  checklistDailyDone = false,
  checklistDailyLate = false,
  checklistWeeklyDone = true,
  checklistWeeklyLate = false,
  dockStatus = "ONLINE",
}) {
  const target = getFdrTarget(fdrLevel);
  const active = missions.filter((m) => m.status !== "Suspend");
  const flown = active.filter((m) => m.status === "Selesai" || m.status === "RTH");

  const fpFlown = flown.filter((m) => m.fungsi === "FIRE_PATROL").length;
  const scFlown = flown.filter((m) => m.fungsi === "SECURITY_PATROL").length;
  const adhocFlown = flown.filter((m) => m.fungsi === "AD_HOC").length;
  const doneCount = active.filter((m) => m.status === "Selesai").length;
  const rthCount = active.filter((m) => m.status === "RTH").length;
  const holdCount = active.filter((m) => m.status === "Hold").length;
  const cancelCount = active.filter((m) => m.status === "Cancel").length;

  const batteryViolations = active.filter(
    (m) => typeof m.takeoff_battery_pct === "number" && m.takeoff_battery_pct < MIN_TAKEOFF_BATTERY_PCT,
  ).length;

  // Normal FDR allows SC and/or Ad-Hoc (or FP) to meet min 3 flights/day.
  // Siaga 3/2/1 requires FP quota to be fulfilled by FP missions only.
  const effectiveFlown = target.allowAdhocForMin ? fpFlown + scFlown + adhocFlown : fpFlown;
  const deficitCount = Math.max(0, target.total - effectiveFlown);

  let ikStatus = "Kurang - proses alasan";
  if (batteryViolations > 0 || reasonStatus === "DITOLAK" || reasonStatus === "TERLAMBAT") {
    ikStatus = "Pelanggaran";
  } else if (effectiveFlown >= target.total) {
    ikStatus = "Patuh";
  } else if (reasonStatus === "DITERIMA") {
    ikStatus = "Kurang - alasan sah";
  }

  const fdrScore = Math.min(1, effectiveFlown / Math.max(1, target.total)) * 35;
  const completionScore = active.length > 0 ? (doneCount / active.length) * 25 : 0;
  const batteryScore = batteryViolations === 0 ? 20 : Math.max(0, 20 - batteryViolations * 10);

  let checklistScore = 20;
  if (dockStatus !== "MAINTENANCE") {
    const dailyPart = checklistDailyDone ? (checklistDailyLate ? 6 : 12) : 0;
    const weeklyPart = checklistWeeklyDone ? (checklistWeeklyLate ? 4 : 8) : 0;
    checklistScore = dailyPart + weeklyPart;
  }

  const scorePct = Math.round((fdrScore + completionScore + batteryScore + checklistScore) * 10) / 10;

  return {
    fdrLevel,
    targetFp: target.fp,
    targetTotal: target.total,
    totalActive: active.length,
    fpFlown,
    scFlown,
    adhocFlown,
    doneCount,
    rthCount,
    holdCount,
    cancelCount,
    effectiveFlown,
    deficitCount,
    batteryViolations,
    ikStatus,
    scorePct,
    breakdown: {
      fdr: Math.round(fdrScore * 10) / 10,
      completion: Math.round(completionScore * 10) / 10,
      battery: Math.round(batteryScore * 10) / 10,
      checklist: Math.round(checklistScore * 10) / 10,
    },
  };
}

/**
 * Deterministic rule-based AI fallback returning Indonesian analysis
 * describing what happened and what needs to be done.
 */
export function buildRuleBasedAnalysis(metrics) {
  const deficit = Math.max(0, metrics.targetMinFlights - metrics.effectiveFlown);
  const compPct = metrics.totalActive > 0 ? Math.round((metrics.doneCount / metrics.totalActive) * 100) : 0;
  const findings = [];
  const actions = [];

  const whatHappened =
    `Pada periode ${metrics.periodStart} s.d. ${metrics.periodEnd} (${metrics.horizon}), kami mencatat operasional ${metrics.unitLabel} sebanyak ${metrics.effectiveFlown} penerbangan yang memenuhi target ` +
    `(FP: ${metrics.fpFlown}, SC: ${metrics.scFlown}, Ad-Hoc: ${metrics.adhocFlown}) dari target minimum ${metrics.targetMinFlights} penerbangan. ` +
    `Tingkat penyelesaian misi mencapai ${compPct}% (${metrics.doneCount} selesai, ${metrics.rthCount} RTH, ${metrics.holdCount} Hold, ${metrics.cancelCount} Cancel), ` +
    `dengan ${metrics.aiTotal} deteksi objek (${metrics.aiHotspot} titik panas >90 C, ${metrics.aiSecurity} objek keamanan) dan ${metrics.confirmedTotal} kasus terkonfirmasi di lapangan.`;

  if (Array.isArray(metrics.missionIssues) && metrics.missionIssues.length > 0) {
    for (const iss of metrics.missionIssues) {
      const routeTxt = iss.routes?.length ? ` [rute: ${iss.routes.slice(0, 4).join(", ")}]` : "";
      const timeTxt = iss.times?.length ? ` [jam: ${iss.times.slice(0, 4).join(", ")}]` : "";
      const recurTxt = iss.recurring ? " (berulang)" : "";
      findings.push(`${iss.count}x ${iss.reason}${recurTxt}${routeTxt}${timeTxt}`);
      if (iss.recommendation && !actions.includes(iss.recommendation)) {
        actions.push(iss.recommendation);
      }
    }
  }
  if (Array.isArray(metrics.analystNotes) && metrics.analystNotes.length > 0) {
    findings.push(`Catatan kegiatan lapangan: ${metrics.analystNotes.slice(0, 2).join("; ")}.`);
  }
  if (typeof metrics.incidentCount === "number" && metrics.incidentCount > 0) {
    findings.push(`Tercatat ${metrics.incidentCount} event insiden/HMS pada periode ini.`);
    actions.push("Kami akan meninjau detail event insiden dan peringatan HMS bersama tim pemeliharaan untuk mencegah gangguan berulang.");
  }
  if (deficit > 0) {
    findings.push(`Terdapat selisih ${deficit} penerbangan dari target minimum ${metrics.targetMinFlights} penerbangan.`);
    actions.push("Kami akan menelusuri dan mendokumentasikan penyebab kekurangan berdasarkan verifikasi lapangan serta menyesuaikan jadwal hari berikutnya.");
  }
  if (metrics.batteryViolations > 0) {
    findings.push(`Tercatat ${metrics.batteryViolations} penerbangan dengan baterai take-off di bawah 94% (IK Rev 03).`);
    actions.push("Kami akan mengevaluasi jeda pengisian baterai antar slot dan menyesuaikan jadwal agar peluncuran dilakukan pada >= 94%.");
  }
  if (typeof metrics.maxWindMs === "number" && metrics.maxWindMs > MAX_WIND_MS) {
    findings.push(`Kecepatan angin puncak mencapai ${metrics.maxWindMs} m/s, melewati batas keselamatan ${MAX_WIND_MS} m/s.`);
    actions.push("Kami akan mengevaluasi ulang jam terbang harian pada jendela angin tinggi serta memverifikasi catatan RTH otomatis.");
  }
  if (typeof metrics.maxBatteryCycles === "number" && metrics.maxBatteryCycles >= 340) {
    findings.push(`Siklus baterai tertinggi mencapai ${metrics.maxBatteryCycles}/${MAINTENANCE_LIMITS.batteryCycles} cycle.`);
    actions.push("Kami akan menyiapkan pengajuan pengadaan baterai pengganti sebelum menyentuh batas 400 cycle.");
  }
  if (typeof metrics.maxFlightHours === "number" && metrics.maxFlightHours >= 420) {
    findings.push(`Jam terbang kumulatif mencapai ${metrics.maxFlightHours}/${MAINTENANCE_LIMITS.basicHours} jam menuju servis Basic 6 bulan.`);
    actions.push("Kami akan mengoordinasikan jadwal lockout bersama tim pemeliharaan untuk pelaksanaan servis Basic.");
  }
  if (Array.isArray(metrics.deviceAlerts) && metrics.deviceAlerts.length > 0) {
    findings.push(`Terdapat ${metrics.deviceAlerts.length} peringatan status perangkat (Dock/Relay tidak aktif).`);
    actions.push("Kami akan menindaklanjuti perangkat tidak aktif: " + metrics.deviceAlerts.slice(0, 3).map((a) => `${a.site} (${a.device})`).join(", ") + ".");
  }
  if (!findings.length) {
    findings.push("Seluruh indikator kepatuhan, baterai, perangkat, dan keselamatan berada dalam batas normal.");
    actions.push("Kami akan mempertahankan konsistensi jadwal patroli harian dan melanjutkan pemantauan konektivitas Starlink, relay, serta siklus baterai.");
  }

  const scopeLabel = metrics.scope === "overall"
    ? "operasional seluruh armada"
    : metrics.scope === "region"
      ? `operasional Region ${metrics.unitLabel}`
      : `operasional ${metrics.unitLabel}`;

  const complianceNote =
    deficit === 0 && metrics.batteryViolations === 0
      ? `Secara keseluruhan, ${scopeLabel} memenuhi target minimum ${metrics.targetMinFlights} penerbangan tanpa pelanggaran baterai (skor evaluasi: ${metrics.avgScorePct ?? "-"}%).`
      : `Secara keseluruhan, ${scopeLabel} masih memerlukan tindak lanjut pada selisih ${deficit} misi dan ${metrics.batteryViolations} catatan baterai di bawah 94% (skor evaluasi: ${metrics.avgScorePct ?? "-"}%).`;

  return {
    engine: "RULE_BASED_FALLBACK",
    scope: metrics.scope || "unit",
    what_happened: whatHappened,
    key_findings_json: findings,
    action_items_json: actions,
    compliance_note: complianceNote,
  };
}

/**
 * Computes active days from an activation date or returns explicit manual override when provided.
 */
export function computeActiveDays(activatedAt, overrideDays = null, referenceDate = null) {
  if (typeof overrideDays === "number" && Number.isFinite(overrideDays) && overrideDays >= 0) {
    return Math.round(overrideDays);
  }
  if (!activatedAt) return null;
  const start = new Date(`${String(activatedAt).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(start.getTime())) return null;
  const ref = referenceDate ? new Date(`${String(referenceDate).slice(0, 10)}T00:00:00Z`) : new Date();
  if (Number.isNaN(ref.getTime())) return null;
  const diff = Math.floor((ref.getTime() - start.getTime()) / 86400000);
  return Math.max(0, diff);
}

/**
 * Returns warning entries whenever a Dock or Relay is marked inactive.
 * Inactive Drone status is ignored because DJI Dock 3 automatically powers down the aircraft when docked.
 */
export function buildDeviceHealthAlerts(dock) {
  if (!dock) return [];
  const site = dock.site_code || dock.fh2_project_name || "Unit";
  const alerts = [];
  if (dock.dock_active_status === "TIDAK_AKTIF" || (dock.dock_active_status == null && dock.operational_status === "OFFLINE")) {
    alerts.push({
      dock_id: dock.id,
      site,
      device: "Dock",
      status: "TIDAK_AKTIF",
      note: dock.dock_active_note || "Dock tidak aktif / offline.",
    });
  }
  if (dock.relay_present !== false && dock.relay_active_status === "TIDAK_AKTIF") {
    alerts.push({
      dock_id: dock.id,
      site,
      device: "Relay",
      status: "TIDAK_AKTIF",
      note: dock.relay_active_note || "Relay O4 tidak aktif / perlu pengecekan.",
    });
  }
  return alerts;
}

/**
 * Formats Indonesian operational reason for the "Keterangan" column when a mission
 * is RTH, Cancel, or Suspend. Preserves analyst/custom notes when present.
 */
export const DJI_ERROR_CODES_ID = {
  312704: "Baterai perangkat terlalu rendah (di bawah 20%), tunggu pengisian daya.",
  314001: "Gagal mengirim misi ke Dock, coba beberapa saat lagi.",
  314002: "Gagal mengirim misi ke Dock, coba beberapa saat lagi.",
  314013: "Gagal mendistribusikan misi; Dock tidak dapat mengambil file rute.",
  315050: "Error sistem Dock; restart Dock dan coba lagi.",
  315051: "Misi gagal; restart Dock dan kirim ulang misi.",
  315052: "Data RTK belum konvergen atau lokasi Dock belum terkalibrasi.",
  319016: "Dock sedang menjalankan misi lain.",
  319018: "Dock sedang mengekspor log otomatis; coba lagi setelah selesai.",
  319019: "Dock sedang menarik log; coba lagi setelah selesai.",
  321513: "Tinggi rute melebihi batas ketinggian maksimal drone; misi tidak dapat dijalankan.",
  321514: "Titik awal/akhir berada di batas atau melebihi jarak maksimal penerbangan.",
  321515: "Rute melintasi zona larangan terbang (NFZ).",
  321516: "Ketinggian terbang drone terlalu rendah; misi dihentikan.",
  321517: "Sensor mendeteksi halangan (obstacle); misi dihentikan demi keselamatan.",
  321518: "Sinyal RTK lemah atau buruk.",
  321519: "Drone mendekati batas NFZ atau jarak maksimal dan otomatis RTH.",
  321522: "Gagal lepas landas otomatis (takeoff failed); kirim ulang misi.",
  321523: "Motor gagal dinyalakan atau gagal lepas landas.",
  321528: "Drone mendekati batas area terbang kustom; misi dijeda.",
  321530: "Perencanaan lintasan gagal saat terbang; misi dijeda.",
  321769: "Sinyal satelit/GNSS lemah; misi tidak dapat dijalankan.",
  321770: "Mode terbang drone bermasalah; restart Dock dan coba lagi.",
  321771: "Titik RTH (home point) belum diatur.",
  321772: "Baterai drone di bawah 30%; tidak dapat menjalankan misi.",
  321773: "Drone RTH otomatis karena baterai rendah selama misi.",
  321775: "Sinyal drone terputus saat menjalankan misi; misi gagal diselesaikan.",
  321776: "Konvergensi RTK gagal; restart Dock dan coba lagi.",
  321777: "Drone belum dalam posisi hover; tidak dapat memulai misi.",
  321778: "Operator mengambil alih dengan RC; misi tidak dapat dijalankan.",
  321784: "Drone RTH otomatis akibat angin kencang.",
  322281: "Pengguna keluar dari rute misi.",
  322282: "Misi dihentikan karena kendali diambil alih pengguna cloud atau RC.",
  514120: "Koneksi antara Dock dan drone terputus.",
  514134: "Curah hujan terlalu tinggi; Dock tidak dapat menjalankan misi.",
};

export function formatDjiErrorId(code, message = "") {
  const codeStr = String(code ?? "").trim();
  const num = Number(code);
  const msg = String(message || "").trim();
  const known = Number.isFinite(num) ? DJI_ERROR_CODES_ID[num] : "";
  if (known) return known;
  if (msg) return msg;
  if (/^328/.test(codeStr)) {
    return `Peringatan HMS pada Dock/Drone; cek panel HMS di FlightHub 2 (kode ${codeStr}).`;
  }
  if (codeStr) {
    return `Kendala eksekusi misi di FlightHub 2; cek log detail di FlightHub 2 (kode ${codeStr}).`;
  }
  return "Kendala eksekusi misi di FlightHub 2; cek log detail di FlightHub 2.";
}

export function buildMissionRemarkId(mission = {}) {
  const status = String(mission.status || "");
  const rawRemark = String(mission.remarks || "").trim();
  const isGenericFh2 = /^FH2 Task:/i.test(rawRemark);
  const excs = Array.isArray(mission.raw_payload?.exceptions) ? mission.raw_payload.exceptions : [];
  const firstExc = excs[0];
  const bareCodeMatch = rawRemark.match(/^(Batal|RTH|Ditunda|Hold):\s*\[(\d+)\]\s*(.*)$/i);
  if (bareCodeMatch) {
    const [, prefix, code, rest] = bareCodeMatch;
    return `${prefix}: ${formatDjiErrorId(code, firstExc?.message || rest)}`;
  }

  const rawStatus = mission.raw_payload?.status;
  const rawStr = typeof rawStatus === "string" ? rawStatus.trim().toLowerCase() : "";
  const excText = firstExc ? formatDjiErrorId(firstExc.code ?? "ERR", firstExc.message) : "";
  const rawReason = String(excText || mission.raw_payload?.reason || mission.raw_payload?.error_message || "").trim();

  if (rawRemark && !isGenericFh2) return rawRemark;
  if (status === "Selesai") return rawRemark && !isGenericFh2 ? rawRemark : "";

  if (status === "RTH") {
    if (rawReason) return `RTH: ${rawReason}`;
    if (typeof mission.max_wind_ms === "number" && mission.max_wind_ms > MAX_WIND_MS) {
      return `RTH otomatis karena angin kencang ${mission.max_wind_ms} m/s (> ${MAX_WIND_MS} m/s).`;
    }
    if (typeof mission.landing_battery_pct === "number" && mission.landing_battery_pct <= RTH_BATTERY_PCT) {
      return `RTH otomatis karena baterai rendah (${mission.landing_battery_pct}%).`;
    }
    return "RTH sebelum rute selesai penuh (status FlightHub 2: partially_done).";
  }

  if (status === "Cancel") {
    if (rawReason) return `Batal: ${rawReason}`;
    if (rawStr === "starting_failure" || Number(rawStatus) === 1) return "Misi gagal dimulai di FlightHub 2 (starting_failure).";
    if (rawStr === "timeout") return "Misi melewati batas waktu (timeout di FlightHub 2).";
    if (rawStr === "terminated" || Number(rawStatus) === 4) return "Misi dihentikan atau dibatalkan (terminated di FlightHub 2).";
    return "Misi dibatalkan sebelum selesai.";
  }

  if (status === "Suspend") {
    if (rawReason) return `Ditunda: ${rawReason}`;
    return "Misi ditunda (suspended) akibat cuaca atau instruksi operasional.";
  }

  if (status === "Hold") {
    if (rawReason) return `Hold: ${rawReason}`;
    if (rawStr === "paused" || Number(rawStatus) === 3) return "Misi dijeda sementara (paused di FlightHub 2).";
    if (rawStr === "executing" || Number(rawStatus) === 2) return "Misi sedang berjalan.";
    if (rawStr === "waiting" || rawStr === "preparing" || rawStr === "queue_for_takeoff" || Number(rawStatus) === 0 || Number(rawStatus) === 9) {
      return "Misi menunggu jadwal peluncuran.";
    }
    return "Misi tertahan / belum selesai.";
  }

  return rawRemark;
}

/**
 * Returns an accurate Indonesian display label for a mission's status,
 * distinguishing FH2 scheduled (0 waiting / 9 preparing) and live (2 executing)
 * missions from paused/hold (3) missions without changing DB constraints.
 */
export function getMissionDisplayStatus(mission = {}) {
  const status = String(mission.status || "");
  const rawStatus = mission.raw_payload?.status;
  if (status === "Hold" && rawStatus !== null && rawStatus !== undefined && rawStatus !== "") {
    if (typeof rawStatus === "string" && Number.isNaN(Number(rawStatus))) {
      const s = rawStatus.trim().toLowerCase();
      if (s === "waiting" || s === "queue_for_takeoff") return "Terjadwal";
      if (s === "preparing") return "Persiapan";
      if (s === "executing") return "Berjalan";
      if (s === "paused") return "Hold";
    } else {
      const n = Number(rawStatus);
      if (n === 0) return "Terjadwal";
      if (n === 9) return "Persiapan";
      if (n === 2) return "Berjalan";
      if (n === 3) return "Hold";
    }
  }
  if (status === "Cancel") return "Batal";
  return status || "-";
}

export function getHorizonDays(horizon) {
  if (horizon === "daily") return 1;
  if (horizon === "weekly") return 7;
  if (horizon === "monthly") return 30;
  if (horizon === "bimonthly") return 60;
  return 365;
}

/**
 * Estimates the mission cruising altitude (in meters) from FlightHub 2 track points,
 * excluding takeoff/landing (<15m) and higher RTH return segments via 5m-bucket mode
 * with a median fallback for terrain-following flights.
 */
export function computeMissionAltitudeFromTrack(points = []) {
  if (!Array.isArray(points) || points.length === 0) return null;
  const cruising = [];
  for (const pt of points) {
    if (pt && typeof pt.height === "number" && Number.isFinite(pt.height) && pt.height >= 15) {
      cruising.push(pt.height);
    }
  }
  if (cruising.length === 0) return null;
  const buckets = new Map();
  for (const h of cruising) {
    const key = Math.round(h / 5) * 5;
    const arr = buckets.get(key);
    if (arr) arr.push(h);
    else buckets.set(key, [h]);
  }
  let bestArr = [];
  for (const arr of buckets.values()) {
    if (arr.length > bestArr.length) bestArr = arr;
  }
  const target = bestArr.length >= cruising.length * 0.2 ? bestArr : cruising;
  const sorted = [...target].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(median);
}

function getIssueRecommendation(reasonText = "") {
  const t = String(reasonText).toLowerCase();
  if (/ketinggian|max flight altitude|batas tinggi/.test(t)) {
    return "Kami akan mengevaluasi pengaturan batas ketinggian maksimal di FlightHub 2 dan menyesuaikan tinggi waypoint rute terkait sebelum jadwal berikutnya.";
  }
  if (/sinyal drone terputus|link|koneksi|offline|discon/.test(t)) {
    return "Kami akan memeriksa kualitas link O4 / Relay, posisi antena, serta potensi halangan atau interferensi di jalur rute yang terputus.";
  }
  if (/angin/.test(t)) {
    return "Kami akan meninjau jadwal terbang di luar jendela angin kencang dan memantau batas kecepatan angin 10 m/s sebelum peluncuran.";
  }
  if (/baterai/.test(t)) {
    return "Kami akan memastikan pengisian baterai mencapai >= 94% sebelum take-off dan mengatur jeda pengisian antar slot misi.";
  }
  if (/rtk|gnss|satelit/.test(t)) {
    return "Kami akan memeriksa koneksi base station RTK dan memastikan sinyal satelit konvergen sebelum misi dijalankan.";
  }
  if (/hujan|cuaca/.test(t)) {
    return "Kami akan menyesuaikan jadwal patroli di luar jam hujan deras dan mengecek kebersihan sensor cuaca Dock.";
  }
  if (/halangan|obstacle/.test(t)) {
    return "Kami akan melakukan inspeksi jalur penerbangan terhadap potensi halangan baru seperti pohon, tower, atau kabel.";
  }
  if (/nfz|zona larangan|geofence|batas jarak/.test(t)) {
    return "Kami akan meninjau batas geofence / custom flight area di FlightHub 2 terhadap titik waypoint rute terkait.";
  }
  if (/hms/.test(t)) {
    return "Kami akan membuka panel HMS di FlightHub 2 pada unit terkait untuk menganalisis peringatan komponen secara detail.";
  }
  return "Kami akan memeriksa log eksekusi misi di FlightHub 2 untuk memastikan akar penyebab sebelum jadwal berikutnya.";
}

/**
 * Groups failed/RTH/suspended/paused missions by Indonesian reason, tracking affected
 * routes, launch times, recurring flags (>= 2 occurrences), and technical recommendations.
 */
export function summarizeMissionIssues(missions = []) {
  const groups = new Map();
  for (const m of missions) {
    const status = String(m.status || "");
    if (status === "Selesai") continue;
    const disp = getMissionDisplayStatus(m);
    if (disp === "Terjadwal" || disp === "Persiapan" || disp === "Berjalan") continue;
    const reason = buildMissionRemarkId(m) || `${disp}: Tidak ada keterangan detail.`;
    const key = `${disp}::${reason}`;
    if (!groups.has(key)) {
      groups.set(key, {
        status: disp,
        reason,
        count: 0,
        routes: new Set(),
        times: new Set(),
      });
    }
    const g = groups.get(key);
    g.count += 1;
    if (m.route_code) g.routes.add(String(m.route_code));
    if (m.start_time) g.times.add(String(m.start_time).slice(0, 5));
  }
  return Array.from(groups.values())
    .sort((a, b) => b.count - a.count)
    .map((g) => ({
      status: g.status,
      reason: g.reason,
      count: g.count,
      recurring: g.count >= 2,
      routes: Array.from(g.routes),
      times: Array.from(g.times).sort(),
      recommendation: getIssueRecommendation(g.reason),
    }));
}
