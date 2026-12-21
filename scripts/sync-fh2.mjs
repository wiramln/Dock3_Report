#!/usr/bin/env node
// Local CLI sync helper for testing DJI FlightHub 2 Public Cloud OpenAPI V2.0 connectivity
// directly from your workstation (reads FH2_USER_TOKEN from env, never hardcoded).
// Usage:
//   FH2_USER_TOKEN=xxx node scripts/sync-fh2.mjs --dry-run
//   FH2_USER_TOKEN=xxx SUPABASE_SERVICE_ROLE_KEY=yyy node scripts/sync-fh2.mjs
// VERIFY_IN_APIFOX: https://s.apifox.cn/5113ab93-b1c2-4f3c-bc06-c3656c5352fb

import crypto from "node:crypto";

const HOSTS = [
  "https://es-flight-api-us.djigate.com",
  "https://es-flight-api-eu.djigate.com",
];

const isDryRun = process.argv.includes("--dry-run");
const token = process.env.FH2_USER_TOKEN || "";
const configuredBase = process.env.FH2_BASE_URL || "";
const supabaseUrl = process.env.SUPABASE_URL || "https://jwrsdcsfvdrwklsbtzeq.supabase.co";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

if (!token) {
  console.error("ERROR: Set FH2_USER_TOKEN environment variable first.");
  process.exit(1);
}

async function fh2Get(baseUrl, path, projectUuid) {
  const headers = {
    "X-User-Token": token,
    "X-Language": "en",
    "X-Request-Id": crypto.randomUUID(),
  };
  if (projectUuid) headers["X-Project-Uuid"] = projectUuid;

  const res = await fetch(`${baseUrl}${path}`, { headers });
  const body = await res.json().catch(() => null);
  if (!res.ok) return { ok: false, code: res.status, message: body?.message || `HTTP ${res.status}` };
  if (body && typeof body.code === "number" && body.code !== 0) {
    return { ok: false, code: body.code, message: body.message || "FH2 API error" };
  }
  return { ok: true, data: body?.data ?? null };
}

async function resolveHost() {
  if (configuredBase) return configuredBase.replace(/\/+$/, "");
  for (const h of HOSTS) {
    const r = await fh2Get(h, "/openapi/v2.0/project?page=1&page_size=1");
    if (r.ok) return h;
  }
  return null;
}

async function upsertDock(row) {
  const res = await fetch(`${supabaseUrl}/rest/v1/docks?on_conflict=fh2_project_uuid`, {
    method: "POST",
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates",
    },
    body: JSON.stringify(row),
  });
  if (!res.ok) throw new Error(`Supabase upsert failed (${res.status}): ${await res.text()}`);
}

const baseUrl = await resolveHost();
if (!baseUrl) {
  console.error("ERROR: Could not connect to FlightHub 2 US or EU host with provided FH2_USER_TOKEN.");
  process.exit(1);
}
console.log(`Connected to FlightHub 2 host: ${baseUrl}`);

const proj = await fh2Get(baseUrl, "/openapi/v2.0/project?usage=complete&page=1&page_size=100");
if (!proj.ok) {
  console.error(`Failed listing projects (${proj.code}): ${proj.message}`);
  process.exit(1);
}

const list = Array.isArray(proj.data?.list) ? proj.data.list : [];
console.log(`Found ${list.length} project(s).`);

