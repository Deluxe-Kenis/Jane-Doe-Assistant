import * as std from "mbjs:std";
import * as os from "mbjs:os";
const MAX_INPUT_BYTES = 16 * 1024 * 1024;
const MAX_GIF_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_SECONDS = 10;
const MAX_STICKER_BYTES = 900 * 1024;
const MAX_ANIMATED_BYTES = 500 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let convChain = Promise.resolve();
function num(v) {
  if (typeof v === "number") return v;
  if (typeof v === "string") return Number(v) || 0;
  if (v && typeof v === "object" && typeof v.low === "number") return (v.high || 0) * 4294967296 + (v.low >>> 0);
  return 0;
}
function ascii(b, off, len) {
  let s = "";
  for (let i = 0; i < len; i++) s += String.fromCharCode(b[off + i] || 0);
  return s;
}
function sniff(b) {
  if (!b || b.length < 12) return "unknown";
  if (b[0] === 0xff && b[1] === 0xd8) return "jpeg";
  if (b[0] === 0x89 && ascii(b, 1, 3) === "PNG") return "png";
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return "webp";
  if (ascii(b, 0, 4) === "GIF8") return "gif";
  if (ascii(b, 4, 4) === "ftyp") return "mp4";
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "webm";
  return "unknown";
}
function probeDims(b, kind) {
  try {
    if (kind === "png" && ascii(b, 12, 4) === "IHDR") {
      return { width: (b[16] << 24 | b[17] << 16 | b[18] << 8 | b[19]) >>> 0, height: (b[20] << 24 | b[21] << 16 | b[22] << 8 | b[23]) >>> 0 };
    }
    if (kind === "gif") return { width: b[6] | b[7] << 8, height: b[8] | b[9] << 8 };
    if (kind === "webp") {
      const chunk = ascii(b, 12, 4);
      if (chunk === "VP8X" && b.length >= 30) return { width: 1 + (b[24] | b[25] << 8 | b[26] << 16), height: 1 + (b[27] | b[28] << 8 | b[29] << 16) };
      if (chunk === "VP8L" && b.length >= 25 && b[20] === 0x2f) {
        const v = (b[21] | b[22] << 8 | b[23] << 16 | b[24] << 24) >>> 0;
        return { width: 1 + (v & 0x3fff), height: 1 + ((v >> 14) & 0x3fff) };
      }
      if (chunk === "VP8 " && b.length >= 30) return { width: (b[26] | b[27] << 8) & 0x3fff, height: (b[28] | b[29] << 8) & 0x3fff };
    }
    if (kind === "jpeg") {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const marker = b[i + 1];
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { width: b[i + 7] << 8 | b[i + 8], height: b[i + 5] << 8 | b[i + 6] };
        }
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
        i += 2 + (b[i + 2] << 8 | b[i + 3]);
      }
    }
  } catch {}
  return { width: 0, height: 0 };
}
function unwrap(msg) {
  let cur = msg;
  for (let depth = 0; depth < 4 && cur && typeof cur === "object"; depth++) {
    const inner = cur.ephemeralMessage?.message ?? cur.viewOnceMessage?.message ?? cur.viewOnceMessageV2?.message ?? cur.documentWithCaptionMessage?.message;
    if (!inner) break;
    cur = inner;
  }
  return cur;
}
function pickMedia(msg) {
  if (!msg || typeof msg !== "object") return null;
  if (msg.imageMessage) return { kind: "image", node: msg.imageMessage, proto: { imageMessage: msg.imageMessage } };
  if (msg.videoMessage) return { kind: "video", node: msg.videoMessage, proto: { videoMessage: msg.videoMessage } };
  if (msg.stickerMessage) return { kind: "sticker", node: msg.stickerMessage, proto: { stickerMessage: msg.stickerMessage } };
  if (msg.documentMessage) {
    const mime = String(msg.documentMessage.mimetype || "");
    if (mime.startsWith("image/")) return { kind: "image", node: msg.documentMessage, proto: { documentMessage: msg.documentMessage } };
    if (mime.startsWith("video/")) return { kind: "video", node: msg.documentMessage, proto: { documentMessage: msg.documentMessage } };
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
function writeBytes(path, bytes) {
  const fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600);
  if (fd < 0) throw new Error("no se pudo escribir el archivo temporal");
  try {
    let done = 0;
    while (done < bytes.byteLength) {
      const written = os.write(fd, bytes.buffer, bytes.byteOffset + done, bytes.byteLength - done);
      if (!(written > 0)) throw new Error("falló la escritura del archivo temporal, el disco podría estar lleno");
      done += written;
    }
  } finally {
    os.close(fd);
  }
}
function readBytes(path, size) {
  const file = std.open(path, "rb");
  if (!file) throw new Error("no se pudo leer el resultado de la conversión");
  try {
    const out = new Uint8Array(size);
    let offset = 0;
    while (offset < size) {
      const read = file.read(out.buffer, offset, Math.min(256 * 1024, size - offset));
      if (!(read > 0)) throw new Error("el resultado de la conversión está incompleto");
      offset += read;
    }
    return out;
  } finally {
    file.close();
  }
}
function makeConvertDir(baseDir) {
  for (const base of [baseDir, std.getenv?.("TMPDIR"), "/tmp"]) {
    if (!base) continue;
    const [dir] = os.mkdtemp(String(base).replace(/\/+$/, "") + "/.takashi-sticker-XXXXXX");
    if (dir) return dir;
  }
  throw new Error("no se pudo crear la carpeta temporal de stickers");
}
async function runConvert(input, animated, dims, baseDir, signal, inputKind) {
  const dir = makeConvertDir(baseDir);
  const ownInput = !input.path;
  const inPath = input.path || dir + "/input.bin";
  const outPath = dir + "/output.webp";
  const exitPath = dir + "/exit";
  try {
    if (ownInput) writeBytes(inPath, input.bytes);
    let script;
    if (animated === "video") {
      script = "command -v img2webp >/dev/null 2>&1 || exit 127; FF=ffmpeg-takashi; command -v \"$FF\" >/dev/null 2>&1 || { command -v ffmpeg >/dev/null 2>&1 && FF=ffmpeg || exit 127; }; vin=\"$1\"; vout=\"$2\"; d=$(dirname \"$vout\"); tryv() { rm -f \"$d\"/f*.png; timeout -k 2 40 \"$FF\" -y -v error -i \"$vin\" -vf \"fps=$1,crop=min(iw\\,ih):min(iw\\,ih),scale=512:512\" -frames:v 100 \"$d/f%03d.png\" || return 1; ls \"$d\"/f*.png >/dev/null 2>&1 || return 1; timeout -k 2 40 img2webp -loop 0 -d $3 -lossy -q $2 \"$d\"/f*.png -o \"$vout\" >/dev/null 2>&1 || return 1; }; tryv 10 60 100; code=$?; if [ $code -eq 0 ]; then s=$(stat -c%s \"$vout\"); if [ \"$s\" -gt " + MAX_ANIMATED_BYTES + " ]; then tryv 10 35 100; code=$?; fi; fi; if [ $code -eq 0 ]; then s=$(stat -c%s \"$vout\"); if [ \"$s\" -gt " + MAX_ANIMATED_BYTES + " ]; then tryv 8 25 125; code=$?; fi; fi; rm -f \"$d\"/f*.png; exit $code";
    } else if (animated) {
      script = "command -v gif2webp >/dev/null 2>&1 || exit 127; timeout -k 2 25 gif2webp -quiet -lossy -q 80 \"$1\" -o \"$2\" || exit $?; s=$(stat -c%s \"$2\"); if [ \"$s\" -gt " + MAX_STICKER_BYTES + " ]; then timeout -k 2 25 gif2webp -quiet -lossy -q 45 \"$1\" -o \"$2\" || exit $?; fi; s=$(stat -c%s \"$2\"); if [ \"$s\" -gt " + MAX_STICKER_BYTES + " ]; then timeout -k 2 25 gif2webp -quiet -lossy -q 25 \"$1\" -o \"$2\" || exit $?; fi";
    } else {
      // Imagen estática: convertir a WebP con cwebp (sin ffmpeg). Si no hay cwebp, copiar tal cual.
      if (inputKind === "webp") {
        script = "cp \"$1\" \"$2\" || exit $?";
      } else {
        const side = Math.min(dims.width || 0, dims.height || 0);
        const crop = side > 0 ? " -crop " + Math.floor(((dims.width || side) - side) / 2) + " " + Math.floor(((dims.height || side) - side) / 2) + " " + side + " " + side : "";
        script = "if command -v cwebp >/dev/null 2>&1; then timeout -k 2 25 cwebp -quiet -q 80" + crop + " -resize 512 512 \"$1\" -o \"$2\" || exit $?; s=$(stat -c%s \"$2\"); if [ \"$s\" -gt " + MAX_STICKER_BYTES + " ]; then timeout -k 2 25 cwebp -quiet -q 45" + crop + " -resize 512 512 \"$1\" -o \"$2\" || exit $?; fi; s=$(stat -c%s \"$2\"); if [ \"$s\" -gt " + MAX_STICKER_BYTES + " ]; then timeout -k 2 25 cwebp -quiet -q 25" + crop + " -resize 512 512 \"$1\" -o \"$2\" || exit $?; fi; else cp \"$1\" \"$2\" || exit $?; fi";
      }
    }
    const errPath = dir + "/convert.err";
    const quoted = (p) => "'" + String(p).replace(/'/g, "'\\''") + "'";
    const wrapper = "bash -c '(" + script + "); echo $? > \"$3\"' _ " + quoted(inPath) + " " + quoted(outPath) + " " + quoted(exitPath) + " 2>" + quoted(errPath) + " &";
    const proc = std.popen(wrapper, "r");
    if (!proc) throw new Error("no se pudo iniciar la conversión");
    proc.readAsString();
    proc.close();
    const deadline = Date.now() + 6e4;
    let exitRaw = null;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("aborted");
      exitRaw = std.loadFile(exitPath);
      if (exitRaw != null && String(exitRaw).trim() !== "") break;
      exitRaw = null;
      await sleep(25);
    }
    if (exitRaw == null) throw new Error("tiempo agotado en la conversión");
    const code = Number.parseInt(String(exitRaw).trim(), 10);
    if (code === 127) throw new Error("la herramienta de conversión WebP no está instalada en el servidor");
    if (code !== 0) {
      let stderr = "";
      try {
        const ef = std.open(errPath, "rb");
        if (ef) {
          const [est] = os.stat(errPath);
          if (est && est.size) {
            const eb = new Uint8Array(ef.readAsArrayBuffer(est.size));
            stderr = new TextDecoder().decode(eb);
          }
          ef.close();
        }
      } catch {}
      throw new Error("la conversión falló (código " + code + ")" + (stderr ? " · stderr: " + stderr.trim().slice(0, 500) : ""));
    }
    const [st] = os.stat(outPath);
    if (!st || !st.size) throw new Error("el resultado de la conversión está vacío");
    if (st.size > 1024 * 1024) throw new Error("el sticker resultante es demasiado grande");
    const out = readBytes(outPath, st.size);
    return out;
  } finally {
    if (ownInput) os.remove(inPath);
    os.remove(outPath);
    os.remove(exitPath);
    os.remove(dir);
  }
}
function convertQueued(input, animated, dims, baseDir, signal, inputKind) {
  const job = convChain.then(() => runConvert(input, animated, dims, baseDir, signal, inputKind));
  convChain = job.catch(() => {});
  return job;
}
function isOggOpus(bytes) {
  if (!bytes || bytes.length < 64) return false;
  if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== "OggS") return false;
  const needle = "OpusHead";
  const limit = Math.min(bytes.length - needle.length, 512);
  for (let i = 0; i <= limit; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (bytes[i + j] !== needle.charCodeAt(j)) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
}
async function extractSound(inputPath, baseDir, signal) {
  const dir = makeConvertDir(baseDir);
  const outPath = dir + "/sound.ogg";
  const exitPath = dir + "/exit";
  const errPath = dir + "/sound.err";
  try {
    const script = "command -v ffmpeg >/dev/null 2>&1 || exit 127; timeout -k 2 30 ffmpeg -y -v error -i \"$1\" -vn -map 0:a:0 -c:a libopus -b:a 48k -vbr on -application voip -ar 48000 -ac 1 -t 10 -f ogg \"$2\"";
    const quoted = (p) => "'" + String(p).replace(/'/g, "'\\''") + "'";
    const wrapper = "bash -c '(" + script + "); echo $? > \"$3\"' _ " + quoted(inputPath) + " " + quoted(outPath) + " " + quoted(exitPath) + " 2>" + quoted(errPath) + " &";
    const proc = std.popen(wrapper, "r");
    if (!proc) throw new Error("no se pudo iniciar la extracción de audio");
    proc.readAsString();
    proc.close();
    const deadline = Date.now() + 35e3;
    let exitRaw = null;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("aborted");
      exitRaw = std.loadFile(exitPath);
      if (exitRaw != null && String(exitRaw).trim() !== "") break;
      exitRaw = null;
      await sleep(40);
    }
    if (exitRaw == null) throw new Error("tiempo agotado extrayendo el audio");
    const code = Number.parseInt(String(exitRaw).trim(), 10);
    if (code === 127) throw new Error("ffmpeg no está instalado");
    if (code !== 0) {
      let stderr = "";
      try { stderr = String(std.loadFile(errPath) || "").trim().slice(0, 200); } catch {}
      throw new Error("sin audio o falló la extracción (código " + code + ")" + (stderr ? ": " + stderr : ""));
    }
    const [st] = os.stat(outPath);
    if (!st || !st.size) throw new Error("el audio extraído está vacío");
    if (st.size > 1000000) throw new Error("el audio supera 1 MB");
    const bytes = readBytes(outPath, st.size);
    if (!isOggOpus(bytes)) throw new Error("el audio extraído no es Ogg/Opus");
    return bytes;
  } finally {
    os.remove(outPath);
    os.remove(exitPath);
    os.remove(errPath);
    os.remove(dir);
  }
}
export default {
  name: "sticker",
  commands: ["s", "sticker"],
  aliases: ["sa", "soundsticker"],
  category: "maker",
  description: "Crea un sticker a partir de una imagen/GIF/video corto respondido (con sonido en videos si el host lo soporta)",
  usage: "s (responde a una imagen/GIF/video o envía el media con #s)",
  cooldownMs: 3000,
  timeoutMs: 9e4,
  async run({ m, signal, downloadMedia, config }) {
    const t0 = Date.now();
    const target = findMedia(m.message);
    if (!target) {
      await m.reply("Responde a una imagen, GIF o video corto con *#s* para convertirlo en sticker. También puedes enviar el archivo con el texto *#s*.");
      return;
    }
    const node = target.node;
    const fileLength = num(node.fileLength);
    const seconds = num(node.seconds);
    if (target.kind === "video" && seconds > MAX_VIDEO_SECONDS) {
      await m.reply("El video es demasiado largo para un sticker, máximo " + MAX_VIDEO_SECONDS + " segundos.");
      return;
    }
    if (fileLength > MAX_INPUT_BYTES) {
      await m.reply("El archivo es demasiado grande para un sticker, máximo 16 MB.");
      return;
    }
    let source = null;
    try {
      const baseDir = config?.baseDir || ".";
      const supportsSound = Boolean(config?.capabilities?.soundSticker || config?.host === "baileys" || config?.features?.soundSticker);
      if (target.kind === "video") {
        source = await downloadMedia(target.proto, { maxBytes: MAX_INPUT_BYTES, timeoutMs: 6e4, signal });
        const vkind = sniff(source.head);
        if (vkind === "mp4" || vkind === "webm") {
          try {
            const webp = await convertQueued({ path: source.path }, "video", { width: 512, height: 512 }, baseDir, signal);
            let sound = null;
            if (supportsSound) {
              try {
                sound = await extractSound(source.path, baseDir, signal);
              } catch (e) {
                if (signal?.aborted) throw e;
                console.log("STICKER-SOUND-FALLBACK:" + e.message);
              }
            }
            const outDims = probeDims(webp, "webp");
            await m.reply({ type: "sticker", media: webp, mimetype: "image/webp", width: outDims.width || 512, height: outDims.height || 512, isAnimated: true, ...(sound ? { sound } : {}) });
            console.log("STICKER-TIMING:kind=video in=" + source.size + " out=" + webp.length + " sound=" + (sound ? sound.length : 0) + " ms=" + (Date.now() - t0) + " animated=true dims=" + (outDims.width || 0) + "x" + (outDims.height || 0));
            return;
          } catch (e) {
            if (signal?.aborted) throw e;
            console.log("STICKER-VIDEO-FALLBACK:" + e.message);
          }
        }
        const thumb = node.jpegThumbnail instanceof Uint8Array ? node.jpegThumbnail : node.jpegThumbnail instanceof ArrayBuffer ? new Uint8Array(node.jpegThumbnail) : null;
        if (!(thumb?.length > 100 && sniff(thumb) === "jpeg")) {
          await m.reply("No se pudo convertir este video a sticker animado y no tiene miniatura. Prueba enviando un GIF o una imagen.");
          return;
        }
        let dims = probeDims(thumb, "jpeg");
        if (!dims.width || !dims.height) dims = { width: num(node.width), height: num(node.height) };
        const outBytes = await convertQueued({ bytes: thumb }, false, dims, baseDir, signal, "jpeg");
        const oKind = sniff(outBytes);
        const outDims = probeDims(outBytes, oKind === "unknown" ? "jpeg" : oKind);
        const outMime = oKind === "webp" ? "image/webp" : "image/jpeg";
        await m.reply({ type: "sticker", media: outBytes, mimetype: outMime, width: outDims.width || 512, height: outDims.height || 512, isAnimated: false });
        console.log("STICKER-TIMING:kind=video-thumb in=" + thumb.length + " out=" + outBytes.length + " ms=" + (Date.now() - t0) + " animated=false dims=" + (outDims.width || 0) + "x" + (outDims.height || 0));
        return;
      }
      source = await downloadMedia(target.proto, { maxBytes: MAX_INPUT_BYTES, timeoutMs: 6e4, signal });
      const head = source.head;
      const input = { path: source.path };
      const inSize = source.size;
      if (target.kind === "sticker") {
        if (inSize > 1024 * 1024) throw new Error("el sticker es demasiado grande para reenviarlo");
        const bytes = input.path ? readBytes(input.path, inSize) : input.bytes;
        const dims = probeDims(head, "webp");
        await m.reply({ type: "sticker", media: bytes, mimetype: "image/webp", width: dims.width || num(node.width) || 512, height: dims.height || num(node.height) || 512, isAnimated: Boolean(node.isAnimated) });
        console.log("STICKER-TIMING:kind=sticker in=" + inSize + " out=" + bytes.length + " ms=" + (Date.now() - t0) + " animated=" + Boolean(node.isAnimated));
        return;
      }
      const kind = sniff(head);
      let animated = false;
      if (kind === "gif") {
        if (inSize > MAX_GIF_BYTES) {
          await m.reply("El GIF es demasiado grande para un sticker animado, máximo 8 MB.");
          return;
        }
        animated = true;
      } else if (!["jpeg", "png", "webp"].includes(kind)) {
        await m.reply("Este formato no se puede convertir en sticker. Envía una imagen JPG/PNG/WebP o un GIF.");
        return;
      }
      let dims = probeDims(head, kind);
      if (!dims.width || !dims.height) dims = { width: num(node.width), height: num(node.height) };
      if (animated && (dims.width > 1024 || dims.height > 1024)) {
        await m.reply("Las dimensiones del GIF son demasiado grandes para un sticker animado, máximo 1024 px.");
        return;
      }
      const outBytes = await convertQueued(input, animated, dims, baseDir, signal, kind);
      const outKind = sniff(outBytes);
      const outDims = probeDims(outBytes, outKind === "unknown" ? kind : outKind);
      const outMime = outKind === "webp" ? "image/webp" : outKind === "png" ? "image/png" : outKind === "jpeg" ? "image/jpeg" : kind === "jpeg" ? "image/jpeg" : kind === "png" ? "image/png" : "image/webp";
      await m.reply({ type: "sticker", media: outBytes, mimetype: outMime, width: outDims.width || 512, height: outDims.height || 512, isAnimated: animated });
      console.log("STICKER-TIMING:kind=" + kind + " in=" + inSize + " out=" + outBytes.length + " ms=" + (Date.now() - t0) + " animated=" + animated + " dims=" + (outDims.width || 0) + "x" + (outDims.height || 0));
    } catch (e) {
      if (signal?.aborted) throw e;
      console.log("STICKER-ERROR:" + e.message);
      await m.reply("No se pudo crear el sticker: " + e.message);
    } finally {
      source?.release();
    }
  }
};
