import * as os from "mbjs:os";
import * as std from "mbjs:std";

const MAX_MENTION = 10;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shellQuote = (p) => "'" + String(p).replace(/'/g, "'\\''") + "'";

function statePath(baseDir) {
  return (baseDir || ".") + "/welcome.json";
}
function loadState(baseDir) {
  try {
    const raw = std.loadFile(statePath(baseDir));
    if (!raw || !raw.trim()) return {};
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (e) {
    console.log("WELCOME-STATE-ERROR:" + e.message);
    return {};
  }
}
function saveState(baseDir, state) {
  const path = statePath(baseDir);
  const tmp = path + ".tmp";
  std.writeFile(tmp, JSON.stringify(state) + "\n");
  const errno = os.rename(tmp, path);
  if (errno) {
    os.remove(tmp);
    throw new Error("no se pudo guardar welcome.json (errno " + errno + ")");
  }
}
function userPart(jid) {
  return String(jid || "").split(":")[0].split("@")[0];
}
const mButtonsCache = new Map();
function cacheM(m) {
  if (!m?.chat || typeof m.buttons !== "function") return;
  mButtonsCache.delete(m.chat);
  mButtonsCache.set(m.chat, m);
  while (mButtonsCache.size > 60) mButtonsCache.delete(mButtonsCache.keys().next().value);
}
function adminOfPart(p) {
  return Boolean(p && (p.isAdmin || p.isSuperAdmin || p.admin === "admin" || p.admin === "superadmin"));
}
async function checkAdmin(ctx) {
  let info = null;
  try { info = await ctx.getAdminInfo(); } catch (e) { console.log("WELCOME-ADMIN-INFO-ERROR:" + e.message); }
  if (info?.isAdmin) return info;
  try {
    const meta = (typeof ctx.getGroupMetadata === "function" ? await ctx.getGroupMetadata() : null) || await groupMeta(ctx, ctx.m?.chat);
    const ids = new Set([ctx.m?.sender, ctx.m?.senderLid, ctx.m?.senderPn, ctx.m?.key?.participant, ctx.m?.participant].filter(Boolean).map(userPart));
    const p = (meta?.participants || []).find((x) => [x.jid, x.id, x.lid, x.phoneNumber, x.phoneJid, x.lidJid].filter(Boolean).some((v) => ids.has(userPart(v))));
    if (adminOfPart(p)) return { ...(info || {}), isAdmin: true, meta: meta || info?.meta };
  } catch (e) {
    console.log("WELCOME-ADMIN-FALLBACK-ERROR:" + e.message);
  }
  return info || { isAdmin: false };
}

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

function drawAvatarPhotoBubble(cv, cx, cy, r, avatar, accent) {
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
  ring(cv, cx, cy, r + 1, [255, 255, 255], 3, 0.95);
  ring(cv, cx, cy, r + 6, accent, 4, 0.9);
}

function drawWelcomeCanvas(data) {
  const W = 960, H = 540;
  const C = {
    ink: parseColor("#0f172a"), sub: parseColor("#5b6b82"), dim: parseColor("#8a98ad"),
    indigo: parseColor("#5b6cf9"), cyan: parseColor("#0ea5e9"), green: parseColor("#10b981"),
    amber: parseColor("#f59e0b"), red: parseColor("#ef4444"), violet: parseColor("#8b5cf6"),
    pink: parseColor("#ec4899"), white: [255, 255, 255], slate: [15, 23, 42]
  };
  const isWelcome = data.kind === "welcome";
  const accent = isWelcome ? C.green : C.violet;

  const BLW = 120, BLH = 68;
  const low = new Canvas(BLW, BLH);
  const g1 = parseColor("#eef4ff"), g2 = parseColor("#fdf2ff");
  for (let y = 0; y < BLH; y++) for (let x = 0; x < BLW; x++) low.set(x, y, mix(g1, g2, Math.min(1, (x / BLW) * 0.45 + (y / BLH) * 0.55)), 1);
  softBlob(low, 16, 12, 46, parseColor("#a5b4fc"), 0.9);
  softBlob(low, 102, 10, 40, parseColor("#7dd3fc"), 0.8);
  softBlob(low, 106, 56, 46, parseColor("#d8b4fe"), 0.8);
  softBlob(low, 38, 66, 38, parseColor("#f9a8d4"), 0.65);
  softBlob(low, 68, 34, 32, parseColor("#99f6e4"), 0.45);
  ribbon(low, 20, 7, 0.09, 0.3, 6, parseColor("#818cf8"), 0.22);
  ribbon(low, 42, 9, 0.07, 2.1, 8, parseColor("#38bdf8"), 0.2);
  ribbon(low, 58, 6, 0.11, 4.2, 6, parseColor("#e879f9"), 0.16);

  const GLW = 30, GLH = 17;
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

  const botName = cleanText(data.botName || "JANE DOE ASSISTANT").slice(0, 20);
  const pillW = Math.max(220, cv.textWidth(botName, 2) + 76);

  // Header
  glassPanel(cv, glassBg, 40, 24, pillW, 44, 22, { alpha: 0.46 });
  iconDiamond(cv, 66, 46, 6, accent);
  cv.text(botName, 84, 39, 2, C.ink);

  const tag = isWelcome ? "BIENVENIDA" : "DESPEDIDA";
  const pillW2 = Math.max(150, cv.textWidth(tag, 2) + 74);
  glassPanel(cv, glassBg, W - 40 - pillW2, 24, pillW2, 44, 22, { alpha: 0.46 });
  (isWelcome ? iconSpark : iconClock)(cv, W - 40 - pillW2 + 28, 46, 6, accent);
  cv.text(tag, W - 40 - pillW2 + 46, 39, 2, C.ink);

  // Tarjeta principal
  glassPanel(cv, glassBg, 40, 88, 880, 242, 30, { alpha: 0.44 });
  (isWelcome ? iconSpark : iconClock)(cv, 70, 121, 8, accent);
  const headTitle = isWelcome ? "BIENVENIDO/A" : "HASTA PRONTO";
  const headSize = Math.min(42, Math.floor(500 / ((headTitle.length * 5.2 - 1) / 6)));
  drawVectorText(cv, headTitle, 92, 106, headSize, C.ink);

  // Nombre del miembro en grande
  const who = cleanText(data.namesTitle || "MIEMBRO");
  const nameSize = Math.min(46, Math.floor(500 / ((who.length * 5.2 - 1) / 6)));
  drawVectorText(cv, who, 72, 162, nameSize, accent);
  const underW = Math.min(120, 70 + who.length * 5);
  cv.roundRect(72, 218, Math.min(140, underW), 6, 3, accent, 0.9);
  cv.roundRect(80 + Math.min(140, underW), 218, 42, 6, 3, accent, 0.35);

  // Grupo y mensaje
  cv.text("GRUPO: " + cleanText(data.groupName || "ESTE GRUPO"), 72, 240, 2, C.sub);
  const msg = cleanText(data.message || (isWelcome ? "DISFRUTA TU ESTANCIA" : "GRACIAS POR HABER ESTADO"));
  cv.text(msg, 72, 268, 2, C.dim);
  cv.roundRect(72, 296, 54, 5, 2.5, accent, 0.55);
  cv.roundRect(132, 296, 18, 5, 2.5, accent, 0.28);

  // Divisor
  cv.rect(600, 116, 1, 184, C.slate, 0.12);

  // Burbuja con foto de perfil o inicial
  const initial = cleanText(data.initial || (who[0] || "?")).slice(0, 1) || "?";
  glassPanel(cv, glassBg, 700, 116, 172, 172, 86, { alpha: 0.38 });
  if (data.avatar && data.avatar.px) {
    drawAvatarPhotoBubble(cv, 786, 202, 72, data.avatar, accent);
  } else {
    const avSize = 78;
    const avW = vectorTextWidth(initial, avSize);
    drawVectorText(cv, initial, Math.round(786 - avW / 2), Math.round(180 - avSize * 0.58), avSize, accent);
  }
  cv.textCenter("MIEMBROS: " + data.memberCount, 786, 292, 2, C.sub);

  // Tarjetas inferiores
  const items = [
    ["TIPO", isWelcome ? "WELCOME" : "BYE", isWelcome ? iconSpark : iconClock, accent],
    ["MIEMBROS", String(data.memberCount), iconBars, C.indigo],
    ["HORA", data.time, iconGlobe, C.cyan],
    ["GRUPO", cleanText(data.groupShort || "GRUPO").slice(0, 10), iconDiamond, C.violet]
  ];
  const gap = 16;
  const cw = Math.floor((880 - gap * 3) / 4);
  for (let i = 0; i < items.length; i++) {
    const x = 40 + i * (cw + gap);
    glassPanel(cv, glassBg, x, 346, cw, 124, 24, { alpha: 0.46 });
    items[i][2](cv, x + 28, 374, 6, items[i][3]);
    cv.text(items[i][0], x + 50, 367, 2, C.sub);
    const val = items[i][1];
    const sc = val.length <= 7 ? 4 : 3;
    cv.text(val, x + 24, 406, sc, C.ink);
    const lineW = 34;
    cv.roundRect(x + 24, 446, lineW, 4, 2, items[i][3], 0.55);
    cv.roundRect(x + 24 + lineW + 6, 446, 12, 4, 2, items[i][3], 0.25);
  }

  // Pie
  const foot = "MBJS (MOCHIBERRY) + ZAPO  ·  JANE DOE ASSISTANT";
  cv.textCenter(foot, W / 2, 496, 2, C.dim);
  return cv;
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


function readFileBytes(path, size) {
  const file = std.open(path, "rb");
  if (!file) throw new Error("no se pudo leer la imagen generada");
  try {
    return new Uint8Array(file.readAsArrayBuffer(size));
  } finally { file.close(); }
}

const AVATAR_SIZE = 160;

function avatarToBytes(value) {
  if (!value) return null;
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (Array.isArray(value)) return Uint8Array.from(value);
  return null;
}

function writeAvatarBytes(path, bytes) {
  const file = std.open(path, "wb");
  if (!file) throw new Error("no se pudo abrir el temporal del avatar");
  try {
    file.write(bytes.buffer, bytes.byteOffset, bytes.byteLength);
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
    dir = makeTempDir(baseDir);
    const inPath = dir + "/avatar.in";
    const rawPath = dir + "/avatar.rgb";
    writeAvatarBytes(inPath, bytes);
    await convertAvatarRaw(inPath, rawPath, dir, AVATAR_SIZE, signal);
    const [st] = os.stat(rawPath);
    if (!st || st.size !== AVATAR_SIZE * AVATAR_SIZE * 3) throw new Error("avatar con tamaño inesperado");
    const raw = readFileBytes(rawPath, st.size);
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

const AVATAR_TTL_MS = 10 * 60 * 1000;
const AVATAR_FAIL_TTL_MS = 2 * 60 * 1000;
const welcomeAvatarCache = new Map();
async function resolveWelcomeAvatar(ctx, jid) {
  const getter = ctx?.getProfilePicture || ctx?.client?.getProfilePicture;
  if (typeof getter !== "function" || !jid) return null;
  const key = String(jid);
  const now = Date.now();
  const cached = welcomeAvatarCache.get(key);
  if (cached) {
    if (cached.bytes && now - cached.at < AVATAR_TTL_MS) return cached.bytes;
    if (!cached.bytes && now - cached.at < AVATAR_FAIL_TTL_MS) return null;
  }
  try {
    const res = await getter(key);
    const bytes = avatarToBytes(res && res.bytes);
    if (bytes && bytes.length > 64) {
      welcomeAvatarCache.set(key, { bytes, at: now });
      if (welcomeAvatarCache.size > 80) {
        const oldest = welcomeAvatarCache.keys().next().value;
        if (oldest !== undefined) welcomeAvatarCache.delete(oldest);
      }
      return bytes;
    }
    welcomeAvatarCache.set(key, { bytes: null, at: now });
    return null;
  } catch (e) {
    console.log("WELCOME-AVATAR-FETCH-ERROR:" + (e?.message || e));
    welcomeAvatarCache.set(key, { bytes: null, at: now });
    return null;
  }
}

async function makeWelcomeImage(baseDir, data, signal) {
  const dir = makeTempDir(baseDir);
  const ppm = dir + "/welcome.ppm";
  const jpg = dir + "/welcome.jpg";
  const exit = dir + "/ff.exit";
  const err = dir + "/ff.err";
  try {
    let avatar = null;
    const avatarBytes = avatarToBytes(data.avatarBytes);
    if (avatarBytes && avatarBytes.length) {
      try {
        avatar = await decodeAvatarCanvas(avatarBytes, baseDir, signal);
      } catch (e) {
        if (signal?.aborted) throw e;
        console.log("WELCOME-AVATAR-ERROR:" + (e?.message || e));
      }
    }
    const cv = drawWelcomeCanvas({ ...data, avatar });
    writePpm(ppm, cv);
    const script = "command -v ffmpeg >/dev/null 2>&1 || exit 127; ffmpeg -v error -y -i \"$1\" -q:v 4 \"$2\" 2>\"$3\"";
    const args = [ppm, jpg, err, exit].map(shellQuote).join(" ");
    const wrapper = "sh -c '(" + script + "); echo $? > \"$4\"' _ " + args + " >/dev/null 2>&1 &";
    const proc = std.popen(wrapper, "r");
    if (!proc) throw new Error("no se pudo iniciar ffmpeg");
    proc.readAsString(); proc.close();
    const deadline = Date.now() + 25000;
    let raw = null;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("cancelado");
      raw = std.loadFile(exit);
      if (raw != null && String(raw).trim() !== "") break;
      raw = null;
      await sleep(80);
    }
    if (raw == null) throw new Error("tiempo agotado generando la imagen");
    const code = Number.parseInt(String(raw).trim(), 10);
    if (code !== 0) throw new Error("ffmpeg falló (código " + code + ") " + String(std.loadFile(err) || "").trim().slice(0, 150));
    const [st] = os.stat(jpg);
    if (!st || !st.size) throw new Error("la imagen de bienvenida salió vacía");
    return readFileBytes(jpg, st.size);
  } finally {
    for (const n of ["welcome.ppm", "welcome.jpg", "ff.exit", "ff.err"]) os.remove(dir + "/" + n);
    os.remove(dir);
  }
}

async function groupMeta(ctx, chat) {
  try {
    if (typeof ctx.getGroupMetadata === "function") {
      const m = await ctx.getGroupMetadata();
      if (m && (m.subject || m.participants || m.size)) return m.metadata || m;
    }
  } catch (e) { console.log("WELCOME-META-CTX-ERROR:" + e.message); }
  const client = ctx.client;
  const candidates = [
    ["client.getGroupMetadata", () => client?.getGroupMetadata && client.getGroupMetadata(chat)],
    ["client.group.getGroupMetadata", () => client?.group?.getGroupMetadata && client.group.getGroupMetadata(chat)],
    ["client.group.getMetadata", () => client?.group?.getMetadata && client.group.getMetadata(chat)],
    ["client.group.metadata", () => client?.group?.metadata && client.group.metadata(chat)],
    ["client.group.queryGroupMetadata", () => client?.group?.queryGroupMetadata && client.group.queryGroupMetadata(chat)],
    ["client.group.fetchMetadata", () => client?.group?.fetchMetadata && client.group.fetchMetadata(chat)],
    ["client.group.queryAllGroups", () => client?.group?.queryAllGroups && client.group.queryAllGroups()],
    ["client.group.metadataCacheGet", () => client?.group?.metadataCache?.get && client.group.metadataCache.get(chat)],
    ["client.group.metadataStoreGet", () => client?.group?.metadataStore?.get && client.group.metadataStore.get(chat)]
  ];
  for (const [name, fn] of candidates) {
    try {
      let m = await fn();
      if (m && Array.isArray(m)) {
        m = m.find((x) => (x?.jid === chat || x?.id === chat || x?.metadata?.jid === chat)) || null;
      }
      if (m && m.metadata) m = m.metadata;
      if (m && (m.subject || m.participants || m.size || m.totalParticipants)) {
        console.log("WELCOME-META-OK:" + name + " subject=" + (m.subject || "") + " participants=" + (m.participants?.length ?? "?") + " size=" + (m.size ?? "?"));
        return m;
      }
    } catch (e) {
      console.log("WELCOME-META-ERROR:" + name + " " + e.message);
    }
  }
  console.log("WELCOME-META-FAIL:" + chat);
  return null;
}

async function sendText(client, chat, text, mentionedJids) {
  await client.message.send(chat, { type: "text", text, contextInfo: { mentionedJids } });
}

async function sendWelcomeCard(ctx, opts) {
  const { client, config } = ctx;
  const baseDir = config?.baseDir || ".";
  const { kind, chat, targets } = opts;
    const shown = targets.slice(0, MAX_MENTION);
    const tags = shown.map((t) => "@" + userPart(t.jid)).join(" ");
    const extra = targets.length > shown.length ? " y " + (targets.length - shown.length) + " miembros más" : "";
    const prefix = config?.prefix?.[0] || "#";
    const custom = opts.customText;
    const meta = await groupMeta(ctx, chat);
    const groupName = meta?.subject || opts.fallbackGroupName || "Grupo";
    const defMsg = kind === "welcome" ? "¡Bienvenido/a " + tags + extra + " al grupo! Esperamos que te sientas cómodo/a." : "¡Hasta luego " + tags + extra + ", gracias por pasar por aquí!";
    const caption = custom ? custom.replace(/\{user\}/gi, tags).replace(/\{grupo\}/gi, opts.fallbackGroupName || (meta ? groupName : "el grupo")) : defMsg;
    const mentionedJids = shown.map((t) => t.jid);
    const memberCount = meta?.size ?? meta?.totalParticipants ?? meta?.participants?.length ?? "?";
    const now = new Date();
    const time = now.toISOString().slice(11, 16) + " UTC";
    const firstName = shown[0].label || userPart(shown[0].jid);
    const namesTitle = shown.length > 1 ? firstName + " Y " + shown.length + " MAS" : firstName;
    const avatarBytes = await resolveWelcomeAvatar(ctx, shown[0]?.jid);

    let imageBytes = null;
    try {
      imageBytes = await makeWelcomeImage(baseDir, {
        kind, botName: config.bot.name,
        namesTitle, initial: firstName[0] || "?",
        groupName, groupShort: groupName,
        memberCount, time,
        avatarBytes,
        message: kind === "welcome" ? "DISFRUTA TU ESTANCIA EN EL GRUPO" : "GRACIAS POR HABER ESTADO"
      }, ctx.signal);
    } catch (e) {
      console.log("WELCOME-CANVAS-ERROR:" + e.message);
    }

    const btn = [{ type: "quick_reply", display_text: "👋 Saludar", id: prefix + "saludar " + shown[0].jid }];
    let relPath = null;
    if (imageBytes) {
      try {
        ensureMediaDir(baseDir);
        relPath = "media/welcome-" + String(chat).replace(/[^0-9A-Za-z_-]/g, "") + ".jpg";
        const f = std.open(baseDir + "/" + relPath, "wb");
        if (f) { f.write(imageBytes.buffer, imageBytes.byteOffset, imageBytes.byteLength); f.close(); }
        else relPath = null;
      } catch (e) {
        console.log("WELCOME-SAVE-IMAGE-ERROR:" + e.message);
        relPath = null;
      }
    }
    const cachedM = mButtonsCache.get(chat);
    if (relPath && typeof cachedM?.buttons === "function") {
      try {
        await cachedM.buttons({
          media: relPath,
          title: config.bot.name,
          footer: config.bot.name,
          body: caption,
          buttons: btn
        });
        return;
      } catch (e) {
        console.log("WELCOME-CACHED-BUTTONS-ERROR:" + e.message);
      }
    }
    if (imageBytes) {
      try {
        await client.message.send(chat, {
          type: "image",
          media: imageBytes,
          mimetype: "image/jpeg",
          caption,
          contextInfo: { mentionedJids }
        });
        return;
      } catch (e) {
        console.log("WELCOME-IMAGE-ERROR:" + e.message);
      }
    }
    try {
      await sendText(client, chat, caption, mentionedJids);
    } catch (e) {
      console.log("WELCOME-SEND-ERROR:" + chat + ": " + e.message);
    }

}

export default {
  name: "welcome",
  commands: ["welcome", "bienvenida", "goodbye", "despedida", "setwelcome", "setgoodbye", "saludar", "testwelcome", "testbienvenida", "testgoodbye", "testdespedida"],
  aliases: ["bdespedida", "welcomeconfig"],
  category: "group",
  description: "Bienvenida y despedida de miembros con canvas y botón de saludo (admin)",
  usage: "welcome on|off | bienvenida on|off | goodbye on|off | despedida on|off | setwelcome <texto> | setgoodbye <texto>",
  async run(ctx) {
    const { m, argv, args, isGroup, isOwner, command, usedPrefix, client } = ctx;
    const prefix = usedPrefix || "#";
    const cmd = String(command || "").toLowerCase();
    const input = String(args ?? (Array.isArray(argv) ? argv.join(" ") : "")).trim();
    if (isGroup) cacheM(m);

    if (cmd === "testwelcome" || cmd === "testbienvenida" || cmd === "testgoodbye" || cmd === "testdespedida") {
      if (!isGroup) {
        await m.reply("Este comando solo puede usarse en grupos.");
        return;
      }
      const adminInfo = await checkAdmin(ctx);
      if (!adminInfo.isAdmin && !isOwner) {
        await m.reply("Solo los administradores del grupo o el dueño pueden probar la bienvenida.");
        return;
      }
      const kind = (cmd === "testgoodbye" || cmd === "testdespedida") ? "goodbye" : "welcome";
      const ci = m.message?.extendedTextMessage?.contextInfo || m.message?.imageMessage?.contextInfo || m.message?.videoMessage?.contextInfo || null;
      let targetJid = m.sender || "";
      if (ci?.mentionedJid?.length) targetJid = ci.mentionedJid[0];
      else if (ci?.participant) targetJid = ci.participant;
      if (!targetJid) targetJid = "0@s.whatsapp.net";
      if (!String(targetJid).includes("@")) targetJid = String(targetJid) + "@s.whatsapp.net";
      const label = (ci?.mentionedJid?.length || ci?.participant) ? userPart(targetJid) : (cleanText(String(m.pushName || "")).slice(0, 18) || userPart(targetJid));
      const baseDir = ctx.config?.baseDir || ".";
      const state = loadState(baseDir);
      const entry = state[m.chat] ?? {};
      await sendWelcomeCard(ctx, {
        kind, chat: m.chat,
        targets: [{ jid: targetJid, label }],
        customText: entry[kind + "Text"],
        fallbackGroupName: undefined
      });
      return;
    }

    if (cmd === "saludar") {
      let target = String(argv[0] || "").trim();
      if (target && !target.includes("@")) target += "@s.whatsapp.net";
      const mentioned = target ? [target] : [];
      const text = target ? "¡Hola @" + userPart(target) + "! 👋 Te damos la bienvenida al grupo." : "¡Hola! 👋";
      try {
        if (typeof m.send === "function") await m.send({ type: "text", text, contextInfo: { mentionedJids: mentioned } });
        else await client.message.send(m.chat, { type: "text", text, contextInfo: { mentionedJids: mentioned } });
      } catch (e) {
        await m.reply(text);
      }
      return;
    }

    if (!isGroup) {
      await m.reply("Este comando solo puede usarse en grupos.");
      return;
    }
    const kind = (cmd === "welcome" || cmd === "bienvenida" || cmd === "setwelcome") ? "welcome"
      : (cmd === "goodbye" || cmd === "despedida" || cmd === "setgoodbye") ? "goodbye" : null;
    if (!kind) return;
    const baseDir = ctx.config?.baseDir || ".";
    const state = loadState(baseDir);
    const entry = { ...(state[m.chat] ?? {}) };

    if (cmd === "setwelcome" || cmd === "setgoodbye") {
      const { isAdmin } = await checkAdmin(ctx);
      if (!isAdmin && !isOwner) {
        await m.reply("Solo los administradores del grupo o el dueño pueden cambiar el mensaje de " + (kind === "welcome" ? "bienvenida" : "despedida") + ".");
        return;
      }
      if (!input) {
        const cur = entry[kind + "Text"];
        await m.reply("*Mensaje actual:* " + (cur || "_predeterminado_") + "\n\nUso: " + prefix + cmd + " <texto> | " + prefix + cmd + " reset");
        return;
      }
      if (input.toLowerCase() === "reset") delete entry[kind + "Text"];
      else entry[kind + "Text"] = input.slice(0, 500);
      try {
        if (Object.keys(entry).length) state[m.chat] = entry; else delete state[m.chat];
        saveState(baseDir, state);
      } catch (e) {
        await m.reply("No se pudo guardar el mensaje: " + e.message);
        return;
      }
      await m.reply(input.toLowerCase() === "reset" ? "Mensaje de " + kind + " restablecido." : "Mensaje de " + kind + " guardado.");
      return;
    }

    const arg = (argv[0] || "").toLowerCase();
    const current = entry[kind] === true;
    if (!arg || arg === "status") {
      await m.reply(cmd + " en este grupo: *" + (current ? "ON" : "OFF") + "*\nLos administradores pueden cambiarlo con " + prefix + cmd + " on/off");
      return;
    }
    if (arg !== "on" && arg !== "off") {
      await m.reply("Uso: " + prefix + cmd + " on, " + prefix + cmd + " off, o sin argumentos para ver el estado.");
      return;
    }
    const { isAdmin } = await checkAdmin(ctx);
    if (!isAdmin && !isOwner) {
      await m.reply("Lo sentimos, solo los administradores del grupo o el dueño pueden configurar " + cmd + ".");
      return;
    }
    try {
      if (arg === "on") entry[kind] = true; else delete entry[kind];
      if (Object.keys(entry).length) state[m.chat] = entry; else delete state[m.chat];
      saveState(baseDir, state);
    } catch (e) {
      console.log("WELCOME-SAVE-ERROR:" + e.message);
      await m.reply("No se pudo guardar la configuración de " + cmd + ": " + e.message);
      return;
    }
    await m.reply(cmd + " ahora está *" + arg.toUpperCase() + "* en este grupo.");
  },
  async onGroupEvent(ctx) {
    const { client, config, event } = ctx;
    const chat = event?.groupJid;
    if (!chat || !chat.endsWith("@g.us")) return;
    const kind = event.action === "add" ? "welcome" : event.action === "remove" || event.action === "delete" ? "goodbye" : null;
    if (!kind) return;
    const baseDir = config?.baseDir || ".";
    const state = loadState(baseDir);
    const entry = state[chat] ?? {};
    if (entry[kind] !== true) return;
    const me = client.getCredentials?.()?.meJid ?? "";
    const seen = new Set();
    const targets = [];
    for (const p of event.participants ?? []) {
      let jid = p.phoneNumber || p.phoneJid || p.jid || p.lidJid || p.id;
      if (!jid) continue;
      if (!String(jid).includes("@")) jid = String(jid) + "@s.whatsapp.net";
      if (userPart(jid) === userPart(me) || seen.has(userPart(jid))) continue;
      seen.add(userPart(jid));
      targets.push({ jid, label: p.notify || p.name || p.pushName || userPart(jid) });
    }
    if (!targets.length) return;
    await sendWelcomeCard(ctx, {
      kind, chat, targets,
      customText: entry[kind + "Text"],
      fallbackGroupName: event?.groupName || event?.subject
    });
  }
};
