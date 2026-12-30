import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { parseVideoId, resolveVideo, searchVideos } from "../scraper/innertube.js";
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

const shellQuote = (p) => "'" + String(p).replace(/'/g, "'\\''") + "'";

// ---------- Fuente bitmap 5x7 ----------
const GLYPHS = {
  A: ".###./#...#/#...#/#####/#...#/#...#/#...#",
  B: "####./#...#/#...#/####./#...#/#...#/####.",
  C: ".###./#...#/#..../#..../#..../#...#/.###.",
  D: "####./#...#/#...#/#...#/#...#/#...#/####.",
  E: "#####/#..../#..../####./#..../#..../#####",
  F: "#####/#..../#..../####./#..../#..../#....",
  G: ".###./#...#/#..../#.###/#...#/#...#/.###.",
  H: "#...#/#...#/#...#/#####/#...#/#...#/#...#",
  I: ".###./..#../..#../..#../..#../..#../.###.",
  J: "..###/...#./...#./...#./...#./#..#./.##..",
  K: "#...#/#..#./#.#../##.../#.#../#..#./#...#",
  L: "#..../#..../#..../#..../#..../#..../#####",
  M: "#...#/##.##/#.#.#/#.#.#/#...#/#...#/#...#",
  N: "#...#/##..#/#.#.#/#..##/#...#/#...#/#...#",
  O: ".###./#...#/#...#/#...#/#...#/#...#/.###.",
  P: "####./#...#/#...#/####./#..../#..../#....",
  Q: ".###./#...#/#...#/#...#/#.#.#/#..#./.##.#",
  R: "####./#...#/#...#/####./#.#../#..#./#...#",
  S: ".####/#..../#..../.###./....#/....#/####.",
  T: "#####/..#../..#../..#../..#../..#../..#..",
  U: "#...#/#...#/#...#/#...#/#...#/#...#/.###.",
  V: "#...#/#...#/#...#/#...#/#...#/.#.#./..#..",
  W: "#...#/#...#/#...#/#.#.#/#.#.#/##.##/#...#",
  X: "#...#/#...#/.#.#./..#../.#.#./#...#/#...#",
  Y: "#...#/#...#/.#.#./..#../..#../..#../..#..",
  Z: "#####/....#/...#./..#../.#.../#..../#####",
  "0": ".###./#...#/#..##/#.#.#/##..#/#...#/.###.",
  "1": "..#../.##../..#../..#../..#../..#../.###.",
  "2": ".###./#...#/....#/...#./..#../.#.../#####",
  "3": "#####/...#./..#../...#./....#/#...#/.###.",
  "4": "...#./..##./.#.#./#..#./#####/...#./...#.",
  "5": "#####/#..../####./....#/....#/#...#/.###.",
  "6": ".###./#..../#..../####./#...#/#...#/.###.",
  "7": "#####/....#/...#./..#../.#.../.#.../.#...",
  "8": ".###./#...#/#...#/.###./#...#/#...#/.###.",
  "9": ".###./#...#/#...#/.####/....#/....#/.###.",
  " ": "...../...../...../...../...../...../.....",
  ".": "...../...../...../...../...../.##../.##..",
  ",": "...../...../...../...../.##../.##../.#...",
  ":": "...../.##../.##../...../.##../.##../.....",
  "-": "...../...../...../#####/...../...../.....",
  "+": "...../..#../..#../#####/..#../..#../.....",
  "/": "....#/....#/...#./..#../.#.../#..../#....",
  "(": "...#./..#../.#.../.#.../.#.../..#../...#.",
  ")": ".#.../..#../...#./...#./...#./..#../.#...",
  "!": "..#../..#../..#../..#../..#../...../..#..",
  "?": ".###./#...#/....#/...#./..#../...../..#..",
  "%": "##..#/##..#/...#./..#../.#.../#..##/#..##",
  "_": "...../...../...../...../...../...../#####",
  "=": "...../...../#####/...../#####/...../.....",
  "@": ".###./#...#/#.###/#.#.#/#.###/#..../.###.",
  "*": "...../#.#.#/.###./#####/.###./#.#.#/.....",
  "·": "...../...../...../..#../..#../...../....."
};

const GLYPH_CACHE = new Map();
function glyph(ch) {
  let g = GLYPH_CACHE.get(ch);
  if (g) return g;
  const raw = GLYPHS[ch] || GLYPHS["?"];
  const rows = raw.split("/");
  g = rows.map((row) => {
    const cols = [];
    for (let i = 0; i < 5; i++) if (row[i] === "#") cols.push(i);
    return cols;
  });
  GLYPH_CACHE.set(ch, g);
  return g;
}

function cleanText(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9 .,:+\-/()!?%_=@*·]/g, "?");
}

