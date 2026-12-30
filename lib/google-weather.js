// Clima de Google (superficie invitada de Wear OS), adaptado del gist de ayashiiiyo:
// https://gist.github.com/ayashiiiyo/f89bbff63fa52b59ce533339aa44aea6
// Sin API key; usa el fetch del host (compatible MBJS) y etiquetas en español.
const UA = "Dalvik/2.1.0 (Linux; U; Android 13; Wear OS)";
const CONDITIONS = {
  0: ["UNKNOWN", "Desconocido"],
  1: ["CLEAR", "Despejado"],
  2: ["CLOUDY", "Nublado"],
  3: ["FOG", "Niebla"],
  4: ["HEAVY_RAIN", "Lluvia fuerte"],
  5: ["HEAVY_SNOW", "Nieve fuerte"],
  6: ["RAIN", "Lluvia"],
  7: ["SNOW", "Nieve"],
  8: ["SUNNY", "Mayormente soleado"],
  9: ["THUNDERSTORM", "Tormenta eléctrica"],
  10: ["SLEET", "Aguanieve"],
  11: ["LIGHT_SNOW", "Nieve ligera"],
  12: ["LIGHT_RAIN", "Lluvia ligera"],
  13: ["MIST", "Bruma"],
  14: ["PARTLY_CLOUDY", "Parcialmente nublado"],
  15: ["WINDY", "Ventoso"]
};

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function condition(code, language = "es") {
  const entry = CONDITIONS[code] || CONDITIONS[0];
  return { code, type: entry[0], label: language === "en" ? entry[0] : entry[1] };
}
function toC(fahrenheit) {
  return Math.round(((fahrenheit - 32) * 5) / 9 * 10) / 10;
}
function varint(value) {
  const bytes = [];
  let rest = value;
  do {
    let byte = rest % 128;
    rest = Math.floor(rest / 128);
    if (rest > 0) byte += 128;
    bytes.push(byte);
  } while (rest > 0);
  return bytes;
}
function tag(field, wire) {
  return varint(field * 8 + wire);
}
function floatField(field, value) {
  const buffer = new ArrayBuffer(4);
  new DataView(buffer).setFloat32(0, value, true);
  return [...tag(field, 5), ...new Uint8Array(buffer)];
}
function boolField(field, value) {
  return [...tag(field, 0), ...varint(value ? 1 : 0)];
}
function bytesField(field, bytes) {
  return [...tag(field, 2), ...varint(bytes.length), ...bytes];
}
function stringField(field, value) {
  return bytesField(field, [...new TextEncoder().encode(value)]);
}
function buildRequest(latitude, longitude, language) {
  const location = [...floatField(1, latitude), ...floatField(2, longitude)];
  const request = [
    ...bytesField(1, location),
    ...boolField(2, true),
    ...boolField(3, true),
    ...boolField(4, true),
    ...boolField(5, true),
    ...boolField(6, true),
    ...boolField(7, false),
    ...stringField(8, language),
    ...boolField(12, true)
  ];
  return Buffer.from(request).toString("base64url");
}
function readVarint(bytes, state) {
  let result = 0;
  let shift = 0;
  while (state.index < bytes.length) {
    const byte = bytes[state.index++];
    result += (byte % 128) * 2 ** shift;
    if (byte < 128) return result;
    shift += 7;
  }
  fail("GOOGLE_WEATHER_PARSE_FAILED", "varint protobuf truncado");
}
function parseMessage(bytes) {
  const fields = [];
  const state = { index: 0 };
  while (state.index < bytes.length) {
    const key = readVarint(bytes, state);
    const field = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === 0) {
      fields.push([field, readVarint(bytes, state)]);
    } else if (wire === 5) {
      const view = new DataView(bytes.buffer, bytes.byteOffset + state.index, 4);
      fields.push([field, view.getFloat32(0, true)]);
      state.index += 4;
    } else if (wire === 1) {
      const view = new DataView(bytes.buffer, bytes.byteOffset + state.index, 8);
      fields.push([field, Number(view.getBigInt64(0, true))]);
      state.index += 8;
    } else if (wire === 2) {
      const length = readVarint(bytes, state);
      fields.push([field, bytes.subarray(state.index, state.index + length)]);
      state.index += length;
    } else {
      fail("GOOGLE_WEATHER_PARSE_FAILED", "tipo de protobuf no soportado: " + wire);
    }
  }
  return fields;
}
function first(fields, number) {
  return fields.find(([field]) => field === number)?.[1];
}
function all(fields, number) {
  return fields.filter(([field]) => field === number).map(([, value]) => value);
}
function asText(bytes) {
  return bytes ? new TextDecoder().decode(bytes) : null;
}
function parsePoint(bytes, language) {
  const fields = parseMessage(bytes);
  const temperatureF = first(fields, 1);
  return {
    temperatureF,
    temperatureC: temperatureF === undefined ? null : toC(temperatureF),
    condition: condition(first(fields, 4) ?? 0, language),
    precipitationChance: first(fields, 6) ?? null,
    uvIndex: first(fields, 8) ?? null,
    updatedAt: first(fields, 7) ? new Date(first(fields, 7) * 1000).toISOString() : null
  };
}
function parseAlert(bytes) {
  if (!bytes) return null;
  const fields = parseMessage(bytes);
  const detail = first(fields, 3) ? parseMessage(first(fields, 3)) : [];
  return {
    title: asText(first(fields, 1)),
    summary: asText(first(fields, 2)),
    source: asText(first(fields, 4)),
    detail: detail.length ? {
      timestamp: first(detail, 1) ? new Date(first(detail, 1) * 1000).toISOString() : null,
      headline: asText(first(detail, 2)),
      description: asText(first(detail, 3)),
      instruction: asText(first(detail, 4))
    } : null
  };
}
function checkCoordinates(latitude, longitude) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    fail("INVALID_COORDINATES", "coordenadas inválidas: " + latitude + ", " + longitude);
  }
}
async function httpGet(fetchImpl, signal, url, { timeoutMs = 25000, maxBytes = 2 * 1024 * 1024, headers = {}, accept = "text/html,application/json" } = {}) {
  const res = await fetchImpl(url, {
    signal,
    maxBytes,
    timeoutMs,
    headers: { "user-agent": UA, accept, ...headers }
  });
  if (!res.ok) {
    const err = Object.assign(new Error("HTTP " + res.status), { status: res.status });
    throw err;
  }
  return res;
}
export async function weather(fetchImpl, signal, latitude, longitude, options = {}) {
  checkCoordinates(latitude, longitude);
  const language = options.language || "es";
  const query = buildRequest(latitude, longitude, language);
  let res;
  try {
    res = await fetchImpl("https://www.google.com/clockwork/weather?q=" + query, {
      signal,
      maxBytes: 2 * 1024 * 1024,
      timeoutMs: 25000,
      headers: { "user-agent": UA }
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    fail("GOOGLE_WEATHER_FAILED", "no se pudo conectar con Google Weather: " + (e?.message || e));
  }
  if (res.status === 429) fail("GOOGLE_WEATHER_GATED", "Google limitó la consulta temporalmente (429); probá en unos minutos");
  if (!res.ok) fail("GOOGLE_WEATHER_FAILED", "Google Weather respondió HTTP " + res.status);
  const bytes = res.bytes && res.bytes.length ? res.bytes : new Uint8Array(0);
  if (!bytes.length) fail("GOOGLE_WEATHER_EMPTY", "Google Weather devolvió una respuesta vacía");
  const top = parseMessage(bytes);
  const forecast = first(top, 2) ? parseMessage(first(top, 2)) : [];
  const dailyStart = first(forecast, 1);
  const hourlyMessage = first(forecast, 3) ? parseMessage(first(forecast, 3)) : [];
  const hourlyStart = first(hourlyMessage, 1);
  const provider = first(top, 3) ? asText(first(parseMessage(first(top, 3)), 2)) : null;
  return {
    location: { latitude, longitude },
    provider,
    current: first(top, 1) ? parsePoint(first(top, 1), language) : null,
    hourly: all(hourlyMessage, 2).map((entry, index) => ({
      time: hourlyStart ? new Date((hourlyStart + index * 3600) * 1000).toISOString() : null,
      ...parsePoint(entry, language)
    })),
    daily: all(forecast, 2).map((entry, index) => {
      const fields = parseMessage(entry);
      const highF = first(fields, 2);
      const lowF = first(fields, 3);
      return {
        date: dailyStart ? new Date((dailyStart + index * 86400) * 1000).toISOString().slice(0, 10) : null,
        condition: condition(first(fields, 1) ?? 0, language),
        highF,
        highC: highF === undefined ? null : toC(highF),
        lowF,
        lowC: lowF === undefined ? null : toC(lowF),
        precipitationChance: first(fields, 4) ?? null,
        maxUvIndex: first(fields, 7) ?? null
      };
    }),
    alert: parseAlert(first(top, 4))
  };
}
export const current = async (fetchImpl, signal, latitude, longitude, options) => (await weather(fetchImpl, signal, latitude, longitude, options)).current;
export const hourly = async (fetchImpl, signal, latitude, longitude, options) => (await weather(fetchImpl, signal, latitude, longitude, options)).hourly;
export const daily = async (fetchImpl, signal, latitude, longitude, options) => (await weather(fetchImpl, signal, latitude, longitude, options)).daily;

export async function searchLocation(fetchImpl, signal, query, options = {}) {
  const language = options.language || "es";
  const prefix = language === "en" ? "weather" : "clima";
  const url = "https://suggestqueries.google.com/complete/search?client=chrome&hl=" + encodeURIComponent(language)
    + "&gl=" + encodeURIComponent(options.country || "AR")
    + "&ie=utf-8&oe=utf-8&q=" + encodeURIComponent(prefix + " " + query);
  const res = await httpGet(fetchImpl, signal, url, { accept: "application/json" });
  const data = JSON.parse(await res.text());
  const suggestions = Array.isArray(data?.[1]) ? data[1] : [];
  return suggestions.map((item) => String(item).replace(/^(?:cuaca|clima|weather)\s+/i, "")).filter(Boolean);
}

async function embedPlace(fetchImpl, signal, query, language) {
  const url = "https://maps.google.com/maps?q=" + encodeURIComponent(query) + "&hl=" + encodeURIComponent(language) + "&z=12&output=embed";
  const res = await httpGet(fetchImpl, signal, url, { timeoutMs: 20000, maxBytes: 2 * 1024 * 1024 });
  return await res.text();
}

export async function geocode(fetchImpl, signal, place, options = {}) {
  const language = options.language || "es";
  const html = await embedPlace(fetchImpl, signal, place, language);
  const match = html.match(/\["0x[0-9a-f]+:0x[0-9a-f]+","((?:[^"\\]|\\.)*)",\[(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\]\]/i);
  if (!match) fail("LOCATION_NOT_FOUND", "No se encontró la ubicación: " + place);
  return { name: JSON.parse(`"${match[1]}"`), latitude: Number(match[2]), longitude: Number(match[3]) };
}

export async function reverseGeocode(fetchImpl, signal, latitude, longitude, options = {}) {
  checkCoordinates(latitude, longitude);
  const language = options.language || "es";
  const html = await embedPlace(fetchImpl, signal, latitude + "," + longitude, language);
  const match = html.match(/\["0x[0-9a-f]+:0x[0-9a-f]+","((?:[^"\\]|\\.)*)",\[(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\]\]/i)
    || html.match(/"([A-Z0-9]{4}\+[A-Z0-9]{2,3} (?:[^"\\]|\\.)*)"/);
  if (!match) fail("LOCATION_NOT_FOUND", "Sin ubicación para " + latitude + ", " + longitude);
  return { name: JSON.parse(`"${match[1]}"`), latitude, longitude };
}

export async function weatherByCity(fetchImpl, signal, place, options = {}) {
  const location = await geocode(fetchImpl, signal, place, options);
  const result = await weather(fetchImpl, signal, location.latitude, location.longitude, options);
  return { ...result, location };
}

export default { weather, current, hourly, daily, searchLocation, geocode, reverseGeocode, weatherByCity };
