# Jane Doe Assistant — Manual de usuario

Basado en **Takashi** (MBJS/libmochiberry), traducido y personalizado al español, y migrado a un **host propio en Node + Baileys**.

> **Host actual: Baileys (`baileys/server.mjs`).** Ya no se usa el binario `takashi-bot`: el bot corre con Node 20+ y `@whiskeysockets/baileys`, cargando los mismos plugins de `plugins/`. Incluye botones interactivos, stickers con sonido, manejo de LID y **subbots** administrables por el dueño.

## Puesta en marcha (host Baileys)

```sh
# En la carpeta del proyecto
cd baileys && npm install && cd ..
cp takashi.example.json takashi.json   # completa tus números si aún no existe
node baileys/server.mjs                # o usa el servicio systemd
```

El emparejamiento usa código por teléfono (`pairing.mode: "code"` y `pairing.number` en `takashi.json`). La sesión principal se guarda en `baileys-auth/` (no la subas a GitHub).

### Actualizaciones automáticas desde GitHub

El bot consulta periódicamente el repositorio (`Deluxe-Kenis/Jane-Doe-Assistant`, rama `main`) y, si hay un commit nuevo, le envía automáticamente un mensaje al dueño con:

- Commit instalado vs. último commit, fecha, autor y mensaje del cambio.
- Botones **✅ Actualizar**, **⏭️ Omitir** y **🔄 Verificar**.
- Al tocar **✅ Actualizar** se descarga e instala la versión nueva y el servicio se reinicia solo.

No repite el aviso del mismo commit; si elegís **Omitir**, no vuelve a avisarte de esa versión (sí de las siguientes). También podés usar `#update`, `#update check` y `#update estado` manualmente.

```json
"update": {
  "repo": "Deluxe-Kenis/Jane-Doe-Assistant",
  "checkIntervalMs": 900000,
  "firstCheckMs": 45000
}
```

`checkIntervalMs` por defecto es 15 minutos (`900000`); `firstCheckMs` es la primera comprobación tras conectar (45 s). Se puede cambiar el repositorio con `update.repo`.

---

## Subbots (sesiones adicionales)

El dueño puede agregar **subbots**: otros números de WhatsApp vinculados al mismo host, con su propia sesión, su propio modo (`#self`, `#gconly`, `#pconly`) y los mismos plugins del bot principal. Se administran solo desde el número del dueño (`owner`).

| Comando | Qué hace |
| --- | --- |
| `#subbots` | Abre el panel de subbots con estado y botones |
| `#subbot agregar <número> [nombre]` | Agrega un subbot y devuelve el código de vinculación |
| `#subbot ver <id>` | Muestra estado, sesión y acciones de un subbot |
| `#subbot codigo <id>` | Genera un código de vinculación nuevo si venció |
| `#subbot reparar <id>` | Cierra la sesión actual, desvincula y genera una sesión nueva |
| `#subbot reconectar <id\|todos>` | Reconecta uno o todos los subbots |
| `#subbot iniciar <id>` / `#subbot detener <id>` | Activa o detiene un subbot |
| `#subbot renombrar <id> <nombre>` | Cambia el nombre del subbot |
| `#subbot eliminar <id> confirmar` | Desvincula y borra la sesión y carpeta del subbot |
| `#subbot estado` | Resumen general de subbots y del host |