function parseColor(hex) {
  const h = String(hex).replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function mix(a, b, t) {
  return [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)];
}

// ---------- Lienzo RGB ----------
class Canvas {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.px = new Uint8Array(w * h * 3);
  }
  set(x, y, c, a = 1) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 3;
    if (a >= 1) {
      this.px[i] = c[0]; this.px[i + 1] = c[1]; this.px[i + 2] = c[2];
    } else {
      this.px[i] = Math.round(this.px[i] + (c[0] - this.px[i]) * a);
      this.px[i + 1] = Math.round(this.px[i + 1] + (c[1] - this.px[i + 1]) * a);
      this.px[i + 2] = Math.round(this.px[i + 2] + (c[2] - this.px[i + 2]) * a);
    }
  }
  fill(c, a = 1) {
    for (let y = 0; y < this.h; y++) this.hline(0, this.w - 1, y, c, a);
  }
  hline(x0, x1, y, c, a = 1) {
    if (y < 0 || y >= this.h) return;
    x0 = Math.max(0, Math.floor(x0)); x1 = Math.min(this.w - 1, Math.floor(x1));
    for (let x = x0; x <= x1; x++) this.set(x, y, c, a);
  }
  rect(x, y, w, h, c, a = 1) {
    for (let yy = y; yy < y + h; yy++) this.hline(x, x + w - 1, yy, c, a);
  }
  roundRect(x, y, w, h, r, c, a = 1) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    for (let yy = 0; yy < h; yy++) {
      let inset = 0;
      if (yy < r) inset = r - Math.sqrt(Math.max(0, r * r - (r - yy) * (r - yy)));
      else if (yy >= h - r) { const d = yy - (h - r - 1); inset = r - Math.sqrt(Math.max(0, r * r - d * d)); }
      const px = Math.round(x + inset);
      const pw = Math.round(w - inset * 2);
      this.hline(px, px + pw - 1, y + yy, c, a);
    }
  }
  roundRectGradient(x, y, w, h, r, c1, c2) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    const cx = this;
    for (let yy = 0; yy < h; yy++) {
      let inset = 0;
      if (yy < r) inset = r - Math.sqrt(Math.max(0, r * r - (r - yy) * (r - yy)));
      else if (yy >= h - r) { const d = yy - (h - r - 1); inset = r - Math.sqrt(Math.max(0, r * r - d * d)); }
      const left = Math.round(x + inset);
      const right = Math.round(x + w - inset) - 1;
      for (let xx = left; xx <= right; xx++) {
        const t = Math.max(0, Math.min(1, (xx - x) / Math.max(1, w - 1)));
        cx.set(xx, y + yy, mix(c1, c2, t), 1);
      }
    }
  }
  text(str, x, y, scale, c, opts = {}) {
    const text = opts.raw ? String(str) : cleanText(str);
    const spacing = opts.spacing ?? 1;
    const alpha = opts.alpha ?? 1;
    let cx = x;
    for (const ch of text) {
      const g = glyph(ch);
      for (let ry = 0; ry < 7; ry++) {
        const cols = g[ry];
        if (!cols || !cols.length) continue;
        // agrupar columnas contiguas en un solo rect
        let start = cols[0], prev = cols[0];
        for (let i = 1; i <= cols.length; i++) {
          const cur = cols[i];
          if (cur !== prev + 1) {
            this.rect(cx + start * scale, y + ry * scale, (prev - start + 1) * scale, scale, c, alpha);
            start = cur;
          }
          prev = cur;
        }
      }
      cx += (5 + spacing) * scale;
    }
    return cx - spacing * scale;
  }
  textWidth(str, scale, spacing = 1) {
    const text = cleanText(str);
    return Math.max(0, text.length * (5 + spacing) * scale - spacing * scale);
  }
  textCenter(str, cx, y, scale, c, opts = {}) {
    const w = this.textWidth(str, scale, opts.spacing ?? 1);
    this.text(str, Math.round(cx - w / 2), y, scale, c, opts);
  }
  diamond(cx, cy, size, c) {
    for (let dy = -size; dy <= size; dy++) {
      const span = size - Math.abs(dy);
      this.hline(cx - span, cx + span, cy + dy, c, 1);
    }
  }
}

