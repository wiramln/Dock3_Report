// Shared helpers for FlightHub 2 Public Cloud OpenAPI V2.0 & EventAPI security.
// Reference: https://s.apifox.cn/5113ab93-b1c2-4f3c-bc06-c3656c5352fb

export const FH2_PUBLIC_HOSTS = [
  "https://es-flight-api-us.djigate.com",
  "https://es-flight-api-eu.djigate.com",
];

export function classifyMissionCode(routeCode = "", missionId = "") {
  const rxSc = /(^|[^A-Z])SC([^A-Z]|$)|SC[0-9]|[0-9]SC/;
  const rxFp = /(^|[^A-Z])FP([^A-Z]|$)|FP[0-9]|[0-9]FP/;
  const a = String(routeCode || "").toUpperCase();
  const b = String(missionId || "").toUpperCase();
  if (rxSc.test(a) || rxSc.test(b)) return "SECURITY_PATROL";
  if (rxFp.test(a) || rxFp.test(b)) return "FIRE_PATROL";
  return "AD_HOC";
}

export async function fh2Request(baseUrl, path, { token, projectUuid, timeoutMs = 12000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = {
      "X-User-Token": token,
      "X-Language": "en",
      "X-Request-Id": crypto.randomUUID(),
    };
    if (projectUuid) headers["X-Project-Uuid"] = projectUuid;

    const res = await fetch(`${baseUrl}${path}`, { headers, signal: controller.signal });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      return { ok: false, status: res.status, code: body?.code ?? res.status, message: body?.message ?? `HTTP ${res.status}`, data: null };
    }
    // DJI Public Cloud OpenAPI frequently returns HTTP 200 with a non-zero code on errors.
    if (body && typeof body.code === "number" && body.code !== 0) {
      return { ok: false, status: res.status, code: body.code, message: body.message || "FH2 API error", data: null };
    }
    return { ok: true, status: res.status, code: 0, message: body?.message ?? "OK", data: body?.data ?? null };
  } catch (err) {
    return { ok: false, status: 0, code: -1, message: err.name === "AbortError" ? "Request timeout" : String(err), data: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyHmacSha256Hex(secret, rawBody, providedSignature) {
  if (!secret || !providedSignature) return false;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody));
  const computed = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  const cleanProvided = String(providedSignature).trim().replace(/^sha256=/i, "").toLowerCase();
  if (computed.length !== cleanProvided.length) return false;

  // Constant-time comparison to prevent timing leaks.
  let diff = 0;
  for (let i = 0; i < computed.length; i++) {
    diff |= computed.charCodeAt(i) ^ cleanProvided.charCodeAt(i);
  }
  return diff === 0;
}

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-ingest-secret, x-dji-signature",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

export function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}
