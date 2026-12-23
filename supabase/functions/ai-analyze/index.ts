// Edge Function: ai-analyze
// Hybrid AI analyzer that reads directly from Supabase tables (docks, flight_missions,
// ai_detections, daily_analyst_inputs, maintenance_status_logs, incidents_error_events)
// to produce detailed Indonesian operational analysis per Station ID, Region, or Overall fleet.
// Uses GEMINI_API_KEY or OPENAI_API_KEY from server secrets; falls back to deterministic rule-based analysis.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { CORS_HEADERS, jsonResponse } from "../_shared/fh2.ts";

interface DeviceAlertInput {
  site: string;
  device: string;
  status: string;
  note?: string;
}

interface MissionIssue {
  status: string;
  reason: string;
  count: number;
  recurring: boolean;
  routes: string[];
  times: string[];
  recommendation: string;
}

interface MetricsInput {
  scope?: "overall" | "region" | "unit";
  horizon: "daily" | "weekly" | "monthly" | "bimonthly" | "yearly";
  periodStart: string;
  periodEnd: string;
  dockId?: string | null;
  unitLabel: string;
  days: number;
  unitCount: number;
  fdrLevel?: string;
  targetMinFlights: number;
  fpFlown: number;
  scFlown: number;
  adhocFlown: number;
  effectiveFlown: number;
  totalActive: number;
  doneCount: number;
  rthCount: number;
  holdCount: number;
  cancelCount: number;
  batteryViolations: number;
  aiTotal: number;
  aiHotspot: number;
  aiSecurity: number;
  confirmedTotal: number;
  maxWindMs?: number | null;
  maxBatteryCycles?: number | null;
  maxFlightHours?: number | null;
  avgScorePct?: number | null;
  deviceAlerts?: DeviceAlertInput[];
  missionIssues?: MissionIssue[];
  analystNotes?: string[];
  incidentCount?: number;
  maintenanceNotes?: string[];
  remarks?: string[];
}

