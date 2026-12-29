import * as os from "mbjs:os";
import * as std from "mbjs:std";

const ENDPOINT = "https://cloud.kadokun.tech/api/upload";
const ORIGIN = "https://cloud.kadokun.tech";
const MAX_BYTES = 100 * 1024 * 1024;
const MAX_FETCH_BYTES = 16 * 1024 * 1024;
const EXPIRY = {
  "0": "0", "perm": "0", "permanente": "0", "permanent": "0",
  "1h": "3600", "1hora": "3600", "hora": "3600",
  "1d": "86400", "1dia": "86400", "dia": "86400",
  "7d": "604800", "7dias": "604800", "semana": "604800",
  "30d": "2592000", "30dias": "2592000", "mes": "2592000"
};
const EXPIRY_LABEL = {
  "0": "Permanente", "3600": "1 hora", "86400": "1 día",
  "604800": "7 días", "2592000": "30 días"
};
const EXT_BY_MIME = {
  "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp",
  "image/gif": ".gif", "image/heic": ".heic", "image/svg+xml": ".svg",
  "video/mp4": ".mp4", "video/webm": ".webm", "video/quicktime": ".mov",
  "video/3gpp": ".3gp", "audio/ogg": ".ogg", "audio/mp4": ".m4a",
  "audio/mpeg": ".mp3", "audio/aac": ".aac", "audio/webm": ".webm",
  "audio/amr": ".amr", "application/pdf": ".pdf", "application/zip": ".zip",
  "text/plain": ".txt", "application/octet-stream": ".bin"
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shellQuote = (p) => "'" + String(p).replace(/'/g, "'\\''") + "'";

function unwrap(msg) {
  let cur = msg;
  for (let depth = 0; depth < 4 && cur && typeof cur === "object"; depth++) {
    const inner = cur.ephemeralMessage?.message ?? cur.viewOnceMessage?.message ??
      cur.viewOnceMessageV2?.message ?? cur.documentWithCaptionMessage?.message;
    if (!inner) break;
    cur = inner;
  }
  return cur;
}
function pickMedia(msg) {
  if (!msg || typeof msg !== "object") return null;
  const map = [
    ["imageMessage", "image"], ["videoMessage", "video"],
    ["audioMessage", "audio"], ["documentMessage", "document"],
    ["stickerMessage", "sticker"]
  ];
  for (const [key, kind] of map) {
    const node = msg[key];
    if (!node || typeof node !== "object") continue;
    const mime = String(node.mimetype || "");
    return { kind, node, proto: { [key]: node }, mime, fileName: String(node.fileName || "") };
  }
  return null;
}
function findMedia(message) {
  const own = unwrap(message);
  const direct = pickMedia(own);
  if (direct) return direct;
  if (own && typeof own === "object") {
    for (const key of Object.keys(own)) {
      const quoted = own[key]?.contextInfo?.quotedMessage;
      if (quoted) {
        const found = pickMedia(unwrap(quoted));
        if (found) return found;
      }
    }
  }
  return null;
}
function extOf(mime) {
  const base = String(mime || "").split(";")[0].trim().toLowerCase();
  if (EXT_BY_MIME[base]) return EXT_BY_MIME[base];
  const slash = base.indexOf("/");
  if (slash > 0) {
    const sub = base.slice(slash + 1).replace(/[^a-z0-9]/g, "").slice(0, 8);
    if (sub) return "." + (sub === "jpeg" ? "jpg" : sub);
  }
  return ".bin";
}
function safeFileName(name, mime) {
  let clean = String(name || "").replace(/[\\/\r\n\t"';|*?<>]/g, "_").replace(/^\.+/, "").trim();
  if (!clean || clean === "_") clean = "archivo";
  if (!/\.[a-z0-9]{1,8}$/i.test(clean)) clean += extOf(mime);
  return clean.slice(0, 120);
}
function safeMime(mime) {
  const m = String(mime || "application/octet-stream").split(";")[0].trim();
  return /^[A-Za-z0-9.+-]+\/[A-Za-z0-9.+-]+$/.test(m) ? m : "application/octet-stream";
}
function fmtSize(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
  return (n / 1048576).toFixed(2) + " MB";
}
function makeTempDir(config) {
  for (const base of [config?.baseDir || ".", std.getenv?.("TMPDIR"), "/tmp"]) {
    if (!base) continue;
    const [dir] = os.mkdtemp(String(base).replace(/\/+$/, "") + "/.takashi-upload-XXXXXX");
    if (dir) return dir;
  }
  throw new Error("no se pudo crear la carpeta temporal para subir el archivo");
}
function writeFile(path, bytes) {
  const file = std.open(path, "wb");
  if (!file) throw new Error("no se pudo guardar el archivo temporal");
  try {
    let offset = 0;
    while (offset < bytes.byteLength) {
      const written = file.write(bytes.buffer, bytes.byteOffset + offset, Math.min(256 * 1024, bytes.byteLength - offset));
      if (!(written > 0)) throw new Error("no se pudo escribir el archivo temporal");
      offset += written;
    }
  } finally {
    file.close();
  }
}
async function uploadWithCurl(signal, inPath, fileName, mime, expire, dir) {
  const outPath = dir + "/out.json";
  const errPath = dir + "/curl.err";
  const exitPath = dir + "/exit";
  const script = "command -v curl >/dev/null 2>&1 || exit 127; " +
    "curl -sS --connect-timeout 15 --max-time 300 -X POST \"" + ENDPOINT + "\" " +
    "-H \"x-expire: $5\" -F \"file=@$1;filename=$2;type=$3\" -o \"$6\" 2>\"$7\"";
  const args = [inPath, fileName, mime, exitPath, expire, outPath, errPath].map(shellQuote).join(" ");
  const wrapper = "sh -c '(" + script + "); echo $? > \"$4\"' _ " + args + " >/dev/null 2>&1 &";
  const proc = std.popen(wrapper, "r");
  if (!proc) throw new Error("no se pudo iniciar la subida");
  proc.readAsString();
  proc.close();

  const deadline = Date.now() + 330000;
  let raw = null;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("subida cancelada");
    raw = std.loadFile(exitPath);
    if (raw != null && String(raw).trim() !== "") break;
    raw = null;
    await sleep(150);
  }
  if (raw == null) throw new Error("tiempo agotado al subir el archivo");
  const code = Number.parseInt(String(raw).trim(), 10);
  if (code === 127) return { missingCurl: true };
  const out = std.loadFile(outPath) || "";
  if (code !== 0) {
    const err = String(std.loadFile(errPath) || "").trim().slice(0, 200);
    throw new Error("curl falló (código " + code + ")" + (err ? ": " + err : ""));
  }
  return parseResponse(out);
}
function parseResponse(raw) {
  let data;
  try { data = JSON.parse(String(raw || "")); } catch {
    throw new Error("el servidor no devolvió una respuesta válida");
  }
  if (!data?.url || !String(data.url).startsWith(ORIGIN + "/")) {
    throw new Error(String(data?.error || "el servidor no devolvió un enlace"));
  }
  return data;
}
async function uploadWithFetch(fetch, signal, bytes, fileName, mime, expire) {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    signal,
    maxBytes: 1024 * 1024,
    timeoutMs: 60000,
    headers: {
      "x-filename": encodeURIComponent(fileName),
      "x-expire": expire,
      "content-type": mime
    },
    body: bytes
  });
  if (!res.ok) throw new Error("el servidor devolvió HTTP " + res.status);
  return parseResponse(await res.text());
}
let bannerPath = null;
function ensureMediaDir(baseDir) {
  const mediaDir = baseDir + "/media";
  try {
    const [st] = os.stat(mediaDir);
    if (!st) os.mkdir(mediaDir);
  } catch {
    try { os.mkdir(mediaDir); } catch {}
  }
}
async function getBannerPath(baseDir, signal) {
  if (bannerPath) return bannerPath;
  ensureMediaDir(baseDir);
  const target = baseDir + "/media/kadokun-banner.jpg";
  try {
    const [st] = os.stat(target);
    if (st && st.size > 0) {
      bannerPath = target;
      return target;
    }
  } catch {}
  // Descargar con curl a media/kadokun-banner.jpg (JPG: el thumbnail del host
  // funciona con JPG; con PNG RGB fallaba con exit 234 en algunos builds)
  const exitPath = baseDir + "/kadokun-banner.exit";
  const script = "command -v curl >/dev/null 2>&1 || exit 127; " +
    "curl -sS --connect-timeout 15 --max-time 30 -o \"" + target + "\" \"https://raw.githubusercontent.com/Deluxe-Kenis/Jane-Doe-Assistant/main/media/kadokun-banner.jpg\" 2>/dev/null; echo $? > \"" + exitPath + "\"";
  const wrapper = "sh -c '(" + script + ")' _ >/dev/null 2>&1 &";
  const proc = std.popen(wrapper, "r");
  if (!proc) throw new Error("no se pudo iniciar la descarga del banner");
  proc.readAsString();
  proc.close();
  const deadline = Date.now() + 45000;
  let raw = null;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("cancelado");
    raw = std.loadFile(exitPath);
    if (raw != null && String(raw).trim() !== "") break;
    raw = null;
    await sleep(100);
  }
  if (raw == null) throw new Error("tiempo agotado descargando el banner");
  const code = Number.parseInt(String(raw).trim(), 10);
  if (code === 127) throw new Error("falta curl para descargar el banner (instalalo con: apt install curl)");
  if (code !== 0) throw new Error("curl falló descargando el banner (codigo " + code + ")");
  const [st] = os.stat(target);
  if (!st || st.size === 0) throw new Error("el banner descargado esta vacio");
  bannerPath = target;
  try { os.remove(exitPath); } catch {}
  return target;
}

