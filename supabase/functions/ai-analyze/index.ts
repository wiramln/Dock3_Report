// Edge Function: ai-analyze
// Hybrid AI narrative analyzer for Daily (per unit), Weekly, Monthly, 2-Monthly, and Yearly reports.
// Uses GEMINI_API_KEY or OPENAI_API_KEY from server secrets; falls back to deterministic rule-based analysis.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { CORS_HEADERS, jsonResponse } from "../_shared/fh2.ts";

interface DeviceAlertInput {
  site: string;
  device: string;
  status: string;
  note?: string;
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
  remarks?: string[];
}

function buildRuleBased(m: MetricsInput) {
  const deficit = Math.max(0, m.targetMinFlights - m.effectiveFlown);
  const compPct = m.totalActive > 0 ? Math.round((m.doneCount / m.totalActive) * 100) : 0;
  const findings: string[] = [];
  const actions: string[] = [];

  const whatHappened =
    `${m.unitLabel} pada periode ${m.periodStart} s.d. ${m.periodEnd} (${m.horizon}) mencatat ${m.effectiveFlown} penerbangan memenuhi target ` +
    `(FP: ${m.fpFlown}, SC: ${m.scFlown}, Ad-Hoc: ${m.adhocFlown}) terhadap batas minimum ${m.targetMinFlights} penerbangan. ` +
    `Rasio penyelesaian misi mencapai ${compPct}% (${m.doneCount} selesai, ${m.rthCount} RTH, ${m.holdCount} Hold, ${m.cancelCount} Cancel), ` +
    `dengan ${m.aiTotal} deteksi AI (${m.aiHotspot} hotspot >90 C, ${m.aiSecurity} objek keamanan) dan ${m.confirmedTotal} kasus terkonfirmasi.`;

  if (deficit > 0) {
    findings.push(`Kekurangan ${deficit} penerbangan terhadap target minimum (${m.targetMinFlights}).`);
    actions.push("Konfirmasi alasan kekurangan (Cuaca, Dock offline, Starlink, Maintenance, atau lainnya) dan sesuaikan jadwal misi.");
  }
  if (m.batteryViolations > 0) {
    findings.push(`Terjadi ${m.batteryViolations} pelanggaran baterai take-off di bawah 94% (IK Rev 03).`);
    actions.push("Tahan peluncuran sebelum pengisian mencapai >= 94% dan periksa jeda waktu antar slot misi.");
  }
  if (typeof m.maxWindMs === "number" && m.maxWindMs > 10) {
    findings.push(`Kecepatan angin puncak ${m.maxWindMs} m/s melewati batas keselamatan 10 m/s.`);
    actions.push("Tinjau jam terbang harian di jendela angin tinggi dan verifikasi prosedur RTH otomatis.");
  }
  if (typeof m.maxBatteryCycles === "number" && m.maxBatteryCycles >= 340) {
    findings.push(`Siklus baterai tertinggi mencapai ${m.maxBatteryCycles}/400 cycle.`);
    actions.push("Jadwalkan pengadaan dan penggantian baterai sebelum mencapai batas 400 cycle.");
  }
  if (typeof m.maxFlightHours === "number" && m.maxFlightHours >= 420) {
    findings.push(`Jam terbang kumulatif mencapai ${m.maxFlightHours}/500 jam menuju servis Basic 6 bulan.`);
    actions.push("Siapkan jadwal lockout bersama GIS HO dan Maintenance Engineer untuk servis Basic.");
  }
  if (Array.isArray(m.deviceAlerts) && m.deviceAlerts.length > 0) {
    findings.push(`Terdapat ${m.deviceAlerts.length} peringatan status perangkat (Dock/Drone/Relay tidak aktif).`);
    actions.push(`Tindak lanjuti perangkat tidak aktif: ${m.deviceAlerts.slice(0, 3).map((a) => `${a.site} (${a.device})`).join(", ")}.`);
  }
  if (!findings.length) {
    findings.push("Seluruh indikator utama dan status perangkat berada dalam batas normal.");
    actions.push("Pertahankan disiplin jadwal rutin dan pantau kestabilan Starlink, Relay, serta status baterai harian.");
  }

  const scopePrefix = m.scope === "overall"
    ? "Summary Operasional Keseluruhan"
    : m.scope === "region"
      ? `Region ${m.unitLabel}`
      : m.unitLabel;

  const complianceNote = deficit === 0 && m.batteryViolations === 0
    ? `${scopePrefix}: target minimum ${m.targetMinFlights} penerbangan terpenuhi tanpa pelanggaran baterai (skor rata-rata: ${m.avgScorePct ?? "-"}%).`
    : `${scopePrefix}: perlu evaluasi dengan kekurangan ${deficit} misi, pelanggaran baterai ${m.batteryViolations} kali (skor rata-rata: ${m.avgScorePct ?? "-"}%).`;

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
  const prompt = `Anda adalah analis senior operasional DJI Dock 3 & Matrice 4TD di perkebunan sawit.
Tulis analisis dalam Bahasa Indonesia yang ringkas, faktual, tanpa karakter em dash, tanpa emoji, dan hanya berdasarkan angka berikut (jangan mengarang angka baru):
${JSON.stringify(m)}
Keluarkan JSON murni dengan kunci:
{"what_happened":"string (apa yang sudah dilakukan/terjadi)","key_findings_json":["string"],"action_items_json":["string (perbaikan ke depan)"],"compliance_note":"string"}`;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
      }),
    },
  );
  if (!res.ok) return null;
  const data = await res.json();
  const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!txt) return null;
  const parsed = JSON.parse(txt);
  return { engine: "LLM_GEMINI" as const, ...parsed };
}

async function callOpenAI(apiKey: string, m: MetricsInput) {
  const prompt = `Anda adalah analis senior operasional DJI Dock 3 & Matrice 4TD di perkebunan sawit.
Tulis analisis dalam Bahasa Indonesia yang ringkas, faktual, tanpa karakter em dash, tanpa emoji, hanya berdasarkan data ini:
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

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (supabaseUrl && serviceRoleKey) {
    const supabase = createClient(supabaseUrl, serviceRoleKey);
    await supabase.from("ai_analysis_reports").insert({
      horizon: input.horizon,
      dock_id: input.dockId || null,
      period_start: input.periodStart,
      period_end: input.periodEnd,
      engine: result.engine,
      what_happened: result.what_happened,
      key_findings_json: result.key_findings_json ?? [],
      action_items_json: result.action_items_json ?? [],
      compliance_note: result.compliance_note ?? "",
    });
  }

  return jsonResponse({ ok: true, analysis: result });
});
