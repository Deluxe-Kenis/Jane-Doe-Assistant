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
    "• Se actualiza *takashi-bot*, `plugins/`, `scraper/`, `media/`, `index.js` y `bin/ffmpeg`",
    "• Se guardan copias: `takashi-bot.bak` y `plugins.bak`",
    "• *NO* se tocan `takashi.json`, `takashi-state.sqlite`, `session/` ni `update-state.json`",
    "• El bot se reinicia solo al terminar (el supervisor relanza takashi-bot)",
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
    media: "media/update.jpg",
    title: config.bot.name + " · Update",
    footer: config.bot.name + " · " + shortSha(info.sha),
    body,
    buttons
  }).catch(() => m.buttons({ title: config.bot.name + " · Update", body, buttons }))
    .catch(() => m.reply(body));
}
const TARBALL = "https://codeload.github.com";

function shQuote(p) {
  return "'" + String(p).replace(/'/g, "'\\''") + "'";
}

async function runUpdateScript(script, extraArgs, baseDir, signal, timeoutMs) {
  const exitPath = baseDir + "/.update.exit";
  const errPath = baseDir + "/.update.err";
  const args = [baseDir, ...extraArgs, exitPath].map(shQuote).join(" ");
  const wrapper = "sh -c '(" + script + "); echo $? > \"$" + (extraArgs.length + 2) + "\"' _ " + args + " >/dev/null 2>" + shQuote(errPath) + " &";
  const proc = std.popen(wrapper, "r");
  if (!proc) throw new Error("no se pudo iniciar la actualización");
  proc.readAsString();
  proc.close();
  const deadline = Date.now() + timeoutMs;
  let raw = null;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("actualización cancelada");
    raw = std.loadFile(exitPath);
    if (raw != null && String(raw).trim() !== "") break;
    raw = null;
    await new Promise((r) => setTimeout(r, 200));
  }
  if (raw == null) throw new Error("tiempo agotado durante la actualización");
  const code = Number.parseInt(String(raw).trim(), 10);
  let stderr = "";
  try { stderr = String(std.loadFile(errPath) || "").trim(); } catch {}
  os.remove(exitPath);
  os.remove(errPath);
  if (code !== 0) {
    const hint = {
      127: "falta curl en el servidor",
      128: "falta tar en el servidor",
      129: "el paquete descargado no contiene takashi-bot",
      130: "el paquete descargado no contiene index.js",
      131: "el paquete descargado no contiene plugins"
    }[code] || "";
    throw new Error("la actualización falló (código " + code + ")" + (hint ? ": " + hint : "") + (stderr ? " · " + stderr.slice(0, 200) : ""));
  }
}

function readHead20(path) {
  const file = std.open(path, "rb");
  if (!file) throw new Error("no se pudo abrir el binario instalado");
  try {
    return new Uint8Array(file.readAsArrayBuffer(20));
  } finally {
    file.close();
  }
}

