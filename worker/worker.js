// Adaptador para el DLL vFPC 3.7.2.0 (UK), que pide siempre:
//   GET {base_url}airport?icao=LEMD        (uno)
//   GET {base_url}airport?icao=LEMD+LEBB   (varios, unidos por '+')
//   GET {base_url}version
// y para las versiones que usan airport_endpoint/version_endpoint:
//   GET {base_url}airport/LEMD             (objeto, como airport/LEMD estatico)
//   GET {base_url}version
//
// Traduce esas rutas a los ficheros del repo de datos (raw de GitHub):
//   airport?icao=LEMD+LEBB -> airports/LEMD.json + airports/LEBB.json
//   airport/LEMD           -> airports/LEMD.json (objeto)
//   version                -> version.json

const UPSTREAM = 'https://raw.githubusercontent.com/shaeone/vfpc-es-data/main/';
const CACHE_SECONDS = 60;
// Cambia la URL del raw cada minuto: un publish se ve sin esperar a que
// expire una entrada vieja de la cache de Cloudflare/GitHub.
const cacheBust = () => Math.floor(Date.now() / (CACHE_SECONDS * 1000));

function jsonError(message, status) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function jsonBody(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': `public, max-age=${CACHE_SECONDS}`,
    },
  });
}

// "LEMD+LEBB", "LEMD LEBB" o "LEMD,LEBB" -> ["LEMD", "LEBB"]
function parseIcaos(raw) {
  const codes = (raw || '')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((code) => /^[A-Z]{4}$/.test(code));
  return [...new Set(codes)];
}

async function loadAirport(icao) {
  const upstream = await fetch(UPSTREAM + 'airports/' + icao + '.json?v=' + cacheBust(), {
    cf: { cacheTtl: CACHE_SECONDS },
  });
  if (!upstream.ok) return null;
  try {
    const parsed = JSON.parse(await upstream.text());
    // El DLL 3.7.2.0 espera un array raiz; los ficheros son un objeto suelto.
    return Array.isArray(parsed) ? parsed[0] : parsed;
  } catch {
    return null;
  }
}

async function proxyVersion() {
  const upstream = await fetch(UPSTREAM + 'version.json?v=' + cacheBust(), {
    cf: { cacheTtl: CACHE_SECONDS },
  });
  if (!upstream.ok) return jsonError('not found', 404);

  let parsed;
  try {
    parsed = JSON.parse(await upstream.text());
  } catch {
    return jsonError('upstream returned unreadable data', 502);
  }

  // /version NO se envuelve: el plugin busca vfpc_version en la raiz.
  return jsonBody(parsed);
}

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/' || url.pathname === '/health') {
      return new Response('vfpc-es ok\n', { headers: { 'content-type': 'text/plain' } });
    }

    if (url.pathname === '/version') {
      return proxyVersion();
    }

    const pathMatch = url.pathname.match(/^\/airport\/([A-Za-z]{4})\/?$/);
    if (pathMatch) {
      const airport = await loadAirport(pathMatch[1].toUpperCase());
      if (!airport) return jsonError('not found', 404);
      return jsonBody(airport);
    }

    if (url.pathname === '/airport' || url.pathname === '/airport/') {
      const icaos = parseIcaos(url.searchParams.get('icao'));
      if (!icaos.length) return jsonError('icao must be 4 letters', 400);

      const airports = (await Promise.all(icaos.map(loadAirport))).filter(Boolean);
      if (!airports.length) return jsonError('not found', 404);

      return jsonBody(airports);
    }

    return jsonError('not found', 404);
  },
};
