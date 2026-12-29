import * as os from "mbjs:os";
import * as std from "mbjs:std";
import { execFileSync } from "node:child_process";

const DEFAULT_REPO = "Deluxe-Kenis/Jane-Doe-Assistant";
const BRANCH = "main";
const API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";
let autoTimer = null;
let autoStarted = false;
let autoRunning = false;
let updateBusy = false;

function baseDirOf(config) {
  return config?.baseDir || os.getenv?.("TAKASHI_BASE_DIR") || ".";
}
function gitHeadSha(baseDir) {
  try {
    const out = execFileSync("git", ["-C", baseDir, "rev-parse", "HEAD"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
    return /^[0-9a-f]{40}$/.test(out) ? out : "";
  } catch {
    return "";
  }
}
function resolvedInstalledSha(baseDir, state) {
  const stateSha = state.installedSha || "";
  const head = gitHeadSha(baseDir);
  if (stateSha && head && stateSha !== head) {
    try {
      // Si el commit del estado es ancestro del HEAD actual, hubo un git pull
      // manual más nuevo: usamos HEAD. Si no, #update instaló algo más nuevo.
      execFileSync("git", ["-C", baseDir, "merge-base", "--is-ancestor", stateSha, head], {
        timeout: 3000,
        stdio: "ignore"
      });
      return head;
    } catch {}
  }
  return stateSha || head || "";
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
  const headline = status === "auto" ? "🔔 Nueva actualización detectada en GitHub"
    : status === "newer" ? "🆕 Apareció una versión más nueva"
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
    "• Se actualiza `plugins/`, `baileys/` (host Node + Baileys), `scraper/`, `media/` y `lib/`",
    "• Se guardan copias: `plugins.bak` y `baileys.bak`",
    "• *NO* se tocan `takashi.json`, `baileys-auth/`, `subbots/`, `session/`, `mode.json`, `welcome.json`, `antilink.json` ni `update-state.json`",
    "• El bot se reinicia solo al terminar (systemd relanza el host Baileys)",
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
  console.log("UPDATE-SCRIPT-START:timeoutMs=" + timeoutMs);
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
      129: "el paquete descargado no contiene plugins/menu.js",
      130: "el paquete descargado no contiene baileys/server.mjs",
      131: "el paquete descargado no contiene plugins/update.js"
    }[code] || "";
    throw new Error("la actualización falló (código " + code + ")" + (hint ? ": " + hint : "") + (stderr ? " · " + stderr.slice(0, 200) : ""));
  }
}

