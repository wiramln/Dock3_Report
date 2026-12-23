// Edge Function: ai-chat
// Free-form AI Data Analyst chat for Dock3_Report.
// Reads real operational data directly from Supabase (docks, flight_missions, ai_detections,
// daily_analyst_inputs, maintenance_status_logs, incidents_error_events, region_heads, fh2_sync_runs),
// computes exact aggregations & daily trends server-side, and answers in Indonesian via Gemini/OpenAI
// with a deterministic data-grounded fallback if no LLM key is available or an API error occurs.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { CORS_HEADERS, jsonResponse } from "../_shared/fh2.ts";

let cachedGeminiModels: string[] | null = null;

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

interface ChatRequest {
  question: string;
  history?: ChatMessage[];
  periodStart?: string;
  periodEnd?: string;
  region?: string | null;
  dockId?: string | null;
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
  if (/^328/.test(codeStr)) return `Peringatan HMS pada Dock/Drone (kode ${codeStr}).`;
  if (codeStr) return `Kendala eksekusi misi di FlightHub 2 (kode ${codeStr}).`;
  return "Kendala eksekusi misi di FlightHub 2.";
}

function getMissionReason(m: Record<string, unknown>): string {
  const status = String(m.status || "");
  if (status === "Selesai") return "";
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
  const rawStatus = String((m.raw_payload as Record<string, unknown> | null)?.status ?? "").toLowerCase();
  if (status === "Hold") {
    if (["waiting", "queue_for_takeoff", "0"].includes(rawStatus)) return "Terjadwal (menunggu peluncuran)";
    if (["preparing", "9"].includes(rawStatus)) return "Persiapan";
    if (["executing", "2"].includes(rawStatus)) return "Sedang berjalan";
  }
  return `${status}`;
}

function isPendingStatus(m: Record<string, unknown>): boolean {
  if (String(m.status || "") !== "Hold") return false;
  const raw = (m.raw_payload as Record<string, unknown> | null)?.status;
  if (raw === undefined || raw === null) return true;
  if (typeof raw === "string" && Number.isNaN(Number(raw))) {
    return ["waiting", "queue_for_takeoff", "preparing", "executing"].includes(raw.trim().toLowerCase());
  }
  const n = Number(raw);
  return n === 0 || n === 2 || n === 9;
}

function avg(nums: number[]): number | null {
  if (!nums.length) return null;
  return Math.round((nums.reduce((s, x) => s + x, 0) / nums.length) * 100) / 100;
}

