/**
 * Base vectorial del visor (Natural Earth, dominio publico).
 *
 * Recorta la costa y las fronteras al area que cubre el visor y las simplifica
 * para que quepan en `map/vfpc-es-map.html`. El resultado se guarda
 * en `tools/basemap.json`, que `tools/build-map.mjs` incrusta en el HTML.
 *
 * Uso:
 *   bun tools/build-basemap.mjs
 *
 * Necesita red (descarga los GeoJSON de Natural Earth). Solo hay que repetirlo
 * si se quiere cambiar el recorte o el detalle de la base.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const OUT = join(import.meta.dir, "basemap.json");
const BASE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/";

const BOX = { w: -24, e: 11, s: 22, n: 48 };
const EPS = 0.004; // grados (~450 m)

function clipSegment(a, b) {
  // Liang-Barsky contra la caja
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  for (const [p, q] of [
    [-dx, a[0] - BOX.w],
    [dx, BOX.e - a[0]],
    [-dy, a[1] - BOX.s],
    [dy, BOX.n - a[1]],
  ]) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }
  return [
    [a[0] + t0 * dx, a[1] + t0 * dy],
    [a[0] + t1 * dx, a[1] + t1 * dy],
  ];
}

function clipLines(lines) {
  const out = [];
  for (const line of lines) {
    let run = [];
    const flush = () => {
      if (run.length > 1) out.push(run);
      run = [];
    };
    for (let i = 0; i + 1 < line.length; i++) {
      const seg = clipSegment(line[i], line[i + 1]);
      if (!seg) {
        flush();
        continue;
      }
      if (run.length && seg[0][0] === run.at(-1)[0] && seg[0][1] === run.at(-1)[1]) {
        run.push(seg[1]);
      } else {
        flush();
        run = [seg[0], seg[1]];
      }
    }
    flush();
  }
  return out;
}

function rdp(points, eps) {
  if (points.length < 3) return points;
  const [a, b] = [points[0], points.at(-1)];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  let max = -1;
  let idx = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const d = len === 0
      ? Math.hypot(p[0] - a[0], p[1] - a[1])
      : Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len;
    if (d > max) {
      max = d;
      idx = i;
    }
  }
  if (max <= eps) return [a, b];
  return [...rdp(points.slice(0, idx + 1), eps).slice(0, -1), ...rdp(points.slice(idx), eps)];
}

const round = (p) => [+p[1].toFixed(4), +p[0].toFixed(4)]; // [lon, lat] -> [lat, lon]

async function geojson(name) {
  const res = await fetch(BASE + name);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return res.json();
}

function collectLines(fc) {
  const lines = [];
  for (const f of fc.features) {
    const g = f.geometry;
    if (!g) continue;
    if (g.type === "LineString") lines.push(g.coordinates);
    else if (g.type === "MultiLineString") lines.push(...g.coordinates);
  }
  return lines;
}

console.log("descargando Natural Earth...");
const [coast, borders] = await Promise.all([
  geojson("ne_10m_coastline.geojson"),
  geojson("ne_10m_admin_0_boundary_lines_land.geojson"),
]);

const lineOut = (fc) =>
  clipLines(collectLines(fc))
    .map((l) => rdp(l, EPS).map(round))
    .filter((l) => l.length > 1);

const data = {
  source: "Natural Earth 10m (dominio publico)",
  box: BOX,
  coast: lineOut(coast),
  borders: lineOut(borders),
};

writeFileSync(OUT, JSON.stringify(data));
console.log(
  `escrito ${OUT}: ${(JSON.stringify(data).length / 1024).toFixed(0)} KB · ` +
    `${data.coast.length} costas · ${data.borders.length} fronteras`
);
