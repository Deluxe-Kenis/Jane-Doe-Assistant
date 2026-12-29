export default {
  name: "owner",
  commands: ["owner", "creator"],
  category: "info",
  light: true,
  description: "Tarjeta de contacto del dueño del bot",
  usage: "owner",
  async run({ m, config }) {
    const owner = config.owner ?? {};
    const number = String(owner.number || "").replace(/\D/g, "");
    if (!number) {
      await m.reply("El contacto del dueño aún no está configurado en la configuración.");
      return;
    }
    await m.contact({ name: owner.name || "Owner", number, email: owner.email, location: owner.location });
    const who = String(m.sender || "").split(":")[0].split("@")[0];
    await m.reply({ type: "text", text: "Hola @" + who + " ¡Este es mi Dueño :D", contextInfo: { mentionedJids: [m.sender] } });
  }
};
