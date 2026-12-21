#!/usr/bin/env node
// Read-only probe for DJI FlightHub 2 Public Cloud OpenAPI V2.0 flight-task/list query params.
// PowerShell usage:
//   $env:FH2_USER_TOKEN="YOUR_TOKEN"
//   node scripts/probe-fh2-tasks.mjs --project=D3-THP6-1-Kantor

import crypto from "node:crypto";

const token = process.env.FH2_USER_TOKEN || "";
const baseUrl = (process.env.FH2_BASE_URL || "https://es-flight-api-us.djigate.com").replace(/\/+$/, "");
const projectArg = (process.argv.find((a) => a.startsWith("--project=")) || "").replace("--project=", "").trim();

if (!token) {
  console.error("ERROR: Set FH2_USER_TOKEN environment variable first.");
  process.exit(1);
}

async function fh2Get(path, projectUuid) {
  const headers = {
    "X-User-Token": token,
    "X-Language": "en",
    "X-Request-Id": crypto.randomUUID(),
  };
  if (projectUuid) headers["X-Project-Uuid"] = projectUuid;
  const res = await fetch(`${baseUrl}${path}`, { method: "GET", headers });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { httpStatus: res.status, code: body?.code ?? null, message: body?.message ?? text.slice(0, 120), data: body?.data ?? null };
}

const projRes = await fh2Get("/openapi/v2.0/project?usage=complete&page=1&page_size=50");
const projects = Array.isArray(projRes.data?.list) ? projRes.data.list : [];
const target = projectArg
  ? projects.find((p) => String(p.name || "").toLowerCase() === projectArg.toLowerCase())
  : projects.find((p) => /^D3-/i.test(String(p.name || ""))) || projects[0];

if (!target) {
  console.error("Project not found.");
  process.exit(1);
}

const nowMs = Date.now();
const weekAgoMs = nowMs - 7 * 86400 * 1000;
const nowSec = Math.floor(nowMs / 1000);
const weekAgoSec = Math.floor(weekAgoMs / 1000);

console.log(`Probing flight-task/list for ${target.name} (${target.uuid})`);

const queries = [
  `/openapi/v2.0/flight-task/list?page=1&page_size=10&begin_at=${weekAgoMs}&end_at=${nowMs}`,
  `/openapi/v2.0/flight-task/list?page=1&page_size=10&begin_at=${weekAgoSec}&end_at=${nowSec}`,
  `/openapi/v2.0/flight-task/list?page=1&page_size=10&start_time=${weekAgoMs}&end_time=${nowMs}`,
  `/openapi/v2.0/flight-task/list?page=1&page_size=10&status=ok`,
  `/openapi/v2.0/flight-task/list?page=1&page_size=10&status=done`,
  `/openapi/v2.0/flight-task/list?page=1&page_size=10&status=completed`,
  `/openapi/v2.0/flight-task/list?page=1&page_size=10&status=finished`,
  `/openapi/v2.0/flight-task/list?page=1&page_size=10&task_status=ok`,
  `/openapi/v2.0/flight-task/list?page=1&page_size=10&task_type=wayline`,
  `/openapi/v2.0/flight-task/list?page=1&page_size=10&order_type=desc`,
  `/openapi/v2.0/flight-task/list?page=1&page_size=10&filter_status=0,1,2,3,4,5,6`,
];

for (const path of queries) {
  const r = await fh2Get(path, target.uuid);
  const total = r.data?.pagination?.total ?? null;
  const listLen = Array.isArray(r.data?.list) ? r.data.list.length : null;
  console.log(`\nGET ${path}`);
  console.log(`  HTTP ${r.httpStatus} | code=${r.code} | total=${total} | listLen=${listLen} | msg=${r.message}`);
  if (listLen && listLen > 0) {
    console.log("  SAMPLE:", JSON.stringify(r.data.list[0], null, 2).slice(0, 1800));
    break;
  }
}

// Also inspect full dock device_state keys to see if flight hours/sorties exist under another name.
const devRes = await fh2Get("/openapi/v2.0/project/device", target.uuid);
const firstPair = (devRes.data?.list || []).find((d) => d.gateway?.sn || d.drone?.sn) || {};
const droneSn = firstPair.drone?.sn || "";
if (droneSn) {
  const drRes = await fh2Get(`/openapi/v2.0/device/${encodeURIComponent(droneSn)}/state`, target.uuid);
  const st = drRes.data?.device_state || {};
  console.log(`\nDrone (${droneSn}) device_state keys:`, Object.keys(st).join(", "));
  for (const k of ["total_flight_distance", "total_flight_time", "total_flight_sorties", "distance", "elevation", "height", "wind_speed"]) {
    if (k in st) console.log(`  ${k}:`, st[k]);
  }
}

console.log("\nDone. Paste output ke chat.");
