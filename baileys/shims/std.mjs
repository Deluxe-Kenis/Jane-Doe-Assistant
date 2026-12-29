// Shim de mbjs:std (QuickJS) sobre Node para plugins de Takashi/MBJS.
import fs from "node:fs";
import { spawn } from "node:child_process";

let exitHandler = null;

/** El host puede registrar un manejador para std.exit(code) (p. ej. reinicio tras #update). */
export function setExitHandler(fn) {
  exitHandler = typeof fn === "function" ? fn : null;
}

function flagOf(mode) {
  const m = String(mode || "r").toLowerCase();
  if (m.includes("+")) return m.startsWith("w") ? "w+" : m.startsWith("a") ? "a+" : "r+";
  if (m.startsWith("w")) return "w";
  if (m.startsWith("a")) return "a";
  return "r";
}

function normBuffer(buf, offset = 0, length) {
  if (Buffer.isBuffer(buf)) return length === undefined ? buf.subarray(offset) : buf.subarray(offset, offset + length);
  if (ArrayBuffer.isView(buf)) {
    const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
    return length === undefined ? b.subarray(offset) : b.subarray(offset, offset + length);
  }
  if (buf instanceof ArrayBuffer) return length === undefined ? Buffer.from(buf, offset) : Buffer.from(buf, offset, length);
  throw new TypeError("buffer inválido");
}

function makeFile(path, mode) {
  let fd;
  try {
    fd = fs.openSync(String(path), flagOf(mode));
  } catch {
    return null;
  }
  let pos = flagOf(mode).startsWith("a") ? fs.fstatSync(fd).size : 0;
  let closed = false;

  return {
    readAsArrayBuffer(maxBytes) {
      if (closed) return new ArrayBuffer(0);
      const want = Number(maxBytes);
      const size = Number.isFinite(want) && want >= 0 ? want : Math.max(0, fs.fstatSync(fd).size - pos);
      if (size === 0) return new ArrayBuffer(0);
      const out = Buffer.alloc(size);
      let off = 0;
      while (off < size) {
        const n = fs.readSync(fd, out, off, size - off, pos);
        if (!(n > 0)) break;
        off += n;
        pos += n;
      }
      // Copia exacta al ArrayBuffer para que byteLength sea el de los datos leídos.
      const ab = new ArrayBuffer(off);
      new Uint8Array(ab).set(out.subarray(0, off));
      return ab;
    },
    read(buffer, offset = 0, length) {
      if (closed) return 0;
      try {
        const view = normBuffer(buffer, offset, length);
        const n = fs.readSync(fd, view, 0, view.length, pos);
        pos += n;
        return n;
      } catch {
        return -1;
      }
    },
    write(buffer, offset = 0, length) {
      if (closed) return -1;
      try {
        const view = normBuffer(buffer, offset, length);
        let done = 0;
        while (done < view.length) {
          const n = fs.writeSync(fd, view, done, view.length - done, pos);
          if (!(n > 0)) break;
          done += n;
          pos += n;
        }
        return done;
      } catch {
        return -1;
      }
    },
    seek(offset, whence = 0) {
      if (closed) return -1;
      const size = fs.fstatSync(fd).size;
      const base = whence === 1 ? pos : whence === 2 ? size : 0;
      pos = Math.max(0, Math.min(size, base + Number(offset || 0)));
      return pos;
    },
    tell() {
      return pos;
    },
    flush() {
      try { fs.fsyncSync(fd); } catch {}
      return 0;
    },
    close() {
      if (closed) return 0;
      closed = true;
      try { fs.closeSync(fd); return 0; } catch { return -1; }
    }
  };
}

export function open(path, mode = "r") {
  return makeFile(path, mode);
}

export function loadFile(path) {
  try {
    return fs.readFileSync(String(path), "utf8");
  } catch {
    return null;
  }
}

export function writeFile(path, data) {
  const p = String(path);
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    fs.writeFileSync(p, normBuffer(data, 0, data.byteLength));
  } else {
    fs.writeFileSync(p, String(data ?? ""), "utf8");
  }
  return 0;
}

// Los plugins usan std.popen(...) para lanzar trabajos en segundo plano y luego
// hacen polling de archivos (exit/out). Lanzamos el shell desacoplado y sin
// bloquear el event loop: readAsString() devuelve vacío de inmediato.
export function popen(command, _mode = "r") {
  try {
    const child = spawn("/bin/sh", ["-c", String(command)], {
      cwd: process.cwd(),
      env: { ...process.env, TMPDIR: process.env.TMPDIR || "/tmp" },
      detached: true,
      stdio: ["ignore", "ignore", "ignore"]
    });
    child.on("error", () => {});
    child.unref();
    return {
      pid: child.pid,
      readAsString() { return ""; },
      readAsArrayBuffer() { return new ArrayBuffer(0); },
      close() { return 0; }
    };
  } catch {
    return null;
  }
}

export function exit(code = 0) {
  const n = Number(code) || 0;
  if (exitHandler) {
    try {
      exitHandler(n);
      return;
    } catch {}
  }
  process.exit(n);
}

export function getenv(name) {
  return process.env[String(name)];
}

export default { open, loadFile, writeFile, popen, exit, getenv, setExitHandler };
