// Edge Function: fh2-webhook
// Receives FlightHub 2 Sync EventAPI webhooks (Inspection / Patrol events only).
// Verifies HMAC-SHA256 x-dji-signature using FH2_ORG_TOKEN secret.
// Required secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, FH2_ORG_TOKEN.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { CORS_HEADERS, jsonResponse, verifyHmacSha256Hex } from "../_shared/fh2.ts";

const EXIT_RTH_REASONS: Record<string, string> = {
  "2": "Behavior tree initialization failed",
  "3": "Surrounded by obstacles",
  "4": "Flight restriction triggered",
  "5": "Obstacle too close",
  "6": "No GPS signal",
  "7": "GPS and VIO position output flags are false",
  "8": "GPS and VIO fused position error too large",
};

function mapObjectType(labels: unknown[]): { patrol: string; obj: string } {
  const joined = labels.map((l) => String(l).toLowerCase()).join(" ");
  if (/heat|hot|fire|temp|smoke|api|panas/.test(joined)) return { patrol: "FIRE_PATROL", obj: "HOTSPOT" };
  if (/boat|ship|perahu|kapal/.test(joined)) return { patrol: "SECURITY_PATROL", obj: "BOAT" };
  if (/car|truck|vehicle|motor|kendaraan/.test(joined)) return { patrol: "SECURITY_PATROL", obj: "VEHICLE" };
  if (/person|human|man|people|manusia|orang/.test(joined)) return { patrol: "SECURITY_PATROL", obj: "HUMAN" };
  return { patrol: "SECURITY_PATROL", obj: "OTHER" };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const orgToken = Deno.env.get("FH2_ORG_TOKEN") ?? "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!orgToken || !supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "Missing required secrets: FH2_ORG_TOKEN, SUPABASE_URL, or SUPABASE_SERVICE_ROLE_KEY" }, 500);
  }

  const rawBody = await req.text();
  const signature = req.headers.get("x-dji-signature") ?? "";
  const valid = await verifyHmacSha256Hex(orgToken, rawBody, signature);
  if (!valid) {
    return jsonResponse({ error: "Invalid x-dji-signature" }, 401);
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey);
  const eventType = String(payload.type ?? payload.msg_type ?? "unknown");
  const eventId = String(payload.id ?? payload.resource_uuid ?? `${eventType}-${payload.created_at ?? Date.now()}`);
  const data = (payload.data ?? payload) as Record<string, unknown>;
  const projectUuid = String(data.project_id ?? data.project_uuid ?? payload.project_id ?? "");

  let dockId: string | null = null;
  if (projectUuid) {
    const { data: dock } = await supabase.from("docks").select("id").eq("fh2_project_uuid", projectUuid).maybeSingle();
    dockId = dock?.id ?? null;
  }
  if (!dockId && data.gateway_sn) {
    const { data: dock } = await supabase.from("docks").select("id").eq("dock_sn", String(data.gateway_sn)).maybeSingle();
    dockId = dock?.id ?? null;
  }

  let status = "OK";
  let message = `Processed event ${eventType}`;

  try {
    if (eventType === "ai_alert_record" && dockId) {
      const labels = Array.isArray(data.labels) ? data.labels : [];
      const mapped = mapObjectType(labels);
      const loc = (data.location ?? {}) as Record<string, unknown>;
      const detectedMs = typeof data.timestamp === "number" ? data.timestamp : Number(payload.created_at ?? Date.now() / 1000) * 1000;
      const detectionId = String(data.alert_uuid ?? eventId);

      await supabase.from("ai_detections").upsert(
        {
          detection_id: detectionId,
          fh2_event_id: eventId,
          dock_id: dockId,
          detected_at: new Date(detectedMs).toISOString(),
          patrol_type: mapped.patrol,
          warning_type: String(data.algorithm_source ?? "FH2_AI"),
          trigger_condition: labels.join(", ") || null,
          object_type: mapped.obj,
          lat: typeof loc.latitude === "number" ? loc.latitude : null,
          lon: typeof loc.longitude === "number" ? loc.longitude : null,
          altitude_m: typeof loc.altitude === "number" ? loc.altitude : null,
          photo_vis_url: data.file_url ? String(data.file_url) : null,
          photo_ir_url: data.thumbnail_url ? String(data.thumbnail_url) : null,
          raw_payload: payload,
        },
        { onConflict: "fh2_event_id" },
      );
    } else if (eventType === "file_sync_success") {
      await supabase.from("s3_synced_files").upsert(
        {
          fh2_event_id: eventId,
          dock_id: dockId,
          file_id: data.file_id ? String(data.file_id) : null,
          file_type: String(data.file_type ?? "unknown"),
          storage_key: String(data.file_external_key ?? eventId),
          fh2_logical_path: data.fh2_file_path ? String(data.fh2_file_path) : null,
          size_bytes: typeof data.file_bytes_size === "number" ? data.file_bytes_size : null,
        },
        { onConflict: "fh2_event_id" },
      );
    } else if (eventType === "device_exit_return_home" && dockId) {
      const reasonCode = String(data.reason ?? "");
      const reasonText = EXIT_RTH_REASONS[reasonCode] ?? `Unknown exit RTH reason (${reasonCode || "n/a"})`;
      await supabase.from("incidents_error_events").upsert(
        {
          fh2_event_id: eventId,
          dock_id: dockId,
          occurred_at: new Date(Number(payload.created_at ?? Date.now() / 1000) * 1000).toISOString(),
          category: "EXIT_RTH",
          dji_error_code: reasonCode ? `RTH-${reasonCode}` : null,
          severity: "HIGH",
          summary: `Aircraft exited RTH unexpectedly: ${reasonText}`,
          raw_payload: payload,
        },
        { onConflict: "fh2_event_id" },
      );
    } else {
      message = `Ignored or unmapped event ${eventType} (dockId=${dockId ?? "none"})`;
    }
  } catch (err) {
    status = "ERROR";
    message = err instanceof Error ? err.message : String(err);
  }

  await supabase.from("fh2_sync_runs").insert({
    source: "EVENTAPI_WEBHOOK",
    status,
    records_processed: status === "OK" ? 1 : 0,
    message,
    details: { eventType, eventId, projectUuid },
    finished_at: new Date().toISOString(),
  });

  return jsonResponse({ ok: status === "OK", eventId, eventType, message }, status === "OK" ? 200 : 500);
});
