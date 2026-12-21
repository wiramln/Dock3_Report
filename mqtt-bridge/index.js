// Relay bridge subscribing to FlightHub 2 MQTT telemetry broker topics
// and batching samples into the Supabase `mqtt-ingest` Edge Function.
import mqtt from "mqtt";

const MQTT_URL = process.env.MQTT_URL;
const MQTT_USERNAME = process.env.MQTT_USERNAME || undefined;
const MQTT_PASSWORD = process.env.MQTT_PASSWORD || undefined;
const MQTT_TOPIC = process.env.MQTT_TOPIC || "thing/product/+/osd";
const SUPABASE_INGEST_URL = process.env.SUPABASE_INGEST_URL;
const MQTT_INGEST_SECRET = process.env.MQTT_INGEST_SECRET;
const FLUSH_INTERVAL_MS = Number(process.env.FLUSH_INTERVAL_MS || 5000);

if (!MQTT_URL || !SUPABASE_INGEST_URL || !MQTT_INGEST_SECRET) {
  console.error("Missing required env vars: MQTT_URL, SUPABASE_INGEST_URL, MQTT_INGEST_SECRET");
  process.exit(1);
}

const buffer = [];

function normalizeOsd(topic, payload) {
  const parts = String(topic).split("/");
  const topicSn = parts.length >= 3 ? parts[2] : "";
  const host = payload?.data?.host || payload?.data || payload || {};
  const sn = String(payload?.data?.sn || payload?.sn || topicSn || "");
  if (!sn) return null;

  const battObj = host.battery || {};
  return {
    sn,
    recorded_at: payload?.timestamp ? new Date(Number(payload.timestamp)).toISOString() : new Date().toISOString(),
    battery_pct: typeof battObj.capacity_percent === "number" ? battObj.capacity_percent : (typeof host.capacity_percent === "number" ? host.capacity_percent : null),
    battery_temp_c: typeof battObj.batteries?.[0]?.temperature === "number" ? battObj.batteries[0].temperature : null,
    battery_cycles: typeof battObj.batteries?.[0]?.loop_times === "number" ? battObj.batteries[0].loop_times : null,
    wind_speed_ms: typeof host.wind_speed === "number" ? host.wind_speed : null,
    rainfall_status: host.rainfall !== undefined ? String(host.rainfall) : null,
    rtk_fixed: typeof host.position_state?.rtk_number === "number" ? host.position_state.rtk_number > 0 : null,
    alt_agl_m: typeof host.elevation === "number" ? host.elevation : null,
    lat: typeof host.latitude === "number" ? host.latitude : null,
    lon: typeof host.longitude === "number" ? host.longitude : null,
    raw: host,
  };
}

async function flushBuffer() {
  if (!buffer.length) return;
  const batch = buffer.splice(0, 100);
  try {
    const res = await fetch(SUPABASE_INGEST_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Ingest-Secret": MQTT_INGEST_SECRET,
      },
      body: JSON.stringify({ samples: batch }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      console.error(`Ingest failed (${res.status}): ${txt}`);
      buffer.unshift(...batch.slice(0, 50));
    } else {
      const out = await res.json().catch(() => ({}));
      console.log(`Flushed ${batch.length} telemetry samples (inserted=${out.inserted ?? "?"})`);
    }
  } catch (err) {
    console.error("Ingest network error:", err.message);
    buffer.unshift(...batch.slice(0, 50));
  }
}

const client = mqtt.connect(MQTT_URL, {
  username: MQTT_USERNAME,
  password: MQTT_PASSWORD,
  reconnectPeriod: 5000,
});

client.on("connect", () => {
  console.log(`Connected to MQTT broker: ${MQTT_URL}`);
  client.subscribe(MQTT_TOPIC, (err) => {
    if (err) console.error("Subscribe error:", err.message);
    else console.log(`Subscribed to ${MQTT_TOPIC}`);
  });
});

client.on("message", (topic, message) => {
  try {
    const parsed = JSON.parse(message.toString("utf8"));
    const sample = normalizeOsd(topic, parsed);
    if (sample) buffer.push(sample);
  } catch {
    // Ignore non-JSON payloads cleanly.
  }
});

client.on("error", (err) => console.error("MQTT error:", err.message));

const timer = setInterval(flushBuffer, FLUSH_INTERVAL_MS);
process.on("SIGTERM", async () => {
  clearInterval(timer);
  await flushBuffer();
  client.end(true, () => process.exit(0));
});