async function buildDatabaseSnapshot(
  supabase: ReturnType<typeof createClient>,
  req: ChatRequest,
) {
  const periodStart = req.periodStart && req.periodStart >= "2026-12-01" ? req.periodStart : "2026-12-01";
  const todayWib = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const periodEnd = req.periodEnd && req.periodEnd >= periodStart ? req.periodEnd : todayWib;

  let dockQuery = supabase.from("docks").select("*").neq("operational_status", "INACTIVE").order("site_code");
  if (req.region && req.region !== "ALL") dockQuery = dockQuery.eq("region", req.region);
  if (req.dockId && req.dockId !== "ALL") dockQuery = dockQuery.eq("id", req.dockId);
  const { data: docksData } = await dockQuery;
  const docks = (docksData ?? []) as Array<Record<string, unknown>>;
  const dockIds = docks.map((d) => String(d.id));
  const dockMap = new Map(docks.map((d) => [String(d.id), d]));

  if (!dockIds.length) {
    return { periodStart, periodEnd, totalUnits: 0, note: "Tidak ada unit DJI Dock 3 pada filter ini." };
  }

  const [msnsRes, detsRes, inpsRes, mntsRes, incsRes, syncRes] = await Promise.all([
    supabase
      .from("flight_missions")
      .select("dock_id, mission_date, start_time, end_time, route_code, fungsi, status, duration_min, distance_km, altitude_m, takeoff_battery_pct, landing_battery_pct, max_wind_ms, remarks")
      .in("dock_id", dockIds)
      .gte("mission_date", periodStart)
      .lte("mission_date", periodEnd)
      .order("mission_date", { ascending: true })
      .limit(2000),
    supabase
      .from("ai_detections")
      .select("dock_id, object_type, max_temp_c, detected_at, field_verified_status")
      .in("dock_id", dockIds)
      .gte("detected_at", `${periodStart}T00:00:00+07:00`)
      .lte("detected_at", `${periodEnd}T23:59:59+07:00`)
      .limit(1000),
    supabase
      .from("daily_analyst_inputs")
      .select("dock_id, report_date, fdr_level, activity_note, activity_reason, non_compliance_reason_category, non_compliance_reason_detail, confirmed_fire_count, confirmed_vehicle_count, confirmed_boat_count, confirmed_human_count")
      .in("dock_id", dockIds)
      .gte("report_date", periodStart)
      .lte("report_date", periodEnd)
      .limit(500),
    supabase
      .from("maintenance_status_logs")
      .select("dock_id, tier, status, summary, performed_at")
      .in("dock_id", dockIds)
      .order("performed_at", { ascending: false })
      .limit(40),
    supabase
      .from("incidents_error_events")
      .select("dock_id, severity, dji_error_code, summary, occurred_at")
      .in("dock_id", dockIds)
      .order("occurred_at", { ascending: false })
      .limit(40),
    supabase
      .from("fh2_sync_runs")
      .select("started_at, finished_at, status, records_synced")
      .order("started_at", { ascending: false })
      .limit(3),
  ]);

  const msns = (msnsRes.data ?? []) as Array<Record<string, unknown>>;
  const dets = (detsRes.data ?? []) as Array<Record<string, unknown>>;
  const inps = (inpsRes.data ?? []) as Array<Record<string, unknown>>;
  const mnts = (mntsRes.data ?? []) as Array<Record<string, unknown>>;
  const incs = (incsRes.data ?? []) as Array<Record<string, unknown>>;
  const syncs = (syncRes.data ?? []) as Array<Record<string, unknown>>;

  // Overall totals
  const activeMsns = msns.filter((m) => m.status !== "Suspend");
  const doneTotal = activeMsns.filter((m) => m.status === "Selesai").length;
  const rthTotal = activeMsns.filter((m) => m.status === "RTH").length;
  const cancelTotal = activeMsns.filter((m) => m.status === "Cancel").length;
  const suspendTotal = msns.filter((m) => m.status === "Suspend").length;
  const pendingTotal = activeMsns.filter((m) => isPendingStatus(m)).length;
  const fpTotal = activeMsns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "FIRE_PATROL").length;
  const scTotal = activeMsns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "SECURITY_PATROL").length;
  const adhocTotal = activeMsns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "AD_HOC").length;

  // Daily trend
  const dailyMap = new Map<string, { date: string; total: number; selesai: number; rth: number; batal: number; fp: number; sc: number; adhoc: number; deteksi_ai: number }>();
  for (const m of activeMsns) {
    const dt = String(m.mission_date || "");
    if (!dt) continue;
    if (!dailyMap.has(dt)) dailyMap.set(dt, { date: dt, total: 0, selesai: 0, rth: 0, batal: 0, fp: 0, sc: 0, adhoc: 0, deteksi_ai: 0 });
    const row = dailyMap.get(dt)!;
    row.total += 1;
    if (m.status === "Selesai") row.selesai += 1;
    if (m.status === "RTH") row.rth += 1;
    if (m.status === "Cancel") row.batal += 1;
    if (m.status === "Selesai" || m.status === "RTH") {
      if (m.fungsi === "FIRE_PATROL") row.fp += 1;
      else if (m.fungsi === "SECURITY_PATROL") row.sc += 1;
      else row.adhoc += 1;
    }
  }
  for (const det of dets) {
    const dt = String(det.detected_at || "").slice(0, 10);
    if (dailyMap.has(dt)) dailyMap.get(dt)!.deteksi_ai += 1;
  }
  const dailyTrend = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));

  // Per-unit breakdown
  const byUnit = docks.map((d) => {
    const id = String(d.id);
    const uMsns = activeMsns.filter((m) => String(m.dock_id) === id);
    const uDets = dets.filter((x) => String(x.dock_id) === id);
    const uSelesai = uMsns.filter((m) => m.status === "Selesai").length;
    const uRth = uMsns.filter((m) => m.status === "RTH").length;
    const uCancel = uMsns.filter((m) => m.status === "Cancel").length;
    const uFinal = uSelesai + uRth + uCancel;
    const issueCounts = new Map<string, number>();
    for (const m of uMsns) {
      if (m.status === "Selesai" || isPendingStatus(m)) continue;
      const r = getMissionReason(m);
      issueCounts.set(r, (issueCounts.get(r) ?? 0) + 1);
    }
    const topIssues = Array.from(issueCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([reason, count]) => ({ reason, count }));

    return {
      site_code: d.site_code,
      station_id: d.station_id || d.fh2_project_name,
      pt_name: d.pt_name || "-",
      region: d.region || "-",
      dock_status: d.dock_active_status || d.operational_status,
      relay_status: d.relay_present === false ? "N/A" : (d.relay_active_status || "AKTIF"),
      total_misi: uMsns.length,
      selesai: uSelesai,
      rth: uRth,
      batal: uCancel,
      rasio_selesai_pct: uFinal > 0 ? Math.round((uSelesai / uFinal) * 100) : 0,
      fp: uMsns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "FIRE_PATROL").length,
      sc: uMsns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "SECURITY_PATROL").length,
      adhoc: uMsns.filter((m) => (m.status === "Selesai" || m.status === "RTH") && m.fungsi === "AD_HOC").length,
      avg_durasi_min: avg(uMsns.map((m) => Number(m.duration_min)).filter((n) => Number.isFinite(n) && n > 0)),
      avg_jarak_km: avg(uMsns.map((m) => Number(m.distance_km)).filter((n) => Number.isFinite(n) && n > 0)),
      avg_alt_m: avg(uMsns.map((m) => Number(m.altitude_m)).filter((n) => Number.isFinite(n) && n > 0)),
      battery_cycles: d.current_battery_cycles ?? null,
      flight_hours: d.total_flight_hours ?? null,
      maintenance_note: d.device_maintenance_note || null,
      maintenance_next_date: d.device_maintenance_next_date || null,
      deteksi_ai: uDets.length,
      top_issues: topIssues,
    };
  });

  // Per-region summary
  const regMap = new Map<string, { region: string; units: number; total_misi: number; selesai: number; rth: number; batal: number; deteksi_ai: number }>();
  for (const u of byUnit) {
    const reg = String(u.region);
    if (!regMap.has(reg)) regMap.set(reg, { region: reg, units: 0, total_misi: 0, selesai: 0, rth: 0, batal: 0, deteksi_ai: 0 });
    const r = regMap.get(reg)!;
    r.units += 1;
    r.total_misi += u.total_misi;
    r.selesai += u.selesai;
    r.rth += u.rth;
    r.batal += u.batal;
    r.deteksi_ai += u.deteksi_ai;
  }
  const byRegion = Array.from(regMap.values()).map((r) => {
    const finalCount = r.selesai + r.rth + r.batal;
    return { ...r, rasio_selesai_pct: finalCount > 0 ? Math.round((r.selesai / finalCount) * 100) : 0 };
  });

  // Fleet-wide top issue reasons
  const fleetIssues = new Map<string, { reason: string; count: number; units: Set<string>; routes: Set<string> }>();
  for (const m of activeMsns) {
    if (m.status === "Selesai" || isPendingStatus(m)) continue;
    const reason = getMissionReason(m);
    if (!fleetIssues.has(reason)) fleetIssues.set(reason, { reason, count: 0, units: new Set(), routes: new Set() });
    const g = fleetIssues.get(reason)!;
    g.count += 1;
    const d = dockMap.get(String(m.dock_id));
    if (d?.site_code) g.units.add(String(d.site_code));
    if (m.route_code) g.routes.add(String(m.route_code));
  }
  const topFleetIssues = Array.from(fleetIssues.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 12)
    .map((g) => ({
      reason: g.reason,
      count: g.count,
      units: Array.from(g.units),
      routes: Array.from(g.routes).slice(0, 6),
    }));

  // AI detections breakdown
  const detBreakdown = new Map<string, number>();
  for (const x of dets) {
    const k = String(x.object_type || "OTHER");
    detBreakdown.set(k, (detBreakdown.get(k) ?? 0) + 1);
  }

  return {
    periode: `${periodStart} s.d. ${periodEnd}`,
    filter_region: req.region || "ALL",
    filter_dock_id: req.dockId || "ALL",
    total_unit: docks.length,
    ringkasan_armada: {
      total_misi_aktif: activeMsns.length,
      selesai: doneTotal,
      rth: rthTotal,
      batal: cancelTotal,
      suspend: suspendTotal,
      terjadwal_atau_berjalan: pendingTotal,
      rasio_selesai_pct: (doneTotal + rthTotal + cancelTotal) > 0 ? Math.round((doneTotal / (doneTotal + rthTotal + cancelTotal)) * 100) : 0,
      fp_terlaksana: fpTotal,
      sc_terlaksana: scTotal,
      adhoc_terlaksana: adhocTotal,
      deteksi_ai_total: dets.length,
      deteksi_ai_per_objek: Object.fromEntries(detBreakdown.entries()),
      dock_offline: docks.filter((d) => d.dock_active_status === "TIDAK_AKTIF" || d.operational_status === "OFFLINE").map((d) => d.site_code),
      relay_offline: docks.filter((d) => d.relay_present !== false && d.relay_active_status === "TIDAK_AKTIF").map((d) => d.site_code),
    },
    tren_harian: dailyTrend,
    per_region: byRegion,
    per_unit: byUnit,
    masalah_terbanyak: topFleetIssues,
    catatan_kegiatan_terbaru: inps
      .filter((i) => i.activity_note || i.activity_reason || i.non_compliance_reason_detail)
      .slice(0, 15)
      .map((i) => ({
        date: i.report_date,
        site: dockMap.get(String(i.dock_id))?.site_code || "-",
        fdr: i.fdr_level,
        catatan: i.activity_note,
        alasan: i.activity_reason || i.non_compliance_reason_detail,
      })),
    maintenance_terbaru: mnts.slice(0, 10).map((m) => ({
      date: String(m.performed_at || "").slice(0, 10),
      site: dockMap.get(String(m.dock_id))?.site_code || "-",
      tier: m.tier,
      status: m.status,
      summary: m.summary,
    })),
    insiden_terbaru: incs.slice(0, 10).map((inc) => ({
      date: String(inc.occurred_at || "").slice(0, 10),
      site: dockMap.get(String(inc.dock_id))?.site_code || "-",
      severity: inc.severity,
      code: inc.dji_error_code,
      summary: inc.summary,
    })),
    sync_terakhir: syncs[0] || null,
  };
}