function line(cv, x0, y0, x1, y1, c, t = 1, a = 1) {
  x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
  const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  for (let guard = 0; guard < 5000; guard++) {
    for (let oy = 0; oy < t; oy++) for (let ox = 0; ox < t; ox++) cv.set(x0 + ox, y0 + oy, c, a);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x0 += sx; }
    if (e2 < dx) { err += dx; y0 += sy; }
  }
}
function dot(cv, cx, cy, r, c, a = 1) {
  for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) {
    if (x * x + y * y <= r * r + 0.5) cv.set(cx + x, cy + y, c, a);
  }
}
function ring(cv, cx, cy, r, c, t = 1.6, a = 1) {
  const r2 = r + t, ri = r - t;
  for (let y = -r2; y <= r2; y++) for (let x = -r2; x <= r2; x++) {
    const d = Math.sqrt(x * x + y * y);
    if (d <= r2 && d >= ri) cv.set(cx + x, cy + y, c, a);
  }
}
function poly(cv, pts, c, a = 1) {
  let minY = Infinity, maxY = -Infinity;
  for (const p of pts) { if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1]; }
  minY = Math.floor(minY); maxY = Math.ceil(maxY);
  for (let y = minY; y <= maxY; y++) {
    const xs = [];
    for (let i = 0; i < pts.length; i++) {
      const p1 = pts[i], p2 = pts[(i + 1) % pts.length];
      if ((p1[1] <= y && p2[1] > y) || (p2[1] <= y && p1[1] > y)) {
        xs.push(p1[0] + (y - p1[1]) * (p2[0] - p1[0]) / (p2[1] - p1[1]));
      }
    }
    xs.sort((m, n) => m - n);
    for (let i = 0; i + 1 < xs.length; i += 2) cv.hline(Math.round(xs[i]), Math.round(xs[i + 1]), y, c, a);
  }
}
function iconBolt(cv, cx, cy, s, c) {
  const pts = [[0.22, -1], [-0.52, 0.08], [-0.06, 0.08], [-0.22, 1], [0.52, -0.12], [0.06, -0.12]]
    .map(([x, y]) => [cx + x * s, cy + y * s]);
  poly(cv, pts, c);
}
function iconSpark(cv, cx, cy, s, c) {
  const pts = [];
  for (let i = 0; i < 8; i++) {
    const a = (Math.PI / 4) * i - Math.PI / 2;
    const r = i % 2 === 0 ? s : s * 0.34;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  poly(cv, pts, c);
}
function iconBars(cv, cx, cy, s, c) {
  const hs = [0.38, 0.66, 1];
  for (let i = 0; i < 3; i++) {
    const bw = Math.max(2, Math.round(s * 0.24));
    const bh = Math.max(3, Math.round(s * hs[i]));
    cv.roundRect(cx - s + i * (bw + Math.max(1, Math.round(s * 0.16))), cy + s - bh, bw, bh, 1, c, 1);
  }
}
function iconClock(cv, cx, cy, s, c) {
  ring(cv, cx, cy, Math.round(s * 0.78), c, Math.max(1, s * 0.18));
  line(cv, cx, cy, cx, cy - Math.round(s * 0.45), c, Math.max(1, Math.round(s * 0.16)));
  line(cv, cx, cy, cx + Math.round(s * 0.36), cy + Math.round(s * 0.16), c, Math.max(1, Math.round(s * 0.16)));
}
function iconChip(cv, cx, cy, s, c) {
  const t = Math.max(1, Math.round(s * 0.2));
  const w = Math.round(s * 1.35), h = Math.round(s * 1.35);
  cv.roundRect(cx - w / 2, cy - h / 2, w, t, 0, c, 1);
  cv.roundRect(cx - w / 2, cy + h / 2 - t, w, t, 0, c, 1);
  cv.roundRect(cx - w / 2, cy - h / 2, t, h, 0, c, 1);
  cv.roundRect(cx + w / 2 - t, cy - h / 2, t, h, 0, c, 1);
  cv.rect(cx - t / 2, cy - t / 2, t, t, c, 1);
  for (const dx of [-0.35, 0, 0.35]) {
    const px = Math.round(cx + dx * w);
    cv.rect(px, cy - h / 2 - Math.round(s * 0.3), Math.max(1, t - 1), Math.round(s * 0.3), c, 1);
    cv.rect(px, cy + h / 2, Math.max(1, t - 1), Math.round(s * 0.3), c, 1);
  }
}
function iconDiamond(cv, cx, cy, s, c) {
  cv.diamond(cx, cy, Math.round(s), c);
}
function iconGlobe(cv, cx, cy, s, c) {
  ring(cv, cx, cy, Math.round(s), c, Math.max(1, s * 0.16));
  line(cv, cx - s, cy, cx + s, cy, c, 1);
  line(cv, cx, cy - s, cx, cy + s, c, 1);
}

function softBlob(cv, cx, cy, r, col, strength) {
  for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(cv.h - 1, Math.ceil(cy + r)); y++) {
    for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(cv.w - 1, Math.ceil(cx + r)); x++) {
      const dx = x - cx, dy = y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 >= r * r) continue;
      const a = strength * Math.pow(1 - d2 / (r * r), 1.6);
      cv.set(x, y, col, a);
    }
  }
}
function ribbon(cv, baseY, amp, freq, phase, thick, col, alpha) {
  for (let x = 0; x < cv.w; x++) {
    const yc = baseY + amp * Math.sin(x * freq + phase);
    for (let dy = -thick; dy <= thick; dy++) {
      const y = Math.round(yc + dy);
      if (y < 0 || y >= cv.h) continue;
      const t = 1 - Math.abs(dy) / (thick + 1);
      cv.set(x, y, col, alpha * t * t);
    }
  }
}

