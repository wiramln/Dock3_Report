import { getSupabaseClient, getSupabaseConfig } from "../supabaseClient.js";
import { DATA_START_DATE, classifyMissionCode, buildRuleBasedAnalysis } from "../rules/ikRules.js";

export function isSupabaseReady() {
  return Boolean(getSupabaseConfig().isConfigured);
}

async function requireSupabaseClient() {
  const sb = await getSupabaseClient();
  if (!sb) {
    throw new Error("Koneksi ke layanan Supabase tidak terjangkau. Periksa jaringan internet Anda.");
  }
  return sb;
}

export async function getSessionAndProfile() {
  const sb = await getSupabaseClient();
  if (!sb) return { session: null, profile: null };
  const { data: { session } } = await sb.auth.getSession();
  if (!session?.user) return { session: null, profile: null };

  const { data: profile } = await sb
    .from("user_profiles")
    .select("*")
    .eq("id", session.user.id)
    .maybeSingle();

  return { session, profile };
}

export async function signInWithEmail(email, password) {
  const sb = await requireSupabaseClient();
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

export async function signOut() {
  const sb = await getSupabaseClient();
  if (!sb) return;
  await sb.auth.signOut();
}

export async function loadLiveDataset(periodStart, periodEnd) {
  const sb = await requireSupabaseClient();
  const effectiveStart = periodStart && periodStart > DATA_START_DATE ? periodStart : DATA_START_DATE;
  const safeEnd = periodEnd && periodEnd >= effectiveStart ? periodEnd : effectiveStart;
  const [docksRes, missionsRes, detRes, inpRes, mntRes, incRes, auditRes, syncRes, regionHeadsRes, aiReportsRes] = await Promise.all([
    sb.from("docks").select("*").neq("operational_status", "INACTIVE").order("site_code", { ascending: true }),
    sb.from("flight_missions").select("*").gte("mission_date", effectiveStart).lte("mission_date", safeEnd).order("mission_date", { ascending: false }).limit(5000),
    sb.from("ai_detections").select("*").gte("detected_at", `${effectiveStart}T00:00:00+07:00`).lte("detected_at", `${safeEnd}T23:59:59+07:00`).order("detected_at", { ascending: false }).limit(5000),
    sb.from("daily_analyst_inputs").select("*").gte("report_date", effectiveStart).lte("report_date", safeEnd).limit(5000),
    sb.from("maintenance_status_logs").select("*").gte("performed_at", `${effectiveStart}T00:00:00+07:00`).order("performed_at", { ascending: false }).limit(200),
    sb.from("incidents_error_events").select("*").gte("occurred_at", `${effectiveStart}T00:00:00+07:00`).order("occurred_at", { ascending: false }).limit(200),
    sb.from("audit_logs").select("*").order("created_at", { ascending: false }).limit(50),
    sb.from("fh2_sync_runs").select("*").order("started_at", { ascending: false }).limit(30),
    sb.from("region_heads").select("*").order("region", { ascending: true }),
    sb.from("ai_analysis_reports").select("*").order("generated_at", { ascending: false }).limit(50),
  ]);

  if (docksRes.error) {
    throw new Error(`Tabel belum siap atau akses ditolak RLS (${docksRes.error.message}). Pastikan migrasi SQL sudah dijalankan.`);
  }
  [
    ["flight_missions", missionsRes.error],
    ["ai_detections", detRes.error],
    ["daily_analyst_inputs", inpRes.error],
    ["ai_analysis_reports", aiReportsRes.error],
  ].forEach(([tbl, err]) => {
    if (err) console.warn(`[Dock3_Report] Query ${tbl} warning:`, err.message);
  });

  return {
    docks: docksRes.data || [],
    missions: missionsRes.data || [],
    detections: detRes.data || [],
    inputs: inpRes.data || [],
    maintenance: mntRes.data || [],
    incidents: incRes.data || [],
    auditLogs: auditRes.data || [],
    syncRuns: syncRes.data || [],
    regionHeads: regionHeadsRes.data || [],
    aiReports: aiReportsRes.data || [],
  };
}

export async function upsertDailyInput(payload) {
  const sb = await requireSupabaseClient();
  const { error } = await sb
    .from("daily_analyst_inputs")
    .upsert(payload, { onConflict: "dock_id,report_date" });
  if (error) throw error;
}

export async function saveActivityNoteAndReason(dockId, reportDate, { activity_note, activity_reason }) {
  const sb = await requireSupabaseClient();
  const { error } = await sb
    .from("daily_analyst_inputs")
    .upsert(
      {
        dock_id: dockId,
        report_date: reportDate,
        activity_note: activity_note ?? null,
        activity_reason: activity_reason ?? null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "dock_id,report_date" },
    );
  if (error) throw error;
}

export async function insertMission(payload) {
  const sb = await requireSupabaseClient();
  const row = {
    ...payload,
    fungsi: payload.fungsi || classifyMissionCode(payload.route_code, payload.mission_id),
    source: "MANUAL_ANALIS",
  };
  const { error } = await sb.from("flight_missions").upsert(row, { onConflict: "mission_id" });
  if (error) throw error;
}

export async function insertMaintenanceLog(payload) {
  const sb = await requireSupabaseClient();
  const { error } = await sb.from("maintenance_status_logs").insert(payload);
  if (error) throw error;
}

export async function updateDockMetadata(dockId, patch) {
  const sb = await requireSupabaseClient();
  const { error } = await sb.from("docks").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", dockId);
  if (error) throw error;
}

export async function upsertRegionHead(region, { head_name, head_email, cc_emails }) {
  const sb = await requireSupabaseClient();
  const { error } = await sb
    .from("region_heads")
    .upsert(
      {
        region,
        head_name: head_name || "",
        head_email: head_email || "",
        cc_emails: cc_emails || "",
        updated_at: new Date().toISOString(),
      },
      { onConflict: "region" },
    );
  if (error) throw error;
}

export async function triggerFh2Sync() {
  const sb = await requireSupabaseClient();
  const { data, error } = await sb.functions.invoke("fh2-sync", { method: "POST" });
  if (error) {
    let detail = error.message || "Unknown Edge Function error";
    const ctx = error.context;
    if (ctx && typeof ctx.text === "function") {
      try {
        const txt = await ctx.text();
        if (txt) {
          try {
            const parsed = JSON.parse(txt);
            detail = parsed?.error || parsed?.message || txt;
          } catch {
            detail = txt.slice(0, 240);
          }
        }
        if (ctx.status) detail = `HTTP ${ctx.status}: ${detail}`;
      } catch {
        // Keep original message if body cannot be read.
      }
    }
    throw new Error(detail);
  }
  return data;
}

export async function saveAiAnalysisReport(payload) {
  const sb = await getSupabaseClient();
  if (!sb) return null;
  const { data, error } = await sb
    .from("ai_analysis_reports")
    .insert({
      horizon: payload.horizon,
      dock_id: payload.dock_id || null,
      period_start: payload.period_start,
      period_end: payload.period_end,
      engine: payload.engine || "RULE_BASED_FALLBACK",
      what_happened: payload.what_happened,
      key_findings_json: payload.key_findings_json || [],
      action_items_json: payload.action_items_json || [],
      compliance_note: payload.compliance_note || "",
      generated_at: new Date().toISOString(),
    })
    .select("*")
    .maybeSingle();
  if (error) return null;
  return data;
}

/**
 * Calls the hybrid ai-analyze Edge Function when live Supabase is active,
 * falling back cleanly to deterministic rule-based Indonesian analysis.
 */
export async function generateAiAnalysis(metrics, useLive) {
  if (useLive) {
    const sb = await getSupabaseClient();
    if (sb) {
      try {
        const { data, error } = await sb.functions.invoke("ai-analyze", {
          method: "POST",
          body: metrics,
        });
        if (!error && data?.analysis?.what_happened) {
          return { ...data.analysis, generated_at: new Date().toISOString() };
        }
      } catch {
        // Fallback below when Edge Function is not yet deployed or LLM secret is unset.
      }
    }
  }
  return { ...buildRuleBasedAnalysis(metrics), generated_at: new Date().toISOString() };
}

/**
 * Sends a free-form analytical question to the ai-chat Edge Function.
 * Returns null if Edge Function is unavailable so caller can provide a local data-grounded reply.
 */
export async function sendAiChatMessage(payload, useLive) {
  if (!useLive) return null;
  const sb = await getSupabaseClient();
  if (!sb) return null;
  try {
    const { data, error } = await sb.functions.invoke("ai-chat", {
      method: "POST",
      body: payload,
    });
    if (!error && data?.reply) {
      return data;
    }
  } catch {
    // Caller falls back to local analytics over already-loaded dataset.
  }
  return null;
}