function buildFallbackAnswer(question: string, snap: Record<string, unknown>): string {
  const ring = (snap.ringkasan_armada as Record<string, unknown> | undefined) ?? {};
  const byUnit = (snap.per_unit as Array<Record<string, unknown>> | undefined) ?? [];
  const byRegion = (snap.per_region as Array<Record<string, unknown>> | undefined) ?? [];
  const issues = (snap.masalah_terbanyak as Array<Record<string, unknown>> | undefined) ?? [];
  const trend = (snap.tren_harian as Array<Record<string, unknown>> | undefined) ?? [];
  const q = question.toLowerCase();

  const lines: string[] = [];
  lines.push(`**Periode Data:** ${snap.periode} (${snap.total_unit} unit DJI Dock 3)`);
  lines.push(
    `Total misi aktif: **${ring.total_misi_aktif ?? 0}** (${ring.selesai ?? 0} selesai, ${ring.rth ?? 0} RTH, ${ring.batal ?? 0} batal, ${ring.terjadwal_atau_berjalan ?? 0} terjadwal/berjalan; rasio selesai **${ring.rasio_selesai_pct ?? 0}%**).`,
  );

  if (/region|wilayah|banding/.test(q) && byRegion.length) {
    lines.push("\n**Perbandingan per Region:**");
    for (const r of byRegion) {
      lines.push(`- **${r.region}** (${r.units} unit): ${r.total_misi} misi, ${r.selesai} selesai (${r.rasio_selesai_pct}%), ${r.rth} RTH, ${r.batal} batal, ${r.deteksi_ai} deteksi AI`);
    }
  } else if (/baterai|cycle|servis|maintenance|jam terbang/.test(q) && byUnit.length) {
    const sorted = [...byUnit].sort((a, b) => Number(b.battery_cycles ?? 0) - Number(a.battery_cycles ?? 0));
    lines.push("\n**Kondisi Baterai & Jam Terbang (diurutkan cycle tertinggi):**");
    for (const u of sorted.slice(0, 6)) {
      lines.push(`- **${u.site_code}** (${u.station_id}): ${u.battery_cycles ?? "-"} / 400 cycle, ${u.flight_hours ?? "-"} / 500 jam terbang`);
    }
  } else if (/batal|rth|kendala|masalah|error|gagal/.test(q) && issues.length) {
    lines.push("\n**Masalah Paling Sering Terjadi:**");
    for (const iss of issues.slice(0, 6)) {
      const units = Array.isArray(iss.units) ? iss.units.join(", ") : "-";
      lines.push(`- **${iss.count}x** ${iss.reason} (unit: ${units})`);
    }
  } else if (/tren|harian|trend|minggu|bulan/.test(q) && trend.length) {
    lines.push("\n**Tren Harian Terbaru:**");
    for (const t of trend.slice(-10)) {
      lines.push(`- ${t.date}: ${t.total} misi (${t.selesai} selesai, ${t.rth} RTH, ${t.batal} batal, ${t.deteksi_ai} deteksi AI)`);
    }
  } else if (byUnit.length) {
    lines.push("\n**Ringkasan per Unit:**");
    for (const u of byUnit.slice(0, 10)) {
      lines.push(`- **${u.site_code}**: ${u.total_misi} misi (${u.selesai} selesai, ${u.rth} RTH, ${u.batal} batal; ${u.rasio_selesai_pct}%)`);
    }
    if (issues.length) {
      lines.push(`\n**Kendala Teratas:** ${issues[0].count}x ${issues[0].reason}`);
    }
  }
  lines.push("\n*(Catatan: jawaban ini disusun otomatis dari agregasi database karena layanan LLM sedang tidak aktif.)*");
  return lines.join("\n");
}

