import * as os from "mbjs:os";
import * as std from "mbjs:std";
import { fetchRandomAnimeImage } from "../lib/anime-img.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shellQuote = (p) => "'" + String(p).replace(/'/g, "'\\''") + "'";

const FOLD = String.fromCharCode(8206).repeat(4001);
const LABELS = {
  general: "General",
  info: "Información",
  owner: "Dueño",
  group: "Grupo",
  download: "Descargas",
  tools: "Herramientas",
  ai: "IA",
  logos: "Logos",
  anime: "Anime",
  fun: "Juegos",
  maker: "Stickers"
};
const ORDER = ["general", "info", "owner", "group", "download", "tools", "ai", "logos", "anime", "fun", "maker"];
const ALIASES = {
  general: ["general", "generales", "principal", "inicio"],
  info: ["info", "informacion", "información", "datos"],
  owner: ["owner", "dueno", "dueño", "propietario", "administrador"],
  group: ["group", "grupo", "grupos", "gc"],
  download: ["download", "downloads", "descarga", "descargas", "bajar"],
  tools: ["tools", "tool", "herramientas", "utilidades", "busqueda", "búsqueda"],
  ai: ["ai", "ia", "inteligencia", "inteligencia artificial", "chatgpt"],
  logos: ["logos", "logo", "efectos", "textpro", "ephoto"],
  anime: ["anime", "animes", "otaku", "animeav1", "jkanime"],
  fun: ["fun", "juegos", "juego", "games", "game", "diversion", "diversión"],
  maker: ["maker", "sticker", "stickers", "pegatinas"]
};
const normalize = (s) => String(s || "")
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u00ad]/g, "")
  .toLowerCase().trim();
const cleanName = (s) => String(s || "").replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u00ad]/g, "").trim();
const cap = (s) => LABELS[s] || s.charAt(0).toUpperCase() + s.slice(1);
const sortCategories = (list) => [...list].sort((a, b) => {
  const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b);
  if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  return a.localeCompare(b);
});
const VIRTUAL_GROUPS = { search: "tools", tools: "tools", images: "tools", ai: "ai", games: "fun", logos: "logos", anime: "anime" };
function virtualGroupOf(p) {
  const name = String(p?.name || "").toLowerCase();
  if (VIRTUAL_GROUPS[name]) return VIRTUAL_GROUPS[name];
  const cmds = (p?.commands || []).map((c) => String(c).toLowerCase());
  const has = (...xs) => xs.some((x) => cmds.includes(x));
  if (has("google", "ssweb", "imgsearch", "meme", "tempmail", "weather")) return "tools";
  if (has("animeinfo", "animeep", "jkanime", "animelatest")) return "anime";
  if (has("logos", "matrix", "chrome", "comic", "crystal")) return "logos";
  if (has("goalcmd", "imdb", "libros", "noticias")) return "info";
  if (has("ai", "img", "resumir", "explica", "poema", "code")) return "ai";
  if (has("ppt", "adivina", "ahorcado", "trivia", "8ball", "ship")) return "fun";
  return null;
}
function makeRegistryView(registry) {
  const map = new Map();
  const seen = new Set();
  for (const cat of registry.visibleCategories()) {
    for (const p of registry.byCategory(cat) || []) {
      const key = String(p.name || p.commands?.[0] || "") + "|" + (p.commands || []).join(",");
      if (seen.has(key)) continue;
      seen.add(key);
      const target = virtualGroupOf(p) || cat;
      if (!map.has(target)) map.set(target, []);
      map.get(target).push(p);
    }
  }
  const cats = Array.from(map.keys()).filter((c) => (map.get(c) || []).length > 0);
  return {
    visibleCategories: () => cats,
    byCategory: (tag) => map.get(tag) || [],
    find: (tag) => registry.find(tag)
  };
}
function resolveTag(raw, categories) {
  const key = normalize(raw);
  if (!key) return null;
  for (const cat of categories) {
    if (key === normalize(cat) || key === normalize(cap(cat))) return cat;
  }
  for (const [cat, names] of Object.entries(ALIASES)) {
    if (categories.includes(cat) && names.includes(key)) return cat;
  }
  return null;
}
function uptime(ms) {
  const s = Math.floor(ms / 1e3);
  const d = Math.floor(s / 86400);
  const h = Math.floor(s % 86400 / 3600);
  const m = Math.floor(s % 3600 / 60);
  const sec = s % 60;
  return [d && d + "D", h + "H", m + "M", sec + "S"].filter(Boolean).join(" ");
}

