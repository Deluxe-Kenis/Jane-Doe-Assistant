// Registra los módulos virtuales mbjs:std y mbjs:os que usan los plugins
// (escritos originalmente para el host Takashi/MBJS) para que funcionen en Node.
import { registerHooks } from "node:module";

const SHIMS = {
  "mbjs:std": new URL("./shims/std.mjs", import.meta.url).href,
  "mbjs:os": new URL("./shims/os.mjs", import.meta.url).href
};

if (typeof registerHooks === "function") {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const target = SHIMS[specifier];
      if (target) return { url: target, shortCircuit: true };
      return nextResolve(specifier, context);
    }
  });
} else {
  console.warn("[Jane Doe/Baileys] registerHooks no está disponible en esta versión de Node; se requieren Node 22.15+ o 24+.");
}
