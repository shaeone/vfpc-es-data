// Adaptador para el DLL vFPC 3.7.2.0 (UK), que pide siempre:
//   GET {base_url}airport?icao=LEMD   y   GET {base_url}version
// y NO lee airport_endpoint / version_endpoint del vfpc_config.json.
//
// Traduce esa query al fichero estatico del repo de datos (raw de GitHub):
//   airport?icao=LEMD -> airports/LEMD.json
//   version           -> version.json

const UPSTREAM = 'https://raw.githubusercontent.com/shaeone/vfpc-es-data/main/';
const CACHE_SECONDS = 60;

function jsonError(message, status) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function proxyJson(path, wrapInArray) {
  const upstream = await fetch(UPSTREAM + path, { cf: { cacheTtl: CACHE_SECONDS } });
  if (!upstream.ok) return jsonError('not found', 404);

  // El origen sirve application/octet-stream; el plugin no lo mira, pero asi
  // curl y el navegador lo muestran como JSON.
  const body = await upstream.text();
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return jsonError('upstream returned unreadable data', 502);
  }

  // El DLL 3.7.2.0 espera un array raiz de aerodromos (formato de la API
  // original). Los ficheros del repo son un objeto suelto, asi que se envuelve.
  // /version NO se envuelve: el plugin busca vfpc_version en la raiz.
  const payload = wrapInArray && !Array.isArray(parsed) ? [parsed] : parsed;

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': `public, max-age=${CACHE_SECONDS}`,
    },
  });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/' || url.pathname === '/health') {
      return new Response('vfpc-es ok\n', { headers: { 'content-type': 'text/plain' } });
    }

    if (url.pathname === '/version') {
      return proxyJson('version.json');
    }

    if (url.pathname === '/airport' || url.pathname === '/airport/') {
      const icao = (url.searchParams.get('icao') || '').trim().toUpperCase();
      if (!/^[A-Z]{4}$/.test(icao)) return jsonError('icao must be 4 letters', 400);
      return proxyJson('airports/' + icao + '.json', true);
    }

    return jsonError('not found', 404);
  },
};