**Sesiones y reconexión:**
- Cada subbot guarda su sesión en `subbots/<id>/auth/` (carpeta privada, permisos `700`); el registro está en `subbots/subbots.json` (escritura atómica y respaldo `.bak`, permisos `600`). Toda la carpeta `subbots/` está en `.gitignore`.
- Reconexión automática con **backoff exponencial** (2 s hasta 60 s, configurable) y límite de intentos (`maxReconnectAttempts`, por defecto 12).
- **Watchdog** que detecta sockets cerrados y fuerza reconexión.
- Si WhatsApp cierra la sesión (`401 loggedOut`), el subbot se desactiva, se borra su sesión y se avisa al dueño por privado; se repara con `#subbot reparar <id>`.
- Si la sesión es reemplazada por otra instancia (`440`), se detiene para evitar conflictos y se notifica al dueño.
- Si `creds.json` está dañado, se archiva como `auth.corrupt-*` y se pide vinculación nueva automáticamente.
- **Desconexión larga:** si un subbot con sesión vinculada permanece desconectado más de `longDisconnectMs` (por defecto **30 minutos**) sin poder reconectarse, se **elimina su sesión automáticamente** (`subbots/<id>/auth/`), se desactiva, se marca como “Sesión eliminada (revincular)” y se avisa al dueño por privado para que lo revincule con `#subbot reparar <id>`. El modo y la configuración del subbot se conservan. Se puede ajustar el tiempo o desactivar con `0`.
- **Filtro de seguridad:** por defecto los subbots **no pueden usar comandos de dueño** (`#update`, `#subbots`, `#self`, `$`, etc.): se ocultan del menú del subbot y, si se intentan, se bloquean con un aviso. Tampoco se ejecutan sus hooks `before` (como la shell `$`). Se administran únicamente desde el bot principal. Se puede cambiar con `"allowOwnerCommands": true` (no recomendado).
- **Límites de descarga** en subbots (para aliviar el servidor): por defecto `"downloadPolicy": "limited"`, que aplica:
  - `maxConcurrent` (1): una sola descarga a la vez entre todos los subbots.
  - `cooldownMs` (15000): espera mínima entre descargas del mismo subbot.
  - `dailyLimit` (25): máximo de descargas por día por subbot (se guarda en `subbots/<id>/downloads.json`).
  - `"downloadPolicy": "block"` bloquea todas las descargas en subbots; `"allow"` las deja sin límites.
- Límite por defecto: 10 subbots. Configurable en `takashi.json`:

```json
"subbots": {
  "max": 10,
  "maxReconnectAttempts": 12,
  "baseBackoffMs": 2000,
  "maxBackoffMs": 60000,
  "longDisconnectMs": 1800000,
  "allowOwnerCommands": false,
  "downloadPolicy": "limited",
  "downloads": {
    "maxConcurrent": 1,
    "cooldownMs": 15000,
    "dailyLimit": 25
  }
}
```

## Automatizaciones por chat

Cada **chat** (grupo o privado) activa o desactiva estas funciones por separado; activarlas en un chat **no afecta a los demás** y no hay valores globales por defecto. En grupos las cambian administradores o el dueño; en chats privados solo el dueño.

| Comando | Qué hace |
| --- | --- |
| `#autodownload on\|off` | Descarga automáticamente enlaces de **TikTok** y **YouTube** enviados a este chat (sin usar `#ttdl`/`#yta`) |
| `#autosticker on\|off` | Convierte automáticamente en sticker las imágenes y videos que envíen a este chat |
| `#autoia on\|off` | En grupos: responde con IA cuando mencionan al bot, responden a un mensaje suyo o escriben empezando con `ia ` / `IA:`. En privado: responde con IA a todos los mensajes de ese chat |
| `#autos` | Muestra el estado de las tres automatizaciones en este chat |

- Están **desactivadas por defecto** en cada chat; se guardan por JID de chat en `autofeatures.json`.
- Tienen cooldowns para evitar spam y, en subbots, la auto-descarga respeta la política de descargas (`subbots.downloadPolicy`).
- Configuración opcional de tiempos en `takashi.json`:

```json
"autofeatures": {
  "autoDownloadCooldownMs": 15000,
  "autoStickerCooldownMs": 4000,
  "autoIaCooldownMs": 8000,
  "youtubeMode": "audio"
}
```

`youtubeMode` puede ser `"audio"` (por defecto, envía el audio con su portada) o `"video"` (envía el video).

## Herramientas simples portadas de Deluxe Assistant (`.newbot`)

Se portaron y adaptaron los **1.602 comandos simples** de `case.js` de `/storage/emulated/0/.newbot/` (texto, matemáticas, fechas/horas, aleatorios/contraseñas, codificación/hashes, validaciones, colores, formato JSON/CSV, conversiones de unidades y 1.100 variantes extra). Funcionan con el prefijo `#` y están ocultos del menú para no saturarlo (no aparecen como 1.600 filas).

