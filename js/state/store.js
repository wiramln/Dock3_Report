// Safe localStorage persistence for analyst UI preferences and chat history.
// Gracefully no-ops in non-browser environments (e.g. Node unit tests) or restricted storage modes.

export const PREFS_KEY = "dock3_prefs_v1";
export const CHAT_KEY = "dock3_chat_v1";
const MAX_CHAT_MESSAGES = 40;

const VALID_VIEWS = new Set(["overview", "inputs", "compliance", "maintenance", "chat", "reports", "admin"]);
const VALID_HORIZONS = new Set(["daily", "weekly", "monthly", "bimonthly", "yearly"]);
const VALID_REPORT_TABS = new Set(["daily-pkg", "weekly-tbl", "region-email", "whatsapp"]);

function getSafeStorage(storage) {
  if (storage) return storage;
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    return null;
  }
  return null;
}

export function loadPersistedPrefs(storage) {
  const s = getSafeStorage(storage);
  if (!s) return {};
  try {
    const raw = s.getItem(PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out = {};
    if (VALID_VIEWS.has(parsed.view)) out.view = parsed.view;
    if (VALID_HORIZONS.has(parsed.horizon)) out.horizon = parsed.horizon;
    if (VALID_REPORT_TABS.has(parsed.reportTab)) out.reportTab = parsed.reportTab;
    if (typeof parsed.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date)) out.date = parsed.date;
    if (typeof parsed.region === "string" && parsed.region) out.region = parsed.region;
    if (typeof parsed.dockId === "string" && parsed.dockId) out.dockId = parsed.dockId;
    return out;
  } catch {
    return {};
  }
}

export function savePersistedPrefs(prefs, storage) {
  const s = getSafeStorage(storage);
  if (!s) return false;
  try {
    const payload = {
      view: VALID_VIEWS.has(prefs?.view) ? prefs.view : "overview",
      horizon: VALID_HORIZONS.has(prefs?.horizon) ? prefs.horizon : "daily",
      reportTab: VALID_REPORT_TABS.has(prefs?.reportTab) ? prefs.reportTab : "daily-pkg",
      date: typeof prefs?.date === "string" ? prefs.date : "",
      region: typeof prefs?.region === "string" ? prefs.region : "ALL",
      dockId: typeof prefs?.dockId === "string" ? prefs.dockId : "ALL",
    };
    s.setItem(PREFS_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function loadChatHistory(storage) {
  const s = getSafeStorage(storage);
  if (!s) return [];
  try {
    const raw = s.getItem(CHAT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
      .slice(-MAX_CHAT_MESSAGES);
  } catch {
    return [];
  }
}

export function saveChatHistory(messages, storage) {
  const s = getSafeStorage(storage);
  if (!s) return false;
  try {
    const safe = Array.isArray(messages)
      ? messages
        .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
        .slice(-MAX_CHAT_MESSAGES)
      : [];
    s.setItem(CHAT_KEY, JSON.stringify(safe));
    return true;
  } catch {
    return false;
  }
}

export function clearChatHistory(storage) {
  const s = getSafeStorage(storage);
  if (!s) return false;
  try {
    s.removeItem(CHAT_KEY);
    return true;
  } catch {
    return false;
  }
}
