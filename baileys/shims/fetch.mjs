// Fetch compatible con la API de MBJS que usan los plugins:
// opciones maxBytes/spool/timeoutMs/onChunk/redirect/signal y respuesta con
// bytes/head/path/size/text()/json()/headers/location/release().
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function abortError(signal) {
  const r = signal?.reason;
  if (r instanceof Error) return r;
  const e = new Error("cancelado");
  e.name = "AbortError";
  return e;
}

function wrapHeaders(res) {
  const obj = {};
  for (const [k, v] of res.headers) obj[k.toLowerCase()] = v;
  Object.defineProperties(obj, {
    get: { value: (name) => res.headers.get(name), enumerable: false },
    has: { value: (name) => res.headers.has(name), enumerable: false },
    getSetCookie: { value: () => (typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : []), enumerable: false },
    raw: { value: res.headers, enumerable: false }
  });
  obj.location = res.headers.get("location") ?? undefined;
  return obj;
}

export function createMbjsFetch({ tmpDir } = {}) {
  const tempDir = () => tmpDir || process.env.TMPDIR || os.tmpdir();

  return async function mbFetch(url, opts = {}) {
    const {
      signal, headers, method = "GET", body, redirect = "follow",
      maxBytes = 64 * 1024 * 1024, timeoutMs = 30000, spool = false,
      onChunk, stallGraceMs = 0
    } = opts || {};

    if (signal?.aborted) throw abortError(signal);

    const ctrl = new AbortController();
    const onExternalAbort = () => ctrl.abort(abortError(signal));
    signal?.addEventListener?.("abort", onExternalAbort, { once: true });

    let timedOut = false;
    const totalMs = Math.max(500, Number(timeoutMs) || 30000);
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort(Object.assign(new Error("tiempo de espera agotado"), { code: "ETIMEDOUT" }));
    }, totalMs);
    timer.unref?.();

    let stallTimer = null;
    const resetStall = () => {
      if (!(stallGraceMs > 0)) return;
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        ctrl.abort(Object.assign(new Error("descarga estancada"), { code: "STALL" }));
      }, Math.max(500, Number(stallGraceMs)));
      stallTimer.unref?.();
    };

    const tooLarge = () => Object.assign(new Error("la respuesta supera el límite de " + maxBytes + " bytes"), { code: "TOO_LARGE" });

    try {
      const h = new Headers();
      for (const [k, v] of Object.entries(headers || {})) {
        if (v !== undefined && v !== null) h.set(k, String(v));
      }
      let sendBody;
      if (body !== undefined && body !== null && String(method).toUpperCase() !== "GET" && String(method).toUpperCase() !== "HEAD") {
        if (typeof body === "string" || body instanceof Uint8Array || body instanceof ArrayBuffer) sendBody = body;
        else sendBody = String(body);
      }

      let res;
      try {
        res = await globalThis.fetch(String(url), {
          method: String(method).toUpperCase(),
          headers: h,
          body: sendBody,
          redirect: redirect === "manual" ? "manual" : "follow",
          signal: ctrl.signal
        });
      } catch (e) {
        if (signal?.aborted) throw abortError(signal);
        if (timedOut) throw Object.assign(new Error("tiempo de espera agotado (" + totalMs + " ms)"), { code: "ETIMEDOUT" });
        throw e;
      }

      const base = {
        ok: res.ok,
        status: res.status,
        statusText: res.statusText,
        url: res.url || String(url),
        headers: wrapHeaders(res)
      };
      const reader = res.body && typeof res.body.getReader === "function" ? res.body.getReader() : null;

      if (onChunk && res.ok) {
        let total = 0;
        if (reader) {
          resetStall();
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              resetStall();
              total += value.byteLength;
              if (total > maxBytes) {
                try { await reader.cancel(); } catch {}
                throw tooLarge();
              }
              await onChunk(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
            }
          } finally {
            if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
          }
        }
        return {
          ...base,
          bytes: new Uint8Array(0),
          size: total,
          text: async () => "",
          json: async () => null,
          arrayBuffer: async () => new ArrayBuffer(0),
          release() {}
        };
      }

      if (spool && res.ok) {
        const tmp = path.join(tempDir(), "jane-fetch-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2) + ".bin");
        const fd = fs.openSync(tmp, "w");
        const headChunks = [];
        let headLen = 0;
        let size = 0;
        try {
          if (reader) {
            resetStall();
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                resetStall();
                size += value.byteLength;
                if (size > maxBytes) {
                  try { await reader.cancel(); } catch {}
                  throw tooLarge();
                }
                if (headLen < 4096) {
                  const take = Math.min(4096 - headLen, value.byteLength);
                  headChunks.push(Buffer.from(value.subarray(0, take)));
                  headLen += take;
                }
                const b = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
                let off = 0;
                while (off < b.length) off += fs.writeSync(fd, b, off, b.length - off);
              }
            } finally {
              if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
            }
          }
        } catch (e) {
          try { fs.closeSync(fd); } catch {}
          try { fs.rmSync(tmp, { force: true }); } catch {}
          throw e;
        }
        fs.closeSync(fd);
        const head = Buffer.concat(headChunks);
        return {
          ...base,
          path: tmp,
          head: new Uint8Array(head),
          size,
          text: async () => "",
          json: async () => null,
          arrayBuffer: async () => new ArrayBuffer(0),
          release() {
            try { fs.rmSync(tmp, { force: true }); } catch {}
          }
        };
      }

      // Respuesta normal (éxito o error): leer todo hasta maxBytes.
      const chunks = [];
      let total = 0;
      if (reader) {
        resetStall();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            resetStall();
            total += value.byteLength;
            if (total > maxBytes) {
              try { await reader.cancel(); } catch {}
              throw tooLarge();
            }
            chunks.push(value);
          }
        } finally {
          if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
        }
      }
      const bytes = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        bytes.set(c, off);
        off += c.byteLength;
      }
      const asText = () => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
      return {
        ...base,
        bytes,
        size: total,
        text: async () => asText(),
        json: async () => JSON.parse(asText()),
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        release() {}
      };
    } finally {
      clearTimeout(timer);
      if (stallTimer) clearTimeout(stallTimer);
      signal?.removeEventListener?.("abort", onExternalAbort);
    }
  };
}
