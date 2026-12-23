#!/usr/bin/env node
// Interactive CLI chat for Dock3_Report AI Data Analyst (Windows CMD / PowerShell / macOS / Linux).
// Zero external dependencies (uses Node.js built-in fetch and readline/promises).
// Usage:
//   node scripts/chat-ai.mjs
//   node scripts/chat-ai.mjs --q "Analisis tren penerbangan sejak 1 Desember"
//   node scripts/chat-ai.mjs --region="Region Kalbar B" --start=2026-12-01 --end=2026-12-22

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function readPublicConfig() {
  let supabaseUrl = process.env.SUPABASE_URL || "";
  let anonKey = process.env.SUPABASE_ANON_KEY || "";
  if (!supabaseUrl || !anonKey) {
    const cfgPath = path.join(repoRoot, "config.js");
    if (fs.existsSync(cfgPath)) {
      const txt = fs.readFileSync(cfgPath, "utf8");
      const urlMatch = txt.match(/SUPABASE_URL:\s*["']([^"']+)["']/);
      const keyMatch = txt.match(/SUPABASE_ANON_KEY:\s*["']([^"']+)["']/);
      if (!supabaseUrl && urlMatch) supabaseUrl = urlMatch[1];
      if (!anonKey && keyMatch) anonKey = keyMatch[1];
    }
  }
  return {
    supabaseUrl: supabaseUrl.replace(/\/+$/, ""),
    anonKey,
  };
}

function getWibToday() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function parseArgs(argv) {
  const opts = {
    question: "",
    region: "ALL",
    dockId: "ALL",
    periodStart: "2026-12-01",
    periodEnd: getWibToday(),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--q" && argv[i + 1]) {
      opts.question = argv[++i];
    } else if (arg.startsWith("--q=")) {
      opts.question = arg.slice(4);
    } else if (arg.startsWith("--region=")) {
      opts.region = arg.slice(9) || "ALL";
    } else if (arg.startsWith("--dock=")) {
      opts.dockId = arg.slice(7) || "ALL";
    } else if (arg.startsWith("--start=")) {
      opts.periodStart = arg.slice(8) || "2026-12-01";
    } else if (arg.startsWith("--end=")) {
      opts.periodEnd = arg.slice(6) || getWibToday();
    }
  }
  return opts;
}

async function askAiChat(cfg, state, history, question) {
  const url = `${cfg.supabaseUrl}/functions/v1/ai-chat`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: cfg.anonKey,
      Authorization: `Bearer ${cfg.anonKey}`,
    },
    body: JSON.stringify({
      question,
      history: history.slice(-8),
      periodStart: state.periodStart,
      periodEnd: state.periodEnd,
      region: state.region,
      dockId: state.dockId,
    }),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg = data?.error || data?.message || text.slice(0, 240);
    throw new Error(`HTTP ${res.status}: ${msg}`);
  }
  if (!data?.reply) {
    throw new Error("Respons ai-chat kosong. Pastikan Edge Function ai-chat sudah di-deploy.");
  }
  return data;
}

function printHelp(state) {
  console.log("\nPerintah yang tersedia:");
  console.log("  /region <nama>                 Filter region (contoh: /region Region Kalbar B, atau /region ALL)");
  console.log("  /periode <mulai> <akhir>       Ubah rentang tanggal YYYY-MM-DD (contoh: /periode 2026-12-01 2026-12-22)");
  console.log("  /status                        Lihat filter aktif saat ini");
  console.log("  /clear                         Hapus riwayat percakapan");
  console.log("  /help                          Tampilkan bantuan ini");
  console.log("  exit                           Keluar dari chat\n");
  console.log(`Filter aktif: ${state.periodStart} s.d. ${state.periodEnd} | Region: ${state.region}\n`);
}

async function main() {
  const cfg = readPublicConfig();
  if (!cfg.supabaseUrl || !cfg.anonKey) {
    console.error("ERROR: SUPABASE_URL / SUPABASE_ANON_KEY tidak ditemukan di env atau config.js.");
    process.exit(1);
  }

  const opts = parseArgs(process.argv.slice(2));
  const state = {
    periodStart: opts.periodStart,
    periodEnd: opts.periodEnd,
    region: opts.region,
    dockId: opts.dockId,
  };
  const history = [];

  // One-shot mode
  if (opts.question) {
    try {
      const res = await askAiChat(cfg, state, history, opts.question);
      const engineLabel = res.engine === "LLM_GEMINI" ? "Gemini" : res.engine === "LLM_OPENAI" ? "OpenAI" : "Analisis Lokal";
      console.log(`[${engineLabel} | ${res.period || `${state.periodStart} s.d. ${state.periodEnd}`}]\n`);
      console.log(res.reply);
      return;
    } catch (err) {
      console.error(`Gagal: ${err.message}`);
      process.exit(1);
    }
  }

  console.log("==============================================================");
  console.log("  Dock3_Report - Asisten Data AI (CMD / PowerShell)");
  console.log("==============================================================");
  console.log(`Periode : ${state.periodStart} s.d. ${state.periodEnd}`);
  console.log(`Region  : ${state.region}`);
  console.log("Ketik /help untuk daftar perintah, atau 'exit' untuk keluar.\n");

  const rl = readline.createInterface({ input, output });
  try {
    while (true) {
      const line = (await rl.question("Anda > ")).trim();
      if (!line) continue;
      const lower = line.toLowerCase();

      if (lower === "exit" || lower === "quit" || lower === "/exit") {
        console.log("Selesai.");
        break;
      }
      if (lower === "/help") {
        printHelp(state);
        continue;
      }
      if (lower === "/clear") {
        history.length = 0;
        console.log("Riwayat percakapan dihapus.\n");
        continue;
      }
      if (lower === "/status") {
        console.log(`Periode: ${state.periodStart} s.d. ${state.periodEnd} | Region: ${state.region} | Riwayat: ${history.length} pesan\n`);
        continue;
      }
      if (lower.startsWith("/region ")) {
        state.region = line.slice(8).trim() || "ALL";
        console.log(`Region diset ke: ${state.region}\n`);
        continue;
      }
      if (lower.startsWith("/periode ")) {
        const parts = line.slice(9).trim().split(/\s+/);
        if (parts.length >= 2) {
          state.periodStart = parts[0];
          state.periodEnd = parts[1];
          console.log(`Periode diset ke: ${state.periodStart} s.d. ${state.periodEnd}\n`);
        } else {
          console.log("Format: /periode YYYY-MM-DD YYYY-MM-DD\n");
        }
        continue;
      }

      process.stdout.write("AI sedang menganalisis database...\r");
      try {
        const res = await askAiChat(cfg, state, history, line);
        const engineLabel = res.engine === "LLM_GEMINI" ? "Gemini" : res.engine === "LLM_OPENAI" ? "OpenAI" : "Analisis Lokal";
        console.log(`\nAI [${engineLabel} | ${res.period || `${state.periodStart} s.d. ${state.periodEnd}`}] >`);
        console.log(res.reply);
        console.log("");
        history.push({ role: "user", content: line });
        history.push({ role: "assistant", content: res.reply });
      } catch (err) {
        console.log(`\nGagal: ${err.message}\n`);
      }
    }
  } finally {
    rl.close();
  }
}

main();
