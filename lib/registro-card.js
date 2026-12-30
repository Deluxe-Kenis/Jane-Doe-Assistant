// Tarjeta canvas (liquid glass) para el registro y perfil de usuario.
import * as os from "mbjs:os";
import * as std from "mbjs:std";
import {
  cleanText, parseColor, mix, Canvas, dot, ring,
  iconSpark, iconBolt, iconChip, iconDiamond, iconClock, iconGlobe,
  softBlob, ribbon, upscaleLayer, glassPanel, vectorTextWidth, drawVectorText,
  writePpm, makeTempDir, convertToJpg, sleep, shellQuote
} from "./glass.js";

const AVATAR_SIZE = 160;

function toBytes(value) {
  if (!value) return null;
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (Array.isArray(value)) return Uint8Array.from(value);
  return null;
}

function writeBytes(path, bytes) {
  const file = std.open(path, "wb");
  if (!file) throw new Error("no se pudo abrir el archivo temporal del avatar");
  try {
    file.write(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  } finally {
    file.close();
  }
}

function readBytes(path) {
  const [st] = os.stat(path);
  if (!st || !st.size) throw new Error("archivo temporal del avatar vacío");
  const file = std.open(path, "rb");
  if (!file) throw new Error("no se pudo leer el archivo temporal del avatar");
  try {
    return new Uint8Array(file.readAsArrayBuffer(st.size));
  } finally {
    file.close();
  }
}

async function convertAvatarRaw(inPath, outPath, dir, size, signal) {
  const exitPath = dir + "/av.exit";
  const errPath = dir + "/av.err";
  const filter = "scale=" + size + ":" + size + ":force_original_aspect_ratio=increase,crop=" + size + ":" + size;
  const script = "command -v ffmpeg >/dev/null 2>&1 || exit 127; ffmpeg -v error -y -i \"$1\" -vf \"" + filter + "\" -frames:v 1 -f rawvideo -pix_fmt rgb24 \"$2\" 2>\"$3\"";
  const args = [inPath, outPath, errPath, exitPath].map(shellQuote).join(" ");
  const wrapper = "sh -c '(" + script + "); echo $? > \"$4\"' _ " + args + " >/dev/null 2>&1 &";
  const proc = std.popen(wrapper, "r");
  if (!proc) throw new Error("no se pudo iniciar la conversión del avatar");
  proc.readAsString();
  proc.close();
  const deadline = Date.now() + 15000;
  let raw = null;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("cancelado");
    raw = std.loadFile(exitPath);
    if (raw != null && String(raw).trim() !== "") break;
    raw = null;
    await sleep(60);
  }
  if (raw == null) throw new Error("tiempo agotado convirtiendo el avatar");
  const code = Number.parseInt(String(raw).trim(), 10);
  if (code === 127) throw new Error("falta ffmpeg para el avatar");
  if (code !== 0) throw new Error("ffmpeg avatar falló (código " + code + ")");
}

async function decodeAvatarCanvas(bytes, baseDir, signal) {
  let dir = null;
  try {
    dir = makeTempDir(baseDir || ".");
    const inPath = dir + "/avatar.in";
    const rawPath = dir + "/avatar.rgb";
    writeBytes(inPath, bytes);
    await convertAvatarRaw(inPath, rawPath, dir, AVATAR_SIZE, signal);
    const raw = readBytes(rawPath);
    if (raw.length !== AVATAR_SIZE * AVATAR_SIZE * 3) throw new Error("avatar con tamaño inesperado");
    const canvas = new Canvas(AVATAR_SIZE, AVATAR_SIZE);
    canvas.px.set(raw);
    return canvas;
  } finally {
    if (dir) {
      for (const n of ["avatar.in", "avatar.rgb", "av.exit", "av.err"]) os.remove(dir + "/" + n);
      os.remove(dir);
    }
  }
}

