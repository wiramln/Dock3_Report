#!/usr/bin/env node
// Read-only diagnostic probe for DJI FlightHub 2 Public Cloud OpenAPI V2.0.
// Prints HTTP status, FH2 code, top-level keys, and 1 sample item per endpoint
// so exact field names can be mapped safely into fh2-sync and sync-fh2.mjs.
// VERIFY_IN_APIFOX: https://s.apifox.cn/5113ab93-b1c2-4f3c-bc06-c3656c5352fb
//
// PowerShell usage:
//   $env:FH2_USER_TOKEN="YOUR_TOKEN"
//   node scripts/probe-fh2-missions.mjs
//   node scripts/probe-fh2-missions.mjs --project=D3-THP6-1-Kantor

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

  try {
    const res = await fetch(`${baseUrl}${path}`, { method: "GET", headers });
    const text = await res.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return {
      httpStatus: res.status,
      code: body?.code ?? null,
      message: body?.message ?? (text ? text.slice(0, 120) : ""),
      data: body?.data ?? null,
    };
  } catch (err) {
    return { httpStatus: 0, code: "FETCH_ERR", message: err.message, data: null };
  }
}

function summarize(data) {
  if (data === null || data === undefined) return { type: "null" };
  if (Array.isArray(data)) {
    return {
      type: "array",
      count: data.length,
      sampleKeys: data[0] && typeof data[0] === "object" ? Object.keys(data[0]) : null,
      sample: data[0] ?? null,
    };
  }
  if (typeof data === "object") {
    const listKey = ["list", "items", "records", "tasks"].find((k) => Array.isArray(data[k]));
    return {
      type: "object",
      keys: Object.keys(data),
      listKey: listKey || null,
      listCount: listKey ? data[listKey].length : null,
      sample: listKey ? (data[listKey][0] ?? null) : data,
    };
  }
  return { type: typeof data, value: data };
}

function trimSample(obj) {
  const json = JSON.stringify(obj, null, 2);
  if (json.length <= 1600) return json;
  return `${json.slice(0, 1600)}\n... (truncated)`;
}

console.log(`FH2 Base URL: ${baseUrl}`);
const projRes = await fh2Get("/openapi/v2.0/project?usage=complete&page=1&page_size=50");
if (projRes.httpStatus !== 200 || (projRes.code !== null && projRes.code !== 0)) {
  console.error("Failed listing projects:", projRes.httpStatus, projRes.code, projRes.message);
  process.exit(1);
}

const projects = Array.isArray(projRes.data?.list) ? projRes.data.list : [];
console.log(`Projects found: ${projects.length}`);

const target = projectArg
  ? projects.find((p) => String(p.name || "").toLowerCase() === projectArg.toLowerCase())
  : projects.find((p) => /^D3-/i.test(String(p.name || ""))) || projects[0];

if (!target) {
  console.error("Target project not found.");
  process.exit(1);
}

console.log(`\nProbing project: ${target.name} (${target.uuid})`);

const devRes = await fh2Get("/openapi/v2.0/project/device", target.uuid);
console.log("\n=== GET /openapi/v2.0/project/device ===");
console.log(`HTTP ${devRes.httpStatus} | code=${devRes.code} | msg=${devRes.message}`);
console.log(trimSample(summarize(devRes.data)));

const devList = Array.isArray(devRes.data?.list) ? devRes.data.list : [];
const firstDock = devList.find((d) => d.gateway_sn || d.sn) || {};
const dockSn = firstDock.gateway_sn || firstDock.sn || "";
const droneSn = firstDock.drone_sn || "";
console.log(`\nDetected dockSn="${dockSn}" droneSn="${droneSn}"`);

// Candidate read-only OpenAPI V2.0 endpoints (VERIFY_IN_APIFOX).
const candidates = [
  dockSn ? `/openapi/v2.0/device/${encodeURIComponent(dockSn)}/state` : null,
  droneSn ? `/openapi/v2.0/device/${encodeURIComponent(droneSn)}/state` : null,
  "/openapi/v2.0/flight-task?page=1&page_size=5",
  "/openapi/v2.0/flight-record?page=1&page_size=5",
  "/openapi/v2.0/flight-records?page=1&page_size=5",
  "/openapi/v2.0/wayline?page=1&page_size=5",
  "/openapi/v2.0/alert?page=1&page_size=5",
  "/openapi/v2.0/ai-alert?page=1&page_size=5",
  "/openapi/v2.0/event?page=1&page_size=5",
  dockSn ? `/openapi/v2.0/device/${encodeURIComponent(dockSn)}/hms?page=1&page_size=5` : null,
  "/openapi/v2.0/device/hms?page=1&page_size=5",
].filter(Boolean);

for (const path of candidates) {
  const r = await fh2Get(path, target.uuid);
  console.log(`\n=== GET ${path} ===`);
  console.log(`HTTP ${r.httpStatus} | code=${r.code} | msg=${r.message}`);
  if (r.httpStatus === 200 && r.code === 0 && r.data !== null) {
    console.log(trimSample(summarize(r.data)));
  }
}

console.log("\nProbe complete. Paste output yang bertanda code=0 ke chat untuk mapping field exact ke fh2-sync.");
