// Registro básico de usuarios (nombre y edad) y registro de chats privados
// iniciados por el usuario, listo para la futura ciudad/clima.
import fs from "node:fs";
import path from "node:path";

export function registroPath(baseDir) {
  return path.join(baseDir || ".", "registro.json");
}

export function emptyRegistro() {
  return { version: 1, users: {}, dm: {} };
}

function normalizeState(raw) {
  const state = emptyRegistro();
  if (!raw || typeof raw !== "object") return state;
  if (raw.users && typeof raw.users === "object" && !Array.isArray(raw.users)) {
    for (const [key, user] of Object.entries(raw.users)) {
      if (!key || !user || typeof user !== "object") continue;
      state.users[String(key)] = { ...user };
    }
  }
  if (raw.dm && typeof raw.dm === "object" && !Array.isArray(raw.dm)) {
    for (const [key, entry] of Object.entries(raw.dm)) {
      if (!key || !entry || typeof entry !== "object") continue;
      state.dm[String(key)] = { ...entry };
    }
  }
  return state;
}

export function loadRegistro(baseDir) {
  try {
    const raw = fs.readFileSync(registroPath(baseDir), "utf8");
    if (!raw.trim()) return emptyRegistro();
    return normalizeState(JSON.parse(raw));
  } catch {
    return emptyRegistro();
  }
}

export function saveRegistro(baseDir, state) {
  const norm = normalizeState(state);
  const dir = baseDir || ".";
  fs.mkdirSync(dir, { recursive: true });
  const file = registroPath(dir);
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(norm, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch {}
  return norm;
}

export function recordPrivateChat(baseDir, { key, jid, chat, pushName }) {
  if (!key || !chat) return null;
  const state = loadRegistro(baseDir);
  const now = Date.now();
  const prev = state.dm[key];
  if (prev && prev.chat === chat && now - Number(prev.lastAt || 0) < 600000) {
    return prev;
  }
  const entry = {
    ...(prev || {}),
    chat: String(chat),
    jid: String(jid || prev?.jid || ""),
    pushName: String(pushName || prev?.pushName || ""),
    firstAt: prev?.firstAt || now,
    lastAt: now
  };
  state.dm[key] = entry;
  // Si el usuario ya tiene perfil, reflejar también su chat privado.
  if (state.users[key]) state.users[key].dmChat = entry.chat;
  saveRegistro(baseDir, state);
  return entry;
}

export function saveUser(baseDir, key, patch) {
  if (!key) throw new Error("usuario inválido");
  const state = loadRegistro(baseDir);
  const prev = state.users[key] && typeof state.users[key] === "object" ? state.users[key] : {};
  const now = Date.now();
  const dm = state.dm[key];
  const user = {
    ...prev,
    ...patch,
    city: patch.city !== undefined ? patch.city : (prev.city ?? null),
    registeredAt: prev.registeredAt || now,
    updatedAt: now
  };
  if (dm?.chat && !user.dmChat) user.dmChat = dm.chat;
  state.users[key] = user;
  saveRegistro(baseDir, state);
  return user;
}

export function getUser(baseDir, key) {
  if (!key) return null;
  const state = loadRegistro(baseDir);
  return state.users[key] || null;
}
