import * as os from "mbjs:os";
import * as std from "mbjs:std";

const DEFAULT_REPO = "Deluxe-Kenis/Jane-Doe-Assistant";
const BRANCH = "main";
const MAX_BINARY = 32 * 1024 * 1024;
const MIN_BINARY = 1024 * 1024;
const API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";

function baseDirOf(config) {
  return config?.baseDir || os.getenv?.("TAKASHI_BASE_DIR") || ".";
}
function statePath(baseDir) {
  return (baseDir || ".") + "/update-state.json";
}
function loadState(baseDir) {
  try {
    const raw = std.loadFile(statePath(baseDir));
    if (!raw || !raw.trim()) return {};
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (e) {
    console.log("UPDATE-STATE-ERROR:" + e.message);
    return {};
  }
}
function saveState(baseDir, state) {
  const path = statePath(baseDir);
  const tmp = path + ".tmp";
  std.writeFile(tmp, JSON.stringify(state) + "\n");
  const err = os.rename(tmp, path);
  if (err) {
    os.remove(tmp);
    throw new Error("no se pudo guardar update-state.json (errno " + err + ")");
  }
}
function shortSha(sha) {
  return String(sha || "").slice(0, 7);
}
function utcDate(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "-" : d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}
function isElfX64(head, size) {
  if (!head || head.length < 20 || size < MIN_BINARY || size > MAX_BINARY) return false;
  const u = head instanceof Uint8Array ? head : new Uint8Array(head.buffer || head, head.byteOffset || 0, head.length);
  return u[0] === 0x7f && u[1] === 0x45 && u[2] === 0x4c && u[3] === 0x46 &&
    u[4] === 2 && u[5] === 1 && u[18] === 0x3e;
}
function copyFile(from, to) {
  const src = std.open(from, "rb");
  if (!src) throw new Error("no se pudo leer el archivo descargado");
  const dst = std.open(to, "wb");
  if (!dst) {
    src.close();
    throw new Error("no se pudo preparar el archivo de actualización");
  }
  try {
    let total = 0;
    while (true) {
      const chunk = new Uint8Array(src.readAsArrayBuffer(256 * 1024));
      if (!chunk.length) break;
      dst.write(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      total += chunk.length;
    }
    return total;
  } finally {
    src.close();
    dst.close();
  }
}
function repoOf(config) {
  const custom = config?.update?.repo;
  return typeof custom === "string" && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(custom) ? custom : DEFAULT_REPO;
}
async function latestCommit(fetch, signal, repo) {
  const url = API + "/repos/" + repo + "/commits/" + BRANCH;
  const res = await fetch(url, {
    signal,
    maxBytes: 512 * 1024,
    timeoutMs: 25000,
    headers: { "user-agent": "Jane-Doe-Assistant-Updater", accept: "application/vnd.github+json" }
  });
  if (!res.ok) {
    const detail = res.status === 403 || res.status === 429
      ? "se alcanzó el límite de consultas de GitHub API (intenta en unos minutos)"
      : "HTTP " + res.status;
    throw new Error("No se pudo consultar la última versión: " + detail);
  }
  const data = JSON.parse(await res.text());
  if (!data?.sha) throw new Error("GitHub no devolvió el identificador del último commit");
  return {
    sha: String(data.sha),
    message: String(data.commit?.message || "Sin descripción").split("\n")[0].slice(0, 160),
    date: String(data.commit?.author?.date || data.commit?.committer?.date || ""),
    author: String(data.commit?.author?.name || "Desconocido"),
    url: String(data.html_url || "https://github.com/" + repo + "/commit/" + data.sha)
  };
}
function detailCard(info, state, config, status) {
  const installed = state.installedSha ? shortSha(state.installedSha) : "desconocida";
  const same = state.installedSha === info.sha;
  const headline = status === "newer" ? "🆕 Apareció una versión más nueva"
    : status === "force" ? "🔄 Verificación forzada"
      : same ? "✅ Ya tienes la última versión"
        : state.skippedSha === info.sha ? "⏭️ Esta versión fue omitida"
          : "🆕 Hay una actualización disponible";
  const lines = [
    "*⌜ " + config.bot.name + " · Actualización ⌟*",
    "",
    "*Estado:* " + headline,
    "*Versión actual:* " + String(config.bot?.version || "1.0.0"),
    "*Commit instalado:* `" + installed + "`",
    "*Último commit:* `" + shortSha(info.sha) + "`",
    "*Fecha:* " + utcDate(info.date),
    "*Autor:* " + info.author,
    "*Cambio:* " + info.message,
    "",
    "*⌜ Detalles de la actualización ⌟*",
    "• Se reemplaza únicamente *takashi-bot* (binario Linux x86_64)",
    "• Se guarda una copia de seguridad (*takashi-bot.bak*)",
    "• *NO* se tocan `takashi.json`, `takashi-state.sqlite`, ni tus plugins o ajustes de grupos",
    "• El bot se reinicia al terminar (pueden demorarse unos segundos los mensajes en cola)",
    "",
    "Selecciona una opción:"
  ];
  return lines.join("\n");
}
async function sendCard(m, info, state, config, prefix, status) {
  const body = detailCard(info, state, config, status);
  const buttons = [
    { type: "quick_reply", display_text: "✅ Actualizar", id: prefix + "update confirm " + info.sha },
    { type: "quick_reply", display_text: "⏭️ Omitir", id: prefix + "update skip " + info.sha },
    { type: "quick_reply", display_text: "🔄 Verificar", id: prefix + "update check" }
  ];
  await m.buttons({
    media: "media/menu.jpg",
    title: config.bot.name + " · Update",
    footer: config.bot.name + " · " + shortSha(info.sha),
    body,
    buttons
  }).catch(() => m.buttons({ title: config.bot.name + " · Update", body, buttons }))
    .catch(() => m.reply(body));
}
async function applyUpdate(ctx, info, repo, prefix) {
  const { m, fetch, signal, config } = ctx;
  const baseDir = baseDirOf(config);
  const binPath = baseDir + "/takashi-bot";
  const bakPath = baseDir + "/takashi-bot.bak";
  const tmpPath = baseDir + "/takashi-bot.new";
  const url = RAW + "/" + repo + "/" + BRANCH + "/takashi-bot";

  await m.reply("⬇️ Descargando la nueva versión (`" + shortSha(info.sha) + "`)...");
  const res = await fetch(url, {
    signal,
    spool: true,
    maxBytes: MAX_BINARY,
    timeoutMs: 180000,
    headers: { "user-agent": "Jane-Doe-Assistant-Updater", accept: "application/octet-stream" }
  });
  let restart = false;
  try {
    if (!res.ok) throw new Error("la descarga del binario devolvió HTTP " + res.status);
    const size = res.size ?? 0;
    if (!isElfX64(res.head, size)) {
      throw new Error("el archivo descargado no es un binario Linux x86_64 válido (tamaño " + Math.round(size / 1024) + " KB)");
    }
    os.remove(tmpPath);
    const written = copyFile(res.path, tmpPath);
    if (written !== size) throw new Error("el archivo quedó incompleto (" + written + "/" + size + " bytes)");
    const safePath = "'" + tmpPath.replace(/'/g, "'\\''") + "'";
    const chmod = std.popen("chmod 755 " + safePath, "r");
    if (chmod) { chmod.readAsString(); chmod.close(); }

    const [st] = os.stat(tmpPath);
    if (!st || st.size !== size) throw new Error("no se pudo verificar el archivo preparado");

    os.remove(bakPath);
    let renamed = os.rename(binPath, bakPath);
    if (renamed) throw new Error("no se pudo respaldar el binario actual (errno " + renamed + ")");
    renamed = os.rename(tmpPath, binPath);
    if (renamed) {
      os.rename(bakPath, binPath);
      throw new Error("no se pudo instalar el binario nuevo (errno " + renamed + "), se restauró el anterior");
    }

    const state = loadState(baseDir);
    state.installedSha = info.sha;
    state.installedAt = Date.now();
    state.skippedSha = null;
    state.lastCheckAt = Date.now();
    saveState(baseDir, state);

    await m.reply([
      "*✅ Actualización instalada*",
      "",
      "*Commit:* `" + shortSha(info.sha) + "`",
      "*Tamaño:* " + (size / 1048576).toFixed(2) + " MB",
      "*Copia de seguridad:* `takashi-bot.bak`",
      "*Cambio:* " + info.message,
      "",
      "Reiniciando el bot para aplicar los cambios…",
      "El supervisor (index.js) relanzará takashi-bot automáticamente en unos segundos."
    ].join("\n"));
    restart = true;
  } finally {
    res.release?.();
    os.remove(tmpPath);
  }
  if (restart) {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    std.exit(3);
  }
}
export default {
  name: "update",
  commands: ["update", "actualizar"],
  aliases: ["updater"],
  category: "owner",
  owner: true,
  description: "Busca e instala actualizaciones del bot con confirmación (dueño)",
  usage: "update | update check | update confirm <sha> | update skip <sha> | update estado",
  async run(ctx) {
    const { m, argv, fetch, signal, usedPrefix, config } = ctx;
    const prefix = usedPrefix || "#";
    const baseDir = baseDirOf(config);
    const repo = repoOf(config);
    const action = String(argv[0] || "").toLowerCase();
    const state = loadState(baseDir);

    if (action === "estado" || action === "status") {
      await m.reply([
        "*⌜ Estado de actualizaciones ⌟*",
        "",
        "*Repositorio:* " + repo,
        "*Versión:* " + String(config.bot?.version || "1.0.0"),
        "*Commit instalado:* `" + shortSha(state.installedSha) + "`",
        "*Instalado el:* " + (state.installedAt ? utcDate(new Date(state.installedAt).toISOString()) : "-"),
        "*Última revisión:* " + (state.lastCheckAt ? utcDate(new Date(state.lastCheckAt).toISOString()) : "-"),
        "*Versión omitida:* `" + shortSha(state.skippedSha) + "`"
      ].join("\n"));
      return;
    }

    if (action === "confirm" || action === "yes") {
      const target = String(argv[1] || "").toLowerCase();
      if (!/^[0-9a-f]{7,40}$/.test(target)) {
        await m.reply("Uso: " + prefix + "update confirm <sha>\nPrimero ejecuta *" + prefix + "update* y toca el botón *✅ Actualizar*.");
        return;
      }
      let info;
      try {
        info = await latestCommit(fetch, signal, repo);
      } catch (e) {
        await m.reply("No se pudo verificar la actualización: " + e.message);
        return;
      }
      if (info.sha.toLowerCase().startsWith(target) || target.startsWith(info.sha.toLowerCase())) {
        try {
          return await applyUpdate(ctx, info, repo, prefix);
        } catch (e) {
          console.log("UPDATE-APPLY-ERROR:" + e.message);
          await m.reply("⚠️ No se pudo aplicar la actualización: " + e.message + "\nTu bot anterior sigue intacto (`takashi-bot.bak`).");
          return;
        }
      }
      state.lastCheckAt = Date.now();
      saveState(baseDir, state);
      return sendCard(m, info, state, config, prefix, "newer");
    }

    if (action === "skip" || action === "omitir") {
      const target = String(argv[1] || "").toLowerCase();
      if (!/^[0-9a-f]{7,40}$/.test(target)) {
        await m.reply("Uso: " + prefix + "update skip <sha>\nPrimero ejecuta *" + prefix + "update* y toca el botón *⏭️ Omitir*.");
        return;
      }
      state.skippedSha = target;
      state.lastCheckAt = Date.now();
      saveState(baseDir, state);
      await m.reply("⏭️ Versión `" + shortSha(target) + "` omitida. No volveré a recordártela.\nPara volver a verla usa *" + prefix + "update forzar*.");
      return;
    }

    let info;
    try {
      info = await latestCommit(fetch, signal, repo);
    } catch (e) {
      console.log("UPDATE-CHECK-ERROR:" + e.message);
      await m.reply(e.message);
      return;
    }
    state.lastCheckAt = Date.now();
    saveState(baseDir, state);

    const force = action === "check" || action === "forzar" || action === "force";
    if (!force && state.skippedSha === info.sha) {
      await m.reply("⏭️ Ya omitiste la versión `" + shortSha(info.sha) + "`.\nUsa *" + prefix + "update forzar* para volver a ver los detalles.");
      return;
    }
    return sendCard(m, info, state, config, prefix, force ? "force" : "normal");
  }
};
