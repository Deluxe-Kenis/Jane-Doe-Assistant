// Shim de mbjs:os (QuickJS) sobre node:fs para plugins de Takashi/MBJS.
import fs from "node:fs";
import crypto from "node:crypto";

export const O_CREAT = fs.constants.O_CREAT;
export const O_EXCL = fs.constants.O_EXCL;
export const O_WRONLY = fs.constants.O_WRONLY;
export const O_RDONLY = fs.constants.O_RDONLY;
export const O_RDWR = fs.constants.O_RDWR;
export const O_TRUNC = fs.constants.O_TRUNC;
export const O_APPEND = fs.constants.O_APPEND;

function errnoOf(e) {
  const n = Number(e?.errno);
  if (Number.isFinite(n) && n !== 0) return n;
  return -1;
}

function toBuffer(buf, offset = 0, length) {
  if (Buffer.isBuffer(buf)) {
    return length === undefined ? buf.subarray(offset) : buf.subarray(offset, offset + length);
  }
  if (ArrayBuffer.isView(buf)) {
    const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
    return length === undefined ? b.subarray(offset) : b.subarray(offset, offset + length);
  }
  if (buf instanceof ArrayBuffer) {
    if (length === undefined) return Buffer.from(buf, offset);
    return Buffer.from(buf, offset, length);
  }
  throw new TypeError("buffer inválido");
}

export function open(path, flags, mode) {
  try {
    return fs.openSync(String(path), flags, mode ?? 0o666);
  } catch {
    return -1;
  }
}

export function write(fd, buffer, offset = 0, length) {
  try {
    return fs.writeSync(fd, toBuffer(buffer, offset, length));
  } catch {
    return -1;
  }
}

export function read(fd, buffer, offset = 0, length) {
  try {
    const view = toBuffer(buffer, offset, length);
    return fs.readSync(fd, view, 0, view.length, null);
  } catch {
    return -1;
  }
}

export function close(fd) {
  try {
    fs.closeSync(fd);
    return 0;
  } catch (e) {
    return errnoOf(e);
  }
}

export function stat(path) {
  try {
    const st = fs.statSync(String(path));
    return [{
      size: st.size,
      mtime: st.mtimeMs,
      mtimeMs: st.mtimeMs,
      isDirectory: () => st.isDirectory(),
      isFile: () => st.isFile(),
      mode: st.mode
    }, 0];
  } catch (e) {
    return [null, errnoOf(e)];
  }
}

export function mkdir(path) {
  try {
    fs.mkdirSync(String(path), { recursive: true });
    return 0;
  } catch (e) {
    return errnoOf(e);
  }
}

export function mkdtemp(template) {
  const tpl = String(template);
  try {
    if (/XXXXXX$/.test(tpl)) {
      // Reemplazo propio para evitar el warning de Node sobre plantillas que terminan en X.
      const prefix = tpl.slice(0, -6);
      const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
      for (let attempt = 0; attempt < 16; attempt++) {
        const bytes = crypto.randomBytes(6);
        let suffix = "";
        for (let i = 0; i < 6; i++) suffix += alphabet[bytes[i] % alphabet.length];
        const dir = prefix + suffix;
        try {
          fs.mkdirSync(dir, { mode: 0o700 });
          return [dir, 0];
        } catch (e) {
          if (e?.code !== "EEXIST") return [null, errnoOf(e)];
        }
      }
      return [null, -1];
    }
    const dir = fs.mkdtempSync(tpl);
    return [dir, 0];
  } catch (e) {
    return [null, errnoOf(e)];
  }
}

export function remove(path) {
  const p = String(path);
  try {
    fs.unlinkSync(p);
    return 0;
  } catch (e) {
    if (e?.code === "ENOENT") return 0;
    try {
      fs.rmdirSync(p);
      return 0;
    } catch (e2) {
      try {
        fs.rmSync(p, { force: true });
        return 0;
      } catch (e3) {
        return errnoOf(e3);
      }
    }
  }
}

export function rename(from, to) {
  try {
    fs.renameSync(String(from), String(to));
    return 0;
  } catch (e) {
    return errnoOf(e);
  }
}

export function getenv(name) {
  return process.env[String(name)];
}

export default {
  O_CREAT, O_EXCL, O_WRONLY, O_RDONLY, O_RDWR, O_TRUNC, O_APPEND,
  open, write, read, close, stat, mkdir, mkdtemp, remove, rename, getenv
};
