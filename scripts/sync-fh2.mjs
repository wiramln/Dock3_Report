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
    const droneOnline = dr && typeof dr.device_online_status === "boolean" ? dr.device_online_status : Boolean(droneSn && dockOnline);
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
      last_synced_at: new Date().toISOString(),
    };
    if (relayPair) {
      const rgw = relayPair.gateway || relayPair;
      const relayOnline = typeof rgw.device_online_status === "boolean" ? rgw.device_online_status : rgw.online !== false;
      patch.relay_present = true;
      patch.relay_active_status = relayOnline ? "AKTIF" : "TIDAK_AKTIF";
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