- `#tools1500` → ayuda general con grupos y ejemplos.
- `#tools1500 <grupo>` → lista los comandos de un grupo: `text`, `math`, `random`, `date`, `encode`, `validate`, `color`, `format`, `convert`, `extra` o `extras`. También acepta nombres en español (`texto`, `matematicas`, `fechas`, `validar`, `colores`, `convertir`, etc.).
- Ejemplos: `#say hola`, `#txtbesar hola mundo`, `#txtkecil HOLA`, `#mathjumlah 1 2 3`, `#mathprima 7`, `#randpassword16`, `#validemail correo@example.com`, `#base64encode hola`, `#sha256 texto`, `#formatjson {"a":1}`, `#convkmhm 5`, `#dateplus7`, `#txtpotong100 <texto>`, `#txtawal10 <texto>`, `#txtulang5 hola`, `#demorse .... --- .-.. .-`, `#hitungumur 1990-05-20`.

## Registro de usuarios (`#registro` / `#perfil`)

Sistema de registro básico con **nombre** y **edad** (`registro.json`, fuera de Git). Cada paso y el perfil se envían como **tarjeta canvas liquid glass** generada por `lib/registro-card.js` (con botones interactivos y fallback a texto). La tarjeta muestra una **burbuja con la foto de perfil** del usuario (descargada vía Baileys; si no tiene foto o falla, muestra su inicial o un icono):

- `#registro` en privado → flujo guiado: pregunta el nombre, luego la edad y guarda el perfil (escribí `cancelar` para salir).
- `#registro <nombre> <edad>` → registro o actualización directa (funciona en grupo o privado). Ejemplo: `#registro Juan Pérez 25`.
- `#perfil` → muestra nombre, edad y fecha de registro.
- Cada vez que un usuario escribe al bot por privado se guarda su chat privado en `registro.json` (`dm`) para que, cuando se agregue la ciudad, solo quienes iniciaron el privado puedan recibir el aviso diario del clima o consultarlo por privado.
- El perfil ya reserva el campo `city` para la próxima etapa (ciudad + clima).

## Activar / desactivar funciones (`#enable` / `#disable`)

Sistema de interruptores por **grupo** o **global** (todo el bot) con selección mediante **listas** interactivas y banner (`media/features.jpg`):

- `#enable` → abre la lista de categorías para activar funciones en el grupo actual (admin o dueño).
- `#disable` → abre la lista para desactivar funciones en el grupo actual.
- `#enable global` / `#disable global` → listas con alcance global (solo el dueño, desde el bot principal).
- `#features` → tarjeta con el estado de funciones desactivadas en el grupo y globalmente.
- También se puede escribir directo: `#disable youtube`, `#enable youtube global`, `#disable tools-simple grupo`, `#enable cat tools group` (abre la lista de esa categoría).
- Cada categoría muestra sus plugins/funciones con estado ✅/❌ y descripción de comandos; al elegir una se activa o desactiva y se confirma con la misma imagen.
- Los plugins/funciones desactivados **no ejecutan comandos ni hooks** (por ejemplo, desactivar `welcome` apaga bienvenidas; `autofeatures` apaga auto-descarga/sticker/IA; `youtube` apaga `#play`, `#yta`, etc.) y los globales afectan también a los subbots.
- Los plugins de dueño (`update`, `subbots`, `mode`, `$`) y el propio `features` están protegidos y no aparecen en la lista.
- El estado se guarda en `features.json` (fuera de git).

## Advertencias para miembros (warns)

Sistema de moderación para grupos; los datos se guardan por grupo y miembro en `warns.json`.

| Comando | Qué hace |
| --- | --- |
| `#warn @miembro [motivo]` | Agrega una advertencia (también responde al mensaje del miembro con `#warn motivo`) |
| `#warns [@miembro]` | Muestra las advertencias de un miembro (cada uno puede ver las suyas; admins/owner las de todos) |
| `#unwarn @miembro` | Quita la última advertencia |
| `#clearwarns @miembro` | Borra todas las advertencias del miembro |

- Solo administradores del grupo o el dueño pueden advertir/quitar advertencias.
- No se puede advertir al bot, al dueño, a uno mismo ni (salvo el dueño) a administradores/superadmins.
- Al alcanzar el límite (por defecto **3**), el bot expulsa al miembro si es administrador del grupo; si no lo es, avisa que no pudo expulsarlo. Las advertencias se limpian al expulsar.
- Configurable en `takashi.json`:

