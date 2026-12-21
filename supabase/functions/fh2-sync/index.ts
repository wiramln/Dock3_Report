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

function classifyMissionCode(routeCode = "", taskName = "") {
  const rxSc = /(^|[^A-Z])SC([^A-Z]|$)|SC[0-9]|[0-9]SC/;
  const rxFp = /(^|[^A-Z])FP([^A-Z]|$)|FP[0-9]|[0-9]FP/;
  const r = routeCode.toUpperCase();
  const n = taskName.toUpperCase();
  if (rxSc.test(r) || rxSc.test(n)) return "SECURITY_PATROL";
  if (rxFp.test(r) || rxFp.test(n)) return "FIRE_PATROL";
  return "AD_HOC";
}

function mapFh2TaskStatus(status: unknown): "Selesai" | "RTH" | "Hold" | "Suspend" | "Cancel" {
  if (typeof status === "string" && Number.isNaN(Number(status))) {
    const s = status.trim().toLowerCase();
    if (s === "success") return "Selesai";
    if (s === "partially_done") return "RTH";
    if (s === "suspended") return "Suspend";
    if (s === "starting_failure" || s === "terminated" || s === "timeout") return "Cancel";
    return "Hold"; // waiting, executing, paused, preparing, queue_for_takeoff
  }
  const n = Number(status);
  if (n === 5) return "Selesai";
  if (n === 8) return "RTH";
  if (n === 6) return "Suspend";
  if (n === 1 || n === 4) return "Cancel";
  return "Hold"; // 0 waiting, 2 executing, 3 paused, 9 preparing
}

function buildTaskRemarkId(task: Record<string, unknown>, mappedStatus: string, taskName: string): string {
  const excs = Array.isArray(task.exceptions) ? (task.exceptions as Array<Record<string, unknown>>) : [];
  const firstExc = excs[0];
  const excText = firstExc
    ? `[${firstExc.code ?? "ERR"}] ${String(firstExc.message ?? "").trim()}`.trim()
    : "";
  const rawStr = typeof task.status === "string" ? task.status.toLowerCase() : "";
  const rawCode = Number(task.status);

  if (mappedStatus === "Selesai") return "";
  if (mappedStatus === "RTH") {
    return excText
      ? `RTH: ${excText}`
      : `RTH sebelum rute selesai penuh (status FH2: partially_done). Task: ${taskName}`;
  }
  if (mappedStatus === "Cancel") {
    if (excText) return `Batal: ${excText}`;
    if (rawStr === "starting_failure" || rawCode === 1) {
      return `Misi gagal dimulai (starting_failure di FlightHub 2). Task: ${taskName}`;
    }
    if (rawStr === "timeout") {
      return `Misi melewati batas waktu (timeout di FlightHub 2). Task: ${taskName}`;
    }
    return `Misi dihentikan atau dibatalkan (terminated di FlightHub 2). Task: ${taskName}`;
  }
  if (mappedStatus === "Suspend") {
    return excText
      ? `Ditunda: ${excText}`
      : `Misi ditunda/suspend (cuaca atau instruksi operasional). Task: ${taskName}`;
  }
  return "";
}

function mapTargetType(targetType: unknown): "HOTSPOT" | "VEHICLE" | "BOAT" | "HUMAN" | "OTHER" {
  const n = Number(targetType);
  if (n === 0) return "HUMAN";
  if (n === 1) return "VEHICLE";
  if (n === 2) return "BOAT";
  if (n === 3) return "HOTSPOT";
  return "OTHER";
}