const DJI_ERROR_CODES_ID: Record<number, string> = {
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

function formatDjiErrorId(code: unknown, message = ""): string {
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

function getIssueRecommendation(reasonText = ""): string {
  const t = reasonText.toLowerCase();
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

function isPendingStatus(m: Record<string, unknown>): boolean {
  if (String(m.status || "") !== "Hold") return false;
  const raw = (m.raw_payload as Record<string, unknown> | null)?.status;
  if (typeof raw === "string" && Number.isNaN(Number(raw))) {
    return ["waiting", "queue_for_takeoff", "preparing", "executing"].includes(raw.trim().toLowerCase());
  }
  const n = Number(raw);
  return n === 0 || n === 2 || n === 9;
}

function buildRemarkFromRow(m: Record<string, unknown>): string {
  const status = String(m.status || "");
  const rawRemark = String(m.remarks || "").trim();
  const excs = Array.isArray((m.raw_payload as Record<string, unknown> | null)?.exceptions)
    ? ((m.raw_payload as Record<string, unknown>).exceptions as Array<Record<string, unknown>>)
    : [];
  const firstExc = excs[0];
  const bareMatch = rawRemark.match(/^(Batal|RTH|Ditunda|Hold):\s*\[(\d+)\]\s*(.*)$/i);
  if (bareMatch) {
    const [, prefix, code, rest] = bareMatch;
    return `${prefix}: ${formatDjiErrorId(code, String(firstExc?.message || rest || ""))}`;
  }
  if (rawRemark && !/^FH2 Task:/i.test(rawRemark)) return rawRemark;
  if (firstExc) {
    const prefix = status === "RTH" ? "RTH" : status === "Suspend" ? "Ditunda" : status === "Hold" ? "Hold" : "Batal";
    return `${prefix}: ${formatDjiErrorId(firstExc.code ?? "ERR", String(firstExc.message || ""))}`;
  }
  if (status === "Cancel") return "Batal: Misi dihentikan atau gagal dimulai di FlightHub 2.";
  if (status === "RTH") return "RTH: Kembali sebelum rute selesai penuh.";
  if (status === "Suspend") return "Ditunda: Misi di-suspend.";
  return `${status}: Kendala belum dirinci.`;
}

function summarizeIssuesFromRows(missions: Array<Record<string, unknown>>): MissionIssue[] {
  const groups = new Map<string, { status: string; reason: string; count: number; routes: Set<string>; times: Set<string> }>();
  for (const m of missions) {
    const status = String(m.status || "");
    if (status === "Selesai" || isPendingStatus(m)) continue;
    const reason = buildRemarkFromRow(m);
    const disp = status === "Cancel" ? "Batal" : status;
    const key = `${disp}::${reason}`;
    if (!groups.has(key)) {
      groups.set(key, { status: disp, reason, count: 0, routes: new Set(), times: new Set() });
    }
    const g = groups.get(key)!;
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

async function enrichInputFromSupabase(
  supabase: ReturnType<typeof createClient>,
  input: MetricsInput,
): Promise<MetricsInput> {
  if (!input.periodStart || !input.periodEnd) return input;
  const isSingleDock = Boolean(input.dockId);

  let dockQuery = supabase.from("docks").select("*").neq("operational_status", "INACTIVE");
  if (isSingleDock) dockQuery = dockQuery.eq("id", input.dockId);
  const { data: docks } = await dockQuery;
  const dockList = (docks ?? []) as Array<Record<string, unknown>>;
  if (dockList.length === 0) return input;
  const dockIds = dockList.map((d) => String(d.id));

  const [msnsRes, detsRes, inpsRes, mntRes, incRes] = await Promise.all([
    supabase
      .from("flight_missions")
      .select("mission_id, dock_id, mission_date, start_time, end_time, route_code, fungsi, status, duration_min, distance_km, altitude_m, takeoff_battery_pct, landing_battery_pct, max_wind_ms, remarks, raw_payload")
      .in("dock_id", dockIds)
      .gte("mission_date", input.periodStart)
      .lte("mission_date", input.periodEnd),
    supabase
      .from("ai_detections")
      .select("dock_id, object_type, max_temp_c, detected_at, field_verified_status")
      .in("dock_id", dockIds)
      .gte("detected_at", `${input.periodStart}T00:00:00+07:00`)
      .lte("detected_at", `${input.periodEnd}T23:59:59+07:00`),
    supabase
      .from("daily_analyst_inputs")
      .select("dock_id, report_date, fdr_level, activity_note, activity_reason, non_compliance_reason_category, non_compliance_reason_detail, confirmed_fire_count, confirmed_vehicle_count, confirmed_boat_count, confirmed_human_count")
      .in("dock_id", dockIds)
      .gte("report_date", input.periodStart)
      .lte("report_date", input.periodEnd),
    supabase
      .from("maintenance_status_logs")
      .select("dock_id, tier, summary, performed_at")
      .in("dock_id", dockIds)
      .gte("performed_at", `${input.periodStart}T00:00:00+07:00`)
      .lte("performed_at", `${input.periodEnd}T23:59:59+07:00`)
      .order("performed_at", { ascending: false })
      .limit(10),
    supabase
      .from("incidents_error_events")
      .select("dock_id, severity, error_code, description, occurred_at")
      .in("dock_id", dockIds)
      .gte("occurred_at", `${input.periodStart}T00:00:00+07:00`)
      .lte("occurred_at", `${input.periodEnd}T23:59:59+07:00`)
      .order("occurred_at", { ascending: false })
      .limit(15),
  ]);

  const msns = (msnsRes.data ?? []) as Array<Record<string, unknown>>;
  const activeMsns = msns.filter((m) => m.status !== "Suspend");
  const dets = (detsRes.data ?? []) as Array<Record<string, unknown>>;
  const inps = (inpsRes.data ?? []) as Array<Record<string, unknown>>;
  const mnts = (mntRes.data ?? []) as Array<Record<string, unknown>>;
  const incs = (incRes.data ?? []) as Array<Record<string, unknown>>;

  const doneCount = activeMsns.filter((m) => m.status === "Selesai").length;
  const rthCount = activeMsns.filter((m) => m.status === "RTH").length;
  const holdCount = activeMsns.filter((m) => m.status === "Hold").length;
  const cancelCount = activeMsns.filter((m) => m.status === "Cancel").length;
  const fpFlown = activeMsns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "FIRE_PATROL").length;
  const scFlown = activeMsns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "SECURITY_PATROL").length;
  const adhocFlown = activeMsns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "AD_HOC").length;
  const batteryViolations = activeMsns.filter((m) => typeof m.takeoff_battery_pct === "number" && m.takeoff_battery_pct < 94).length;

  const aiHotspot = dets.filter((x) => x.object_type === "HOTSPOT").length;
  const aiSecurity = dets.filter((x) => x.object_type !== "HOTSPOT").length;
  const confirmedTotal = inps.reduce(
    (s, i) => s + Number(i.confirmed_fire_count ?? 0) + Number(i.confirmed_vehicle_count ?? 0) + Number(i.confirmed_boat_count ?? 0) + Number(i.confirmed_human_count ?? 0),
    0,
  );

  // Build Dock & Relay alerts only (ignore docked Drone status).
  const deviceAlerts: DeviceAlertInput[] = [];
  for (const d of dockList) {
    const site = String(d.site_code || d.fh2_project_name || "Unit");
    if (d.dock_active_status === "TIDAK_AKTIF" || (d.dock_active_status == null && d.operational_status === "OFFLINE")) {
      deviceAlerts.push({ site, device: "Dock", status: "TIDAK_AKTIF", note: String(d.dock_active_note || "Dock offline.") });
    }
    if (d.relay_present !== false && d.relay_active_status === "TIDAK_AKTIF") {
      deviceAlerts.push({ site, device: "Relay", status: "TIDAK_AKTIF", note: String(d.relay_active_note || "Relay tidak aktif.") });
    }
  }

  const analystNotes = inps
    .map((i) => [i.activity_note, i.activity_reason, i.non_compliance_reason_detail].filter(Boolean).join(": "))
    .filter(Boolean);
  const maintenanceNotes = [
    ...dockList.map((d) => (d.device_maintenance_note ? `${d.site_code}: ${d.device_maintenance_note}` : "")).filter(Boolean),
    ...mnts.map((m) => `${m.tier || "Maintenance"}: ${m.summary || ""}`.trim()).filter(Boolean),
  ].slice(0, 6);

  const maxWindMs = Math.max(
    0,
    ...activeMsns.map((m) => Number(m.max_wind_ms ?? 0)),
    ...dockList.map((d) => Number(d.last_wind_ms ?? 0)),
  );
  const maxBatteryCycles = Math.max(0, ...dockList.map((d) => Number(d.current_battery_cycles ?? 0)));
  const maxFlightHours = Math.max(0, ...dockList.map((d) => Number(d.total_flight_hours ?? 0)));

  return {
    ...input,
    unitCount: dockList.length,
    fpFlown,
    scFlown,
    adhocFlown,
    effectiveFlown: fpFlown + scFlown + adhocFlown,
    totalActive: activeMsns.length,
    doneCount,
    rthCount,
    holdCount,
    cancelCount,
    batteryViolations,
    aiTotal: aiHotspot + aiSecurity,
    aiHotspot,
    aiSecurity,
    confirmedTotal,
    maxWindMs: maxWindMs > 0 ? maxWindMs : input.maxWindMs,
    maxBatteryCycles: maxBatteryCycles > 0 ? maxBatteryCycles : input.maxBatteryCycles,
    maxFlightHours: maxFlightHours > 0 ? maxFlightHours : input.maxFlightHours,
    deviceAlerts,
    missionIssues: summarizeIssuesFromRows(msns),
    analystNotes,
    incidentCount: incs.length,
    maintenanceNotes,
  };
}

function buildRuleBased(m: MetricsInput) {
  const deficit = Math.max(0, m.targetMinFlights - m.effectiveFlown);
  const compPct = m.totalActive > 0 ? Math.round((m.doneCount / m.totalActive) * 100) : 0;
  const findings: string[] = [];
  const actions: string[] = [];

  const whatHappened =
    `Pada periode ${m.periodStart} s.d. ${m.periodEnd} (${m.horizon}), kami mencatat operasional ${m.unitLabel} sebanyak ${m.effectiveFlown} penerbangan yang memenuhi target ` +
    `(FP: ${m.fpFlown}, SC: ${m.scFlown}, Ad-Hoc: ${m.adhocFlown}) dari target minimum ${m.targetMinFlights} penerbangan. ` +
    `Tingkat penyelesaian misi mencapai ${compPct}% (${m.doneCount} selesai, ${m.rthCount} RTH, ${m.holdCount} Hold, ${m.cancelCount} Cancel), ` +
    `dengan ${m.aiTotal} deteksi objek (${m.aiHotspot} hotspot >90 C, ${m.aiSecurity} objek keamanan) dan ${m.confirmedTotal} kasus terkonfirmasi di lapangan.`;

  if (Array.isArray(m.missionIssues) && m.missionIssues.length > 0) {
    for (const iss of m.missionIssues) {
      const routeTxt = iss.routes?.length ? ` [rute: ${iss.routes.slice(0, 4).join(", ")}]` : "";
      const timeTxt = iss.times?.length ? ` [jam: ${iss.times.slice(0, 4).join(", ")}]` : "";
      const recurTxt = iss.recurring ? " (berulang)" : "";
      findings.push(`${iss.count}x ${iss.reason}${recurTxt}${routeTxt}${timeTxt}`);
      if (iss.recommendation && !actions.includes(iss.recommendation)) {
        actions.push(iss.recommendation);
      }
    }
  }
  if (Array.isArray(m.analystNotes) && m.analystNotes.length > 0) {
    findings.push(`Catatan kegiatan lapangan: ${m.analystNotes.slice(0, 2).join("; ")}.`);
  }
  if (typeof m.incidentCount === "number" && m.incidentCount > 0) {
    findings.push(`Tercatat ${m.incidentCount} event insiden/HMS pada periode ini.`);
    actions.push("Kami akan meninjau detail event insiden dan peringatan HMS bersama tim pemeliharaan untuk mencegah gangguan berulang.");
  }
  if (deficit > 0) {
    findings.push(`Terdapat selisih ${deficit} penerbangan dari target minimum ${m.targetMinFlights} penerbangan.`);
    actions.push("Kami akan menelusuri dan mendokumentasikan penyebab kekurangan berdasarkan verifikasi lapangan serta menyesuaikan jadwal misi berikutnya.");
  }
  if (m.batteryViolations > 0) {
    findings.push(`Tercatat ${m.batteryViolations} penerbangan dengan baterai take-off di bawah 94% (IK Rev 03).`);
    actions.push("Kami akan mengevaluasi jeda pengisian baterai antar slot dan menyesuaikan jadwal agar peluncuran dilakukan pada >= 94%.");
  }
  if (typeof m.maxWindMs === "number" && m.maxWindMs > 10) {
    findings.push(`Kecepatan angin puncak mencapai ${m.maxWindMs} m/s, melewati batas keselamatan 10 m/s.`);
    actions.push("Kami akan meninjau ulang jam terbang harian di jendela angin tinggi serta memverifikasi catatan RTH otomatis.");
  }
  if (typeof m.maxBatteryCycles === "number" && m.maxBatteryCycles >= 340) {
    findings.push(`Siklus baterai tertinggi mencapai ${m.maxBatteryCycles}/400 cycle.`);
    actions.push("Kami akan menyiapkan pengajuan pengadaan baterai pengganti sebelum mencapai batas 400 cycle.");
  }
  if (typeof m.maxFlightHours === "number" && m.maxFlightHours >= 420) {
    findings.push(`Jam terbang kumulatif mencapai ${m.maxFlightHours}/500 jam menuju servis Basic 6 bulan.`);
    actions.push("Kami akan mengoordinasikan jadwal lockout bersama tim pemeliharaan untuk pelaksanaan servis Basic.");
  }
  if (Array.isArray(m.deviceAlerts) && m.deviceAlerts.length > 0) {
    findings.push(`Terdapat ${m.deviceAlerts.length} peringatan status perangkat (Dock/Relay tidak aktif).`);
    actions.push(`Kami akan menindaklanjuti perangkat tidak aktif: ${m.deviceAlerts.slice(0, 5).map((a) => `${a.site} (${a.device})`).join(", ")}.`);
  }
  if (!findings.length) {
    findings.push("Seluruh indikator utama dan status perangkat berada dalam batas normal.");
    actions.push("Kami akan mempertahankan disiplin jadwal rutin dan memantau kestabilan Starlink, Relay, serta status baterai harian.");
  }

  const scopePrefix = m.scope === "overall"
    ? "operasional seluruh armada"
    : m.scope === "region"
      ? `operasional Region ${m.unitLabel}`
      : `operasional ${m.unitLabel}`;

  const complianceNote = deficit === 0 && m.batteryViolations === 0
    ? `Secara keseluruhan, ${scopePrefix} memenuhi target minimum ${m.targetMinFlights} penerbangan tanpa pelanggaran baterai (skor rata-rata: ${m.avgScorePct ?? "-"}%).`
    : `Secara keseluruhan, ${scopePrefix} masih memerlukan tindak lanjut pada selisih ${deficit} misi dan ${m.batteryViolations} catatan baterai di bawah 94% (skor rata-rata: ${m.avgScorePct ?? "-"}%).`;

  return {
    engine: "RULE_BASED_FALLBACK" as const,
    scope: m.scope ?? "unit",
    what_happened: whatHappened,
    key_findings_json: findings,
    action_items_json: actions,
    compliance_note: complianceNote,
  };
}

async function callGemini(apiKey: string, m: MetricsInput) {
  const prompt = `Anda menulis isi laporan operasional resmi DJI Dock 3 & Matrice 4TD yang disusun langsung oleh tim kami untuk dilaporkan kepada Atasan / Manajemen.
Tulis dalam Bahasa Indonesia yang formal, ringkas, faktual, teknis, tanpa karakter em dash, tanpa emoji, dan hanya berdasarkan data berikut (jangan mengarang angka baru):
${JSON.stringify(m)}
Aturan sudut pandang WAJIB:
- Tulis seolah-olah laporan ini ditulis sendiri oleh tim kami untuk dilaporkan ke Atasan, BUKAN laporan dari AI kepada operator.
- Gunakan sudut pandang orang pertama jamak ("Kami") secara natural: "Pada periode ini kami mencatat...", "Kami akan memeriksa...", "Kami akan mengevaluasi...", "Secara keseluruhan...".
- Jangan pernah menyebut kata "AI", "dashboard", "tab", "Input Harian Tim", "sistem kami menyarankan", atau menyapa "Anda".
- Jangan menggunakan kalimat perintah atau nada mengoreksi pekerjaan orang lain.
Fokus isi:
1. Ringkas pencapaian dan kendala aktual dari missionIssues (alasan Batal/RTH/Suspend, rute terdampak, jam kejadian, dan apakah berulang >= 2 kali).
2. Jika ada deviceAlerts (Dock/Relay), analystNotes, maintenanceNotes, atau incidentCount, sertakan secara relevan. Jangan membahas status drone mati saat berada di dalam dock karena itu perilaku normal.
3. Tulis rencana tindak lanjut teknis kami di action_items_json dengan awalan "Kami akan...".
Keluarkan JSON murni dengan kunci:
{"what_happened":"string (paragraf laporan kepada Atasan tentang pelaksanaan dan kendala utama)","key_findings_json":["string"],"action_items_json":["string (rencana tindak lanjut kami)"],"compliance_note":"string (kesimpulan singkat dimulai dengan Secara keseluruhan,...)"}`;

  let models: string[] = ["gemini-3.5-flash-lite", "gemini-2.5-flash", "gemini-flash-latest"];
  try {
    const listRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`);
    if (listRes.ok) {
      const listData = await listRes.json();
      const available = (Array.isArray(listData?.models) ? listData.models : [])
        .filter((m: Record<string, unknown>) =>
          Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"),
        )
        .map((m: Record<string, unknown>) => String(m.name ?? "").replace(/^models\//, ""))
        .filter((name: string) =>
          /^gemini-/i.test(name) &&
          !/embedding|imagen|veo|tts|audio|live|aqa|robotics|computer-use|image|omni|nano|gemma|deep-research/i.test(name),
        );
      if (available.length > 0) {
        available.sort((a: string, b: string) => {
          const score = (n: string) => {
            if (n === "gemini-3.5-flash-lite") return 0;
            if (n === "gemini-2.5-flash") return 1;
            if (n === "gemini-flash-latest") return 2;
            if (n === "gemini-2.0-flash") return 3;
            if (n === "gemini-2.5-flash-lite") return 4;
            if (n === "gemini-2.0-flash-lite") return 5;
            if (/^gemini-[0-9.]+-flash(-lite)?$/i.test(n)) return 6;
            if (/flash/i.test(n) && !/preview|exp/i.test(n)) return 7;
            if (/flash/i.test(n) && !/exp/i.test(n)) return 8;
            if (/pro/i.test(n) && !/preview|exp/i.test(n)) return 9;
            return 10;
          };
          const diff = score(a) - score(b);
          if (diff !== 0) return diff;
          return b.localeCompare(a);
        });
        models = Array.from(new Set(["gemini-3.5-flash-lite", ...available])).slice(0, 5);
      }
    }
  } catch {
    // Keep default list if ListModels fails.
  }

  for (const model of models) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
        }),
      },
    );
    if (res.ok) {
      const data = await res.json();
      const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (txt) {
        const parsed = JSON.parse(txt);
        return { engine: "LLM_GEMINI" as const, ...parsed };
      }
      continue;
    }
    if (res.status === 400 || res.status === 401 || res.status === 403) break;
  }
  return null;
}

async function callOpenAI(apiKey: string, m: MetricsInput) {
  const prompt = `Anda menulis isi laporan operasional resmi DJI Dock 3 & Matrice 4TD yang disusun langsung oleh tim kami untuk dilaporkan kepada Atasan / Manajemen.
Tulis dalam Bahasa Indonesia yang formal, ringkas, faktual, teknis, tanpa karakter em dash, tanpa emoji, hanya berdasarkan data ini.
Gunakan sudut pandang orang pertama jamak ("Kami"), jangan menyebut "AI", "dashboard", "tab", atau "Anda", dan jangan menggunakan nada memerintah atau mengoreksi orang lain:
${JSON.stringify(m)}
Keluarkan JSON murni: {"what_happened":"string","key_findings_json":["string"],"action_items_json":["string"],"compliance_note":"string"}`;

  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      response_format: { type: "json_object" },
      temperature: 0.2,
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  const txt = data?.choices?.[0]?.message?.content;
  if (!txt) return null;
  const parsed = JSON.parse(txt);
  return { engine: "LLM_OPENAI" as const, ...parsed };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  let input: MetricsInput;
  try {
    input = await req.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload" }, 400);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const supabase = supabaseUrl && serviceRoleKey ? createClient(supabaseUrl, serviceRoleKey) : null;

  // Enrich directly from Supabase database so Gemini and fallback always analyze real records.
  if (supabase && input.scope !== "region") {
    try {
      input = await enrichInputFromSupabase(supabase, input);
    } catch {
      // Keep client-provided metrics if DB enrichment fails.
    }
  }

  let result = null;
  const geminiKey = Deno.env.get("GEMINI_API_KEY") ?? "";
  const openaiKey = Deno.env.get("OPENAI_API_KEY") ?? "";

  try {
    if (geminiKey) result = await callGemini(geminiKey, input);
    else if (openaiKey) result = await callOpenAI(openaiKey, input);
  } catch {
    result = null;
  }

  if (!result || !result.what_happened) {
    result = buildRuleBased(input);
  }

  const generatedAt = new Date().toISOString();
  const record = {
    horizon: input.horizon,
    dock_id: input.dockId || null,
    period_start: input.periodStart,
    period_end: input.periodEnd,
    engine: result.engine,
    what_happened: result.what_happened,
    key_findings_json: result.key_findings_json ?? [],
    action_items_json: result.action_items_json ?? [],
    compliance_note: result.compliance_note ?? "",
    generated_at: generatedAt,
  };

  if (supabase) {
    await supabase.from("ai_analysis_reports").insert(record);
  }

  return jsonResponse({ ok: true, analysis: record });
});
