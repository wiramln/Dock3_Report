// Inisialisasi Supabase JS v2 client untuk browser (ESM via CDN).
// Tidak memerlukan bundler/npm untuk menjalankan halaman statis ini.
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const PLACEHOLDER_KEY = "YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY";

export function getSupabaseConfig() {
  const cfg = window.APP_CONFIG || {};
  const url = (cfg.SUPABASE_URL || "").trim();
  const key = (cfg.SUPABASE_ANON_KEY || "").trim();
  const projectRef = (cfg.SUPABASE_PROJECT_REF || "").trim();
  const isConfigured =
    Boolean(url) &&
    Boolean(key) &&
    key !== PLACEHOLDER_KEY &&
    !url.includes("YOUR_PROJECT_REF");

  return { projectRef, url, key, isConfigured };
}

export function createSupabaseClient() {
  const { url, key, isConfigured } = getSupabaseConfig();
  if (!isConfigured) {
    return null;
  }
  return createClient(url, key, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
    },
  });
}

export const supabase = createSupabaseClient();

/**
 * Menguji konektivitas HTTP ke endpoint Auth/REST Supabase menggunakan publishable/anon key.
 */
export async function checkSupabaseConnection() {
  const cfg = getSupabaseConfig();
  if (!cfg.isConfigured) {
    return {
      ok: false,
      state: "unconfigured",
      message: "SUPABASE_ANON_KEY belum diisi di config.js.",
    };
  }

  const start = performance.now();
  try {
    const res = await fetch(`${cfg.url}/auth/v1/health`, {
      method: "GET",
      headers: {
        apikey: cfg.key,
        Authorization: `Bearer ${cfg.key}`,
      },
    });
    const latencyMs = Math.round(performance.now() - start);

    if (!res.ok) {
      return {
        ok: false,
        state: "error",
        status: res.status,
        latencyMs,
        message: `Supabase merespons dengan status HTTP ${res.status}. Periksa kembali key di config.js.`,
      };
    }

    const data = await res.json().catch(() => ({}));
    return {
      ok: true,
      state: "connected",
      status: res.status,
      latencyMs,
      details: data,
      message: `Terhubung ke Supabase (${latencyMs} ms).`,
    };
  } catch (err) {
    return {
      ok: false,
      state: "error",
      message: `Gagal menghubungi server Supabase: ${err.message}`,
    };
  }
}