const CATEGORY_DESC = {
  general: "Comandos principales y utilidades del bot",
  info: "Informacion, estado y rendimiento del bot",
  owner: "Control y herramientas exclusivas del dueno",
  group: "Administracion y moderacion de grupos",
  download: "Descargas de TikTok, YouTube y musica",
  tools: "Busqueda web, imagenes, clima y herramientas",
  ai: "Inteligencia artificial: chat, textos e imagenes",
  logos: "Logos y efectos de texto con TextPro y Ephoto360",
  anime: "Búsqueda, info, episodios, descargas e imágenes aleatorias de anime",
  fun: "Juegos y diversion para el grupo",
  maker: "Crea stickers a partir de imagenes y videos"
};
const CATEGORY_ACCENT = {
  general: "indigo", info: "cyan", owner: "amber",
  group: "green", download: "violet", tools: "cyan", ai: "violet", logos: "red", anime: "pink", fun: "amber", maker: "pink"
};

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

function drawMenuCanvas(data) {
  const W = 960, H = 540;
  const C = {
    ink: parseColor("#0f172a"), sub: parseColor("#5b6b82"), dim: parseColor("#8a98ad"),
    indigo: parseColor("#5b6cf9"), cyan: parseColor("#0ea5e9"), green: parseColor("#10b981"),
    amber: parseColor("#f59e0b"), red: parseColor("#ef4444"), violet: parseColor("#8b5cf6"),
    pink: parseColor("#ec4899"), white: [255, 255, 255], slate: [15, 23, 42]
  };
  const accent = C[data.accent] || C.indigo;

  // Fondo líquido en baja resolución
  const BLW = 120, BLH = 68;
  const low = new Canvas(BLW, BLH);
  const g1 = parseColor("#eef4ff"), g2 = parseColor("#fdf2ff");
  for (let y = 0; y < BLH; y++) {
    for (let x = 0; x < BLW; x++) {
      low.set(x, y, mix(g1, g2, Math.min(1, (x / BLW) * 0.45 + (y / BLH) * 0.55)), 1);
    }
  }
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

  const rightLbl = "MENU " + data.position + "/" + data.total;
  const pillW2 = Math.max(128, cv.textWidth(rightLbl, 2) + 62);
  glassPanel(cv, glassBg, W - 40 - pillW2, 24, pillW2, 44, 22, { alpha: 0.46 });
  iconBars(cv, W - 40 - pillW2 + 30, 46, 6, accent);
  cv.text(rightLbl, W - 40 - pillW2 + 48, 39, 2, C.ink);

  // Tarjeta principal
  glassPanel(cv, glassBg, 40, 88, 880, 242, 30, { alpha: 0.44 });
  const iconMap = { general: iconSpark, info: iconGlobe, owner: iconBolt, group: iconBars, download: iconSpark, tools: iconGlobe, ai: iconBolt, logos: iconSpark, anime: iconSpark, fun: iconSpark, maker: iconChip };
  (iconMap[data.tag] || iconSpark)(cv, 70, 121, 7, accent);
  const hdrEnd = drawVectorText(cv, "MENÚ DE", 90, 106, 21, C.ink);
  cv.text(data.caption.toUpperCase(), hdrEnd + 14, 116, 2, C.dim);

  // Título de categoría (vectorial bold estilo iOS)
  const title = cleanText(data.title);
  const titleSize = Math.min(50, Math.floor(500 / ((title.length * 5.2 - 1) / 6)));
  const titleEnd = drawVectorText(cv, title, 72, 150, titleSize, C.ink);
  const titleW = titleEnd - 72;
  const titleBottom = 150 + titleSize * 1.16;
  const barY = Math.round(Math.min(220, titleBottom + 8));
  cv.roundRect(72, barY, Math.min(120, titleW), 6, 3, accent, 0.9);
  cv.roundRect(72 + Math.min(120, titleW) + 8, barY, 42, 6, 3, accent, 0.35);

  // Descripción
  const desc = cleanText(data.description);
  cv.text(desc, 72, 242, 2, C.sub);
  // línea líquida decorativa
  cv.roundRect(72, 280, 54, 5, 2.5, accent, 0.55);
  cv.roundRect(132, 280, 18, 5, 2.5, accent, 0.28);
  cv.roundRect(156, 280, 8, 5, 2.5, accent, 0.16);

  // Divisor
  cv.rect(600, 116, 1, 184, C.slate, 0.12);

  // Columna derecha: plugins incluidos
  cv.text("INCLUYE", 624, 112, 2, C.dim);
  const names = data.pluginNames || [];
  const shown = names.slice(0, 4);
  for (let i = 0; i < shown.length; i++) {
    const ry = 144 + i * 38;
    dot(cv, 630, ry + 7, 4, accent, 0.9);
    cv.text(shown[i], 646, ry, shown[i].length > 10 ? 2 : 3, C.ink);
  }
  if (names.length > 4) cv.text("+" + (names.length - 4) + " MAS", 646, 144 + 4 * 38, 2, C.dim);
  if (!shown.length) cv.text("SIN PLUGINS", 646, 150, 2, C.dim);

  // Tarjetas inferiores
  const items = [
    ["COMANDOS", String(data.commands), iconBolt, accent],
    ["PLUGINS", String(data.plugins), iconSpark, C.cyan],
    ["CATEGORIA", data.position + "/" + data.total, iconBars, C.violet],
    ["MOTOR", "MBJS", iconChip, C.green]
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


async function sendCategory(m, registry, prefix, tag, config, categories, signal, fetch) {
  const plugins = registry.byCategory(tag);
  if (!plugins.length) {
    const plugin = registry.find(tag);
    if (plugin) {
      const lines = ["*" + prefix + plugin.commands[0] + "*"];
      if (plugin.description) lines.push(plugin.description);
      if (plugin.usage) lines.push("Uso: " + prefix + plugin.usage);
      if (plugin.commands.length > 1) lines.push("Otros comandos: " + plugin.commands.slice(1).map((c) => prefix + c).join(", "));
      if (plugin.aliases?.length) lines.push("Aliases: " + plugin.aliases.map((c) => prefix + c).join(", "));
      lines.push("Categoría: " + cap(plugin.category));
      return m.reply(lines.join("\n"));
    }
    return m.reply("No se encontró la categoría '" + tag + "'.\nCategorías disponibles: " + categories.map(cap).join(", ") + "\nUsa *" + prefix + "menu* sin categoría para ver todas.");
  }
  const sorted = plugins.slice().sort((a, b) => a.commands[0].localeCompare(b.commands[0]));
  const rows = sorted.flatMap((p) => p.commands.map((c) => "```\u203A " + prefix + c + "```")).join("\n");
  const title = cap(tag);
  const body = "*\u231C Menú " + title + " \u231F*\n\n" + rows;
  const footer = config.bot.name + " \u2014 " + (new Date()).getFullYear();
  const buttons = [
    ...(tag === "anime" ? [{ type: "quick_reply", display_text: "⏭️ Siguiente", id: prefix + "menu anime" }] : []),
    { type: "quick_reply", display_text: "Menú principal", id: prefix + "menu" },
    { type: "quick_reply", display_text: "Ping", id: prefix + "ping" },
    { type: "quick_reply", display_text: "Dueño", id: prefix + "owner" }
  ];
  const idx = Math.max(0, categories.indexOf(tag));
  const position = String(idx + 1).padStart(2, "0");
  const total = String(categories.length).padStart(2, "0");
  const baseDir = config?.baseDir || ".";
  let media = null;
  let imageInfo = null;
  let tmpDir = null;
  if (tag === "anime" && typeof fetch === "function") {
    try {
      imageInfo = await fetchRandomAnimeImage(fetch, signal);
      if (imageInfo?.bytes?.length) media = imageInfo.bytes;
    } catch (e) {
      if (signal?.aborted) throw e;
      console.log("MENU-ANIME-IMAGE-ERROR:" + e.message);
    }
  }
  if (!media) {
    try {
      tmpDir = makeTempDir(baseDir);
      const ppmPath = tmpDir + "/menu.ppm";
      ensureMediaDir(baseDir);
      const relPath = "media/submenu-" + tag + ".jpg";
      const jpgPath = baseDir + "/" + relPath;
      const cmdCount = sorted.reduce((n, p) => n + (p.commands?.length || 0), 0);
      const pluginNames = sorted.map((p) => String(p.name || p.commands?.[0] || "").toUpperCase()).filter(Boolean);
      const cv = drawMenuCanvas({
        tag, title, caption: "Categoría",
        description: CATEGORY_DESC[tag] || "Comandos disponibles del bot",
        commands: cmdCount, plugins: sorted.length,
        position, total, pluginNames,
        accent: CATEGORY_ACCENT[tag] || "indigo",
        botName: config.bot.name
      });
      writePpm(ppmPath, cv);
      await convertToJpg(ppmPath, jpgPath, tmpDir, signal);
      media = relPath;
    } catch (e) {
      if (signal?.aborted) throw e;
      console.log("MENU-SUBMENU-CANVAS-ERROR:" + e.message);
    } finally {
      if (tmpDir) {
        for (const n of ["menu.ppm", "ff.exit", "ff.err"]) os.remove(tmpDir + "/" + n);
        os.remove(tmpDir);
      }
    }
  }
  const subtitle = imageInfo?.source ? "Imagen aleatoria · " + imageInfo.source : undefined;
  try {
    await m.buttons({
      ...(media ? { media } : {}),
      ...(subtitle ? { subtitle } : {}),
      title: "Menú " + title,
      footer,
      body,
      buttons
    });
  } catch (e) {
    console.log("MENU-CATEGORY-BUTTONS-ERROR:" + e.message);
    await m.buttons({ ...(subtitle ? { subtitle } : {}), title: "Menú " + title, footer, body, buttons }).catch(() => m.reply(body));
  }
}
export default {
  name: "menu",
  commands: ["menu", "help"],
  aliases: ["commands"],
  category: "general",
  light: true,
  description: "Lista de todos los comandos",
  usage: "menu [categoría]",
  async run({ m, registry, argv, usedPrefix, uptimeMs, memory, config, signal, fetch }) {
    const prefix = usedPrefix || "#";
    const view = makeRegistryView(registry);
    const categories = sortCategories(view.visibleCategories());
    const tag = argv[0];
    if (tag) {
      const resolved = resolveTag(tag, categories) || normalize(tag);
      return sendCategory(m, view, prefix, resolved, config, categories, signal, fetch);
    }
    const visible = categories.reduce((n, c) => n + view.byCategory(c).length, 0);
    const heapMb = (memory().memoryUsedSize / 1048576).toFixed(1);
    const exampleCat = categories.includes("download") ? "download" : (categories[0] || "general");
    const caption = [
      "Hola " + (cleanName(m.pushName) || "amigo"),
      "Soy " + config.bot.name,
      "",
      "*\u231C Información del sistema \u231F*",
      "",
      "*\u25A7 Tiempo activo :* " + uptime(uptimeMs()),
      "*\u25A7 Motor :* MBJS (MochiBerry)",
      "*\u25A7 Memoria :* " + heapMb + " MB",
      "*\u25A7 Plugins :* " + visible,
      "",
      FOLD,
      "\u231C Lista de menú \u231F",
      "",
      categories.map((c) => "\u2022 Menú " + cap(c)).join("\n"),
      "",
      "*Ejemplo :* " + prefix + "menu " + normalize(cap(exampleCat))
    ].join("\n");
    await m.buttons({
      media: "media/menu.jpg",
      title: config.bot.name,
      subtitle: "v" + config.bot.version + " \xB7 " + visible + " plugins",
      footer: config.bot.name + " \u2014 " + (new Date()).getFullYear(),
      body: caption,
      buttons: [
        {
          type: "single_select",
          title: "Lista de menú",
          sections: [{
            title: "Lista de menú",
            rows: categories.map((c) => ({
              title: "Menú " + cap(c),
              description: "Menú " + cap(c),
              id: prefix + "menu " + c
            }))
          }]
        },
        { type: "quick_reply", display_text: "Ping", id: prefix + "ping" },
        { type: "quick_reply", display_text: "Dueño", id: prefix + "owner" }
      ]
    }).catch((e) => {
      console.log("MENU-MEDIA-ERROR:" + e.message);
      return m.reply(caption);
    });
  }
};