function upscaleLayer(src, w, h) {
  const out = new Canvas(w, h);
  const sw = src.w, sh = src.h, sp = src.px, dp = out.px;
  const x0s = new Int32Array(w), x1s = new Int32Array(w), txs = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const fx = Math.max(0, Math.min(sw - 1.001, ((x + 0.5) / w) * sw - 0.5));
    const ix = Math.floor(fx);
    x0s[x] = ix; x1s[x] = Math.min(sw - 1, ix + 1); txs[x] = fx - ix;
  }
  for (let y = 0; y < h; y++) {
    const fy = Math.max(0, Math.min(sh - 1.001, ((y + 0.5) / h) * sh - 0.5));
    const iy = Math.floor(fy), iy1 = Math.min(sh - 1, iy + 1), ty = fy - iy;
    for (let x = 0; x < w; x++) {
      const x0 = x0s[x], x1 = x1s[x], tx = txs[x];
      const i00 = (iy * sw + x0) * 3, i10 = (iy * sw + x1) * 3;
      const i01 = (iy1 * sw + x0) * 3, i11 = (iy1 * sw + x1) * 3;
      const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
      const di = (y * w + x) * 3;
      dp[di] = Math.round(sp[i00] * w00 + sp[i10] * w10 + sp[i01] * w01 + sp[i11] * w11);
      dp[di + 1] = Math.round(sp[i00 + 1] * w00 + sp[i10 + 1] * w10 + sp[i01 + 1] * w01 + sp[i11 + 1] * w11);
      dp[di + 2] = Math.round(sp[i00 + 2] * w00 + sp[i10 + 2] * w10 + sp[i01 + 2] * w01 + sp[i11 + 2] * w11);
    }
  }
  return out;
}