async function applyUpdate(ctx, info, repo, prefix) {
  const { m, signal, config } = ctx;
  const baseDir = baseDirOf(config);
  const binPath = baseDir + "/takashi-bot";
  const url = TARBALL + "/" + repo + "/tar.gz/refs/heads/" + BRANCH;
  const workDir = baseDir + "/.update-work";

  await m.reply("⬇️ Descargando actualización completa (`" + shortSha(info.sha) + "`)...\nBinario, plugins, multimedia y supervisor.");

  const script = [
    "set -e",
    "command -v curl >/dev/null 2>&1 || exit 127",
    "command -v tar >/dev/null 2>&1 || exit 128",
    "mkdir -p \"$2/src\"",
    "curl -fsSL --connect-timeout 20 --max-time 240 -A \"Jane-Doe-Assistant-Updater\" -o \"$2/repo.tar.gz\" \"$3\"",
    "tar -xzf \"$2/repo.tar.gz\" -C \"$2/src\"",
    "SRC=$(ls -d \"$2\"/src/*/ 2>/dev/null | head -n 1)",
    "SRC=${SRC%/}",
    "if [ -z \"$SRC\" ] || [ ! -f \"$SRC/takashi-bot\" ]; then SRC=$(dirname \"$(find \"$2/src\" -maxdepth 3 -type f -name takashi-bot | head -n 1)\"); fi",
    "[ -n \"$SRC\" ] && [ -f \"$SRC/takashi-bot\" ] || exit 129",
    "[ -f \"$SRC/index.js\" ] || exit 130",
    "[ -f \"$SRC/plugins/menu.js\" ] && [ -f \"$SRC/plugins/update.js\" ] || exit 131",
    "mkdir -p \"$1/plugins\" \"$1/scraper\" \"$1/media\" \"$1/bin\"",
    "cp -f \"$1/takashi-bot\" \"$1/takashi-bot.bak\" || true",
    "rm -rf \"$1/plugins.bak\"",
    "cp -r \"$1/plugins\" \"$1/plugins.bak\" || true",
    "for f in \"$SRC\"/plugins/*.js; do [ -f \"$f\" ] && cp -f \"$f\" \"$1/plugins/\"; done",
    "if [ -d \"$SRC/scraper\" ]; then for f in \"$SRC\"/scraper/*.js; do [ -f \"$f\" ] && cp -f \"$f\" \"$1/scraper/\"; done; fi",
    "if [ -d \"$SRC/media\" ]; then for f in \"$SRC\"/media/*; do [ -f \"$f\" ] && cp -f \"$f\" \"$1/media/\"; done; fi",
    "if [ -d \"$SRC/lib\" ]; then mkdir -p \"$1/lib\"; for f in \"$SRC\"/lib/*.js; do [ -f \"$f\" ] && cp -f \"$f\" \"$1/lib/\"; done; fi",
    "cp -f \"$SRC/index.js\" \"$1/index.js\"",
    "if [ -f \"$SRC/package.json\" ]; then cp -f \"$SRC/package.json\" \"$1/package.json\"; fi",
    "if [ -f \"$SRC/bin/ffmpeg\" ]; then cp -f \"$SRC/bin/ffmpeg\" \"$1/bin/ffmpeg\"; chmod 755 \"$1/bin/ffmpeg\"; fi",
    "cp -f \"$SRC/takashi-bot\" \"$1/takashi-bot.new\"",
    "chmod 755 \"$1/takashi-bot.new\"",
    "mv -f \"$1/takashi-bot.new\" \"$1/takashi-bot\"",
    "rm -rf \"$2\""
  ].join("\n");

  let restart = false;
  try {
    await runUpdateScript(script, [workDir, url], baseDir, signal, 300000);

    // Validar el binario instalado
    const [st] = os.stat(binPath);
    const head = readHead20(binPath);
    if (!st || !isElfX64(head, st.size)) {
      // restaurar respaldos
      await runUpdateScript(
        "set -e; [ -f \"$1/takashi-bot.bak\" ] && cp -f \"$1/takashi-bot.bak\" \"$1/takashi-bot\"; if [ -d \"$1/plugins.bak\" ]; then rm -rf \"$1/plugins\"; cp -r \"$1/plugins.bak\" \"$1/plugins\"; fi; exit 0",
        [workDir], baseDir, signal, 30000
      ).catch(() => {});
      throw new Error("el binario descargado no es un Linux x86_64 válido; se restauraron los archivos anteriores");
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
      "*Cambio:* " + info.message,
      "*Incluye:* binario, plugins, scraper, media, lib, `index.js` y `bin/ffmpeg`",
      "*Respaldos:* `takashi-bot.bak` y `plugins.bak`",
      "",
      "Reiniciando el bot para aplicar los cambios…",
      "El supervisor (index.js) relanzará takashi-bot automáticamente en unos segundos."
    ].join("\n"));
    restart = true;
  } finally {
    os.remove(baseDir + "/.update.exit");
    os.remove(baseDir + "/.update.err");
    try {
      const rm = std.popen("rm -rf " + shQuote(workDir), "r");
      if (rm) { rm.readAsString(); rm.close(); }
    } catch {}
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