function drawAvatarBubble(cv, cx, cy, r, avatar, accent, fallbackIcon, initial) {
  dot(cv, cx, cy + 3, r + 9, [30, 41, 59], 0.08);
  dot(cv, cx, cy, r + 7, [255, 255, 255], 0.75);
  if (avatar && avatar.px) {
    const aw = avatar.w, ah = avatar.h, apx = avatar.px;
    for (let yy = -r; yy <= r; yy++) {
      for (let xx = -r; xx <= r; xx++) {
        const d = Math.sqrt(xx * xx + yy * yy);
        const cov = Math.max(0, Math.min(1, r + 0.6 - d));
        if (cov <= 0) continue;
        const u = Math.max(0, Math.min(1, (xx + r) / (2 * r)));
        const v = Math.max(0, Math.min(1, (yy + r) / (2 * r)));
        const sx = Math.min(aw - 1, Math.floor(u * aw));
        const sy = Math.min(ah - 1, Math.floor(v * ah));
        const i = (sy * aw + sx) * 3;
        cv.set(cx + xx, cy + yy, [apx[i], apx[i + 1], apx[i + 2]], cov);
      }
    }
    ring(cv, cx, cy, r + 1, [255, 255, 255], 3, 0.92);
    ring(cv, cx, cy, r + 6, accent, 4, 0.9);
  } else {
    dot(cv, cx, cy, r, accent, 0.16);
    dot(cv, cx, cy - Math.round(r * 0.18), Math.round(r * 0.7), [255, 255, 255], 0.32);
    ring(cv, cx, cy, r + 1, [255, 255, 255], 3, 0.9);
    ring(cv, cx, cy, r + 6, accent, 4, 0.9);
    if (initial) {
      const size = Math.round(r * 0.9);
      centerVector(cv, initial, cx, Math.round(cy - size * 0.52), r * 1.4, size, accent);
    } else {
      fallbackIcon(cv, cx, cy, Math.round(r * 0.34), accent);
    }
  }
}

function fitVector(cv, text, x, y, maxWidth, maxSize, color) {
  const t = cleanText(text);
  let size = maxSize;
  let w = vectorTextWidth(t, size);
  if (w > maxWidth && w > 0) {
    size = Math.max(16, Math.floor(size * maxWidth / w));
    w = vectorTextWidth(t, size);
  }
  drawVectorText(cv, t, x, y, size, color);
  return { size, width: w };
}

function centerVector(cv, text, cx, y, maxWidth, maxSize, color) {
  const t = cleanText(text);
  let size = maxSize;
  let w = vectorTextWidth(t, size);
  if (w > maxWidth && w > 0) {
    size = Math.max(16, Math.floor(size * maxWidth / w));
    w = vectorTextWidth(t, size);
  }
  drawVectorText(cv, t, Math.round(cx - w / 2), y, size, color);
  return { size, width: w };
}

function wrapBitmap(cv, text, x, y, maxWidth, scale, color, lineHeight, maxLines = 3) {
  const t = cleanText(text);
  const charW = 6 * scale;
  const maxChars = Math.max(8, Math.floor(maxWidth / charW));
  const words = t.split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const word of words) {
    if (!cur.length) {
      cur = word;
    } else if ((cur + " " + word).length <= maxChars) {
      cur += " " + word;
    } else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  const shown = lines.slice(0, maxLines);
  if (lines.length > maxLines && shown.length) {
    const last = shown[shown.length - 1];
    shown[shown.length - 1] = last.length > maxChars - 3 ? last.slice(0, maxChars - 3) + "..." : last + "...";
  }
  for (let i = 0; i < shown.length; i++) {
    cv.text(shown[i], x, y + i * lineHeight, scale, color);
  }
  return shown.length;
}

function fmtShortDate(ms) {
  if (!ms) return "--/--/----";
  try {
    const d = new Date(ms);
    const dd = String(d.getUTCDate()).padStart(2, "0");
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    return dd + "/" + mm + "/" + d.getUTCFullYear();
  } catch {
    return "--/--/----";
  }
}

