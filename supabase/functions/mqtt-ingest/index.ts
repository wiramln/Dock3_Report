// Edge Function: mqtt-ingest
// Receives batched telemetry messages forwarded by mqtt-bridge/index.js.
// Required secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, MQTT_INGEST_SECRET.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { CORS_HEADERS, jsonResponse } from "../_shared/fh2.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const expectedSecret = Deno.env.get("MQTT_INGEST_SECRET") ?? "";
  const providedSecret = req.headers.get("x-ingest-secret") ?? "";
  if (!expectedSecret || providedSecret !== expectedSecret) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  );

  let body: { samples?: Array<Record<string, unknown>> };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400);
  }

  const samples = Array.isArray(body.samples) ? body.samples : [];
  if (!samples.length) return jsonResponse({ ok: true, inserted: 0 });

  const { data: docks } = await supabase.from("docks").select("id, dock_sn, aircraft_sn");
  const snMap = new Map<string, string>();
  for (const d of docks ?? []) {
    if (d.dock_sn) snMap.set(String(d.dock_sn), String(d.id));
    if (d.aircraft_sn) snMap.set(String(d.aircraft_sn), String(d.id));
  }

  const rows = [];
  const dockPatches = new Map<string, Record<string, unknown>>();

  for (const s of samples) {
    const sn = String(s.sn ?? "");
    const dockId = snMap.get(sn);
    if (!dockId) continue;

    rows.push({
      dock_id: dockId,
      mission_id: s.mission_id ? String(s.mission_id) : null,
      recorded_at: s.recorded_at ? String(s.recorded_at) : new Date().toISOString(),
      battery_pct: typeof s.battery_pct === "number" ? s.battery_pct : null,
      battery_temp_c: typeof s.battery_temp_c === "number" ? s.battery_temp_c : null,
      battery_cycles: typeof s.battery_cycles === "number" ? s.battery_cycles : null,
      wind_speed_ms: typeof s.wind_speed_ms === "number" ? s.wind_speed_ms : null,
      rainfall_status: s.rainfall_status ? String(s.rainfall_status) : null,
      rtk_fixed: typeof s.rtk_fixed === "boolean" ? s.rtk_fixed : null,
      alt_agl_m: typeof s.alt_agl_m === "number" ? s.alt_agl_m : null,
      lat: typeof s.lat === "number" ? s.lat : null,
      lon: typeof s.lon === "number" ? s.lon : null,
      source: "MQTT",
      raw_payload: s.raw ?? null,
    });

    const patch: Record<string, unknown> = { operational_status: "ONLINE", updated_at: new Date().toISOString() };
    if (typeof s.battery_pct === "number") patch.last_battery_pct = s.battery_pct;
    if (typeof s.battery_cycles === "number") patch.current_battery_cycles = s.battery_cycles;
    if (typeof s.wind_speed_ms === "number") patch.last_wind_ms = s.wind_speed_ms;
    dockPatches.set(dockId, patch);
  }

  if (rows.length) {
    const { error } = await supabase.from("telemetry_samples").insert(rows);
    if (error) return jsonResponse({ ok: false, error: error.message }, 500);
    for (const [id, patch] of dockPatches.entries()) {
      await supabase.from("docks").update(patch).eq("id", id);
    }
  }

  return jsonResponse({ ok: true, inserted: rows.length, skipped: samples.length - rows.length });
});
