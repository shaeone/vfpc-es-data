/**
 * Visor de mapa de las restricciones.
 *
 * Los JSON del plugin no llevan coordenadas: solo el designador del punto de
 * salida. Este script cruza `airports/*.json` con el data set En-route del AIP
 * (que si trae las posiciones) y escribe un unico HTML autocontenido en
 * `map/vfpc-es-map.html`: se abre con doble clic, sin servidor ni build.
 *
 * Uso:
 *   bun tools/build-map.mjs [--offline]
 *
 * Las coordenadas salen de get-airac/cache (gitignored). Sin cache, el script
 * intenta descargar el En-route del AIP; con --offline falla con un aviso claro.
 */
import { readFileSync, readdirSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { loadEnroute } from "../get-airac/lib/aixm.mjs";

const ROOT = join(import.meta.dir, "..");
const AIRPORTS_DIR = join(ROOT, "airports");
const CACHE = join(ROOT, "get-airac", "cache");
const OUT_DIR = join(ROOT, "map");
const OUT_FILE = join(OUT_DIR, "vfpc-es-map.html");

const offline = process.argv.includes("--offline");

/** Posicion de referencia (ARP) de los aerodromos. Sirve para elegir, en un
 *  punto de salida, el sentido de la aerovia que se aleja del aerodromo. */
const ARP = {
  GCFV: [28.4527, -13.8638], GCHI: [27.8148, -17.8871], GCLA: [28.6265, -17.7556],
  GCLP: [27.9319, -15.3866], GCRR: [28.9455, -13.6052], GCTS: [28.0445, -16.5725],
  GCXO: [28.4828, -16.3417], LEAB: [38.9485, -1.8635], LEAL: [38.2822, -0.5582],
  LEAM: [36.8439, -2.3701], LEAS: [43.5636, -6.0346], LEBA: [37.8420, -4.8489],
  LEBB: [43.3011, -2.9106], LEBG: [42.3576, -3.6208], LEBL: [41.2971, 2.0785],
  LECH: [40.2139, 0.0733], LECO: [43.3021, -8.3773], LEDA: [41.7282, 0.5350],
  LEGE: [41.9046, 2.7618], LEGR: [37.1887, -3.7774], LEGT: [40.2941, -3.7238],
  LEHC: [42.0761, -0.3167], LEIB: [38.8729, 1.3731], LEJR: [36.7446, -6.0601],
  LELC: [37.7750, -0.8124], LELN: [42.5907, -5.6534], LEMD: [40.4934, -3.5722],
  LEMG: [36.6782, -4.5002], LEMH: [39.8626, 4.2187], LEMI: [37.8029, -1.1249],
  LEPA: [39.5517, 2.7388], LEPP: [42.7700, -1.6463], LERI: [37.9511, -1.2303],
  LERJ: [42.4610, -2.3222], LERS: [41.1475, 1.1684], LERT: [36.6452, -6.3495],
  LESO: [43.3565, -1.7906], LEST: [42.8963, -8.4151], LESU: [42.3386, 1.4092],
  LETO: [40.4879, -3.4568], LEVC: [39.4892, -0.4810], LEVT: [42.8828, -2.7245],
  LEVX: [42.2318, -8.6268], LEXJ: [43.4271, -3.8200], LEZG: [41.6662, -1.0415],
  LEZL: [37.4180, -5.8931],
};

// ------------------------------------------------------------------ fuentes
const enr = await loadEnroute({ cache: CACHE, offline });

/** designador -> [lat, lon] leido del propio XML (el lector de lib/aixm.mjs
 *  devuelve los tramos, no las posiciones). */
function readCoords(path) {
  const xml = readFileSync(path, "utf8");
  const coords = new Map();
  for (const kind of ["DesignatedPoint", "Navaid"]) {
    for (const block of xml.match(new RegExp(`<aixm:${kind} [^]*?</aixm:${kind}>`, "g")) ?? []) {
      const designator = (block.match(/<aixm:designator>([^<]+)</) ?? [])[1]?.trim();
      const pos = block.match(/<gml:pos>\s*(-?[\d.]+)\s+(-?[\d.]+)\s*</);
      if (!designator || !pos) continue;
      coords.set(designator, [+pos[1], +pos[2]]);
    }
  }
  return coords;
}

const coords = readCoords(enr.path);
const normAirway = (a) => a.replace(/^U([A-Z][0-9]+)$/, "$1");

/** Navaids exteriores que el AIP cita en sus tramos pero no publica como
 *  punto propio (Laayoune y Dakhla, fuera del espacio aereo espanol). Se
 *  resuelven por coordenada para poder dibujar el siguiente punto de la
 *  aerovia al salir de Espana. */
const EXTERNAL_FIXES = [
  { ident: "LAY", name: "Laayoune", lat: 27.14285, lon: -13.217953 },
  { ident: "DKH", name: "Dakhla", lat: 23.744844, lon: -15.919839 },
];

/** Puntos de salida y destinos de directos que el AIP En-route espanol no
 *  publica como punto propio, para poder dibujarlos. Cada coordenada lleva su
 *  fuente: AIP de Portugal (LP ENR 4.4), AIP de Francia (FR ENR 4.4), AIP del
 *  Reino Unido (EG ENR 4.4), AIP de Espana (LE ENR 4.4), AIP de Marruecos
 *  (ENR 4.4) o earth_nav.dat de X-Plane para los VOR. */
const RAD_EXTERNAL_FIXES = [
  { ident: "AMLOK", lat: 29.816667, lon: -10.0225 }, // AIP Marruecos ENR 4.4
  { ident: "GLM", lat: 29.014444, lon: -10.065 }, // AIP Marruecos ENR 4.4
  { ident: "BEXAL", lat: 35.966667, lon: -11.448333 }, // AIP Marruecos ENR 4.4
  { ident: "NEVTU", lat: 32.978611, lon: -13.244722 }, // AIP Marruecos ENR 4.4
  { ident: "NIDEB", lat: 32.963333, lon: -11.992222 }, // AIP Marruecos ENR 4.4
  { ident: "BAROK", lat: 35.966667, lon: -10.023333 }, // AIP Marruecos ENR 4.4
  { ident: "AKUDA", lat: 35.966667, lon: -8.95 }, // AIP Marruecos ENR 4.4
  { ident: "LAVPA", lat: 41.003333, lon: -9.129444 }, // AIP Portugal ENR 4.4
  // Frontera Lisboa / Santa Maria que usa el RAD para los directos de LECO,
  // LEST y LEVX (LP ENR 4.4, FL055-FL660, ODD/EVEN).
  { ident: "GUNTI", lat: 39.0, lon: -15.0 },
  { ident: "KOMUT", lat: 38.0, lon: -15.0 },
  { ident: "LUTAK", lat: 37.0, lon: -15.0 },
  { ident: "SONSO", lat: 30.012222, lon: -12.101944 }, // frontera Canarias / Casablanca
  // Destinos al norte: BISKA es un punto del AIP espanol que el data set
  // En-route no posiciona; MOSUN, FIFAH y EXMOR son del AIP del Reino Unido
  // (EG ENR 4.4); VAVIX y BTZ, del AIP de Francia (FR ENR 4.4).
  { ident: "BISKA", lat: 43.683333, lon: -2.813789 },
  { ident: "MOSUN", lat: 51.893803, lon: -2.436136 },
  { ident: "FIFAH", lat: 51.880142, lon: -4.259444 },
  { ident: "EXMOR", lat: 51.178544, lon: -3.359753 },
  { ident: "VAVIX", lat: 44.277778, lon: -0.694083 },
  { ident: "BTZ", lat: 43.466639, lon: -1.510278 }, // VOR Biarritz (earth_nav.dat)
  { ident: "MAK", lat: 50.964722, lon: 3.496111 }, // NDB Mackel (earth_nav.dat)
];
for (const f of RAD_EXTERNAL_FIXES) {
  if (!coords.has(f.ident)) coords.set(f.ident, [f.lat, f.lon]);
}

/** Navaid exterior mas cercano a una coordenada, si esta a menos de 5 NM. */
function nearestExternal(lat, lon) {
  let best = null;
  for (const f of EXTERNAL_FIXES) {
    const d = Math.hypot(
      (f.lat - lat) * 60,
      (f.lon - lon) * 60 * Math.cos((lat * Math.PI) / 180)
    );
    if (d <= 5 && (!best || d < best.d)) best = { f, d };
  }
  return best?.f ?? null;
}

/** Tramos de aerovia cuyo extremo exterior no tiene bloque de punto en el
 *  AIP: se recuperan del propio RouteSegment (posList) y se nombran con la
 *  tabla de navaids exteriores. */
function readExternalSegments(path) {
  const xml = readFileSync(path, "utf8");
  const extra = [];
  const extraCoords = new Map();
  const seen = new Set();
  for (const block of xml.match(/<aixm:RouteSegment [^]*?<\/aixm:RouteSegment>/g) ?? []) {
    const hrefs = [...block.matchAll(/pointChoice_[A-Za-z]+ xlink:href="urn:uuid:([0-9a-f-]+)"/g)].map(
      (m) => m[1]
    );
    if (hrefs.length < 2 || hrefs.every((h) => enr.points.has(h))) continue;
    const airwayId = (block.match(/<aixm:routeFormed xlink:href="urn:uuid:([0-9a-f-]+)"/) ?? [])[1];
    const airway = enr.routes.get(airwayId);
    const pl = (block.match(/<gml:posList>([^<]+)<\/gml:posList>/) ?? [])[1]
      ?.trim()
      .split(/\s+/)
      .map(Number);
    if (!airway || !pl || pl.length < 4) continue;
    const pos = [
      [pl[0], pl[1]],
      [pl[pl.length - 2], pl[pl.length - 1]],
    ];
    const names = hrefs.slice(0, 2).map((h, i) => {
      const known = enr.points.get(h);
      if (known) return known;
      const [lat, lon] = pos[i];
      const ext = nearestExternal(lat, lon);
      if (!ext) return null;
      if (!extraCoords.has(ext.ident)) extraCoords.set(ext.ident, [lat, lon]);
      return ext.ident;
    });
    if (!names[0] || !names[1]) continue;
    const key = `${airway}|${names[0]}|${names[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const upper = (block.match(/<aixm:upperLimit uom="FL">([0-9]+)</) ?? [])[1];
    const lower = (block.match(/<aixm:lowerLimit uom="FL">([0-9]+)</) ?? [])[1];
    const length = (block.match(/<aixm:length uom="NM">([0-9.]+)</) ?? [])[1];
    extra.push({
      airway,
      from: names[0],
      to: names[1],
      minFL: lower ? +lower : null,
      maxFL: upper ? +upper : null,
      lengthNM: length ? Math.round(+length) : null,
      external: true,
    });
  }
  return { extra, extraCoords };
}

const { extra: externalSegments, extraCoords } = readExternalSegments(enr.path);
for (const [ident, pos] of extraCoords) coords.set(ident, pos);

/** Aerovia que declara cada punto de salida en `airports/*.json` (cache). */
let declaresCache = null;
function airportDeclares(point, token) {
  if (!declaresCache) {
    declaresCache = new Map();
    for (const file of readdirSync(AIRPORTS_DIR).filter((f) => /^[A-Z]{4}\.json$/.test(f))) {
      const json = JSON.parse(readFileSync(join(AIRPORTS_DIR, file), "utf8"));
      for (const sid of json.sids ?? []) {
        const set = declaresCache.get(sid.point) ?? new Set();
        for (const c of sid.constraints ?? []) {
          for (const alt of c.route ?? []) {
            for (const t of alt.split(/\s+/).filter(Boolean)) set.add(t);
          }
        }
        declaresCache.set(sid.point, set);
      }
    }
  }
  return declaresCache.get(point)?.has(token) ?? false;
}

/** Continuaciones en el limite del FIR que el AIP espanol no publica. Los
 *  puntos, designadores y niveles salen de earth_awy.dat (X-Plane):
 *  KORAL -> SONSO es el tramo UG5 (bajo, G5), e ISTER -> LUNOR el N851. Solo se
 *  anaden si el AIP sigue terminando la aerovia en el punto de frontera o si el
 *  punto de salida la declara (UG5 no esta en el En-route espanol). */
const BOUNDARY_CONTINUATIONS = [
  { from: "KORAL", airway: "G5", to: "SONSO", lat: 30.012222, lon: -12.101944, minFL: 100, maxFL: 195 },
  { from: "KORAL", airway: "UG5", to: "SONSO", lat: 30.012222, lon: -12.101944, minFL: 195, maxFL: 460 },
  { from: "NARBO", airway: "N726", to: "PESUL", lat: 40.881944, lon: -8.115, minFL: 195, maxFL: 460 },
  { from: "ISTER", airway: "N851", to: "LUNOR", lat: 40.385, lon: 5.396667, minFL: 195, maxFL: 460 },
];
for (const c of BOUNDARY_CONTINUATIONS) {
  const endsAt = enr.segments.some(
    (s) => s.to === c.from && normAirway(s.airway) === normAirway(c.airway)
  );
  // UG5/G5 no existen en el En-route espanol: el tramo se anade igual porque
  // el punto de salida los declara y el RAD confirma la continuacion.
  const declared = airportDeclares(c.from, c.airway);
  if (!endsAt && !declared) continue;
  if (!coords.has(c.to)) coords.set(c.to, [c.lat, c.lon]);
  externalSegments.push({
    airway: c.airway,
    from: c.from,
    to: c.to,
    minFL: c.minFL,
    maxFL: c.maxFL,
    lengthNM: null,
    external: true,
  });
}

/** tramos contiguos a un punto, en cualquiera de los dos sentidos: el
 *  RouteSegment solo guarda un orden, no el sentido de la aerovia */
const adjSegs = new Map();
for (const s of [...enr.segments, ...externalSegments]) {
  for (const key of [s.from, s.to]) {
    if (!adjSegs.has(key)) adjSegs.set(key, []);
    adjSegs.get(key).push(s);
  }
}

// ------------------------------------------------------------------ datos
const AIRWAY_RE = /^[A-Z]{1,2}\d{1,4}$/;
const airports = [];
let totalPoints = 0;
let totalConstraints = 0;
const withoutCoords = new Set();
/** fijos destino de aerovia/directo que el AIP no posiciona */
const withoutTarget = new Set();
/** designadores de aerovia que el En-route de Espana no trae (otro pais) */
const withoutAirway = new Set();
const candidateWithout = new Set();
const drawnAirways = new Set();

for (const file of readdirSync(AIRPORTS_DIR).filter((f) => /^[A-Z]{4}\.json$/.test(f)).sort()) {
  const ad = file.slice(0, 4);
  const json = JSON.parse(readFileSync(join(AIRPORTS_DIR, file), "utf8"));
  const points = [];

  for (const sid of json.sids ?? []) {
    const pos = coords.get(sid.point);
    if (!pos) withoutCoords.add(sid.point);
    totalPoints++;

    const constraints = (sid.constraints ?? []).map((c) => {
      totalConstraints++;
      return {
        dir: c.dir ?? null,
        min: c.min ?? null,
        max: c.max ?? null,
        dests: c.dests ?? null,
        nodests: c.nodests ?? null,
        route: c.route ?? null,
        note: c.alerts?.[0]?.note ?? null,
      };
    });

    points.push({
      point: sid.point,
      lat: pos ? +pos[0].toFixed(5) : null,
      lon: pos ? +pos[1].toFixed(5) : null,
      sids: sid.sids ?? [],
      constraints,
    });
  }

  airports.push({ icao: ad, points });
}

const other = (seg, fix) => (seg.from === fix ? seg.to : seg.from);

/** Cuanto continua la aerovia alejandose del aerodromo. 1 = en la misma
 *  direccion aerodromo -> punto; -1 = de vuelta hacia el aerodromo. */
function awayScore(point, far, arp) {
  const cos = Math.cos((arp[0] * Math.PI) / 180);
  const ax = (point.lon - arp[1]) * cos;
  const ay = point.lat - arp[0];
  const bx = (far.lon - point.lon) * cos;
  const by = far.lat - point.lat;
  const d = Math.hypot(ax, ay) * Math.hypot(bx, by);
  return d ? (ax * bx + ay * by) / d : 0;
}


/** aerovia/directo que sale de cada punto segun sus restricciones. */
function outgoing(point, constraints, arp) {
  const out = [];
  const seen = new Set();
  const segs = adjSegs.get(point) ?? [];
  const pos0 = coords.get(point);
  const here = pos0 ? { lat: pos0[0], lon: pos0[1] } : null;
  for (const c of constraints) {
    for (const alt of c.route ?? []) {
      const tokens = alt.split(/\s+/).filter(Boolean);
      if (tokens.length !== 1) continue; // secuencias completas: no se dibujan
      const t = tokens[0];
      if (t === "DCT") continue; // token suelto: no es un fijo
      if (AIRWAY_RE.test(t)) {
        // el designador exacto manda; UL2 solo si no hay L2 en el punto
        let cands = segs.filter((s) => s.airway === t);
        if (!cands.length) cands = segs.filter((s) => normAirway(s.airway) === normAirway(t));
        if (cands.length && here) {
          cands = cands.filter((s) => coords.get(other(s, point)));
          if (!cands.length) {
            withoutTarget.add(other(segs.find((s) => s.airway === t) ?? segs[0], point));
            continue;
          }
        }
        if (cands.length && here && arp) {
          // un unico tramo por aerovia y punto de salida: el que mas se aleja
          // del aerodromo, es decir, del ultimo punto de la SID al siguiente
          // punto de esa aerovia. Los tramos previos y el sentido contrario
          // no se dibujan nunca.
          let best = null;
          for (const s of cands) {
            const far = other(s, point);
            const farPos = coords.get(far);
            if (!farPos) continue;
            const sc = awayScore(here, { lat: farPos[0], lon: farPos[1] }, arp);
            if (sc <= 0) continue; // tramo previo: se omite
            if (!best || sc > best.sc) best = { s, far, farPos, sc };
          }
          if (!best) {
            // Ningun tramo se aleja del aerodromo (pasa en las islas: la SID
            // sale al norte y la aerovia vuelve al sur). Se usa entonces el que
            // el AIP publica saliendo del punto, que es la continuacion real.
            for (const s of cands) {
              if (s.from !== point) continue; // publicado saliendo del punto
              const far = other(s, point);
              const farPos = coords.get(far);
              if (!farPos) continue;
              const sc = awayScore(here, { lat: farPos[0], lon: farPos[1] }, arp);
              if (!best || sc > best.sc) best = { s, far, farPos, sc };
            }
          }
          if (best) {
            const { s, far, farPos, sc } = best;
            // el nombre que se muestra es el designador del AIP (N871, no
            // UN871), para no duplicar el mismo tramo con dos etiquetas
            const key = `awy:${s.airway}:${point}->${far}`;
            if (!seen.has(key)) {
              seen.add(key);
              drawnAirways.add(s.airway);
              out.push({
                type: "awy",
                label: s.airway,
                to: far,
                toLat: +farPos[0].toFixed(5),
                toLon: +farPos[1].toFixed(5),
                min: s.minFL,
                max: s.maxFL,
                path: [[+here.lat.toFixed(5), +here.lon.toFixed(5)], [+farPos[0].toFixed(5), +farPos[1].toFixed(5)]],
                fixes: [point, far],
                segments: [{ from: point, to: far, minFL: s.minFL, maxFL: s.maxFL }],
                score: sc,
              });
            }
            continue;
          }
        }
        // es una aerovia pero no hay tramo que se aleje (o no esta en el dataset)
        candidateWithout.add(t);
        continue;
      }
      const key = `dct:${t}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const pos = coords.get(t);
      if (!pos) {
        withoutTarget.add(t);
        continue;
      }
      out.push({
        type: "dct",
        label: t,
        to: t,
        toLat: +pos[0].toFixed(5),
        toLon: +pos[1].toFixed(5),
        min: null,
        max: null,
        path: pos0 ? [[+pos0[0].toFixed(5), +pos0[1].toFixed(5)], [+pos[0].toFixed(5), +pos[1].toFixed(5)]] : [],
        fixes: [point, t],
        segments: [{ from: point, to: t, minFL: null, maxFL: null }],
      });
    }
  }
  return out;
}

for (const ad of airports) {
  for (const p of ad.points) p.outgoing = outgoing(p.point, p.constraints, ARP[ad.icao]);
}

// Cada aerodromo conserva su propio tramo: el que sale de su punto de SID en
// sentido alejamiento. No se descarta un tramo por coincidir con el de otro
// aerodromo en sentido opuesto (seria el mismo par de fijos y la misma linea).
// quitar el campo auxiliar 'score' del JSON final
for (const ad of airports) {
  for (const p of ad.points) {
    for (const o of p.outgoing ?? []) delete o.score;
  }
}

const drawnNorm = new Set([...drawnAirways].map(normAirway));
for (const t of candidateWithout) if (!drawnNorm.has(normAirway(t))) withoutAirway.add(t);

const legs = airports.flatMap((ad) => ad.points.flatMap((p) => p.outgoing));
const segments = legs.flatMap((o) => o.segments ?? []);
const targetSet = new Set(legs.flatMap((o) => o.fixes ?? [o.to]));
const basemap = JSON.parse(readFileSync(join(import.meta.dir, "basemap.json"), "utf8"));

const Data = {
  generated: new Date().toISOString().slice(0, 10),
  source: enr.file,
  airports,
  basemap,
  missing: {
    points: [...withoutCoords],
    targets: [...withoutTarget],
    airways: [...withoutAirway],
  },
};

// ------------------------------------------------------------------ salida
const html = readFileSync(join(import.meta.dir, "map-template.html"), "utf8");
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(
  OUT_FILE,
  html.replace("/*__DATA__*/null", JSON.stringify(Data)).replace("/*__BASEMAP__*/null", JSON.stringify(basemap))
);
// GitHub Pages sirve /map/ desde index.html: redireccion al visor real.
writeFileSync(
  join(OUT_DIR, "index.html"),
  '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=./vfpc-es-map.html">' +
    '<title>vFPC ES · mapa</title><p><a href="./vfpc-es-map.html">Abrir el mapa de restricciones</a></p>\n'
);

console.log(
  `${airports.length} aerodromos · ${totalPoints} puntos · ${totalConstraints} restricciones · ` +
    `${segments.length} tramos · ${targetSet.size} fijos · ${coords.size} posiciones del AIP`
);
if (withoutCoords.size) console.log(`puntos sin posicion (no se dibujan): ${[...withoutCoords].join(", ")}`);
if (withoutTarget.size) console.log(`destinos sin posicion (no se dibujan): ${[...withoutTarget].join(", ")}`);
if (withoutAirway.size)
  console.log(`aerovias sin tramo en el En-route (no se dibujan): ${[...withoutAirway].join(", ")}`);
if (!existsSync(OUT_FILE)) throw new Error("no se escribio el HTML");
console.log(`escrito ${OUT_FILE}`);