export function drawRegisterCanvas(data = {}) {
  const W = 960, H = 560;
  const C = {
    ink: parseColor("#0f172a"),
    sub: parseColor("#5b6b82"),
    dim: parseColor("#8a98ad"),
    white: [255, 255, 255],
    slate: [15, 23, 42],
    indigo: parseColor("#5b6cf9"),
    violet: parseColor("#8b5cf6"),
    pink: parseColor("#ec4899"),
    cyan: parseColor("#0ea5e9"),
    green: parseColor("#10b981"),
    amber: parseColor("#f59e0b"),
    red: parseColor("#ef4444")
  };
  const accentMap = {
    name: C.indigo,
    age: C.pink,
    done: C.green,
    profile: C.cyan
  };
  const accent = accentMap[data.mode] || C.indigo;

  // Fondo líquido
  const BLW = 120, BLH = 70;
  const low = new Canvas(BLW, BLH);
  const g1 = parseColor("#eef4ff"), g2 = parseColor("#fdf2ff");
  for (let y = 0; y < BLH; y++) {
    for (let x = 0; x < BLW; x++) {
      low.set(x, y, mix(g1, g2, Math.min(1, (x / BLW) * 0.45 + (y / BLH) * 0.55)), 1);
    }
  }
  softBlob(low, 16, 12, 46, parseColor("#a5b4fc"), 0.9);
  softBlob(low, 102, 10, 40, parseColor("#7dd3fc"), 0.8);
  softBlob(low, 106, 58, 46, parseColor("#d8b4fe"), 0.8);
  softBlob(low, 38, 68, 38, parseColor("#f9a8d4"), 0.65);
  softBlob(low, 68, 36, 32, parseColor("#99f6e4"), 0.45);
  ribbon(low, 20, 7, 0.09, 0.3, 6, parseColor("#818cf8"), 0.22);
  ribbon(low, 44, 9, 0.07, 2.1, 8, parseColor("#38bdf8"), 0.2);
  ribbon(low, 60, 6, 0.11, 4.2, 6, parseColor("#e879f9"), 0.16);

  const GLW = 30, GLH = 18;
  const gl = new Canvas(GLW, GLH);
  const bw = BLW / GLW, bh = BLH / GLH;
  for (let gy = 0; gy < GLH; gy++) {
    for (let gx = 0; gx < GLW; gx++) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = Math.floor(gy * bh); yy < Math.min(BLH, Math.ceil((gy + 1) * bh)); yy++) {
        for (let xx = Math.floor(gx * bw); xx < Math.min(BLW, Math.ceil((gx + 1) * bw)); xx++) {
          const i = (yy * BLW + xx) * 3;
          r += low.px[i]; g += low.px[i + 1]; b += low.px[i + 2]; n++;
        }
      }
      gl.set(gx, gy, [r / n, g / n, b / n], 1);
    }
  }
  const cv = upscaleLayer(low, W, H);
  const glassBg = upscaleLayer(gl, W, H);

  const mode = String(data.mode || "profile");
  const isNameStep = mode === "name";
  const isAgeStep = mode === "age";
  const isDone = mode === "done";
  const isProfile = mode === "profile";
  const botName = cleanText(data.botName || "JANE DOE ASSISTANT").slice(0, 22);

  const stepLabel = data.stepLabel || (isNameStep ? "PASO 1/2" : isAgeStep ? "PASO 2/2" : isDone ? "COMPLETADO" : "PERFIL");
  const smallLabel = isNameStep || isAgeStep ? "REGISTRO DE USUARIO" : isDone ? "REGISTRO GUARDADO" : "PERFIL DE USUARIO";
  const titleText = isNameStep ? "NUEVO REGISTRO" : isAgeStep ? "TU EDAD" : isDone ? "REGISTRO COMPLETADO" : "MI PERFIL";
  const descText = data.desc || (
    isNameStep ? "ESCRIBI TU NOMBRE EN EL CHAT PARA CONTINUAR."
      : isAgeStep ? "ESCRIBI TU EDAD (5 A 120) EN EL CHAT."
        : isDone ? "TUS DATOS QUEDARON GUARDADOS. PRONTO PODRAS AGREGAR TU CIUDAD Y RECIBIR EL CLIMA."
          : "TUS DATOS ESTAN REGISTRADOS. PRONTO PODRAS AGREGAR TU CIUDAD."
  );

  // Header
  const pillW = Math.max(230, cv.textWidth(botName, 2) + 76);
  glassPanel(cv, glassBg, 40, 24, pillW, 44, 22, { alpha: 0.46 });
  iconDiamond(cv, 66, 46, 6, accent);
  cv.text(botName, 84, 39, 2, C.ink);

  const pillW2 = Math.max(150, cv.textWidth(stepLabel, 2) + 70);
  glassPanel(cv, glassBg, W - 40 - pillW2, 24, pillW2, 44, 22, { alpha: 0.46 });
  iconBolt(cv, W - 40 - pillW2 + 32, 46, 7, accent);
  cv.text(stepLabel, W - 40 - pillW2 + 52, 39, 2, C.ink);

  // Tarjeta principal
  glassPanel(cv, glassBg, 40, 88, 880, 330, 30, { alpha: 0.44 });
  cv.text(smallLabel, 72, 112, 2, C.dim);
  fitVector(cv, titleText, 72, 136, 520, 34, C.ink);
  cv.roundRect(72, 186, 84, 6, 3, accent, 0.9);
  cv.roundRect(72 + 92, 186, 30, 6, 3, accent, 0.35);

  // Campo nombre (izquierda)
  glassPanel(cv, glassBg, 72, 204, 540, 128, 24, { alpha: 0.5 });
  cv.text("NOMBRE", 96, 222, 2, C.dim);
  const shownName = String(data.name || "").trim();
  if (shownName && !isNameStep) {
    fitVector(cv, shownName, 96, 252, 492, 30, C.ink);
  } else if (isNameStep) {
    cv.text("ESCRIBI TU NOMBRE EN EL CHAT...", 96, 258, 2, C.dim);
  } else {
    cv.text("SIN NOMBRE", 96, 258, 3, C.dim);
  }
  wrapBitmap(cv, descText, 72, 348, 596, 2, C.sub, 18, 3);

  // Columna derecha: burbuja con foto de perfil / edad / fecha
  const fallbackIcon = isDone ? iconSpark : isAgeStep ? iconClock : iconChip;
  const initial = cleanText(data.name || "").replace(/[^A-Z]/g, "").slice(0, 1);
  drawAvatarBubble(cv, 764, 158, 54, data.avatar || null, accent, fallbackIcon, initial);

  cv.textCenter("EDAD", 764, 226, 2, C.dim);
  if (data.age) centerVector(cv, String(data.age), 764, 244, 160, 28, C.ink);

  cv.rect(700, 294, 184, 1, C.slate, 0.12);
  cv.textCenter("REGISTRADO", 764, 304, 2, C.dim);
  cv.textCenter(fmtShortDate(data.registeredAt), 764, 326, 2, C.ink);

  // Tarjetas inferiores
  const stepShort = isNameStep ? "1/2" : isAgeStep ? "2/2" : "OK";
  const statusShort = isDone ? "GUARDADO" : isProfile ? "ACTIVO" : "PENDIENTE";
  const items = [
    ["PASO", stepShort, iconBolt, accent],
    ["ESTADO", statusShort, iconSpark, isDone ? C.green : accent],
    ["CLIMA", "PRONTO", iconGlobe, C.violet]
  ];
  const gap = 16;
  const cw = Math.floor((880 - gap * 2) / 3);
  for (let i = 0; i < items.length; i++) {
    const x = 40 + i * (cw + gap);
    glassPanel(cv, glassBg, x, 434, cw, 68, 20, { alpha: 0.46 });
    items[i][2](cv, x + 28, 468, 7, items[i][3]);
    cv.text(items[i][0], x + 52, 447, 2, C.sub);
    const val = items[i][1];
    const sc = val.length <= 8 ? 3 : 2;
    cv.text(val, x + 52, 469, sc, C.ink);
  }

  // Pie
  const foot = cleanText("REGISTRO  ·  " + botName);
  cv.textCenter(foot, W / 2, 524, 2, C.dim);
  return cv;
}

