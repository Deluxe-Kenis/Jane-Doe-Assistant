// Estado persistente de funciones activadas/desactivadas por grupo o globalmente.
import fs from "node:fs";
import path from "node:path";

export const PROTECTED_PLUGINS = new Set(["features"]);

export function featuresPath(baseDir) {
  return path.join(baseDir || ".", "features.json");
}

function uniqueStrings(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const v of list) {
    const s = String(v || "").trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

export function emptyFeatures() {
  return { version: 1, global: { disabled: [] }, groups: {} };
}

function normalizeState(raw) {
  const state = emptyFeatures();
  if (!raw || typeof raw !== "object") return state;
  state.global.disabled = uniqueStrings(raw.global?.disabled);
  if (raw.groups && typeof raw.groups === "object" && !Array.isArray(raw.groups)) {
    for (const [chat, entry] of Object.entries(raw.groups)) {
      const list = uniqueStrings(entry?.disabled);
      if (list.length) state.groups[String(chat)] = { disabled: list };
    }
  }
  return state;
}

export function loadFeatures(baseDir) {
  try {
    const raw = fs.readFileSync(featuresPath(baseDir), "utf8");
    if (!raw.trim()) return emptyFeatures();
    return normalizeState(JSON.parse(raw));
  } catch {
    return emptyFeatures();
  }
}

export function saveFeatures(baseDir, state) {
  const norm = normalizeState(state);
  const dir = baseDir || ".";
  fs.mkdirSync(dir, { recursive: true });
  const file = featuresPath(dir);
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(norm, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch {}
  return norm;
}

export function isPluginDisabled(state, chat, pluginName) {
  const name = String(pluginName || "");
  if (!name || PROTECTED_PLUGINS.has(name)) return false;
  if (Array.isArray(state?.global?.disabled) && state.global.disabled.includes(name)) return true;
  if (chat && Array.isArray(state?.groups?.[chat]?.disabled) && state.groups[chat].disabled.includes(name)) return true;
  return false;
}

export function scopeDisabledList(state, scope, chat) {
  if (scope === "global") return Array.isArray(state?.global?.disabled) ? [...state.global.disabled] : [];
  return Array.isArray(state?.groups?.[chat]?.disabled) ? [...state.groups[chat].disabled] : [];
}

export function setPluginDisabled(baseDir, scope, chat, pluginName, disabled) {
  const name = String(pluginName || "");
  if (!name || PROTECTED_PLUGINS.has(name)) {
    return { changed: false, protected: true, state: loadFeatures(baseDir) };
  }
  const state = loadFeatures(baseDir);
  if (scope === "global") {
    const list = new Set(state.global.disabled);
    const had = list.has(name);
    if (disabled) list.add(name); else list.delete(name);
    state.global.disabled = [...list];
    const saved = saveFeatures(baseDir, state);
    return { changed: had !== Boolean(disabled), disabled: Boolean(disabled), state: saved };
  }
  if (!chat) throw new Error("falta el chat para el alcance grupo");
  const current = new Set(state.groups[chat]?.disabled || []);
  const had = current.has(name);
  if (disabled) current.add(name); else current.delete(name);
  if (current.size) state.groups[chat] = { disabled: [...current] };
  else delete state.groups[chat];
  const saved = saveFeatures(baseDir, state);
  return { changed: had !== Boolean(disabled), disabled: Boolean(disabled), state: saved };
}