async function callGeminiChat(apiKey: string, question: string, history: ChatMessage[], snap: Record<string, unknown>) {
  const systemInstruction = `Anda adalah Asisten Analis Data untuk aplikasi Dock3_Report (operasional DJI Dock 3 & Matrice 4TD di perkebunan sawit KPN Plantation).
Tugas Anda: menjawab pertanyaan bebas dari tim analis mengenai SEMUA data di database Supabase dan fitur web ini (kepatuhan min. 3 penerbangan/hari, SC = Security Patrol, FP = Fire Patrol, Ad-Hoc, tren harian/mingguan/bulanan, perbandingan unit/region, alasan Batal/RTH, ALT jelajah misi, jarak, durasi, deteksi AI, baterai/cycle, jam terbang, maintenance, status Dock/Relay, serta aturan IK Rev 03).
Aturan WAJIB:
- Jawab dalam Bahasa Indonesia yang jelas, ringkas, berbasis angka aktual dari DATA JSON di bawah.
- Jangan pernah mengarang angka yang tidak ada di DATA JSON. Jika data tidak tersedia (mis. baterai take off/landing belum ada dari OpenAPI FH2), sampaikan secara jujur.
- Jangan menyebut drone mati di dalam Dock sebagai kerusakan/peringatan karena itu perilaku normal DJI Dock 3.
- Jangan gunakan karakter em dash dan jangan gunakan emoji.
- Jika diminta menyusun narasi laporan untuk Atasan, gunakan sudut pandang tim kita ("Kami mencatat...", "Kami akan...").
- Gunakan format markdown rapi (poin, tabel sederhana jika membantu perbandingan).

DATA DATABASE AKTUAL:
${JSON.stringify(snap)}`;

  const contents = [
    ...history.slice(-8).map((h) => ({
      role: h.role === "assistant" ? "model" : "user",
      parts: [{ text: h.content }],
    })),
    { role: "user", parts: [{ text: question }] },
  ];

  let models: string[] = ["gemini-3.5-flash-lite", "gemini-2.5-flash", "gemini-flash-latest"];
  if (!cachedGeminiModels) {
    try {
      const listCtrl = new AbortController();
      const listTimer = setTimeout(() => listCtrl.abort(), 5000);
      const listRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=50`,
        { signal: listCtrl.signal },
      );
      clearTimeout(listTimer);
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
          cachedGeminiModels = Array.from(new Set(["gemini-3.5-flash-lite", ...available])).slice(0, 5);
        }
      }
    } catch {
      // Keep default fallback list if ListModels fails or times out.
    }
  }
  if (cachedGeminiModels && cachedGeminiModels.length > 0) {
    models = cachedGeminiModels;
  }

  const errors: string[] = [];
  let lastErr = "";
  const attempts = models.flatMap((m) => [m, m]);
  let prev = "";
  for (const model of attempts) {
    if (model === prev && !/HTTP (429|500|503)/.test(lastErr)) continue;
    if (model === prev) await new Promise((r) => setTimeout(r, 900));
    prev = model;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    let res: Response;
    try {
      res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctrl.signal,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemInstruction }] },
            contents,
            generationConfig: { temperature: 0.25, maxOutputTokens: 1200 },
          }),
        },
      );
    } finally {
      clearTimeout(timer);
    }
    if (res.ok) {
      const data = await res.json();
      const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (txt) return { engine: "LLM_GEMINI", reply: String(txt).replaceAll("—", "-"), error: "" };
      lastErr = `Gemini (${model}) mengembalikan respons kosong.`;
      continue;
    }
    const errTxt = await res.text();
    let msg = errTxt.slice(0, 180);
    try {
      const parsed = JSON.parse(errTxt);
      msg = parsed?.error?.message || msg;
    } catch {
      // keep raw snippet
    }
    lastErr = `Gemini ${model} HTTP ${res.status}: ${msg}`;
    errors.push(`${model}:${res.status}`);
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      break; // invalid key or permission error won't be fixed by switching model
    }
  }
  return { engine: "", reply: "", error: errors.length ? `Dicoba: ${Array.from(new Set(errors)).join(", ")}. Terakhir: ${lastErr}` : (lastErr || "Gemini tidak merespons.") };
}

async function callOpenAIChat(apiKey: string, question: string, history: ChatMessage[], snap: Record<string, unknown>) {
  const systemPrompt = `Anda adalah Asisten Analis Data untuk aplikasi Dock3_Report (DJI Dock 3 & Matrice 4TD, KPN Plantation).
Jawab pertanyaan bebas dalam Bahasa Indonesia secara akurat hanya berdasarkan DATA DATABASE AKTUAL berikut. Jangan mengarang angka, jangan gunakan em dash, dan jangan gunakan emoji.
Jika diminta menyusun laporan ke Atasan, gunakan sudut pandang "Kami".
DATA DATABASE AKTUAL:
${JSON.stringify(snap)}`;

  const messages = [
    { role: "system", content: systemPrompt },
    ...history.slice(-8).map((h) => ({ role: h.role, content: h.content })),
    { role: "user", content: question },
  ];

  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      temperature: 0.25,
      messages,
    }),
  });
  if (!res.ok) {
    const errTxt = await res.text();
    return { engine: "", reply: "", error: `OpenAI HTTP ${res.status}: ${errTxt.slice(0, 160)}` };
  }
  const data = await res.json();
  const txt = data?.choices?.[0]?.message?.content;
  return txt
    ? { engine: "LLM_OPENAI", reply: String(txt).replaceAll("—", "-"), error: "" }
    : { engine: "", reply: "", error: "OpenAI mengembalikan respons kosong." };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  let body: ChatRequest;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload" }, 400);
  }

  const question = String(body.question ?? "").trim();
  if (!question) return jsonResponse({ error: "Pertanyaan tidak boleh kosong." }, 400);
  const history = Array.isArray(body.history) ? body.history : [];

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "Konfigurasi Supabase server belum lengkap." }, 500);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey);
  const snap = await buildDatabaseSnapshot(supabase, body);

  const geminiKey = Deno.env.get("GEMINI_API_KEY") ?? "";
  const openaiKey = Deno.env.get("OPENAI_API_KEY") ?? "";
  let out: { engine: string; reply: string } | null = null;
  let llmError = "";
  try {
    if (geminiKey) {
      const g = await callGeminiChat(geminiKey, question, history, snap);
      if (g.reply) out = { engine: g.engine, reply: g.reply };
      else llmError = g.error;
    } else if (openaiKey) {
      const o = await callOpenAIChat(openaiKey, question, history, snap);
      if (o.reply) out = { engine: o.engine, reply: o.reply };
      else llmError = o.error;
    } else {
      llmError = "GEMINI_API_KEY / OPENAI_API_KEY belum diset di Supabase secrets.";
    }
  } catch (err) {
    llmError = err instanceof Error ? err.message : String(err);
    out = null;
  }

  if (!out) {
    const baseReply = buildFallbackAnswer(question, snap);
    out = {
      engine: "LOCAL_ANALYTICS",
      reply: llmError ? `${baseReply}\n*(Detail error LLM: ${llmError})*` : baseReply,
    };
  }

  return jsonResponse({
    ok: true,
    engine: out.engine,
    reply: out.reply,
    llm_error: llmError || null,
    period: snap.periode,
    generated_at: new Date().toISOString(),
  });
});