function toWibDateAndTime(value: string | number | null | undefined) {
  if (!value) return { date: null, time: null, iso: null };
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return { date: null, time: null, iso: null };
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(dt);
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    date: `${g("year")}-${g("month")}-${g("day")}`,
    time: `${g("hour")}:${g("minute")}`,
    iso: dt.toISOString(),
  };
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
  let missionsSynced = 0;
  let alertsSynced = 0;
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

    await Promise.all(projects.map(async (p) => {
      const uuid = String(p.uuid ?? "");
      if (!uuid) return;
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
        return;
      }
      processed++;

      // VERIFY_IN_APIFOX: GET /openapi/v2.0/project/device
      const devRes = await fh2Request(baseUrl, "/openapi/v2.0/project/device", { token: fh2Token, projectUuid: uuid });
      if (!devRes.ok) {
        warnings.push(`Device list for ${p.name}: (${devRes.code}) ${devRes.message}`);
        return;
      }

      const devList: Array<Record<string, unknown>> = Array.isArray(devRes.data?.list) ? devRes.data.list : [];
      const pairEntry = devList.find((d) => {
        const gw = d.gateway as Record<string, unknown> | undefined;
        return Boolean(gw?.sn || d.gateway_sn || d.sn);
      });
      const relayPair = devList.find((d) => {
        const gw = d.gateway as Record<string, unknown> | undefined;
        const modelName = String(((gw?.device_model ?? d.device_model) as Record<string, unknown> | undefined)?.name ?? gw?.callsign ?? "");
        return /relay|o4|ground station/i.test(modelName);
      });

      if (pairEntry && dockRow?.id) {
        const gw = (pairEntry.gateway as Record<string, unknown> | undefined) ?? pairEntry;
        const dr = (pairEntry.drone as Record<string, unknown> | undefined) ?? null;
        const dockSn = String(gw.sn ?? pairEntry.gateway_sn ?? "");
        const droneSn = dr?.sn ? String(dr.sn) : (pairEntry.drone_sn ? String(pairEntry.drone_sn) : null);
        const dockOnline = typeof gw.device_online_status === "boolean"
          ? gw.device_online_status
          : gw.online !== false;
        const droneOnlineRaw = dr && typeof dr.device_online_status === "boolean"
          ? dr.device_online_status
          : null;
        // On DJI Dock 3, FH2 reports drone.device_online_status=false while the aircraft sleeps/charges inside an online Dock.
        const droneOnline = droneOnlineRaw === true || (Boolean(droneSn) && dockOnline);
        const droneNote = !droneSn
          ? "SN drone belum terdeteksi di FlightHub 2."
          : droneOnlineRaw === true
            ? "Drone online / aktif."
            : dockOnline
              ? "Standby di dalam Dock (Dock online)."
              : "Dock dan drone offline di FlightHub 2.";

        const patch: Record<string, unknown> = {
          dock_sn: dockSn || null,
          aircraft_sn: droneSn,
          operational_status: isDock3 ? (dockOnline ? "ONLINE" : "OFFLINE") : "INACTIVE",
          dock_active_status: isDock3 ? (dockOnline ? "AKTIF" : "TIDAK_AKTIF") : "TIDAK_AKTIF",
          drone_active_status: droneOnline ? "AKTIF" : "TIDAK_AKTIF",
          drone_active_note: droneNote,
          updated_at: nowIso,
        };
        if (relayPair) {
          const rgw = (relayPair.gateway as Record<string, unknown> | undefined) ?? relayPair;
          const relayOnline = typeof rgw.device_online_status === "boolean"
            ? rgw.device_online_status
            : rgw.online !== false;
          patch.relay_present = true;
          patch.relay_active_status = relayOnline ? "AKTIF" : "TIDAK_AKTIF";
        }

        if (dockSn) {
          // Confirmed live: GET /openapi/v2.0/device/{device_sn}/state -> { device_sn, device_model, device_state }
          const stRes = await fh2Request(baseUrl, `/openapi/v2.0/device/${encodeURIComponent(dockSn)}/state`, {
            token: fh2Token,
            projectUuid: uuid,
          });
          if (stRes.ok && stRes.data) {
            const raw = stRes.data as Record<string, unknown>;
            const st = (raw.device_state as Record<string, unknown> | undefined) ?? raw;
            const altPt = st.alternate_land_point as Record<string, unknown> | undefined;
            const charge = st.drone_charge_state as Record<string, unknown> | undefined;
            const maint = st.drone_battery_maintenance_info as Record<string, unknown> | undefined;

            if (typeof st.latitude === "number") patch.latitude = st.latitude;
            else if (typeof altPt?.latitude === "number") patch.latitude = altPt.latitude;

            if (typeof st.longitude === "number") patch.longitude = st.longitude;
            else if (typeof altPt?.longitude === "number") patch.longitude = altPt.longitude;

            if (st.firmware_version) patch.firmware_dock = String(st.firmware_version);
            if (typeof st.wind_speed === "number") patch.last_wind_ms = st.wind_speed;
            if (typeof charge?.capacity_percent === "number") patch.last_battery_pct = charge.capacity_percent;
            if (typeof st.activation_time === "number" && st.activation_time > 0) {
              patch.dock_activated_at = new Date(st.activation_time * 1000).toISOString().slice(0, 10);
            }
            if (typeof maint?.maintenance_state === "string" && maint.maintenance_state.trim()) {
              patch.device_maintenance_note = `FH2 Dock: ${maint.maintenance_state.trim()}`;
            }

            await supabase.from("telemetry_samples").insert({
              dock_id: dockRow.id,
              recorded_at: nowIso,
              battery_pct: typeof charge?.capacity_percent === "number" ? charge.capacity_percent : null,
              wind_speed_ms: typeof st.wind_speed === "number" ? st.wind_speed : null,
              lat: (patch.latitude as number | undefined) ?? null,
              lon: (patch.longitude as number | undefined) ?? null,
              source: "OPENAPI_STATE",
              raw_payload: raw,
            });
          } else {
            warnings.push(`Dock Thing Model ${dockSn}: (${stRes.code}) ${stRes.message}`);
          }
        }

        if (droneSn) {
          // Confirmed live: GET /openapi/v2.0/device/{drone_sn}/state -> battery.batteries[0].{sn, loop_times, high_voltage_storage_days}
          const drRes = await fh2Request(baseUrl, `/openapi/v2.0/device/${encodeURIComponent(droneSn)}/state`, {
            token: fh2Token,
            projectUuid: uuid,
          });
          if (drRes.ok && drRes.data) {
            const rawDr = drRes.data as Record<string, unknown>;
            const stDr = (rawDr.device_state as Record<string, unknown> | undefined) ?? rawDr;
            const batt = stDr.battery as Record<string, unknown> | undefined;
            const battArr = Array.isArray(batt?.batteries) ? batt.batteries as Array<Record<string, unknown>> : [];
            const b0 = battArr[0];

            if (typeof stDr.activation_time === "number" && stDr.activation_time > 0) {
              patch.drone_activated_at = new Date(stDr.activation_time * 1000).toISOString().slice(0, 10);
            }
            if (b0) {
              if (typeof b0.loop_times === "number") patch.current_battery_cycles = b0.loop_times;
              if (b0.sn) patch.battery_sn = String(b0.sn);
              const hvDays = typeof b0.high_voltage_storage_days === "number" ? b0.high_voltage_storage_days : null;
              const cycles = typeof b0.loop_times === "number" ? b0.loop_times : 0;
              patch.battery_cycle_note = `SN ${b0.sn || "-"}: ${cycles}/400 cycle` + (hvDays !== null ? `, HV storage ${hvDays} hari` : "");
            }
            if (typeof stDr.firmware_version === "string") patch.firmware_aircraft = stDr.firmware_version;
            if (typeof stDr.total_flight_time === "number" && stDr.total_flight_time > 0) {
              patch.total_flight_hours = Math.round((stDr.total_flight_time / 3600) * 100) / 100;
            }
            if (typeof stDr.total_flight_sorties === "number" && stDr.total_flight_sorties > 0) {
              patch.total_flight_cycles = stDr.total_flight_sorties;
            }
          } else {
            warnings.push(`Drone Thing Model ${droneSn}: (${drRes.code}) ${drRes.message}`);
          }
        }

        const { error: updErr } = await supabase.from("docks").update(patch).eq("id", dockRow.id);
        if (updErr) {
          warnings.push(`Update dock ${projectName}: ${updErr.message}`);
        }
      }

      // Confirmed live: GET /openapi/v2.0/wayline returns { list: [{ id, name, ... }] }
      const waylineMap = new Map<string, string>();
      if (isDock3 && dockRow?.id) {
        const wlRes = await fh2Request(baseUrl, "/openapi/v2.0/wayline?page=1&page_size=100", {
          token: fh2Token,
          projectUuid: uuid,
        });
        if (wlRes.ok && Array.isArray(wlRes.data?.list)) {
          const routeRows: Array<Record<string, unknown>> = [];
          for (const wl of wlRes.data.list as Array<Record<string, unknown>>) {
            const wlId = String(wl.id ?? "");
            const wlName = String(wl.name ?? wlId);
            if (!wlId) continue;
            waylineMap.set(wlId, wlName);
            routeRows.push({
              dock_id: dockRow.id,
              fh2_wayline_id: wlId,
              route_code: wlName,
              route_name: wlName,
              fungsi: classifyMissionCode(wlName, wlName),
              updated_at: nowIso,
            });
          }
          if (routeRows.length > 0) {
            const { error: wlErr } = await supabase.from("flight_routes").upsert(routeRows, { onConflict: "fh2_wayline_id" });
            if (wlErr) warnings.push(`Upsert routes ${projectName}: ${wlErr.message}`);
          }
        }
      }

      // Official Apifox spec C0165: GET /openapi/v2.0/flight-task/list?sn={dockSn}&begin_at={sec}&end_at={sec}
      // Also merges /flight-tasks/recent + pending Hold tasks via /flight-tasks/batch as backup.
      const syncDockSn = pairEntry
        ? String(((pairEntry.gateway as Record<string, unknown> | undefined) ?? pairEntry).sn ?? pairEntry.gateway_sn ?? "")
        : "";
      if (isDock3 && dockRow?.id && syncDockSn) {
        const startSec = Math.floor(new Date("2026-12-01T00:00:00+07:00").getTime() / 1000);
        const endSec = Math.floor(Date.now() / 1000) + 86400; // include today's scheduled flights
        const detailedMap = new Map<string, Record<string, unknown>>();

        const listPath = `/openapi/v2.0/flight-task/list?sn=${encodeURIComponent(syncDockSn)}&begin_at=${startSec}&end_at=${endSec}`;
        const listRes = await fh2Request(baseUrl, listPath, { token: fh2Token, projectUuid: uuid });
        if (listRes.ok && Array.isArray(listRes.data?.list)) {
          const firstList = listRes.data.list as Array<Record<string, unknown>>;
          for (const t of firstList) {
            const id = String(t.uuid ?? "");
            if (id) detailedMap.set(id, t);
          }
          // /flight-task/list caps at 100 entries per call; split into 7-day windows if near the cap.
          const total = Number((listRes.data?.pagination as Record<string, unknown> | undefined)?.total ?? firstList.length);
          if (firstList.length >= 95 || total > 100) {
            const step = 7 * 86400;
            for (let wStart = startSec; wStart < endSec; wStart += step) {
              const wEnd = Math.min(wStart + step, endSec);
              const wPath = `/openapi/v2.0/flight-task/list?sn=${encodeURIComponent(syncDockSn)}&begin_at=${wStart}&end_at=${wEnd}`;
              const wRes = await fh2Request(baseUrl, wPath, { token: fh2Token, projectUuid: uuid });
              if (wRes.ok && Array.isArray(wRes.data?.list)) {
                for (const wt of wRes.data.list as Array<Record<string, unknown>>) {
                  const id = String(wt.uuid ?? "");
                  if (id) detailedMap.set(id, wt);
                }
              }
            }
          }
        } else if (!listRes.ok) {
          warnings.push(`Task list ${projectName}: (${listRes.code}) ${listRes.message}`);
        }

        // Also fetch /flight-tasks/recent so live executing/waiting task is always included.
        const recentPath = `/openapi/v2.0/workspaces/${encodeURIComponent(uuid)}/flight-tasks/recent?sn[]=${encodeURIComponent(syncDockSn)}`;
        const recRes = await fh2Request(baseUrl, recentPath, { token: fh2Token, projectUuid: uuid });
        if (recRes.ok && Array.isArray(recRes.data?.list)) {
          const recList = recRes.data.list as Array<Record<string, unknown>>;
          const missingUuids = recList.map((t) => String(t.uuid ?? "")).filter((id) => id && !detailedMap.has(id));
          if (missingUuids.length > 0) {
            const qs = missingUuids.map((id) => `task_uuids=${encodeURIComponent(id)}`).join("&");
            const bRes = await fh2Request(baseUrl, `/openapi/v2.0/workspaces/${encodeURIComponent(uuid)}/flight-tasks/batch?${qs}`, { token: fh2Token, projectUuid: uuid });
            if (bRes.ok && Array.isArray(bRes.data?.list)) {
              for (const bt of bRes.data.list as Array<Record<string, unknown>>) {
                const id = String(bt.uuid ?? "");
                if (id) detailedMap.set(id, bt);
              }
            }
          }
        }

        const detailedTasks = Array.from(detailedMap.values());
        const missionRows: Array<Record<string, unknown>> = [];
        for (const task of detailedTasks) {
          const taskUuid = String(task.uuid ?? "");
          if (!taskUuid) continue;
          const taskName = String(task.name ?? taskUuid);
          const waylineUuid = task.wayline_uuid ? String(task.wayline_uuid) : "";
          const routeCode = waylineMap.get(waylineUuid) ?? taskName;
          const startObj = toWibDateAndTime((task.run_at ?? task.begin_at ?? nowIso) as string);
          const endObj = toWibDateAndTime((task.completed_at ?? task.end_at ?? null) as string | null);

          let durationMin: number | null = null;
          if (startObj.iso && endObj.iso) {
            const diffMin = (new Date(endObj.iso).getTime() - new Date(startObj.iso).getTime()) / 60000;
            if (diffMin >= 0 && diffMin <= 600) durationMin = Math.round(diffMin * 10) / 10;
          }

          const mappedStatus = mapFh2TaskStatus(task.status);
          missionRows.push({
            mission_id: taskUuid,
            fh2_task_uuid: taskUuid,
            dock_id: dockRow.id,
            mission_date: startObj.date ?? nowIso.slice(0, 10),
            start_time: startObj.time,
            end_time: endObj.time,
            started_at: startObj.iso,
            ended_at: endObj.iso,
            duration_min: durationMin,
            route_code: routeCode,
            fungsi: classifyMissionCode(routeCode, taskName),
            status: mappedStatus,
            remarks: buildTaskRemarkId(task, mappedStatus, taskName),
            source: "FH2_API",
            raw_payload: task,
            updated_at: nowIso,
          });
        }

        if (missionRows.length > 0) {
          for (let i = 0; i < missionRows.length; i += 100) {
            const chunk = missionRows.slice(i, i + 100);
            const { error: msnErr } = await supabase.from("flight_missions").upsert(chunk, { onConflict: "mission_id" });
            if (msnErr) {
              warnings.push(`Upsert missions ${projectName}: ${msnErr.message}`);
            } else {
              missionsSynced += chunk.length;
            }
          }
        }

        // Official Apifox spec C0164: GET /openapi/v2.0/flight-task/{task_uuid}/track
        // Progressively enrich distance_km, duration_min, and max altitude_m for completed/RTH automated tasks missing track data.
        const { data: missingTrackRows } = await supabase
          .from("flight_missions")
          .select("mission_id, fh2_task_uuid, raw_payload")
          .eq("dock_id", dockRow.id)
          .eq("source", "FH2_API")
          .in("status", ["Selesai", "RTH"])
          .or("distance_km.is.null,altitude_m.is.null")
          .order("mission_date", { ascending: false })
          .limit(8);

        if (Array.isArray(missingTrackRows) && missingTrackRows.length > 0) {
          await Promise.all(missingTrackRows.map(async (mr) => {
            const tId = String(mr.fh2_task_uuid ?? mr.mission_id ?? "");
            if (!tId) return;
            const rawType = String((mr.raw_payload as Record<string, unknown> | null)?.flight_type ?? "");
            if (rawType === "manual") return;
            const trRes = await fh2Request(baseUrl, `/openapi/v2.0/flight-task/${encodeURIComponent(tId)}/track`, {
              token: fh2Token,
              projectUuid: uuid,
              timeoutMs: 10000,
            });
            if (!trRes.ok || !trRes.data?.track) return; // 219035/219039/404(219017) are normal states
            const track = trRes.data.track as Record<string, unknown>;
            const upd: Record<string, unknown> = { updated_at: nowIso };
            if (typeof track.flight_distance === "number" && track.flight_distance > 0) {
              upd.distance_km = Math.round((track.flight_distance / 1000) * 100) / 100;
            }
            if (typeof track.flight_duration === "number" && track.flight_duration > 0) {
              upd.duration_min = Math.round((track.flight_duration / 60) * 10) / 10;
            }
            if (Array.isArray(track.points) && track.points.length > 0) {
              const cruisingHeights: number[] = [];
              for (const pt of track.points as Array<Record<string, unknown>>) {
                if (typeof pt.height === "number" && Number.isFinite(pt.height) && pt.height >= 15) {
                  cruisingHeights.push(pt.height);
                }
              }
              if (cruisingHeights.length > 0) {
                // Ignore RTH/takeoff/landing spikes by picking the dominant cruising altitude (5m bucket mode),
                // falling back to median when heights vary continuously (e.g. terrain following).
                const buckets = new Map<number, number[]>();
                for (const h of cruisingHeights) {
                  const key = Math.round(h / 5) * 5;
                  const arr = buckets.get(key);
                  if (arr) arr.push(h);
                  else buckets.set(key, [h]);
                }
                let bestArr: number[] = [];
                for (const arr of buckets.values()) {
                  if (arr.length > bestArr.length) bestArr = arr;
                }
                const target = bestArr.length >= cruisingHeights.length * 0.2 ? bestArr : cruisingHeights;
                const sorted = [...target].sort((a, b) => a - b);
                const mid = Math.floor(sorted.length / 2);
                const medianH = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
                upd.altitude_m = Math.round(medianH);
              }
            }
            if (Object.keys(upd).length > 1) {
              await supabase.from("flight_missions").update(upd).eq("mission_id", mr.mission_id);
            }
          }));
        }

        // Official Apifox spec: GET /openapi/v2.0/ai-alert-record?flight_id=uuid1,uuid2
        const taskUuids = detailedTasks.map((t) => String(t.uuid ?? "")).filter(Boolean);
        for (let i = 0; i < taskUuids.length; i += 25) {
          const idChunk = taskUuids.slice(i, i + 25);
          const alertPath = `/openapi/v2.0/ai-alert-record?flight_id=${encodeURIComponent(idChunk.join(","))}&page=1&page_size=50`;
          const alRes = await fh2Request(baseUrl, alertPath, { token: fh2Token, projectUuid: uuid });
          if (!alRes.ok) {
            warnings.push(`AI alerts ${projectName}: (${alRes.code}) ${alRes.message}`);
            break;
          }
          const grouped = (alRes.data?.data as Record<string, Array<Record<string, unknown>>> | undefined) ?? {};
          const alertRows: Array<Record<string, unknown>> = [];
          for (const [flightId, records] of Object.entries(grouped)) {
            if (!Array.isArray(records)) continue;
            for (const rec of records) {
              const alertUuid = String(rec.alert_uuid ?? "");
              if (!alertUuid) continue;
              const info = Array.isArray(rec.target_alert_infos) ? (rec.target_alert_infos[0] as Record<string, unknown> | undefined) : undefined;
              const objType = mapTargetType(info?.target_type);
              const loc = rec.location as Record<string, unknown> | undefined;
              const ts = typeof rec.timestamp === "number" ? new Date(rec.timestamp).toISOString() : nowIso;
              alertRows.push({
                detection_id: alertUuid,
                fh2_event_id: alertUuid,
                dock_id: dockRow.id,
                mission_id: flightId || null,
                detected_at: ts,
                patrol_type: objType === "HOTSPOT" ? "FIRE_PATROL" : "SECURITY_PATROL",
                warning_type: info?.label ? String(info.label) : "DJI FlightHub 2 AI",
                trigger_condition: rec.reason ? String(rec.reason) : null,
                object_type: objType,
                confidence: typeof info?.target_value === "number" ? info.target_value : null,
                lat: typeof loc?.latitude === "number" ? loc.latitude : null,
                lon: typeof loc?.longitude === "number" ? loc.longitude : null,
                altitude_m: typeof loc?.altitude === "number" ? loc.altitude : null,
                photo_vis_url: rec.thumbnail_url ? String(rec.thumbnail_url) : null,
                raw_payload: rec,
              });
            }
          }
          if (alertRows.length > 0) {
            const { error: detErr } = await supabase.from("ai_detections").upsert(alertRows, { onConflict: "detection_id" });
            if (detErr) {
              warnings.push(`Upsert alerts ${projectName}: ${detErr.message}`);
            } else {
              alertsSynced += alertRows.length;
            }
          }
        }
      }
    }));

    await supabase.from("fh2_sync_runs").insert({
      source: "OPENAPI_SYNC",
      status: warnings.length ? "PARTIAL" : "OK",
      records_processed: processed + missionsSynced + alertsSynced,
      message: warnings.length
        ? warnings.slice(0, 5).join("; ")
        : `Synced ${projects.length} projects, ${missionsSynced} missions, ${alertsSynced} AI alerts from ${baseUrl}`,
      details: { baseUrl, projectCount: projects.length, missionsSynced, alertsSynced, warningCount: warnings.length },
      started_at: startedAt,
      finished_at: new Date().toISOString(),
    });

    return jsonResponse({
      ok: true,
      baseUrl,
      projects: projects.length,
      processed,
      missionsSynced,
      alertsSynced,
      warnings,
    });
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
