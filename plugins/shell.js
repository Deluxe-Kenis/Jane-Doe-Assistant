import * as std from "mbjs:std";
import * as os from "mbjs:os";
const TIMEOUT_SECONDS = 30;
const MAX_OUTPUT = 4000;
const MAX_BYTES = 65537;
let seq = 0;
function ownerMatch(owners, jid) {
  if (typeof jid !== "string" || !jid.endsWith("@s.whatsapp.net")) return false;
  const normalized = jid.split(":")[0].split("@")[0] + "@s.whatsapp.net";
  return owners.has(jid) || owners.has(normalized);
}
async function isOwnerSender(ctx) {
  const owners = new Set(ctx.config?.ownerJids ?? []);
  const key = ctx.m.key ?? {};
  let ok = Boolean(ctx.isOwner);
  const candidates = [ctx.m.sender, key.participant, key.participantAlt, key.remoteJidAlt];
  if (!ok) ok = candidates.some((jid) => ownerMatch(owners, jid));
  if (!ok && ctx.isGroup && typeof ctx.getGroupMetadata === "function") {
    try {
      const meta = await ctx.getGroupMetadata();
      const senderIds = new Set(candidates.filter(Boolean).map((j) => String(j).split(":")[0]));
      for (const p of meta?.participants ?? []) {
        const ids = [p.jid, p.id, p.lid, p.phoneNumber].filter(Boolean).map((j) => String(j).split(":")[0]);
        if (!ids.some((id) => senderIds.has(id))) continue;
        if (ownerMatch(owners, p.phoneNumber) || ownerMatch(owners, p.jid) || ownerMatch(owners, p.id)) ok = true;
        break;
      }
    } catch (e) {
      console.log("SHELL-META-ERROR:" + e.message);
    }
  }
  return ok;
}
function formatOutput(out, exitCode, timedOut) {
  out = String(out ?? "").replace(/\n+$/, "");
  const chars = [...out];
  if (chars.length > MAX_OUTPUT) out = chars.slice(0, MAX_OUTPUT).join("") + "\n... (salida recortada)";
  out = out.split("```").join("'''");
  let text = out === "" ? "(sin salida)" : "```\n" + out + "\n```";
  if (timedOut) text += "\nTiempo agotado (" + TIMEOUT_SECONDS + " s), comando detenido.";
  else if (exitCode !== 0) text += "\nCódigo de salida: " + exitCode;
  return text;
}
async function sendResult(ctx, text) {
  if (!ctx.signal?.aborted) {
    try {
      await ctx.m.reply(text);
      return;
    } catch {}
  }
  await ctx.client.message.send(ctx.m.chat, text);
}
async function runShell(ctx, command) {
  const id = Date.now().toString(36) + "-" + (++seq) + "-" + Math.floor(Math.random() * 1e9).toString(36);
  const script = "/tmp/takashi-shell-" + id + ".sh";
  const outFile = "/tmp/takashi-shell-" + id + ".out";
  const exitFile = "/tmp/takashi-shell-" + id + ".exit";
  try {
    std.writeFile(script, command + "\n");
    const wrapper = "bash -c 'timeout -k 2 " + TIMEOUT_SECONDS + " sh \"$1\" 2>&1 | head -c " + MAX_BYTES + " > \"$2\"; echo ${PIPESTATUS[0]} > \"$3\"' _ " + script + " " + outFile + " " + exitFile + " >/dev/null 2>&1 &";
    const proc = std.popen(wrapper, "r");
    if (!proc) throw new Error("no se pudo iniciar la shell");
    proc.readAsString();
    proc.close();
    const deadline = Date.now() + (TIMEOUT_SECONDS + 5) * 1000;
    let exitRaw = null;
    while (Date.now() < deadline) {
      exitRaw = std.loadFile(exitFile);
      if (exitRaw != null && String(exitRaw).trim() !== "") break;
      exitRaw = null;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const out = std.loadFile(outFile) ?? "";
    if (exitRaw == null) {
      await sendResult(ctx, formatOutput(out, -1, true));
      return;
    }
    const exitCode = Number.parseInt(String(exitRaw).trim(), 10);
    await sendResult(ctx, formatOutput(out, Number.isNaN(exitCode) ? -1 : exitCode, exitCode === 124));
  } catch (e) {
    console.log("SHELL-ERROR:" + e.message);
    await sendResult(ctx, "Error: " + e.message).catch(() => {});
  } finally {
    os.remove(script);
    os.remove(outFile);
    os.remove(exitFile);
  }
}
export default {
  name: "$",
  commands: [],
  category: "owner",
  description: "Shell del dueño (prefijo $)",
  usage: "$ <comando>",
  hidden: true,
  owner: true,
  beforeFilter: { prefix: "$" },
  async before(ctx) {
    const text = String(ctx.m.text ?? "").trim();
    if (!text.startsWith("$")) return false;
    if (!(await isOwnerSender(ctx))) return true;
    const command = text.slice(1).trim();
    if (!command) {
      await sendResult(ctx, "Uso: $ <comando>\nEjemplo: $ uptime");
      return true;
    }
    runShell(ctx, command);
    return true;
  }
};
