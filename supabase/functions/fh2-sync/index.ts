// Edge Function: fh2-sync
// Read-only sync from DJI FlightHub 2 Public Cloud OpenAPI V2.0 into Supabase.
// Required secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, FH2_USER_TOKEN, optional FH2_BASE_URL.
// VERIFY_IN_APIFOX: https://s.apifox.cn/5113ab93-b1c2-4f3c-bc06-c3656c5352fb

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { CORS_HEADERS, FH2_PUBLIC_HOSTS, fh2Request, jsonResponse } from "../_shared/fh2.ts";

async function resolveBaseUrl(token: string, configured?: string) {
  if (configured) return configured.replace(/\/+$/, "");
  for (const host of FH2_PUBLIC_HOSTS) {
    const probe = await fh2Request(host, "/openapi/v2.0/project?page=1&page_size=1", { token, timeoutMs: 8000 });
    if (probe.ok) return host;
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const fh2Token = Deno.env.get("FH2_USER_TOKEN") ?? "";

  if (!supabaseUrl || !serviceRoleKey || !fh2Token) {
    return jsonResponse({ error: "Missing required secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, or FH2_USER_TOKEN" }, 500);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey);
  const startedAt = new Date().toISOString();
  let processed = 0;
  const warnings: string[] = [];

  try {
    const baseUrl = await resolveBaseUrl(fh2Token, Deno.env.get("FH2_BASE_URL"));
    if (!baseUrl) {
      throw new Error("Unable to authenticate with FlightHub 2 US or EU Public Cloud host. Verify FH2_USER_TOKEN and FH2_BASE_URL.");
    }

    // VERIFY_IN_APIFOX: GET /openapi/v2.0/project
    const projRes = await fh2Request(baseUrl, "/openapi/v2.0/project?usage=complete&page=1&page_size=100", { token: fh2Token });
    if (!projRes.ok) {
      throw new Error(`Project list failed (${projRes.code}): ${projRes.message}`);
    }

    const projects: Array<Record<string, unknown>> = Array.isArray(projRes.data?.list) ? projRes.data.list : [];
    const nowIso = new Date().toISOString();

    for (const p of projects) {
      const uuid = String(p.uuid ?? "");
      if (!uuid) continue;
      const projectName = String(p.name ?? uuid);
      const isDock3 = /^D3-/i.test(projectName);

      const { data: dockRow, error: dockErr } = await supabase
        .from("docks")
        .upsert(
          {
            fh2_project_uuid: uuid,
            fh2_project_name: projectName,
            station_id: projectName,
            fh2_org_uuid: p.org_uuid ? String(p.org_uuid) : null,
            operational_status: isDock3 ? "ONLINE" : "INACTIVE",
            last_synced_at: nowIso,
            updated_at: nowIso,
          },
          { onConflict: "fh2_project_uuid" },
        )
        .select("id")
        .single();

      if (dockErr) {
        warnings.push(`Upsert dock ${uuid}: ${dockErr.message}`);
        continue;
      }
      processed++;

      // VERIFY_IN_APIFOX: GET /openapi/v2.0/project/device
      const devRes = await fh2Request(baseUrl, "/openapi/v2.0/project/device", { token: fh2Token, projectUuid: uuid });
      if (!devRes.ok) {
        warnings.push(`Device list for ${p.name}: (${devRes.code}) ${devRes.message}`);
        continue;
      }

      const devList: Array<Record<string, unknown>> = Array.isArray(devRes.data?.list) ? devRes.data.list : [];
      const dockEntry = devList.find((d) => d.gateway_sn || d.sn);
      const droneEntry = devList.find((d) => d.domain === 0 || /matrice|m4td|drone/i.test(String((d.device_model as Record<string, unknown> | undefined)?.name ?? d.nickname ?? "")));
      const relayEntry = devList.find((d) => /relay|o4/i.test(String((d.device_model as Record<string, unknown> | undefined)?.name ?? d.nickname ?? "")));
      if (dockEntry && dockRow?.id) {
        const dockSn = String(dockEntry.gateway_sn ?? dockEntry.sn ?? "");
        const droneSn = dockEntry.drone_sn ? String(dockEntry.drone_sn) : (droneEntry?.sn ? String(droneEntry.sn) : null);
        const dockOnline = dockEntry.online !== false;
        const patch: Record<string, unknown> = {
          dock_sn: dockSn || null,
          aircraft_sn: droneSn,
          operational_status: dockOnline ? "ONLINE" : "OFFLINE",
          dock_active_status: dockOnline ? "AKTIF" : "TIDAK_AKTIF",
          drone_active_status: droneEntry ? (droneEntry.online === false ? "TIDAK_AKTIF" : "AKTIF") : (droneSn && dockOnline ? "AKTIF" : "TIDAK_AKTIF"),
          updated_at: nowIso,
        };
        if (relayEntry) {
          patch.relay_present = true;
          patch.relay_active_status = relayEntry.online === false ? "TIDAK_AKTIF" : "AKTIF";
        }

        if (dockSn) {
          // VERIFY_IN_APIFOX: GET /openapi/v2.0/device/{device_sn}/state (Thing Model)
          const stRes = await fh2Request(baseUrl, `/openapi/v2.0/device/${encodeURIComponent(dockSn)}/state`, {
            token: fh2Token,
            projectUuid: uuid,
          });
          if (stRes.ok && stRes.data) {
            const st = stRes.data as Record<string, unknown>;
            if (typeof st.latitude === "number") patch.latitude = st.latitude;
            if (typeof st.longitude === "number") patch.longitude = st.longitude;
            if (st.firmware_version) patch.firmware_dock = String(st.firmware_version);
            if (typeof st.wind_speed === "number") patch.last_wind_ms = st.wind_speed;

            await supabase.from("telemetry_samples").insert({
              dock_id: dockRow.id,
              recorded_at: nowIso,
              wind_speed_ms: typeof st.wind_speed === "number" ? st.wind_speed : null,
              lat: typeof st.latitude === "number" ? st.latitude : null,
              lon: typeof st.longitude === "number" ? st.longitude : null,
              source: "OPENAPI_STATE",
              raw_payload: st,
            });
          } else {
            warnings.push(`Thing Model ${dockSn}: (${stRes.code}) ${stRes.message}`);
          }
        }

        await supabase.from("docks").update(patch).eq("id", dockRow.id);
      }
    }

    await supabase.from("fh2_sync_runs").insert({
      source: "OPENAPI_SYNC",
      status: warnings.length ? "PARTIAL" : "OK",
      records_processed: processed,
      message: warnings.length ? warnings.slice(0, 5).join("; ") : `Synced ${projects.length} projects from ${baseUrl}`,
      details: { baseUrl, projectCount: projects.length, warningCount: warnings.length },
      started_at: startedAt,
      finished_at: new Date().toISOString(),
    });

    return jsonResponse({ ok: true, baseUrl, projects: projects.length, processed, warnings });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await supabase.from("fh2_sync_runs").insert({
      source: "OPENAPI_SYNC",
      status: "ERROR",
      records_processed: processed,
      message,
      started_at: startedAt,
      finished_at: new Date().toISOString(),
    });
    return jsonResponse({ ok: false, error: message }, 502);
  }
});