function glassPanel(cv, glassBg, x, y, w, h, r, opts = {}) {
  const alpha = opts.alpha ?? 0.52;
  const tint = opts.tint || [255, 255, 255];
  const borderA = opts.border ?? 0.85;
  // sombra suave
  for (let s = 4; s >= 1; s--) {
    cv.roundRect(x - s * 2, y + 5 + s, w + s * 4, h + s, r + s * 2, [30, 41, 59], 0.022 * (5 - s));
  }
  // borde especular exterior
  cv.roundRect(x - 1, y - 1, w + 2, h + 2, r + 1, [255, 255, 255], borderA);
  // relleno translúcido con fondo desenfocado
  const rr = Math.max(0, r - 1);
  const sw = cv.w, dp = cv.px, gp = glassBg.px;
  for (let yy = 0; yy < h; yy++) {
    let inset = 0;
    if (yy < rr) inset = rr - Math.sqrt(Math.max(0, rr * rr - (rr - yy) * (rr - yy)));
    else if (yy >= h - rr) { const d = yy - (h - rr - 1); inset = rr - Math.sqrt(Math.max(0, rr * rr - d * d)); }
    const left = Math.round(x + inset), right = Math.round(x + w - 1 - inset);
    const gy = y + yy;
    const sheen = 0.07 * (1 - yy / h);
    const a = Math.min(0.94, alpha + sheen);
    for (let xx = left; xx <= right; xx++) {
      const di = (gy * sw + xx) * 3;
      dp[di] = Math.round(gp[di] + (tint[0] - gp[di]) * a);
      dp[di + 1] = Math.round(gp[di + 1] + (tint[1] - gp[di + 1]) * a);
      dp[di + 2] = Math.round(gp[di + 2] + (tint[2] - gp[di + 2]) * a);
    }
  }
  // brillo especular superior
  if (h > 24) cv.hline(x + r, x + w - r, y + 3, [255, 255, 255], 0.6);
}

