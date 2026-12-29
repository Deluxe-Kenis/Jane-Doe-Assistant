function statusText(state, prefix) {
  return "*Modo del bot*\n" +
    "Privado : *" + (state.self ? "ON" : "OFF") + "* (ON = solo el dueño, OFF = público)\n" +
    "Solo GC: *" + (state.gconly ? "ON" : "OFF") + "* (únicamente grupos)\n" +
    "Solo DM: *" + (state.pconly ? "ON" : "OFF") + "* (únicamente chat privado)\n\n" +
    "Cambia con " + prefix + "self on/off, " + prefix + "public, " + prefix + "gconly on/off, " + prefix + "pconly on/off";
}
export default {
  name: "mode",
  commands: ["self", "public", "gconly", "pconly", "mode"],
  category: "owner",
  owner: true,
  light: true,
  description: "Modo privado/público, solo grupos o solo DM (dueño)",
  usage: "self on|off, public, gconly on|off, pconly on|off, mode",
  async run(ctx) {
    const { m, argv, command, usedPrefix } = ctx;
    const prefix = usedPrefix || "#";
    const arg = (argv[0] || "").toLowerCase();
    if (command === "mode" || arg === "status" || (!arg && command !== "public")) {
      await m.reply(statusText(ctx.mode.get(), prefix));
      return;
    }
    let patch = null;
    let label = "";
    if (command === "public") {
      if (arg && arg !== "on" && arg !== "off") {
        await m.reply("Uso: " + prefix + "public para activar el modo público, o " + prefix + "self on para el modo privado.");
        return;
      }
      patch = { self: arg === "off" };
      label = arg === "off" ? "Modo *privado* activado: el bot solo responde al dueño." : "Modo *público* activado: todos pueden usar el bot.";
    } else {
      if (arg !== "on" && arg !== "off") {
        await m.reply("Uso: " + prefix + command + " on, " + prefix + command + " off, o " + prefix + command + " para ver el estado.");
        return;
      }
      patch = { [command]: arg === "on" };
      if (command === "self") label = arg === "on" ? "Modo *privado* activado: el bot solo responde al dueño." : "Modo *privado* desactivado: el bot vuelve a ser público.";
      if (command === "gconly") label = arg === "on" ? "Modo *solo grupos* activado: el bot solo se puede usar en grupos. Solo DM se desactiva automáticamente." : "Modo *solo grupos* desactivado.";
      if (command === "pconly") label = arg === "on" ? "Modo *solo DM* activado: el bot solo se puede usar por mensaje privado. Solo grupos se desactiva automáticamente." : "Modo *solo DM* desactivado.";
    }
    try {
      const state = ctx.mode.set(patch);
      await m.reply(label + "\n\n" + statusText(state, prefix));
    } catch (e) {
      console.log("MODE-SAVE-ERROR:" + e.message);
      await m.reply("No se pudo guardar el modo: " + e.message);
    }
  }
};