```json
"warns": { "limit": 3, "action": "kick" }
```

`action: "kick"` expulsa al llegar al límite; podés poner `"none"` para solo avisar sin expulsar.

## Clima con Google Weather (`#clima`)

`#clima` usa la librería portada de **Google Weather** (`lib/google-weather.js`, adaptada del gist de `ayashiiiyo`), sin API key:

- `#clima <ciudad>` → clima actual + próximas 6 horas + próximos 5 días (incluye alertas si las hay).
- `#clima <ciudad> ahora` → solo condiciones actuales.
- `#clima <ciudad> horas` → próximas 12 horas.
- `#clima <ciudad> días` → próximos 7 días.
- Sin ciudad usa **Buenos Aires** por defecto. Si Google Weather falla, cae automáticamente a wttr.in.

## Pinterest (búsqueda y descarga en álbum)

- `#pinterest <búsqueda>` (o `#pin <búsqueda>`): consulta Pinterest y envía hasta **6 imágenes** juntas en un **álbum** de WhatsApp (configurable con `pinterest.albumCount`, de 2 a 10). Así no se mandan varios mensajes sueltos.
- `#pinterest <enlace>` o `#pindl <enlace>`: descarga la imagen del pin (acepta URLs `pinterest.com/pin/...`, con slug `...--123...` y enlaces cortos `pin.it`). Si el pin es un video, envía su miniatura.
- En subbots respeta la política y límites de descargas (`subbots.downloadPolicy` / `subbots.downloads`).

> Las instrucciones antiguas basadas en `takashi-bot` se conservan más abajo como referencia histórica del host anterior.

---

## Requisitos

1. Una computadora o servidor Linux **x86\_64** (Intel/AMD de 64 bits).
2. Un número de WhatsApp para el bot. Usa un número que puedas abrir en un teléfono, porque lo vincularás en el paso 5.
3. Estas bibliotecas del sistema: libsodium, OpenSSL, zlib y SQLite. La mayoría de los servidores ya las tienen. En Debian/Ubuntu, si falta alguna, instálalas con:

```sh
sudo apt update
sudo apt install -y libsodium23 libssl3 zlib1g libsqlite3-0
```

Los nombres de los paquetes pueden variar según la versión. Si `apt` no encuentra un paquete, busca el nombre de esa biblioteca para tu versión o prueba a ejecutar el bot directamente: puede que ya funcione.

> **Importante:** el binario `takashi-bot` es solo para **x86\_64**. No funciona en ARM (Raspberry Pi, teléfonos Android) ni en Windows.

---

## Paso 1 — Descargar el bot

Descarga estos archivos de este repositorio (o clónalo):

- `takashi-bot` — el programa del bot
- `plugins/` — los comandos del bot (traducidos al español)
- `scraper/` — archivos auxiliares para los comandos de TikTok/YouTube
- `media/` — imagen del menú
- `takashi.example.json` — archivo de configuración de ejemplo

Pon todo en **una sola carpeta**, así:

```text
takashi/
  takashi-bot
  takashi.json
  takashi.example.json
  plugins/
  scraper/
  media/
```

Mantén las carpetas junto a `takashi-bot`. No muevas `plugins/`, `scraper/` ni `media/` a otro lugar.

---

## Paso 2 — Hacer el bot ejecutable

Abre una terminal **dentro de la carpeta del bot** y ejecuta:

```sh
chmod +x takashi-bot
```

Solo se hace una vez. Si te lo saltas, Linux dirá "Permission denied" al intentar iniciarlo.

---

## Paso 3 — Crear tu archivo de configuración

Copia el ejemplo:

```sh
cp takashi.example.json takashi.json
```

Abre `takashi.json` con cualquier editor de texto. En esta versión ya viene configurado:

```json
{
  "bot": {
    "name": "Jane Doe Assistant",
    "number": "5218111234567",
    "version": "1.0.0"
  },
  "owner": {
    "name": "Owner",
    "number": "5218111234568",
    "extra": [],
    "email": "owner@example.com",
    "location": "Argentina"
  },
  "pairing": {
    "mode": "code",
    "number": "5218111234567"
  },
  "prefix": ["#"],
  "logLevel": "warn",
  "pluginsDir": "plugins",
  "dbPath": "takashi-state.sqlite",
  "features": {
    "autoRead": true,
    "history": true
  }
}
```