// ---------- Fuente vectorial bold estilo iOS (trazos redondeados con antialiasing) ----------
function _arc(cx, cy, rx, ry, a0, a1, steps = 24) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const a = (a0 + (a1 - a0) * i / steps) * Math.PI / 180;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return pts;
}
function _cat() {
  const out = [];
  for (const a of arguments) for (const p of a) out.push(p);
  return out;
}
const VFONT = (() => {
  const g = {};
  g.A = [[[0, 6], [2, 0], [4, 6]], [[0.75, 4.1], [3.25, 4.1]]];
  g.B = [
    [[0, 6], [0, 0]],
    _cat([[0, 0], [1.9, 0]], _arc(1.9, 1.5, 1.5, 1.5, -90, 90, 14), [[0, 3]]),
    _cat([[0, 3], [2.1, 3]], _arc(2.1, 4.5, 1.7, 1.5, -90, 90, 14), [[0, 6]])
  ];
  g.C = [_arc(2.3, 3, 2.3, 2.6, 50, 310, 28)];
  g.D = [_cat([[0, 6], [0, 0], [1.5, 0]], _arc(1.5, 3, 2.5, 3, -90, 90, 22), [[0, 6]])];
  g.E = [[[4, 0], [0, 0], [0, 6], [4, 6]], [[0, 3], [3.1, 3]]];
  g.F = [[[4, 0], [0, 0], [0, 6]], [[0, 3], [3.1, 3]]];
  g.G = [_cat(_arc(2.3, 3, 2.3, 2.6, 45, 405, 32)), [[2.5, 3], [4.6, 3]]];
  g.H = [[[0, 0], [0, 6]], [[4, 0], [4, 6]], [[0, 3], [4, 3]]];
  g.I = [[[2, 0], [2, 6]]];
  g.J = [_cat([[3.5, 0], [3.5, 4.0]], _arc(2.0, 4.0, 1.5, 1.8, 0, 180, 18))];
  g.K = [[[0, 0], [0, 6]], [[4, 0], [0.7, 3.1]], [[1.5, 2.5], [4, 6]]];
  g.L = [[[0, 0], [0, 6], [3.8, 6]]];
  g.M = [[[0, 6], [0, 0], [2, 3.3], [4, 0], [4, 6]]];
  g.N = [[[0, 6], [0, 0], [4, 6], [4, 0]]];
  g.O = [_arc(2, 3, 2, 2.6, 0, 360, 36)];
  g.P = [_cat([[0, 6], [0, 0], [2.2, 0]], _arc(2.2, 1.7, 1.6, 1.7, -90, 90, 16), [[0, 3.4]])];
  g.Q = [_arc(2, 3, 2, 2.6, 0, 360, 36), [[2.8, 4.2], [4.2, 6.2]]];
  g.R = [
    _cat([[0, 6], [0, 0], [2.2, 0]], _arc(2.2, 1.7, 1.6, 1.7, -90, 90, 16), [[0, 3.4]]),
    [[2.1, 3.4], [4.1, 6]]
  ];
  g.S = [[[3.5, 1.15], [3.15, 0.45], [2.3, 0.15], [1.4, 0.35], [0.75, 0.95], [0.85, 1.75], [1.6, 2.4], [2.7, 2.95], [3.35, 3.55], [3.55, 4.35], [3.05, 5.25], [2.1, 5.75], [1.2, 5.6], [0.5, 4.95]]];
  g.T = [[[2, 0], [2, 6]], [[0.2, 0], [3.8, 0]]];
  g.U = [_cat([[0, 0], [0, 4.0]], _arc(2, 4.0, 2, 1.8, 180, 0, 18), [[4, 0]])];
  g.V = [[[0, 0], [2, 6], [4, 0]]];
  g.W = [[[0, 0], [1.0, 6], [2.1, 2.6], [3.1, 6], [4.1, 0]]];
  g.X = [[[0, 0], [4, 6]], [[4, 0], [0, 6]]];
  g.Y = [[[0, 0], [2, 3], [4, 0]], [[2, 3], [2, 6]]];
  g.Z = [[[0.2, 0], [3.8, 0], [0.2, 6], [3.8, 6]]];
  g["0"] = [_arc(2, 3, 1.9, 2.6, 0, 360, 36)];
  g["1"] = [[[1.1, 1.4], [2.2, 0.2], [2.2, 6]]];
  g["2"] = [[[0.4, 1.6], [0.8, 0.6], [1.8, 0.15], [2.9, 0.4], [3.45, 1.4], [3.0, 2.6], [1.6, 4.0], [0.3, 6], [3.8, 6]]];
  g["3"] = [[[0.6, 0.8], [1.6, 0.15], [2.8, 0.25], [3.4, 1.25], [3.0, 2.35], [1.6, 2.95], [2.95, 3.2], [3.55, 4.25], [3.15, 5.4], [2.0, 5.9], [0.8, 5.6], [0.35, 4.75]]];
  g["4"] = [[[3.0, 0.1], [0.3, 4.2], [4.0, 4.2]], [[3.0, 0.1], [3.0, 6]]];
  g["5"] = [[[3.55, 0.3], [0.9, 0.3], [0.65, 2.85], [1.65, 2.45], [2.85, 2.55], [3.5, 3.55], [3.35, 4.85], [2.55, 5.7], [1.35, 5.8], [0.5, 5.2]]];
  g["6"] = [[[3.3, 0.8], [2.4, 0.25], [1.35, 0.55], [0.6, 1.75], [0.35, 3.4], [0.6, 4.9], [1.45, 5.75], [2.6, 5.75], [3.45, 4.85], [3.55, 3.6], [2.85, 2.7], [1.7, 2.55], [0.75, 3.05], [0.4, 3.9]]];
  g["7"] = [[[0.35, 0.35], [3.75, 0.35], [2.55, 2.9], [1.85, 6]]];
  g["8"] = [_arc(2, 1.55, 1.45, 1.4, 0, 360, 26), _arc(2, 4.35, 1.75, 1.55, 0, 360, 28)];
  g["9"] = [[[0.7, 5.25], [1.6, 5.75], [2.65, 5.45], [3.4, 4.25], [3.65, 2.6], [3.4, 1.1], [2.55, 0.25], [1.4, 0.25], [0.55, 1.15], [0.45, 2.4], [1.15, 3.3], [2.3, 3.45], [3.25, 2.95], [3.6, 2.1]]];
  g["."] = [[[0.75, 5.55], [1.05, 5.55]]];
  g["/"] = [[[3.5, 0.15], [0.5, 5.85]]];
  g["%"] = [_arc(0.95, 1.35, 0.55, 0.7, 0, 360, 12), _arc(3.05, 4.65, 0.55, 0.7, 0, 360, 12), [[0.85, 5.5], [3.15, 0.5]]];
  return g;
})();
const VADV = { I: 3.8, "1": 4.2, " ": 3.0, M: 5.1, W: 5.1, ".": 2.3, "/": 4.0, "%": 4.9 };