for (const p of list) {
  const dev = await fh2Get(baseUrl, "/openapi/v2.0/project/device", p.uuid);
  const devices = Array.isArray(dev.data?.list) ? dev.data.list : [];
  console.log(`- ${p.name} (${p.uuid}) | devices: ${devices.length}`);

  if (!isDryRun && serviceKey) {
    const pair = devices.find((d) => d.gateway?.sn || d.gateway_sn || d.sn) || {};
    const gw = pair.gateway || pair;
    const dr = pair.drone || null;
    const relayPair = devices.find((d) => /relay|o4|ground station/i.test(String(d.gateway?.device_model?.name || d.gateway?.callsign || ""))) || null;
    const isDock3 = /^D3-/i.test(String(p.name || ""));
    const dockOnline = typeof gw.device_online_status === "boolean" ? gw.device_online_status : gw.online !== false;
    const droneSn = dr?.sn || pair.drone_sn || null;
    const droneOnlineRaw = dr && typeof dr.device_online_status === "boolean" ? dr.device_online_status : null;
    const droneOnline = droneOnlineRaw === true || (Boolean(droneSn) && dockOnline);
    const droneNote = !droneSn
      ? "SN drone belum terdeteksi di FlightHub 2."
      : droneOnlineRaw === true
        ? "Drone online / aktif."
        : dockOnline
          ? "Standby di dalam Dock (Dock online)."
          : "Dock dan drone offline di FlightHub 2.";
    const patch = {
      fh2_project_uuid: p.uuid,
      fh2_project_name: p.name,
      station_id: p.name,
      fh2_org_uuid: p.org_uuid || null,
      dock_sn: gw.sn || pair.gateway_sn || null,
      aircraft_sn: droneSn,
      operational_status: isDock3 ? (dockOnline ? "ONLINE" : "OFFLINE") : "INACTIVE",
      dock_active_status: isDock3 ? (dockOnline ? "AKTIF" : "TIDAK_AKTIF") : "TIDAK_AKTIF",
      drone_active_status: droneOnline ? "AKTIF" : "TIDAK_AKTIF",
      drone_active_note: droneNote,
      last_synced_at: new Date().toISOString(),
    };
    if (relayPair) {
      const rgw = relayPair.gateway || relayPair;
      const relayOnline = typeof rgw.device_online_status === "boolean" ? rgw.device_online_status : rgw.online !== false;
      patch.relay_present = true;
      patch.relay_active_status = relayOnline ? "AKTIF" : "TIDAK_AKTIF";
    }
    if (patch.dock_sn) {
      const stRes = await fh2Get(baseUrl, `/openapi/v2.0/device/${encodeURIComponent(patch.dock_sn)}/state`, p.uuid);
      if (stRes.ok && stRes.data) {
        const st = stRes.data.device_state || stRes.data;
        const altPt = st.alternate_land_point || {};
        const charge = st.drone_charge_state || {};
        const maint = st.drone_battery_maintenance_info || {};
        if (typeof st.latitude === "number") patch.latitude = st.latitude;
        else if (typeof altPt.latitude === "number") patch.latitude = altPt.latitude;
        if (typeof st.longitude === "number") patch.longitude = st.longitude;
        else if (typeof altPt.longitude === "number") patch.longitude = altPt.longitude;
        if (typeof charge.capacity_percent === "number") patch.last_battery_pct = charge.capacity_percent;
        if (typeof st.wind_speed === "number") patch.last_wind_ms = st.wind_speed;
        if (typeof st.activation_time === "number" && st.activation_time > 0) {
          patch.dock_activated_at = new Date(st.activation_time * 1000).toISOString().slice(0, 10);
        }
        if (typeof maint.maintenance_state === "string" && maint.maintenance_state.trim()) {
          patch.device_maintenance_note = `FH2 Dock: ${maint.maintenance_state.trim()}`;
        }
      }
    }
    if (droneSn) {
      const drRes = await fh2Get(baseUrl, `/openapi/v2.0/device/${encodeURIComponent(droneSn)}/state`, p.uuid);
      if (drRes.ok && drRes.data) {
        const stDr = drRes.data.device_state || drRes.data;
        const b0 = Array.isArray(stDr.battery?.batteries) ? stDr.battery.batteries[0] : null;
        if (typeof stDr.activation_time === "number" && stDr.activation_time > 0) {
          patch.drone_activated_at = new Date(stDr.activation_time * 1000).toISOString().slice(0, 10);
        }
        if (b0) {
          if (typeof b0.loop_times === "number") patch.current_battery_cycles = b0.loop_times;
          if (b0.sn) patch.battery_sn = String(b0.sn);
          const hvDays = typeof b0.high_voltage_storage_days === "number" ? b0.high_voltage_storage_days : null;
          patch.battery_cycle_note = `SN ${b0.sn || "-"}: ${b0.loop_times ?? 0}/400 cycle` + (hvDays !== null ? `, HV storage ${hvDays} hari` : "");
        }
        if (typeof stDr.total_flight_time === "number" && stDr.total_flight_time > 0) {
          patch.total_flight_hours = Math.round((stDr.total_flight_time / 3600) * 100) / 100;
        }
        if (typeof stDr.total_flight_sorties === "number" && stDr.total_flight_sorties > 0) {
          patch.total_flight_cycles = stDr.total_flight_sorties;
        }
      }
    }

    await upsertDock(patch);
  }
}

if (isDryRun) {
  console.log("Dry-run complete (no rows written to Supabase).");
} else if (!serviceKey) {
  console.log("Note: SUPABASE_SERVICE_ROLE_KEY not set; skipped writing rows to Supabase.");
} else {
  console.log("Sync complete.");
}