async function applyUpdate(ctx, info, repo, prefix) {
  const { m, signal, config } = ctx;
  const baseDir = baseDirOf(config);
  const url = TARBALL + "/" + repo + "/tar.gz/refs/heads/" + BRANCH;
  const workDir = baseDir + "/.update-work";
  console.log("UPDATE-APPLY-START:sha=" + shortSha(info.sha) + " baseDir=" + baseDir);

  await m.reply("⬇️ Descargando actualización completa (`" + shortSha(info.sha) + "`)...\nPlugins, host Baileys, scrapers y multimedia.");
  console.log("UPDATE-APPLY-REPLY-OK");

  const script = [
    "set -e",
    "command -v curl >/dev/null 2>&1 || exit 127",
    "command -v tar >/dev/null 2>&1 || exit 128",
    "mkdir -p \"$2/src\"",
    "curl -fsSL --connect-timeout 20 --max-time 240 -A \"Jane-Doe-Assistant-Updater\" -o \"$2/repo.tar.gz\" \"$3\"",
    "tar -xzf \"$2/repo.tar.gz\" -C \"$2/src\"",
    "SRC=$(ls -d \"$2\"/src/*/ 2>/dev/null | head -n 1)",
    "SRC=${SRC%/}",
    "[ -n \"$SRC\" ] && [ -f \"$SRC/plugins/menu.js\" ] || exit 129",
    "[ -f \"$SRC/baileys/server.mjs\" ] || exit 130",
    "[ -f \"$SRC/plugins/update.js\" ] || exit 131",
    "mkdir -p \"$1/plugins\" \"$1/baileys/shims\" \"$1/scraper\" \"$1/media\" \"$1/lib\"",
    "rm -rf \"$1/plugins.bak\" \"$1/baileys.bak\"",
    "cp -r \"$1/plugins\" \"$1/plugins.bak\" || true",
    "mkdir -p \"$1/baileys.bak/shims\"",
    "for f in \"$1\"/baileys/*.mjs \"$1\"/baileys/package.json; do [ -f \"$f\" ] && cp -f \"$f\" \"$1/baileys.bak/\"; done",
    "for f in \"$1\"/baileys/shims/*.mjs; do [ -f \"$f\" ] && cp -f \"$f\" \"$1/baileys.bak/shims/\"; done",
    "for f in \"$SRC\"/plugins/*.js \"$SRC\"/plugins/package.json; do [ -f \"$f\" ] && cp -f \"$f\" \"$1/plugins/\"; done",
    "for f in \"$SRC\"/baileys/*.mjs \"$SRC\"/baileys/package.json; do [ -f \"$f\" ] && cp -f \"$f\" \"$1/baileys/\"; done",
    "for f in \"$SRC\"/baileys/shims/*.mjs; do [ -f \"$f\" ] && cp -f \"$f\" \"$1/baileys/shims/\"; done",
    "if [ -d \"$SRC/scraper\" ]; then for f in \"$SRC\"/scraper/*.js \"$SRC\"/scraper/package.json; do [ -f \"$f\" ] && cp -f \"$f\" \"$1/scraper/\"; done; fi",
    "if [ -d \"$SRC/media\" ]; then for f in \"$SRC\"/media/*; do [ -f \"$f\" ] && cp -f \"$f\" \"$1/media/\"; done; fi",
    "if [ -d \"$SRC/lib\" ]; then for f in \"$SRC\"/lib/*.js \"$SRC\"/lib/package.json; do [ -f \"$f\" ] && cp -f \"$f\" \"$1/lib/\"; done; fi",
    "[ -f \"$1/plugins/menu.js\" ] && [ -f \"$1/baileys/server.mjs\" ] || exit 131",
    "rm -rf \"$2\""
  ].join("\n");

  const restore = async () => {
    await runUpdateScript(
      "set -e; if [ -d \"$1/plugins.bak\" ]; then rm -rf \"$1/plugins\"; cp -r \"$1/plugins.bak\" \"$1/plugins\"; fi; if [ -d \"$1/baileys.bak\" ]; then mkdir -p \"$1/baileys/shims\"; for f in \"$1\"/baileys.bak/*.mjs \"$1\"/baileys.bak/package.json; do [ -f \"$f\" ] && cp -f \"$f\" \"$1/baileys/\"; done; for f in \"$1\"/baileys.bak/shims/*.mjs; do [ -f \"$f\" ] && cp -f \"$f\" \"$1/baileys/shims/\"; done; fi; exit 0",
      [workDir], baseDir, signal, 30000
    ).catch(() => {});
  };

  let restart = false;
  try {
    await runUpdateScript(script, [workDir, url], baseDir, signal, 300000);
    console.log("UPDATE-APPLY-SCRIPT-DONE");

    // Validar que quedaron instalados los archivos clave del host Baileys.
    const [stServer] = os.stat(baseDir + "/baileys/server.mjs");
    const [stMenu] = os.stat(baseDir + "/plugins/menu.js");
    if (!stServer || !stServer.size || !stMenu || !stMenu.size) {
      await restore();
      throw new Error("la actualización quedó incompleta; se restauraron los archivos anteriores");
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
      "*Incluye:* plugins, host Baileys, scraper, media y lib",
      "*Respaldos:* `plugins.bak` y `baileys.bak`",
      "",
      "Reiniciando el bot para aplicar los cambios…",
      "El servicio (systemd) relanzará el host Baileys automáticamente en unos segundos."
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

async function autoCheck(ctx) {
  if (autoRunning || !ctx?.fetch || !ctx?.config) return;
  autoRunning = true;
  try {
    const baseDir = baseDirOf(ctx.config);
    const repo = repoOf(ctx.config);
    const state = loadState(baseDir);
    const installed = resolvedInstalledSha(baseDir, state);
    const info = await latestCommit(ctx.fetch, undefined, repo);
    state.lastCheckAt = Date.now();
    if (!installed) {
      // Primera ejecución sin historial: registrar la versión actual sin avisar.
      state.installedSha = info.sha;
      state.installedAt = Date.now();
      saveState(baseDir, state);
      console.log("UPDATE-AUTO-INIT:" + shortSha(info.sha));
      return;
    }
    if (!state.installedSha) state.installedSha = installed;
    if (info.sha === installed || state.skippedSha === info.sha || state.lastNotifiedSha === info.sha) {
      saveState(baseDir, state);
      return;
    }
    if (!ctx.owner) {
      saveState(baseDir, state);
      return;
    }
    const prefix = (Array.isArray(ctx.config?.prefix) && ctx.config.prefix[0]) || "#";
    const messenger = {
      buttons: (opts) => ctx.owner.buttons(opts),
      reply: (content) => ctx.owner.send(content),
      send: (content) => ctx.owner.send(content)
    };
    await sendCard(messenger, info, state, ctx.config, prefix, "auto");
    state.lastNotifiedSha = info.sha;
    state.lastCheckAt = Date.now();
    saveState(baseDir, state);
    console.log("UPDATE-AUTO-NOTIFIED:" + shortSha(info.sha));
  } finally {
    autoRunning = false;
  }
}

export default {
  name: "update",
  commands: ["update", "actualizar"],
  aliases: ["updater"],
  category: "owner",
  owner: true,
  description: "Busca e instala actualizaciones del bot con confirmación y aviso automático al dueño",
  usage: "update | update check | update confirm <sha> | update skip <sha> | update estado",
  timeoutMs: 360000,
  async onStart(ctx) {
    if (ctx?.instance && ctx.instance.isMain === false) return;
    if (autoStarted) return;
    autoStarted = true;
    const cfg = ctx?.config?.update || {};
    const interval = Math.max(60000, Number(cfg.checkIntervalMs) || 900000);
    const firstDelay = Math.max(50, Number(cfg.firstCheckMs ?? 45000));
    const safeRun = () => {
      autoCheck(ctx).catch((e) => console.log("UPDATE-AUTO-ERROR:" + (e?.message || e)));
    };
    const first = setTimeout(safeRun, firstDelay);
    first.unref?.();
    autoTimer = setInterval(safeRun, interval);
    autoTimer.unref?.();
    console.log("UPDATE-AUTO-START:intervalMs=" + interval + " firstMs=" + firstDelay);
  },
  _autoCheck: autoCheck,
  async run(ctx) {
    const { m, argv, fetch, signal, usedPrefix, config } = ctx;
    const prefix = usedPrefix || "#";
    const baseDir = baseDirOf(config);
    const repo = repoOf(config);
    const action = String(argv[0] || "").toLowerCase();
    const state = loadState(baseDir);
    if (!state.installedSha) {
      const detected = gitHeadSha(baseDir);
      if (detected) {
        state.installedSha = detected;
        saveState(baseDir, state);
      }
    }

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
      if (updateBusy) {
        await m.reply("⏳ Ya se está aplicando una actualización. Esperá a que termine y el bot se reinicie.");
        return;
      }
      console.log("UPDATE-CONFIRM:target=" + shortSha(target) + " installed=" + shortSha(state.installedSha));
      let info;
      try {
        info = await latestCommit(fetch, signal, repo);
      } catch (e) {
        console.log("UPDATE-CONFIRM-FETCH-ERROR:" + (e?.message || e));
        await m.reply("No se pudo verificar la actualización: " + e.message);
        return;
      }
      console.log("UPDATE-CONFIRM-LATEST:" + shortSha(info.sha));
      if (info.sha.toLowerCase().startsWith(target) || target.startsWith(info.sha.toLowerCase())) {
        updateBusy = true;
        try {
          return await applyUpdate(ctx, info, repo, prefix);
        } catch (e) {
          console.log("UPDATE-APPLY-ERROR:" + (e?.message || e));
          await m.reply("⚠️ No se pudo aplicar la actualización: " + e.message + "\nTu bot anterior sigue intacto (`plugins.bak` / `baileys.bak`).");
          return;
        } finally {
          updateBusy = false;
        }
      }
      // El botón venía de una tarjeta anterior (el repo avanzó). Si ya estamos
      // en la última versión no reenviamos tarjeta para evitar bucles; si hay
      // una versión más nueva, aplicamos directamente la última.
      if (state.installedSha && (info.sha === state.installedSha || info.sha.startsWith(state.installedSha) || state.installedSha.startsWith(info.sha))) {
        state.lastCheckAt = Date.now();
        saveState(baseDir, state);
        console.log("UPDATE-CONFIRM-ALREADY-LATEST:" + shortSha(info.sha));
        await m.reply("✅ Ya tenés instalada la última versión (`" + shortSha(info.sha) + "`). No hace falta actualizar.");
        return;
      }
      state.lastCheckAt = Date.now();
      saveState(baseDir, state);
      console.log("UPDATE-CONFIRM-SUPERSEDED:target=" + shortSha(target) + " latest=" + shortSha(info.sha));
      updateBusy = true;
      try {
        return await applyUpdate(ctx, info, repo, prefix);
      } catch (e) {
        console.log("UPDATE-APPLY-ERROR:" + (e?.message || e));
        await m.reply("⚠️ No se pudo aplicar la actualización: " + e.message + "\nTu bot anterior sigue intacto (`plugins.bak` / `baileys.bak`).");
        return;
      } finally {
        updateBusy = false;
      }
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
    if (info.sha !== state.installedSha) {
      state.lastNotifiedSha = info.sha;
      saveState(baseDir, state);
    }
    return sendCard(m, info, state, config, prefix, force ? "force" : "normal");
  }
};