Cambia solamente esto:

| Cambia esto | Por esto |
| --- | --- |
| `bot.number` | El número de WhatsApp del bot |
| `pairing.number` | **El mismo** número del bot otra vez |
| `owner.number` | **Tu** número de WhatsApp (el dueño) |
| `owner.name` | Tu nombre (aparece en la tarjeta de contacto de `#owner`) |
| `bot.name` | El nombre del bot, si quieres cambiarlo |

Reglas para los números de teléfono:

- Escribe primero el código de país. Ejemplo Argentina: `54` + número.
- **Sin** signo `+`, **sin** espacios, **sin** guiones.
- Correcto: `5491112345678`
- Incorrecto: `+54 911-6443-1320`

Deja todo lo demás igual. No borres comas ni corchetes: si el JSON queda mal, el bot se negará a arrancar y mostrará `CONFIG-ERROR`. Eso significa: revisa `takashi.json` de nuevo.

**Mantén `takashi.json` en privado.** Contiene tus números de teléfono. Nunca lo subas a un sitio público.

---

## Paso 4 — Iniciar el bot

Siguiendo dentro de la carpeta, ejecuta:

```sh
./takashi-bot
```

Deja esta terminal abierta. El bot ahora espera ser vinculado a WhatsApp.

---

## Paso 5 — Vincular WhatsApp (código de emparejamiento)

1. El bot imprime un **código de vinculación** en la terminal.
2. En el teléfono con el **número del bot**, abre WhatsApp.
3. Ve a **Ajustes → Dispositivos vinculados → Vincular un dispositivo**.
4. Elige **Vincular con número de teléfono**.
5. Escribe el código de la terminal.

Espera unos segundos. Cuando conecte, el bot está activo. Solo se vincula **una vez**: el acceso se guarda en `takashi-state.sqlite`, así que la próxima vez arranca solo.

**Protege `takashi-state.sqlite` como una contraseña.** Quien tenga ese archivo puede hacerse pasar por tu bot. Nunca lo compartas.

---

## Paso 6 — Probarlo

Desde **tu propio número** (el del dueño), envía al bot:

```text
#ping
```

Debe responder con su tiempo de respuesta. Luego prueba:

```text
#menu
```

Deberías recibir el menú con la imagen en español. Si ambos funcionan, ¡listo! 🎉

Los comandos empiezan con `#` en esta versión. Algunos para probar:

| Comando | Qué hace |
| --- | --- |
| `#ping` | Comprueba que el bot responde y sus estadísticas |
| `#menu` | Muestra el menú por categorías |
| `#allmenu` | Muestra todos los comandos en un solo mensaje |
| `#owner` | Envía la tarjeta de contacto del dueño |
| `#ttdl <enlace>` | Descarga video/foto de TikTok sin marca de agua + MP3 |
| `#play <canción>` | Busca en YouTube y envía el audio |
| `#yta <enlace>` | Descarga audio de YouTube |
| `#ytv <enlace>` | Descarga video de YouTube |
| `#s` / `#sticker` / `#sa` | Responde a una imagen/GIF/video corto para hacer un sticker (los videos de hasta 10 s llevan sonido en el host Baileys) |
| `#subbots` / `#subbot` | Panel y administración de subbots (solo dueño) |
| `#autodownload` / `#autosticker` / `#autoia` | Automatizaciones por chat (en grupos: admin; en privado: dueño) |
| `#warn` / `#warns` / `#unwarn` | Advertencias para miembros del grupo |
| `#waifu` / `#neko` / `#loli` / `#tomboy` / `#femboy` / `#animefoto` | Imágenes aleatorias de anime por categoría con botón **⏭️ Siguiente** (`#menu anime` también muestra una imagen aleatoria con ese botón) |
| `#clima <ciudad> [ahora\|horas\|días]` | Clima actual, próximas horas y pronóstico de días con **Google Weather** (sin API key) |
| `#pinterest <búsqueda>` | Busca imágenes en Pinterest y las envía juntas en un **álbum** (sin spam de mensajes) |
| `#pinterest <enlace>` / `#pindl <enlace>` | Descarga la imagen de un pin de Pinterest (también acepta enlaces `pin.it`) |
| `#tools1500 [grupo]` | Ayuda de las 1602 herramientas simples portadas de Deluxe Assistant (`.newbot/case.js`) |
| `#registro` / `#perfil` | Registro básico de usuario: nombre y edad (guía paso a paso en privado o directo con `#registro Nombre Edad`) |
| `#enable` / `#disable` | Activar o desactivar funciones del bot por **lista**, con alcance **grupo** o **global** (admin/dueño) |
| `#features` | Ver el estado de funciones desactivadas en el grupo y globalmente |
| `#groupinfo` | Muestra información del grupo (dentro de un grupo) |