function capsuleAA(cv, x0, y0, x1, y1, r, c, a = 1) {
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - r - 1));
  const maxX = Math.min(cv.w - 1, Math.ceil(Math.max(x0, x1) + r + 1));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - r - 1));
  const maxY = Math.min(cv.h - 1, Math.ceil(Math.max(y0, y1) + r + 1));
  const dx = x1 - x0, dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      let t = len2 > 0 ? ((x - x0) * dx + (y - y0) * dy) / len2 : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const px = x0 + t * dx, py = y0 + t * dy;
      const ddx = x - px, ddy = y - py;
      const dist = Math.sqrt(ddx * ddx + ddy * ddy);
      const cov = r + 0.55 - dist;
      if (cov > 0) cv.set(x, y, c, a * Math.min(1, cov));
    }
  }
}

function vectorTextWidth(text, size) {
  const t = cleanText(text);
  const unit = size / 6;
  let units = 0;
  for (const ch of t) units += (VADV[ch] ?? (ch === " " ? 3.0 : 5.2));
  return Math.max(0, units * unit - unit);
}

function drawVectorText(cv, text, x, y, size, color, opts = {}) {
  const t = cleanText(text);
  const unit = size / 6;
  const radius = size * 0.08;
  const cy0 = y + radius;
  let cx = x + radius;
  for (const ch of t) {
    const adv = VADV[ch] ?? (ch === " " ? 3.0 : 5.2);
    if (ch !== " ") {
      const paths = VFONT[ch];
      if (paths) {
        for (const path of paths) {
          for (let i = 0; i < path.length - 1; i++) {
            const a = path[i], b = path[i + 1];
            capsuleAA(cv, cx + a[0] * unit, cy0 + a[1] * unit, cx + b[0] * unit, cy0 + b[1] * unit, radius, color, opts.alpha ?? 1);
          }
          if (path.length === 1) {
            capsuleAA(cv, cx + path[0][0] * unit, cy0 + path[0][1] * unit, cx + path[0][0] * unit, cy0 + path[0][1] * unit, radius, color, opts.alpha ?? 1);
          }
        }
      }
    }
    cx += adv * unit;
  }
  return Math.round(cx - unit + radius);
}


function writePpm(path, cv) {
  const file = std.open(path, "wb");
  if (!file) throw new Error("no se pudo abrir el archivo temporal del ping");
  try {
    const header = new Uint8Array([80, 54, 10, ...String(cv.w).split("").map((d) => d.charCodeAt(0)), 32, ...String(cv.h).split("").map((d) => d.charCodeAt(0)), 10, 50, 53, 53, 10]);
    file.write(header.buffer, header.byteOffset, header.byteLength);
    let off = 0;
    const total = cv.px.length;
    while (off < total) {
      const len = Math.min(256 * 1024, total - off);
      file.write(cv.px.buffer, cv.px.byteOffset + off, len);
      off += len;
    }
  } finally {
    file.close();
  }
}

function makeTempDir(baseDir) {
  for (const base of [baseDir || ".", std.getenv?.("TMPDIR"), "/tmp"]) {
    if (!base) continue;
    const [dir] = os.mkdtemp(String(base).replace(/\/+$/, "") + "/.takashi-ping-XXXXXX");
    if (dir) return dir;
  }
  throw new Error("no se pudo crear la carpeta temporal del ping");
}

function ensureMediaDir(baseDir) {
  try {
    const [st] = os.stat(baseDir + "/media");
    if (!st) os.mkdir(baseDir + "/media");
  } catch {}
}