export default {
  name: "upload",
  commands: ["upload", "subir"],
  aliases: ["up"],
  category: "general",
  description: "Sube un archivo de WhatsApp a Kadokun Cloud y devuelve el enlace directo",
  usage: "#upload [1h|1d|7d|30d|perm] (responde a un archivo)",
  cooldownMs: 2000,
  timeoutMs: 36e4,
  async run(ctx) {
    const t0 = Date.now();
    const { m, argv, fetch, signal, downloadMedia, usedPrefix } = ctx;
    const prefix = usedPrefix || "#";
    const arg = String(argv[0] || "").toLowerCase();
    const expire = EXPIRY[arg] ?? "0";
    if (argv[0] && EXPIRY[arg] === undefined) {
      await m.reply("Uso: *" + prefix + "upload [1h|1d|7d|30d|perm]*\nResponde a una imagen, video, audio, sticker o documento.\nCaducidad: 1h = 1 hora, 1d = 1 día, 7d = 7 días, 30d = 30 días, perm = permanente (por defecto).");
      return;
    }

    const target = findMedia(m.message);
    if (!target) {
      await m.reply("Responde a una imagen, video, audio, sticker o documento con *" + prefix + "upload* para subirlo y obtener el link.");
      return;
    }
    const node = target.node;
    const declared = Number(node.fileLength || 0);
    if (declared > MAX_BYTES) {
      await m.reply("El archivo supera el límite de 100 MB.");
      return;
    }

    const dir = makeTempDir(ctx.config);
    let inPath;
    try {
      await m.reply("⬇️ Descargando el archivo de WhatsApp…");
      const tDown = Date.now();
      const source = await downloadMedia(target.proto, { maxBytes: MAX_BYTES, timeoutMs: 9e4, signal });
      const downMs = Date.now() - tDown;
      const size = Number(source.size || declared || 0);
      if (size > MAX_BYTES) throw new Error("el archivo supera el límite de 100 MB");
      if (source.path) {
        inPath = source.path;
      } else {
        inPath = dir + "/input.bin";
        writeFile(inPath, source.bytes || source);
      }
      const mime = safeMime(source.mime || node.mimetype);
      const fileName = safeFileName(source.fileName || node.fileName, mime);

      await m.reply("⬆️ Subiendo *" + fileName + "* (" + fmtSize(size) + ") a Kadokun Cloud…");
      const tUp = Date.now();
      let result;
      let method = "curl";
      try {
        result = await uploadWithCurl(signal, inPath, fileName, mime, expire, dir);
      } catch (e) {
        if (signal?.aborted) throw e;
        console.log("UPLOAD-CURL-ERROR:" + e.message);
        result = { missingCurl: true, curlError: e.message };
      }
      if (result.missingCurl) {
        method = "fetch";
        if (size <= MAX_FETCH_BYTES) {
          const file = std.open(inPath, "rb");
          if (!file) throw new Error("no se pudo leer el archivo para subirlo");
          let bytes;
          try {
            const [st] = os.stat(inPath);
            bytes = new Uint8Array(file.readAsArrayBuffer(st.size));
          } finally { file.close(); }
          try {
            result = await uploadWithFetch(fetch, signal, bytes, fileName, mime, expire);
          } catch (e) {
            throw new Error("no se pudo subir (falta curl o fetch no admite POST): " + e.message);
          }
        } else {
          throw new Error("falta curl en el servidor para subir archivos grandes (instálalo con: apt install curl)");
        }
      }
      console.log("UPLOAD-TIMING:down=" + downMs + " up=" + (Date.now() - tUp) + " total=" + (Date.now() - t0) + " bytes=" + size + " method=" + method + " storage=" + (result.storage || "?"));

      const body = [
        "*⌜ Kadokun Cloud · Link listo ⌟*",
        "",
        "*Archivo:* " + fileName,
        "*Tamaño:* " + fmtSize(result.size || size),
        "*Tipo:* " + (result.type || mime),
        "*Caducidad:* " + (EXPIRY_LABEL[expire] || "Permanente") +
          (result.expires ? " (" + new Date(result.expires).toISOString().slice(0, 16).replace("T", " ") + " UTC)" : ""),
        "*Almacenamiento:* " + (result.storage === "vps" ? "VPS" : "Telegram"),
        "",
        "*Link directo:*",
        result.url
      ].join("\n");
      // El link va siempre en un mensaje de texto normal primero.
      const buttons = [
        { type: "quick_reply", display_text: "⬆️ Subir otro", id: prefix + "upload" },
        { type: "quick_reply", display_text: "📋 Menú", id: prefix + "menu" },
        { type: "quick_reply", display_text: "👑 Dueño", id: prefix + "owner" }
      ];
      const baseDir = ctx.config?.baseDir || ".";
      // Texto primero: si el host se cuelga generando el thumbnail
      // de la imagen, el link ya llegó igual.
      await m.reply(body);
      let banner = null;
      try {
        await getBannerPath(baseDir, signal);
      } catch (e) {
        console.log("UPLOAD-BANNER-ERROR:" + e.message);
      }
      // Igual que menu.js: ruta relativa a media/ para el header-media.
      try {
        const [st] = os.stat("media/kadokun-banner.jpg");
        if (st && st.size > 0) banner = "media/kadokun-banner.jpg";
      } catch {}
      try {
        const [st] = os.stat(banner || "media/kadokun-banner.jpg");
        console.log("BANNER-STAT:" + (banner || "media/kadokun-banner.jpg") + " size=" + (st ? st.size : "null"));
      } catch (e) {
        console.log("BANNER-STAT-ERROR:" + (banner || "") + " " + e.message);
      }
      const card = {
        title: "Kadokun Cloud",
        footer: ctx.config?.bot?.name || "Jane Doe Assistant",
        body: "*⌜ Kadokun Cloud · Link listo ⌟*\n\nSubida completada. El link está en el mensaje anterior.",
        buttons
      };
      console.log("UPLOAD-BUTTONS-START:media=" + (banner || "none"));
      try {
        await Promise.race([
          m.buttons(banner ? { media: banner, ...card } : card),
          sleep(20000).then(() => { throw new Error("m.buttons no respondió en 20 s"); })
        ]);
        console.log("UPLOAD-BUTTONS-OK");
      } catch (e) {
        console.log("UPLOAD-BUTTONS-ERROR:" + e.message);
        if (banner) {
          try {
            await Promise.race([
              m.buttons(card),
              sleep(15000).then(() => { throw new Error("m.buttons sin imagen no respondió en 15 s"); })
            ]);
            console.log("UPLOAD-BUTTONS-OK-NOMEDIA");
          } catch (e2) {
            console.log("UPLOAD-BUTTONS-NOMEDIA-ERROR:" + e2.message);
          }
        }
      }
    } catch (e) {
      if (signal?.aborted) throw e;
      console.log("UPLOAD-ERROR:" + e.message);
      await m.reply("⚠️ No se pudo subir el archivo: " + e.message);
    } finally {
      if (inPath && inPath.startsWith(dir + "/")) os.remove(inPath);
      for (const name of ["out.json", "curl.err", "exit"]) os.remove(dir + "/" + name);
      os.remove(dir);
    }
  }
};