Escribe `#menu <comando>` para ver la ayuda de un comando, por ejemplo `#menu ping`.

---

## Agregar o quitar plugins

Los plugins son los archivos `.js` dentro de `plugins/`.

- **Agregar:** copia el archivo `.js` a `plugins/`. El bot lo detecta en unos 2 segundos, sin reiniciar.
- **Quitar:** borra el archivo de `plugins/` o cámbiale el nombre para que no termine en `.js`.
- **Modificar:** edita el archivo y guárdalo. El bot lo recarga automáticamente.

⚠️ **Instala únicamente plugins de personas en las que confíes por completo.** Un plugin corre dentro del bot con permisos totales: puede leer tu configuración y ejecutar comandos en tu servidor. Un plugin malicioso puede tomar el control del bot y de la máquina. Ante la duda, no lo instales.

### Subir archivos y generar enlaces: `#upload`

Responde a una imagen, video, audio, sticker o documento con `#upload` (o `#subir`) y el bot lo sube a **Kadokun Cloud** (`cloud.kadokun.tech`), devolviendo un enlace directo con botones para **copiar** y **abrir**.

- `#upload` — enlace permanente (por defecto).
- `#upload 1h` / `#upload 1d` / `#upload 7d` / `#upload 30d` / `#upload perm` — elige caducidad.
- Límite: 100 MB por archivo. Los archivos ≤ 20 MB se guardan en Telegram y los más grandes en VPS del servicio.
- Requiere `curl` en el servidor para archivos grandes (para los pequeños usa `fetch` si no está). Para instalarlo: `sudo apt install curl`.

---

## Mantener el bot siempre activo (systemd, opcional)

Si cierras la terminal, el bot se detiene. En un servidor usa systemd para que corra siempre y se reinicie solo.

1. Coloca la carpeta en `/opt/takashi`.
2. Crea `/etc/systemd/system/takashi.service`:

```ini
[Unit]
Description=Jane Doe Assistant (WhatsApp bot)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/takashi
ExecStart=/usr/bin/node /opt/takashi/index.js
Restart=on-failure
RestartSec=3
MemoryMax=256M

[Install]
WantedBy=multi-user.target
```

3. Actívalo:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now takashi
```

4. Revisa el estado y los registros:

```sh
systemctl status takashi
journalctl -u takashi -f
```

Vincula el bot una vez en primer plano (pasos 4–5) **antes** de usar systemd, para poder ver el código de vinculación.

Nunca ejecutes dos copias del bot con el mismo acceso al mismo tiempo: WhatsApp puede desvincular la sesión.

## Sin reiniciar desde el servidor

Con `node index.js` (o `npm start`) el proceso de Node se queda vivo como superproceso:

- **`#update`** reemplaza el binario y pide reinicio con código 3; el superproceso lo relanza automáticamente en ~1 segundo.
- Si el binario falla, el superproceso lo reintenta hasta 3 veces antes de detenerse.
- **Plugins nuevos o modificados** en `plugins/` los recarga el propio `takashi-bot` (hot reload nativo en ~2 segundos); no hace falta reiniciar el servidor ni tocar `index.js`.

Solo despliega la carpeta desde GitHub (incluyendo `plugins/` y `index.js`) y todo se aplica solo.

---

## Actualizar

### Desde el chat (recomendado): `#update`

Solo lo puede usar el dueño. Muestra una tarjeta con el estado, la versión, el commit instalado y el último commit (fecha, autor y descripción), y lo que exactamente se reemplaza:

- **✅ Actualizar** → descarga el proyecto completo desde GitHub (binario `takashi-bot`, `plugins/`, `scraper/`, `media/`, `index.js` y `bin/ffmpeg`), valida el binario, guarda respaldos (`takashi-bot.bak` y `plugins.bak`) e instala todo. Si arrancaste con `node index.js` (o `npm start`), el supervisor relanza `takashi-bot` automáticamente sin matar el proceso del panel.
- **⏭️ Omitir** → recuerda la versión omitida en `update-state.json` para no volver a recordártela.
- **🔄 Verificar** → vuelve a consultar GitHub.

Subcomandos: `#update estado`, `#update check`, `#update forzar`, `#update confirm <sha>` y `#update skip <sha>`.

Tu `takashi.json`, `takashi-state.sqlite`, `session/` y `update-state.json` **no se tocan**. Los plugins del repositorio sí se actualizan (se respalda la carpeta anterior en `plugins.bak/`). Para volver a la versión anterior, restaura `takashi-bot.bak` sobre `takashi-bot` y `plugins.bak/` sobre `plugins/`.

> El repositorio por defecto es `Deluxe-Kenis/Jane-Doe-Assistant` (rama `main`). Puedes cambiarlo añadiendo `"update": { "repo": "usuario/repositorio" }` a `takashi.json`.

### Manual

1. Descarga el nuevo `takashi-bot`.
2. Detén el bot (`Ctrl+C` o `sudo systemctl stop takashi`).
3. Reemplaza el archivo `takashi-bot`. Tu `takashi.json`, la sesión y los plugins no se tocan.
4. Vuelve a iniciarlo.

Para volver a la versión anterior, solo coloca de nuevo el binario viejo. Es buena idea guardar copias de seguridad de `takashi-bot`, `takashi.json`, `takashi-state.sqlite` y `plugins/`.

---

## Solución de problemas

**"Permission denied" al iniciar** — Te saltaste el paso 2. Ejecuta `chmod +x takashi-bot`.

**`CONFIG-ERROR` al arrancar** — `takashi.json` está mal formado. Causas comunes: falta una coma, falta un corchete o se borraron comillas. Compáralo con `takashi.example.json` o empieza desde una copia nueva.

**El código de vinculación no funciona** — Comprueba que `bot.number` y `pairing.number` sean **el mismo** número, en formato internacional, sin `+`, espacios ni guiones. Reinicia el bot para obtener un código nuevo y escríbelo rápido: los códigos caducan.

**El bot arranca pero no responde a `#ping`**

- ¿La terminal o el servicio systemd sigue activo?
- ¿Terminó la vinculación? Mira la salida de la terminal después del paso 5.
- ¿Le estás escribiendo al número del bot y no al tuyo?
- ¿Está en modo privado (self)? El dueño puede cambiarlo con `#public`.

**"No such file or directory" o error de biblioteca faltante** — Falta una biblioteca del sistema. Instala las del apartado "Requisitos". También verifica que estés en Linux x86\_64: este binario no corre en ARM ni en Windows.

**Los stickers de video solo envían una miniatura** — Los stickers animados de video necesitan el programa `ffmpeg-takashi` y `img2webp`/`cwebp`/`gif2webp`/`dwebp`/`cjpeg`/`djpeg`. Sin ellos, los stickers de imagen y GIF siguen funcionando; solo el video cae a la miniatura. Es normal.

**`THUMB-FAIL:exit=8` en el log y las imágenes del menú/banner no se ven** — Es un fallo del comando `ffmpeg` interno del binario (filtro `scale=min(64,iw)` con la coma sin escapar). El proyecto incluye `bin/ffmpeg`, un envoltorio que corrige el argumento; `index.js` lo pone primero en el `PATH` del bot automáticamente. Asegúrate de desplegar la carpeta `bin/` junto con `index.js` y de que `bin/ffmpeg` tenga permiso de ejecución (`chmod +x bin/ffmpeg`).

**Fallan las descargas de TikTok/YouTube** — Usan acceso no oficial y pueden dejar de funcionar si esos sitios cambian algo. Inténtalo más tarde y con otro enlace. Algunos videos (privados, con restricción de edad, en vivo o muy largos) no se pueden descargar.

**El bot fue desvinculado** — Si WhatsApp quita el dispositivo, detén el bot, borra `takashi-state.sqlite`, inícialo y vuelve a vincular (paso 5). Borrar ese archivo significa un acceso nuevo: hazlo solo cuando realmente necesites volver a vincular.

