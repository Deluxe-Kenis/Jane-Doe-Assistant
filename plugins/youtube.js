import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { parseVideoId, resolveVideo, searchVideos } from "../scraper/innertube.js";
import { Canvas, cleanText, parseColor, mix, softBlob, iconBolt, iconSpark, iconClock, iconGlobe, iconDiamond, dot, poly, ring, vectorTextWidth, drawVectorText, makeTempDir, ensureMediaDir, writePpm, convertToJpg, shellQuote } from "../lib/glass.js";
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_DURATION = 1800;
let active = 0;
const waiters = [];
async function acquire(signal) {
  if (active < 2) {
    active++;
    return;
  }
  await new Promise((resolve, reject) => {
    const waiter = () => resolve();
    waiters.push(waiter);
    signal?.addEventListener?.("abort", () => {
      const i = waiters.indexOf(waiter);
      if (i >= 0) waiters.splice(i, 1);
      reject(new Error("aborted"));
    }, { once: true });
  });
  active++;
}
function releaseSlot() {
  active = Math.max(0, active - 1);
  const next = waiters.shift();
  if (next) next();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fmtDuration(sec) {
  sec = Number(sec || 0);
  if (!sec) return "-";
  const h = Math.floor(sec / 3600);
  const m = Math.floor(sec % 3600 / 60);
  const s = sec % 60;
  return h ? h + ":" + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0") : m + ":" + String(s).padStart(2, "0");
}
function captionOf(info, kind) {
  return info.title.slice(0, 300) + "\n\n" +
    (info.author ? "Autor : " + info.author + "\n" : "") +
    "Vistas : " + (Number(info.views || 0) ? String(Math.floor(Number(info.views))) : "-") + "\n" +
    "Duración : " + fmtDuration(info.duration) + "\n\n" +
    "| Descargando " + (kind === "audio" ? "audio" : "video") + "...";
}
async function downloadSpool(fetch, signal, url, ua, maxBytes, knownSize) {
  if (!knownSize || knownSize > maxBytes) throw new Error("el tamaño del archivo es desconocido o demasiado grande");
  const path = "/tmp/takashi-yt-dl-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e9).toString(36) + ".mp4";
  const create = std.open(path, "wb");
  if (!create) throw new Error("no se pudo escribir el archivo temporal");
  create.close();
  const file = std.open(path, "r+b");
  if (!file) throw new Error("no se pudo abrir el archivo temporal");
  const segment = 512 * 1024;
  const count = Math.ceil(knownSize / segment);
  let next = 0;
  let written = 0;
  let head = null;
  try {
    const worker = async () => {
      while (next < count) {
        const index = next++;
        const start = index * segment;
        const end = Math.min(start + segment, knownSize) - 1;
        let last = null;
        let done = false;
        for (let attempt = 1; attempt <= 3 && !done; attempt++) {
          let offset = start;
          try {
            const res = await fetch(url, {
              signal,
              maxBytes: segment,
              timeoutMs: 60000,
              headers: { "user-agent": ua, accept: "*/*", range: "bytes=" + start + "-" + end },
              onChunk(chunk) {
                if (offset + chunk.length > end + 1) throw new Error("el segmento supera el límite");
                if (index === 0 && !head) head = chunk.slice(0, Math.min(4096, chunk.length));
                file.seek(offset, 0);
                file.write(chunk.buffer, chunk.byteOffset, chunk.byteLength);
                offset += chunk.length;
              }
            });
            if (!res.ok) throw Object.assign(new Error("HTTP " + res.status), { code: "HTTP_" + res.status, status: res.status });
            if (offset !== end + 1) throw new Error("segmento incompleto " + (offset - start) + "/" + (end - start + 1));
            written += end - start + 1;
            done = true;
          } catch (e) {
            last = e;
            if (signal?.aborted || attempt === 3) throw e;
            console.log("YT-SEGMENT-RETRY:index=" + index + " attempt=" + attempt + " err=" + e.message);
            await sleep(400);
          }
        }
        if (!done) throw last || new Error("falló el segmento");
      }
    };
    await worker();
  } catch (e) {
    file.close();
    os.remove(path);
    throw e;
  }
  file.close();
  if (written !== knownSize || !head || head.length < 8 || String.fromCharCode(head[4], head[5], head[6], head[7]) !== "ftyp") {
    os.remove(path);
    throw new Error("la descarga no es un MP4 válido");
  }
  return { path, size: knownSize, head, release: () => os.remove(path) };
}
function readExact(file, size) {
  const buf = new Uint8Array(size);
  let off = 0;
  while (off < size) {
    const chunk = new Uint8Array(file.readAsArrayBuffer(size - off));
    if (!chunk.length) break;
    buf.set(chunk, off);
    off += chunk.length;
  }
  return off === size ? buf : buf.slice(0, off);
}
function boxList(bytes, start, end) {
  const out = [];
  let off = start;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (off + 8 <= end) {
    let size = view.getUint32(off);
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
    if (size === 1) size = Number(view.getBigUint64(off + 8));
    else if (size === 0) size = end - off;
    if (size < 8 || off + size > end) break;
    out.push({ type, off, size });
    off += size;
  }
  return out;
}
function findBox(bytes, type, start, end) {
  return boxList(bytes, start, end).find((b) => b.type === type) || null;
}
function setU32(bytes, pos, value) {
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint32(pos, value);
}
function patchTrak(bytes, trackId) {
  const out = new Uint8Array(bytes);
  const trak = findBox(out, "trak", 0, out.length);
  const tkhd = findBox(out, "tkhd", trak.off + 8, trak.off + trak.size);
  const version = out[tkhd.off + 8];
  setU32(out, tkhd.off + 8 + 4 + (version === 1 ? 16 : 8), trackId);
  return out;
}
function moovParts(path) {
  const [stat] = os.stat(path);
  const file = std.open(path, "rb");
  if (!file) throw new Error("mux: archivo ilegible");
  try {
    const head = readExact(file, Math.min(stat.size, 65536));
    const moov = findBox(head, "moov", 0, head.length);
    if (!moov) throw new Error("mux: no se encontró moov");
    file.seek(moov.off, 0);
    const moovBytes = readExact(file, moov.size);
    const parts = {};
    for (const box of boxList(moovBytes, 8, moovBytes.length)) {
      if (!parts[box.type]) parts[box.type] = [];
      parts[box.type].push(moovBytes.slice(box.off, box.off + box.size));
    }
    const ftyp = findBox(head, "ftyp", 0, head.length);
    return { ftyp: ftyp ? head.slice(ftyp.off, ftyp.off + ftyp.size) : new Uint8Array(0), parts, size: stat.size };
  } finally {
    file.close();
  }
}
function fragmentIndex(path) {
  const [stat] = os.stat(path);
  const file = std.open(path, "rb");
  if (!file) throw new Error("mux: archivo ilegible");
  const frags = [];
  try {
    let off = 0;
    while (off + 8 <= stat.size) {
      file.seek(off, 0);
      const header = readExact(file, 16);
      if (header.length < 8) break;
      const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
      let size = view.getUint32(0);
      const type = String.fromCharCode(header[4], header[5], header[6], header[7]);
      if (size === 1) size = Number(view.getBigUint64(8));
      else if (size === 0) size = stat.size - off;
      if (size < 8) break;
      if (type === "moof") {
        file.seek(off, 0);
        const moof = readExact(file, size);
        frags.push({ moof, mdatOff: off + size, mdatSize: 0 });
      } else if (type === "mdat" && frags.length && !frags[frags.length - 1].mdatSize) {
        frags[frags.length - 1].mdatOff = off;
        frags[frags.length - 1].mdatSize = size;
      }
      off += size;
    }
  } finally {
    file.close();
  }
  return frags.filter((f) => f.mdatSize > 0);
}
function copyRange(inPath, outFile, off, size) {
  const file = std.open(inPath, "rb");
  if (!file) throw new Error("mux: archivo ilegible");
  try {
    file.seek(off, 0);
    let left = size;
    while (left > 0) {
      const chunk = readExact(file, Math.min(left, 262144));
      if (!chunk.length) throw new Error("mux: archivo truncado");
      outFile.write(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      left -= chunk.length;
    }
  } finally {
    file.close();
  }
}
function muxMp4(videoPath, audioPath, outPath) {
  const v = moovParts(videoPath);
  const a = moovParts(audioPath);
  const trexOf = (parts, trackId) => {
    const mvex = parts.mvex?.[0];
    if (!mvex) return [];
    return boxList(mvex, 8, mvex.length).filter((b) => b.type === "trex").map((b) => {
      const trex = mvex.slice(b.off, b.off + b.size);
      setU32(trex, 12, trackId);
      return trex;
    });
  };
  const mehd = v.parts.mvex?.[0] ? boxList(v.parts.mvex[0], 8, v.parts.mvex[0].length).filter((b) => b.type === "mehd").map((b) => v.parts.mvex[0].slice(b.off, b.off + b.size)) : [];
  const mvexBody = [...mehd, ...trexOf(v.parts, 1), ...trexOf(a.parts, 2)];
  const mvexSize = 8 + mvexBody.reduce((n, b) => n + b.length, 0);
  const mvex = new Uint8Array(mvexSize);
  setU32(mvex, 0, mvexSize);
  mvex.set([0x6d, 0x76, 0x65, 0x78], 4);
  let pos = 8;
  for (const part of mvexBody) {
    mvex.set(part, pos);
    pos += part.length;
  }
  const moovBody = [v.parts.mvhd[0], patchTrak(v.parts.trak[0], 1), patchTrak(a.parts.trak[0], 2), mvex];
  const moovSize = 8 + moovBody.reduce((n, b) => n + b.length, 0);
  const moov = new Uint8Array(moovSize);
  setU32(moov, 0, moovSize);
  moov.set([0x6d, 0x6f, 0x6f, 0x76], 4);
  pos = 8;
  for (const part of moovBody) {
    moov.set(part, pos);
    pos += part.length;
  }
  const vf = fragmentIndex(videoPath);
  const af = fragmentIndex(audioPath);
  if (!vf.length || !af.length) throw new Error("mux: no se encontraron fragmentos");
  const out = std.open(outPath, "wb");
  if (!out) throw new Error("mux: no se pudo escribir el resultado");
  try {
    out.write(v.ftyp.buffer, v.ftyp.byteOffset, v.ftyp.byteLength);
    out.write(moov.buffer, moov.byteOffset, moov.byteLength);
    let seq = 1;
    for (let i = 0; i < Math.max(vf.length, af.length); i++) {
      for (const [frags, path, trackId] of [[vf, videoPath, 1], [af, audioPath, 2]]) {
        if (i >= frags.length) continue;
        const moof = new Uint8Array(frags[i].moof);
        const mfhd = findBox(moof, "mfhd", 8, moof.length);
        if (mfhd) setU32(moof, mfhd.off + 12, seq++);
        const traf = findBox(moof, "traf", 8, moof.length);
        const tfhd = traf ? findBox(moof, "tfhd", traf.off + 8, traf.off + traf.size) : null;
        if (tfhd) setU32(moof, tfhd.off + 12, trackId);
        out.write(moof.buffer, moof.byteOffset, moof.byteLength);
        copyRange(path, out, frags[i].mdatOff, frags[i].mdatSize);
      }
    }
  } finally {
    out.close();
  }
  const [stat] = os.stat(outPath);
  return stat?.size || 0;
}
function concatBytes(parts) {
  const out = new Uint8Array(parts.reduce((n, b) => n + b.length, 0));
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}
function makeBox(type, body) {
  const out = new Uint8Array(8 + body.length);
  setU32(out, 0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}
function u32Bytes(values) {
  const out = new Uint8Array(values.length * 4);
  values.forEach((v, i) => setU32(out, i * 4, v));
  return out;
}
function defragAudio(inPath, outPath) {
  const [stat] = os.stat(inPath);
  const file = std.open(inPath, "rb");
  if (!file) throw new Error("defrag: archivo ilegible");
  let moovBytes = null;
  const sizes = [];
  const durations = [];
  const payloads = [];
  let trexDuration = 0;
  let trexSize = 0;
  try {
    let off = 0;
    while (off + 8 <= stat.size) {
      file.seek(off, 0);
      const header = readExact(file, 16);
      if (header.length < 8) break;
      const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
      let size = view.getUint32(0);
      const type = String.fromCharCode(header[4], header[5], header[6], header[7]);
      let head = 8;
      if (size === 1) {
        size = Number(view.getBigUint64(8));
        head = 16;
      } else if (size === 0) size = stat.size - off;
      if (size < head || off + size > stat.size) throw new Error("defrag: bloque dañado " + type);
      if (type === "moov") {
        file.seek(off, 0);
        moovBytes = readExact(file, size);
        const mvex = findBox(moovBytes, "mvex", 8, moovBytes.length);
        const trex = mvex ? findBox(moovBytes, "trex", mvex.off + 8, mvex.off + mvex.size) : null;
        if (trex) {
          const tv = new DataView(moovBytes.buffer, moovBytes.byteOffset, moovBytes.byteLength);
          trexDuration = tv.getUint32(trex.off + 20);
          trexSize = tv.getUint32(trex.off + 24);
        }
      } else if (type === "moof") {
        file.seek(off, 0);
        const moof = readExact(file, size);
        const mv = new DataView(moof.buffer, moof.byteOffset, moof.byteLength);
        const traf = findBox(moof, "traf", 8, moof.length);
        if (!traf) throw new Error("defrag: falta traf");
        const tfhd = findBox(moof, "tfhd", traf.off + 8, traf.off + traf.size);
        const trun = findBox(moof, "trun", traf.off + 8, traf.off + traf.size);
        if (!tfhd || !trun) throw new Error("defrag: faltan tfhd/trun");
        const tfFlags = mv.getUint32(tfhd.off + 8) & 0xffffff;
        let p = tfhd.off + 16;
        if (tfFlags & 0x000001) p += 8;
        if (tfFlags & 0x000002) p += 4;
        let defDuration = trexDuration;
        let defSize = trexSize;
        if (tfFlags & 0x000008) {
          defDuration = mv.getUint32(p);
          p += 4;
        }
        if (tfFlags & 0x000010) {
          defSize = mv.getUint32(p);
          p += 4;
        }
        const trFlags = mv.getUint32(trun.off + 8) & 0xffffff;
        const count = mv.getUint32(trun.off + 12);
        p = trun.off + 16;
        if (trFlags & 0x000001) p += 4;
        if (trFlags & 0x000004) p += 4;
        for (let i = 0; i < count; i++) {
          let duration = defDuration;
          let sampleSize = defSize;
          if (trFlags & 0x000100) {
            duration = mv.getUint32(p);
            p += 4;
          }
          if (trFlags & 0x000200) {
            sampleSize = mv.getUint32(p);
            p += 4;
          }
          if (trFlags & 0x000400) p += 4;
          if (trFlags & 0x000800) p += 4;
          if (!duration || !sampleSize) throw new Error("defrag: duración/tamaño de muestra vacío");
          durations.push(duration);
          sizes.push(sampleSize);
        }
      } else if (type === "mdat") {
        payloads.push({ off: off + head, size: size - head });
      }
      off += size;
    }
  } finally {
    file.close();
  }
  if (!payloads.length || !sizes.length) return 0;
  if (!moovBytes) throw new Error("defrag: falta moov");
  const payloadTotal = payloads.reduce((n, x) => n + x.size, 0);
  if (payloadTotal !== sizes.reduce((n, x) => n + x, 0)) throw new Error("defrag: el total de muestras no coincide con mdat");
  const part = (bytes, type, start, end) => {
    const b = findBox(bytes, type, start, end);
    return b ? bytes.slice(b.off, b.off + b.size) : null;
  };
  const mvhd = part(moovBytes, "mvhd", 8, moovBytes.length);
  const trak = findBox(moovBytes, "trak", 8, moovBytes.length);
  const tkhd = part(moovBytes, "tkhd", trak.off + 8, trak.off + trak.size);
  const edts = part(moovBytes, "edts", trak.off + 8, trak.off + trak.size);
  const mdia = findBox(moovBytes, "mdia", trak.off + 8, trak.off + trak.size);
  const mdhd = part(moovBytes, "mdhd", mdia.off + 8, mdia.off + mdia.size);
  const hdlr = part(moovBytes, "hdlr", mdia.off + 8, mdia.off + mdia.size);
  const minf = findBox(moovBytes, "minf", mdia.off + 8, mdia.off + mdia.size);
  const smhd = part(moovBytes, "smhd", minf.off + 8, minf.off + minf.size);
  const dinf = part(moovBytes, "dinf", minf.off + 8, minf.off + minf.size);
  const stbl = findBox(moovBytes, "stbl", minf.off + 8, minf.off + minf.size);
  const stsd = part(moovBytes, "stsd", stbl.off + 8, stbl.off + stbl.size);
  if (!mvhd || !tkhd || !mdhd || !hdlr || !stsd) throw new Error("defrag: el bloque moov está incompleto");
  const runs = [];
  for (const duration of durations) {
    if (runs.length && runs[runs.length - 1][1] === duration) runs[runs.length - 1][0]++;
    else runs.push([1, duration]);
  }
  const stts = makeBox("stts", u32Bytes([0, runs.length, ...runs.flat()]));
  const stsc = makeBox("stsc", u32Bytes([0, 1, 1, sizes.length, 1]));
  const stsz = makeBox("stsz", u32Bytes([0, 0, sizes.length, ...sizes]));
  const ftyp = makeBox("ftyp", new Uint8Array([0x4d, 0x34, 0x41, 0x20, 0, 0, 0, 0, 0x4d, 0x34, 0x41, 0x20, 0x6d, 0x70, 0x34, 0x32]));
  const buildMoov = (stcoOffset) => {
    const stco = makeBox("stco", u32Bytes([0, 1, stcoOffset]));
    const stblOut = makeBox("stbl", concatBytes([stsd, stts, stsc, stsz, stco]));
    const minfOut = makeBox("minf", concatBytes([...smhd ? [smhd] : [], ...dinf ? [dinf] : [], stblOut]));
    const mdiaOut = makeBox("mdia", concatBytes([mdhd, hdlr, minfOut]));
    const trakOut = makeBox("trak", concatBytes([tkhd, ...edts ? [edts] : [], mdiaOut]));
    return makeBox("moov", concatBytes([mvhd, trakOut]));
  };
  const moov = buildMoov(ftyp.length + buildMoov(0).length + 8);
  const out = std.open(outPath, "wb");
  if (!out) throw new Error("defrag: no se pudo escribir el resultado");
  try {
    out.write(ftyp.buffer, ftyp.byteOffset, ftyp.byteLength);
    out.write(moov.buffer, moov.byteOffset, moov.byteLength);
    const mdatHead = u32Bytes([payloadTotal + 8]);
    out.write(mdatHead.buffer, mdatHead.byteOffset, 4);
    out.write(new Uint8Array([0x6d, 0x64, 0x61, 0x74]).buffer, 0, 4);
    for (const payload of payloads) copyRange(inPath, out, payload.off, payload.size);
  } finally {
    out.close();
  }
  const [outStat] = os.stat(outPath);
  return outStat?.size || 0;
}

async function thumbBytes(fetch, signal, url) {
  try {
    const res = await fetch(url, { signal, maxBytes: 1024 * 1024, timeoutMs: 15000, headers: { "user-agent": "Mozilla/5.0", accept: "image/*" } });
    if (res.ok && res.bytes?.length > 2 && res.bytes[0] === 0xff && res.bytes[1] === 0xd8) return res.bytes;
  } catch (e) {
    if (signal?.aborted) throw e;
  }
  return null;
}

function writeBytesFile(path, bytes) {
  const f = std.open(path, "wb");
  if (!f) throw new Error("no se pudo escribir archivo temporal");
  try { f.write(bytes.buffer, bytes.byteOffset, bytes.byteLength); } finally { f.close(); }
}
function readBytesFile(path, size) {
  const f = std.open(path, "rb");
  if (!f) throw new Error("no se pudo leer archivo");
  try { return new Uint8Array(f.readAsArrayBuffer(size)); } finally { f.close(); }
}
async function runFfmpegSimple(args, dir, signal) {
  const exitPath = dir + "/ff.exit", errPath = dir + "/ff.err";
  const script = "command -v ffmpeg >/dev/null 2>&1 || exit 127; ffmpeg -v error -y " + args.map(shellQuote).join(" ") + " 2>" + shellQuote(errPath) + "; echo $? > " + shellQuote(exitPath);
  const wrapper = "sh -c " + shellQuote(script) + " >/dev/null 2>&1 &";
  const proc = std.popen(wrapper, "r");
  if (!proc) return 127;
  proc.readAsString(); proc.close();
  const deadline = Date.now() + 25000;
  let raw = null;
  while (Date.now() < deadline) {
    if (signal?.aborted) return -1;
    raw = std.loadFile(exitPath);
    if (raw != null && String(raw).trim() !== "") break;
    raw = null;
    await new Promise((r) => setTimeout(r, 80));
  }
  if (raw == null) return -2;
  return Number.parseInt(String(raw).trim(), 10);
}
async function thumbRgbSmall(thumbBytes, baseDir, signal) {
  if (!thumbBytes?.length) return null;
  let dir = null;
  try {
    dir = makeTempDir(baseDir || ".");
    const jpg = dir + "/t.jpg", rgb = dir + "/t.rgb";
    writeBytesFile(jpg, thumbBytes);
    const code = await runFfmpegSimple(["-i", jpg, "-vf", "scale=64:36:force_original_aspect_ratio=increase,crop=64:36", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", rgb], dir, signal);
    if (code !== 0) return null;
    const [st] = os.stat(rgb);
    if (!st || st.size !== 64 * 36 * 3) return null;
    return { w: 64, h: 36, px: readBytesFile(rgb, st.size) };
  } catch (e) {
    console.log("YT-THUMB-RGB-ERROR:" + e.message);
    return null;
  } finally {
    if (dir) {
      for (const n of ["t.jpg", "t.rgb", "ff.exit", "ff.err"]) os.remove(dir + "/" + n);
      os.remove(dir);
    }
  }
}
function wrapVectorTitle(rawTitle, maxWidth) {
  let clean = String(rawTitle || "").replace(/[^\x20-\x7E\u00C0-\u017F]/g, " ").replace(/\s+/g, " ").trim();
  clean = cleanText(clean);
  const words = clean.split(" ").filter(Boolean);
  for (const size of [29, 25, 21]) {
    const lines = [];
    let cur = "";
    for (const w of words) {
      const test = cur ? cur + " " + w : w;
      if (vectorTextWidth(test, size) <= maxWidth) cur = test;
      else {
        if (cur) lines.push(cur);
        cur = w;
      }
    }
    if (cur) lines.push(cur);
    if (lines.length <= 2) return { lines, size };
  }
  let l1 = words.join(" ").slice(0, 30);
  let l2 = words.join(" ").slice(30, 60);
  return { lines: [l1, l2 + "..."], size: 19 };
}
function fmtViews(n) {
  const v = Number(n || 0);
  if (!v) return "-";
  if (v >= 1e9) return (v / 1e9).toFixed(1) + "B";
  if (v >= 1e6) return (v / 1e6).toFixed(1) + "M";
  if (v >= 1e3) return (v / 1e3).toFixed(1) + "K";
  return String(Math.floor(v));
}
function drawPlayCanvas(thumbRgb, info, videoId, botName) {
  const W = 960, H = 540;
  const cv = new Canvas(W, H);
  const ink = parseColor("#f8fafc"), muted = parseColor("#cbd5e1"), dim = parseColor("#94a3b8");
  const red = parseColor("#f87171"), cyan = parseColor("#38bdf8"), green = parseColor("#34d399"), violet = parseColor("#a78bfa"), dark = parseColor("#0b1220");

  if (thumbRgb) {
    const { w: sw, h: sh, px } = thumbRgb;
    const x0s = new Int32Array(W), x1s = new Int32Array(W), txs = new Float32Array(W);
    for (let x = 0; x < W; x++) {
      const fx = Math.max(0, Math.min(sw - 1.001, ((x + 0.5) / W) * sw - 0.5));
      const ix = Math.floor(fx);
      x0s[x] = ix; x1s[x] = Math.min(sw - 1, ix + 1); txs[x] = fx - ix;
    }
    for (let y = 0; y < H; y++) {
      const fy = Math.max(0, Math.min(sh - 1.001, ((y + 0.5) / H) * sh - 0.5));
      const iy = Math.floor(fy), iy1 = Math.min(sh - 1, iy + 1), ty = fy - iy;
      const bottom = 0.18 + 0.5 * (y / (H - 1));
      for (let x = 0; x < W; x++) {
        const x0 = x0s[x], x1 = x1s[x], tx = txs[x];
        const i00 = (iy * sw + x0) * 3, i10 = (iy * sw + x1) * 3, i01 = (iy1 * sw + x0) * 3, i11 = (iy1 * sw + x1) * 3;
        const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
        const r = px[i00] * w00 + px[i10] * w10 + px[i01] * w01 + px[i11] * w11;
        const g = px[i00 + 1] * w00 + px[i10 + 1] * w10 + px[i01 + 1] * w01 + px[i11 + 1] * w11;
        const b = px[i00 + 2] * w00 + px[i10 + 2] * w10 + px[i01 + 2] * w01 + px[i11 + 2] * w11;
        const base = mix([r, g, b], dark, 0.52);
        cv.set(x, y, base, 1);
        cv.set(x, y, [3, 7, 15], bottom);
      }
    }
  } else {
    for (let y = 0; y < H; y++) cv.hline(0, W - 1, y, mix(parseColor("#0b1220"), parseColor("#111c33"), y / H), 1);
    softBlob(cv, 120, 100, 260, parseColor("#2563eb"), 0.35);
    softBlob(cv, 860, 420, 300, parseColor("#7c3aed"), 0.32);
    softBlob(cv, 840, 80, 220, parseColor("#ef4444"), 0.22);
  }

  const glass = (x, y, w, h, r, alpha = 0.42) => {
    cv.roundRect(x - 2, y + 6, w + 4, h, r + 2, [3, 7, 15], 0.35);
    cv.roundRect(x - 1, y - 1, w + 2, h + 2, r + 1, [255, 255, 255], 0.3);
    cv.roundRect(x, y, w, h, r, [15, 23, 42], alpha);
    cv.hline(x + r, x + w - r, y + 3, [255, 255, 255], 0.22);
  };

  const bot = cleanText(botName || "JANE DOE ASSISTANT").slice(0, 20);
  const pillW = Math.max(220, cv.textWidth(bot, 2) + 76);
  glass(40, 24, pillW, 44, 22, 0.45);
  iconBolt(cv, 66, 46, 6, red);
  cv.text(bot, 84, 39, 2, ink);
  glass(W - 176, 24, 136, 44, 22, 0.45);
  dot(cv, W - 150, 46, 5, red, 1);
  cv.text("YOUTUBE", W - 134, 39, 2, ink);

  glass(40, 88, 880, 242, 30, 0.44);
  iconSpark(cv, 70, 120, 7, cyan);
  cv.text("RESULTADO", 90, 113, 2, muted);

  const wrapped = wrapVectorTitle(info.title || "YouTube", 560);
  const lineStep = Math.round(wrapped.size * 1.68);
  for (let i = 0; i < wrapped.lines.length; i++) {
    drawVectorText(cv, wrapped.lines[i], 72, 132 + i * lineStep, wrapped.size, ink);
  }
  const titleBottom = 132 + (wrapped.lines.length - 1) * lineStep + Math.round(wrapped.size * 1.16);
  const author = "CANAL: " + cleanText(info.author || "DESCONOCIDO");
  cv.text(author.slice(0, 46), 72, Math.min(246, titleBottom + 8), 2, muted);
  cv.roundRect(72, 278, 54, 5, 2.5, red, 0.9);
  cv.roundRect(132, 278, 18, 5, 2.5, cyan, 0.5);

  // Círculo de play
  glass(700, 114, 172, 172, 86, 0.26);
  ring(cv, 786, 200, 46, red, 3, 0.85);
  poly(cv, [[776, 178], [776, 222], [812, 200]], ink, 1);
  cv.textCenter("ELEGI FORMATO", 786, 292, 2, muted);

  // Tarjetas inferiores
  const cards = [
    ["DURACION", fmtDuration(info.duration || 0), iconClock, cyan],
    ["VISTAS", fmtViews(info.views), iconGlobe, green],
    ["AUTOR", cleanText(info.author || "-").slice(0, 11), iconDiamond, violet],
    ["VIDEO ID", videoId, iconBolt, red]
  ];
  const gap = 16, cw = Math.floor((880 - gap * 3) / 4);
  for (let i = 0; i < cards.length; i++) {
    const x = 40 + i * (cw + gap);
    glass(x, 346, cw, 124, 24, 0.42);
    cards[i][2](cv, x + 28, 374, 6, cards[i][3]);
    cv.text(cards[i][0], x + 50, 367, 2, muted);
    const val = cards[i][1];
    const sc = val.length <= 6 ? 4 : val.length <= 9 ? 3 : 2;
    cv.text(val, x + 24, 406, sc, ink);
    cv.roundRect(x + 24, 446, 34, 4, 2, cards[i][3], 0.75);
    cv.roundRect(x + 64, 446, 12, 4, 2, cards[i][3], 0.35);
  }
  const foot = "MBJS (MOCHIBERRY) + ZAPO  ·  JANE DOE ASSISTANT";
  cv.textCenter(foot, W / 2, 496, 2, dim);
  return cv;
}
async function buildPlayPreview(ctx, info, videoId, thumbBytes, prefix) {
  const { m, config, signal } = ctx;
  const baseDir = config?.baseDir || ".";
  const rgb = await thumbRgbSmall(thumbBytes, baseDir, signal);
  const cv = drawPlayCanvas(rgb, info, videoId, config?.bot?.name);
  let tmpDir = null;
  let relPath = null;
  let bytes = null;
  try {
    tmpDir = makeTempDir(baseDir);
    ensureMediaDir(baseDir);
    const ppm = tmpDir + "/play.ppm";
    const jpg = tmpDir + "/play.jpg";
    writePpm(ppm, cv);
    await convertToJpg(ppm, jpg, tmpDir, signal);
    const [st] = os.stat(jpg);
    if (st && st.size) bytes = readBytesFile(jpg, st.size);
    if (bytes) {
      relPath = "media/yt-" + String(videoId).replace(/[^0-9A-Za-z_-]/g, "") + ".jpg";
      writeBytesFile(baseDir + "/" + relPath, bytes);
    }
  } finally {
    if (tmpDir) {
      for (const n of ["play.ppm", "play.jpg", "ff.exit", "ff.err"]) os.remove(tmpDir + "/" + n);
      os.remove(tmpDir);
    }
  }
  const body = "*▶️ " + String(info.title || "YouTube").slice(0, 140) + "*\n" +
    (info.author ? "*Canal:* " + info.author + "\n" : "") +
    "*Duración:* " + fmtDuration(info.duration || 0) + "\n" +
    "*Vistas:* " + fmtViews(info.views) + "\n\n" +
    "Elegí cómo querés descargarlo:";
  const buttons = [
    { type: "quick_reply", display_text: "🎬 Video", id: prefix + "play video " + videoId },
    { type: "quick_reply", display_text: "🎵 Música", id: prefix + "play audio " + videoId }
  ];
  if (relPath) {
    try {
      await m.buttons({ media: relPath, title: config.bot.name, footer: config.bot.name, body, buttons });
      return;
    } catch (e) {
      console.log("YT-PLAY-BUTTONS-ERROR:" + e.message);
    }
  }
  try {
    await m.buttons({ title: config.bot.name, footer: config.bot.name, body, buttons });
    return;
  } catch (e) {
    console.log("YT-PLAY-BUTTONS2-ERROR:" + e.message);
  }
  if (bytes) await m.reply({ type: "image", media: bytes, mimetype: "image/jpeg", caption: body });
  else await m.reply(body);
}

export default {
  name: "youtube",
  commands: ["yta", "ytmp3", "ytv", "ytmp4", "play", "ytplay", "ytsearch"],
  category: "download",
  description: "Descarga audio/video de YouTube y reproduce desde una búsqueda",
  usage: "yta <enlace> | ytv <enlace> | play <título>",
  cooldownMs: 5000,
  timeoutMs: 240000,
  async run({ m, args, fetch, signal, config, usedPrefix }) {
    const command = String(m.command || "").toLowerCase();
    const input = String(args || "").trim();
    const timing = {};
    const tStart = Date.now();
    const logTiming = (stage) => console.log("YT-TIMING:" + stage + " " + Object.entries(timing).map(([k, v]) => k + "=" + v).join(" ") + " total=" + (Date.now() - tStart));
    let slot = false;
    const temps = [];
    try {
      if (!input) return m.reply("Ejemplo: #yta <enlace de YouTube>, #ytv <enlace de YouTube>, o #play <nombre de canción>");
      let mode = null;
      {
        const mm = input.match(/^(video|vid|mp4|musica|música|music|audio|mp3)\s+(\S+)$/i);
        if (mm) {
          const tgt = mm[2];
          if (parseVideoId(tgt) || /^[A-Za-z0-9_-]{11}$/.test(tgt)) {
            mode = /^(video|vid|mp4)$/i.test(mm[1]) ? "video" : "audio";
            input = tgt;
          }
        }
      }
      if (/list=|playlist/i.test(input) && !parseVideoId(input)) return m.reply("Las listas de reproducción aún no están soportadas, envía los enlaces de video uno por uno.");
      let videoId = parseVideoId(input) || (/^[A-Za-z0-9_-]{11}$/.test(input) ? input : null);
      if (command === "ytsearch" || command === "play" || command === "ytplay") {
        if (!videoId) {
          const t0 = Date.now();
          const results = await searchVideos(fetch, signal, input);
          timing.search = Date.now() - t0;
          if (!results.length) return m.reply("No se encontraron resultados para \"" + input + "\".");
          if (command === "ytsearch") {
            const lines = results.slice(0, 5).map((r, i) => (i + 1) + ". *" + r.title + "*\n" + [r.author, r.durationText, r.viewsText, r.publishedText].filter(Boolean).join(" · ") + "\nhttps://youtu.be/" + r.id);
            const thumb = await thumbBytes(fetch, signal, results[0].thumbnail);
            if (thumb) return m.reply({ type: "image", media: thumb, mimetype: "image/jpeg", caption: lines.join("\n\n") });
            return m.reply(lines.join("\n\n"));
          }
          videoId = results[0].id;
        }
      }
      if (!videoId) return m.reply("No se pudo leer el enlace de YouTube. Ejemplo: #yta https://youtu.be/xxxxxxxxxxx");
      await acquire(signal);
      slot = true;
      const tResolve = Date.now();
      const info = await resolveVideo(fetch, signal, videoId);
      timing.resolve = Date.now() - tResolve;
      timing.client = info.client;
      if (info.isLive) return m.reply("Es una transmisión en vivo y aún no se puede descargar.");
      if (info.duration > MAX_DURATION) return m.reply("La duración " + fmtDuration(info.duration) + " es demasiado larga, el límite es " + fmtDuration(MAX_DURATION) + ".");
      if (!info.audio) return m.reply("El formato de audio no está disponible para este video.");
      if (info.audio.size > MAX_BYTES) return m.reply("El audio es demasiado grande para enviarlo por WhatsApp (" + Math.round(info.audio.size / 1048576) + " MB).");
      const thumbPromise = thumbBytes(fetch, signal, info.thumbnail);
      const isPlayCmd = command === "play" || command === "ytplay";
      if (isPlayCmd && !mode) {
        const thumb = await thumbPromise;
        await buildPlayPreview({ m, config, signal }, info, videoId, thumb, usedPrefix || "#");
        logTiming("preview");
        return;
      }
      const wantVideo = command === "ytv" || command === "ytmp4" || mode === "video";
      if (!wantVideo) {
        const thumb = await thumbPromise;
        if (mode) await m.reply("🎵 Descargando audio…");
        else if (thumb) await m.reply({ type: "image", media: thumb, mimetype: "image/jpeg", caption: captionOf(info, "audio") });
        else await m.reply(captionOf(info, "audio"));
        const tDl = Date.now();
        const audio = await downloadSpool(fetch, signal, info.audio.url, info.ua, MAX_BYTES, info.audio.size);
        temps.push(audio);
        timing.dlAudio = Date.now() - tDl;
        timing.audioBytes = audio.size;
        const fixedPath = "/tmp/takashi-yt-audio-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e9).toString(36) + ".m4a";
        temps.push({ release: () => os.remove(fixedPath) });
        const tDefrag = Date.now();
        const fixedSize = defragAudio(audio.path, fixedPath);
        timing.defrag = Date.now() - tDefrag;
        timing.fixedBytes = fixedSize;
        const sendPath = fixedSize > 0 ? fixedPath : audio.path;
        const tSend = Date.now();
        await m.reply({ type: "audio", media: sendPath, mimetype: "audio/mp4", ptt: false });
        timing.send = Date.now() - tSend;
        logTiming("done-audio");
        return;
      }
      const chosen = info.videos.find((v) => v.height <= 480 && v.size && v.size + info.audio.size <= MAX_BYTES) || info.videos.find((v) => v.size && v.size + info.audio.size <= MAX_BYTES) || null;
      if (!chosen) return m.reply("Este video es demasiado grande para enviarse por WhatsApp en las resoluciones disponibles.");
      timing.height = chosen.height;
      const captionThumb = await thumbPromise;
      if (mode) await m.reply("🎬 Descargando video…");
      else if (captionThumb) await m.reply({ type: "image", media: captionThumb, mimetype: "image/jpeg", caption: captionOf(info, "video") });
      else await m.reply(captionOf(info, "video"));
      const tDl = Date.now();
      const [video, audio] = await Promise.all([
        downloadSpool(fetch, signal, chosen.url, info.ua, MAX_BYTES, chosen.size),
        downloadSpool(fetch, signal, info.audio.url, info.ua, MAX_BYTES, info.audio.size)
      ]);
      temps.push(video, audio);
      timing.dl = Date.now() - tDl;
      timing.videoBytes = video.size;
      timing.audioBytes = audio.size;
      const thumb = captionThumb;
      const outPath = "/tmp/takashi-yt-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e9).toString(36) + ".mp4";
      temps.push({ release: () => os.remove(outPath) });
      const tMux = Date.now();
      let muxedSize = 0;
      try {
        muxedSize = muxMp4(video.path, audio.path, outPath);
      } catch (e) {
        console.log("YT-MUX-ERROR:" + e.message);
      }
      timing.mux = Date.now() - tMux;
      timing.muxedBytes = muxedSize;
      const tSend = Date.now();
      if (muxedSize > 0 && muxedSize <= MAX_BYTES) {
        await m.reply({ type: "video", media: outPath, mimetype: "video/mp4", ...thumb ? { jpegThumbnail: thumb } : {} });
      } else {
        await m.reply({ type: "video", media: video.path, mimetype: "video/mp4", caption: "Video " + chosen.height + "p (audio por separado abajo)", ...thumb ? { jpegThumbnail: thumb } : {} });
        const fixedPath = "/tmp/takashi-yt-audio-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e9).toString(36) + ".m4a";
        temps.push({ release: () => os.remove(fixedPath) });
        const fixedSize = defragAudio(audio.path, fixedPath);
        await m.reply({ type: "audio", media: fixedSize > 0 ? fixedPath : audio.path, mimetype: "audio/mp4", ptt: false });
      }
      timing.send = Date.now() - tSend;
      logTiming("done-video");
    } catch (e) {
      logTiming("failed");
      console.log("YT-ERROR:" + (e.stack || e.message));
      const msg = signal?.aborted || /aborted|timeout/i.test(e.message) ? "La descarga de YouTube tardó demasiado desde el servidor de origen, vuelve a intentarlo." : e.message;
      await m.reply(msg).catch(() => {});
    } finally {
      for (const temp of temps) temp?.release?.();
      if (slot) releaseSlot();
    }
  }
};