export async function renderRegisterCard(data = {}, baseDir = ".", signal) {
  let avatar = null;
  const bytes = toBytes(data?.avatarBytes);
  if (bytes && bytes.length) {
    try {
      avatar = await decodeAvatarCanvas(bytes, baseDir, signal);
    } catch (e) {
      if (signal?.aborted) throw e;
      console.log("REGISTRO-AVATAR-ERROR:" + (e?.message || e));
    }
  }
  const cv = drawRegisterCanvas({ ...data, avatar });
  return await renderRegisterImage(cv, baseDir, signal);
}

export async function renderRegisterImage(cv, baseDir, signal) {
  let dir = null;
  try {
    dir = makeTempDir(baseDir || ".");
    const ppm = dir + "/registro.ppm";
    const jpg = dir + "/registro.jpg";
    writePpm(ppm, cv);
    await convertToJpg(ppm, jpg, dir, signal);
    const [st] = os.stat(jpg);
    if (!st || !st.size) throw new Error("la imagen del registro salió vacía");
    const file = std.open(jpg, "rb");
    if (!file) throw new Error("no se pudo leer la imagen del registro");
    try {
      return new Uint8Array(file.readAsArrayBuffer(st.size));
    } finally {
      file.close();
    }
  } finally {
    if (dir) {
      for (const n of ["registro.ppm", "registro.jpg", "ff.exit", "ff.err"]) os.remove(dir + "/" + n);
      os.remove(dir);
    }
  }
}