async function convertToJpg(inPath, outPath, dir, signal) {
  const exitPath = dir + "/ff.exit";
  const errPath = dir + "/ff.err";
  const script = "command -v ffmpeg >/dev/null 2>&1 || exit 127; ffmpeg -v error -y -i \"$1\" -q:v 4 \"$2\" 2>\"$3\"";
  const args = [inPath, outPath, errPath, exitPath].map(shellQuote).join(" ");
  const wrapper = "sh -c '(" + script + "); echo $? > \"$4\"' _ " + args + " >/dev/null 2>&1 &";
  const proc = std.popen(wrapper, "r");
  if (!proc) throw new Error("no se pudo iniciar la conversión del ping");
  proc.readAsString();
  proc.close();
  const deadline = Date.now() + 20000;
  let raw = null;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("cancelado");
    raw = std.loadFile(exitPath);
    if (raw != null && String(raw).trim() !== "") break;
    raw = null;
    await sleep(80);
  }
  if (raw == null) throw new Error("tiempo agotado convirtiendo el ping");
  const code = Number.parseInt(String(raw).trim(), 10);
  if (code === 127) throw new Error("falta ffmpeg para generar el ping");
  if (code !== 0) {
    const err = String(std.loadFile(errPath) || "").trim().slice(0, 200);
    throw new Error("ffmpeg falló (código " + code + ")" + (err ? ": " + err : ""));
  }
  const [st] = os.stat(outPath);
  if (!st || st.size === 0) throw new Error("el ping generado está vacío");
}



async function reactTo(client, m, emoji) {
  try {
    if (!client?.message?.send || !m?.key) return;
    await client.message.send(m.chat, { type: "reaction", emoji, target: m.key });
  } catch (e) {
    console.log("YT-REACT-ERROR:" + e.message);
  }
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
  cooldownMs: 1500,
  timeoutMs: 240000,
  async run({ m, args, fetch, signal, config, usedPrefix, client }) {
    const command = String(m.command || "").toLowerCase();
    let input = String(args || "").trim();
    const timing = {};
    const tStart = Date.now();
    const logTiming = (stage) => console.log("YT-TIMING:" + stage + " " + Object.entries(timing).map(([k, v]) => k + "=" + v).join(" ") + " total=" + (Date.now() - tStart));
    let slot = false;
    let mode = null;
    const temps = [];
    try {
      if (!input) return m.reply("Ejemplo: #yta <enlace de YouTube>, #ytv <enlace de YouTube>, o #play <nombre de canción>");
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
        if (mode) await reactTo(client, m, "🎵");
        else {
          const thumb = await thumbPromise;
          if (thumb) await m.reply({ type: "image", media: thumb, mimetype: "image/jpeg", caption: captionOf(info, "audio") });
          else await m.reply(captionOf(info, "audio"));
        }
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
        if (mode) await reactTo(client, m, "✅");
        timing.send = Date.now() - tSend;
        logTiming("done-audio");
        return;
      }
      const chosen = info.videos.find((v) => v.height <= 480 && v.size && v.size + info.audio.size <= MAX_BYTES) || info.videos.find((v) => v.size && v.size + info.audio.size <= MAX_BYTES) || null;
      if (!chosen) return m.reply("Este video es demasiado grande para enviarse por WhatsApp en las resoluciones disponibles.");
      timing.height = chosen.height;
      let captionThumb = null;
      if (mode) await reactTo(client, m, "🎬");
      else {
        captionThumb = await thumbPromise;
        if (captionThumb) await m.reply({ type: "image", media: captionThumb, mimetype: "image/jpeg", caption: captionOf(info, "video") });
        else await m.reply(captionOf(info, "video"));
      }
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
      if (mode) await reactTo(client, m, "✅");
      timing.send = Date.now() - tSend;
      logTiming("done-video");
    } catch (e) {
      logTiming("failed");
      if (mode) await reactTo(client, m, "❌");
      console.log("YT-ERROR:" + (e.stack || e.message));
      const msg = signal?.aborted || /aborted|timeout/i.test(e.message) ? "La descarga de YouTube tardó demasiado desde el servidor de origen, vuelve a intentarlo." : e.message;
      await m.reply(msg).catch(() => {});
    } finally {
      for (const temp of temps) temp?.release?.();
      if (slot) releaseSlot();
    }
  }
};