---

## Limitaciones honestas

- El acceso a WhatsApp y YouTube es no oficial: puede cambiar o dejar de funcionar en cualquier momento.
- Los plugins son código de confianza con permisos totales (ver la advertencia más arriba).
- Los stickers animados de video requieren las herramientas de conversión WebP indicadas.

---

## Licencia

Takashi se publica bajo la Licencia MIT. Consulta el archivo `LICENSE` para el texto completo.

Los componentes de terceros conservan sus propias licencias: MBJS/libmochiberry de Afrizal "Gryzzlay" y los colaboradores de Mochi-Berry, y zapo-js para la biblioteca del protocolo de WhatsApp.

---

## Comandos incluidos (traducidos)

- **General:** `#menu`, `#help`, `#allmenu`, `#upload`, `#subir`
- **Información:** `#ping`, `#speed`, `#goalcmd`, `#owner`, `#creator`
- **Grupo:** `#welcome` / `#bienvenida`, `#goodbye` / `#despedida`, `#setwelcome`, `#setgoodbye`, `#saludar`, `#testwelcome` / `#testbienvenida`, `#testgoodbye` / `#testdespedida`, `#antilink`, `#tagall` / `#todos`, `#tagadmins`, `#linkgrupo` / `#link`, `#reglas`, `#kick`, `#promote`, `#demote`, `#add`, `#groupinfo`, `#ginfo`
- El canvas de **bienvenida/despedida** y `#testwelcome` / `#testgoodbye` muestra una burbuja con la **foto de perfil** del miembro (o su inicial si no tiene foto).
- **Logos:** `#logos` (lista), `#matrix`, `#candy`, `#crystal`, `#chrome`, `#neon`, `#blue3d`, `#marble`, `#pearl`, `#glass`, `#reflect`, `#thunder`, `#pokemon`, `#naruto`, `#metal`, `#shadow` (TextPro), `#comic`, `#dball`, `#silver`, `#eneon`, `#glitch`, `#pavement` (Ephoto360)
- **Anime:** `#anime <nombre>`, `#animeinfo <slug>`, `#animeeps <slug> [página]`, `#animeep <slug> <ep>`, `#animelatest`, `#jkanime <nombre>`, `#jkep <slug> <ep>`
- **Juegos:** `#ppt`, `#adivina`, `#ahorcado`, `#trivia`, `#verdad`, `#reto`, `#8ball`, `#ship`, `#sorteo`
- **Descargas:** `#ttdl`, `#tiktok`, `#tt`, `#yta`, `#ytmp3`, `#ytv`, `#ytmp4`, `#play`, `#ytplay`, `#ytsearch`, `#wall` / `#wallpaper` (fondos 1080p)
- **Herramientas:** `#google` / `#buscar`, `#wiki`, `#imdb`, `#letra`, `#libros`, `#noticias`, `#significado`, `#ssweb` / `#ss`, `#translate` / `#tr`, `#qr`, `#shorturl` / `#short`, `#tempmail`, `#inbox`, `#clima`, `#ip`, `#calc`, `#password`, `#coin`, `#dado`, `#github`, `#crypto`, `#cambio`, `#dolar`, `#meme`, `#cat` / `#gato`, `#dog` / `#perro`, `#imgsearch` / `#imagenes`
- **IA:** `#ai` / `#ia`, `#code`, `#resumir`, `#explica`, `#corregir`, `#redactar`, `#email`, `#poema`, `#cuento`, `#chiste`, `#ideas`, `#consejo`, `#debate`, `#receta`, `#rutina`, `#viaje`, `#examen`, `#resolver`, `#negocio`, `#historia`, `#resena`, `#guion`, `#titulos`, `#prompt`, `#traducir`, `#img` / `#imagen`, `#realista`, `#animepic`, `#arte`, `#logo`, `#avatar`, `#pixelart`, `#wallai`, `#stickerai`
- **Stickers:** `#s`, `#sticker`
- **Dueño:** `#update` (con botones de confirmar/omitir)
- **Dueño (ocultos):** `#self`, `#public`, `#gconly`, `#pconly`, `#mode`, `$ <comando>`
