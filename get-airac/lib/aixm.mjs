/**
 * Data set En-route del AIP de ENAIRE (AIXM 5).
 *
 * El AIP publica los tramos de aerovia en XML: designador de la aerovia, punto
 * inicial y final, y limites inferior/superior en FL. De ahi salen los niveles
 * que se escriben en el campo `route` de vFPC y la lista de puntos publicados.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const AIP = "https://aip.enaire.es/AIP/";
const DATASETS = AIP + "DatosDigitales-es.html";

/** Busca en el AIP el nombre del fichero En-route vigente. */
export async function enrouteFile() {
  const res = await fetch(DATASETS);
  if (!res.ok) throw new Error(`DatosDigitales del AIP: HTTP ${res.status}`);
  const html = await res.text();
  const m = html.match(/contenido_Datasets\/(LE_Amdt_[^"]*AIP_DS_FULL_EnRoute\.xml)/);
  if (!m) throw new Error("no se encontro el conjunto En-route en el AIP de ENAIRE");
  return m[1];
}

/** Descarga (o reutiliza) el XML En-route y devuelve su ruta local. */
export async function ensureEnroute({ cache, offline = false, refresh = false } = {}) {
  mkdirSync(cache, { recursive: true });
  if (offline) {
    const cached = (() => {
      try {
        return readFileSync(join(cache, ".enroute"), "utf8").trim();
      } catch {
        return "";
      }
    })();
    if (cached && existsSync(join(cache, cached))) return join(cache, cached);
    const any = readdirSync(cache).find((f) => /AIP_DS_FULL_EnRoute\.xml$/.test(f));
    if (!any) throw new Error(`no hay data set En-route en ${cache} y estas en --offline`);
    return join(cache, any);
  }
  const file = await enrouteFile();
  const dest = join(cache, file);
  if (!existsSync(dest) || refresh) {
    console.log(`Descargando ${file} (AIP En-route)...`);
    const res = await fetch(AIP + "contenido_Datasets/" + file);
    if (!res.ok) throw new Error(`descarga del En-route: HTTP ${res.status}`);
    writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  }
  writeFileSync(join(cache, ".enroute"), file + "\n");
  return dest;
}

export function readEnroute(path) {
  const xml = readFileSync(path, "utf8");
  const points = new Map(); // id -> designador
  const routes = new Map(); // id -> aerovia

  for (const kind of ["DesignatedPoint", "Navaid"]) {
    for (const block of xml.match(new RegExp(`<aixm:${kind} [^]*?</aixm:${kind}>`, "g")) ?? []) {
      const id = (block.match(/gml:id="uuid\.([0-9a-f-]+)"/) ?? [])[1];
      const designator = (block.match(/<aixm:designator>([^<]+)<\/aixm:designator>/) ?? [])[1];
      if (id && designator) points.set(id, designator.trim());
    }
  }
  for (const block of xml.match(/<aixm:Route [^]*?<\/aixm:Route>/g) ?? []) {
    const id = (block.match(/gml:id="uuid\.([0-9a-f-]+)"/) ?? [])[1];
    const name = (block.match(/<aixm:name>([^<]+)<\/aixm:name>/) ?? [])[1];
    if (id && name) routes.set(id, name.trim());
  }

  const segments = [];
  for (const block of xml.match(/<aixm:RouteSegment [^]*?<\/aixm:RouteSegment>/g) ?? []) {
    const hrefs = [...block.matchAll(/pointChoice_[A-Za-z]+ xlink:href="urn:uuid:([0-9a-f-]+)"/g)].map((m) => m[1]);
    const airwayId = (block.match(/<aixm:routeFormed xlink:href="urn:uuid:([0-9a-f-]+)"/) ?? [])[1];
    if (hrefs.length < 2 || !airwayId) continue;
    const airway = routes.get(airwayId);
    const from = points.get(hrefs[0]);
    const to = points.get(hrefs[1]);
    if (!airway || !from || !to) continue;
    const upper = (block.match(/<aixm:upperLimit uom="FL">([0-9]+)</) ?? [])[1];
    const lower = (block.match(/<aixm:lowerLimit uom="FL">([0-9]+)</) ?? [])[1];
    const length = (block.match(/<aixm:length uom="NM">([0-9.]+)</) ?? [])[1];
    segments.push({
      airway,
      from,
      to,
      minFL: lower ? +lower : null,
      maxFL: upper ? +upper : null,
      lengthNM: length ? Math.round(+length) : null,
    });
  }
  return { points, routes, segments };
}

/** Carga el En-route (descargando si hace falta) y lo deja listo para consultas. */
export async function loadEnroute(opts = {}) {
  const path = await ensureEnroute(opts);
  const data = readEnroute(path);
  const file = path.split(/[\\/]/).pop();
  const byPoint = (point) =>
    data.segments.filter((s) => s.from === point || s.to === point).map((s) => ({ ...s, direction: s.from === point ? "out" : "in" }));
  return { ...data, path, file, byPoint };
}

/** Las fuentes vFPC usan a veces el designador alto (UN851) y el AIP el base (N851). */
export const normAirway = (a) => a.replace(/^U([A-Z][0-9]+)$/, "$1");
