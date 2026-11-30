#!/usr/bin/env bun
/**
 * Genera source/<ICAO>.txt (formato fuente vFPC) a partir de:
 *
 *   - las SID del AIP de ENAIRE (get-airac/sids/<ICAO>.json): dan los puntos de
 *     salida de cada aerodromo y los designadores que los usan;
 *   - el data set En-route del AIP (AIXM): aerovias y niveles de cada tramo;
 *   - el RAD del Network Manager: directos permitidos y limites FRA.
 *
 * Lo que ya estaba en source/<ICAO>.txt se conserva: dir, min, max, dests y
 * nodests no se tocan; solo se reescriben la ruta (aerovias y directos, con el
 * AIP y el RAD) y la lista de SID. Los puntos de salida SID que falten se
 * anaden, y los aerodromos que solo existen en el AIP se crean enteros.
 *
 * Uso:
 *   bun get-airac/build-source.mjs                 # todos los aerodromos
 *   bun get-airac/build-source.mjs LEMD LEPA       # solo esos
 *   bun get-airac/build-source.mjs --offline       # sin red (usa cache/)
 *   bun get-airac/build-source.mjs --refresh       # vuelve a bajar RAD y AIP
 *   bun get-airac/build-source.mjs --dry           # muestra, no escribe
 *
 * Despues: bun tools/build-airports.mjs y bun tools/validate-airports.mjs.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadRad, parseFL } from "./lib/rad.mjs";
import { loadEnroute, normAirway } from "./lib/aixm.mjs";

const root = join(import.meta.dir, "..");
const CACHE = join(import.meta.dir, "cache");
const SIDS_DIR = join(import.meta.dir, "sids");
const SOURCE_DIR = join(root, "source");

process.on("uncaughtException", (error) => {
  console.error(`ERROR: ${error.message}`);
  process.exit(1);
});

// ---------------------------------------------------------------- argumentos
const argv = process.argv.slice(2);
const offline = argv.includes("--offline");
const refresh = argv.includes("--refresh");
const dry = argv.includes("--dry");
const only = argv.filter((a) => /^[A-Z]{4}$/i.test(a)).map((a) => a.toUpperCase());

/** ACC que controla cada aerodromo (FIR del AIP). */
const ACC_BY_AD = {
  // Canarias (FRA desde FL305)
  GCFV: "GCCCACC", GCHI: "GCCCACC", GCLA: "GCCCACC", GCLP: "GCCCACC",
  GCRR: "GCCCACC", GCTS: "GCCCACC", GCXO: "GCCCACC",
  // Palma (FRA desde FL245)
  LEPA: "LECPACC", LEMH: "LECPACC", LEIB: "LECPACC",
  // Barcelona
  LEBL: "LECBACC", LERS: "LECBACC", LEGE: "LECBACC", LEDA: "LECBACC",
  LEVC: "LECBACC", LECH: "LECBACC", LEAL: "LECBACC", LELC: "LECBACC",
  LEMI: "LECBACC", LEZG: "LECBACC", LESU: "LECBACC",
  // Sevilla
  LEMG: "LECSACC", LEJR: "LECSACC", LEZL: "LECSACC", LEAM: "LECSACC",
  LEGR: "LECSACC", LERT: "LECSACC", LEBA: "LECSACC",
  // Madrid
  LEMD: "LECMACC", LEAB: "LECMACC", LELN: "LECMACC", LEST: "LECMACC",
  LECO: "LECMACC", LEVX: "LECMACC", LEXJ: "LECMACC", LEBB: "LECMACC",
  LESO: "LECMACC", LEVT: "LECMACC", LEPP: "LECMACC", LERJ: "LECMACC",
  LEAS: "LECMACC", LERI: "LECMACC", LEBG: "LECMACC", LEGT: "LECMACC",
  LEHC: "LECMACC", LETO: "LECMACC",
};

const rad = await loadRad(CACHE, { offline, refresh });
const enr = await loadEnroute({ cache: CACHE, offline, refresh });
console.log(`${rad.cover} · ${enr.file} · tramos de aerovia: ${enr.segments.length}`);

/** Aerovias que publica el AIP, en cualquier punto (para distinguir una
 *  aerovia que no pasa por este punto de una que el AIP no publica). */
const AIP_AIRWAYS = new Set([...enr.routes.values()].map(normAirway));

// --------------------------------------------------------------- contexto AD
const fraCache = new Map();
function fraFor(acc) {
  if (fraCache.has(acc)) return fraCache.get(acc);
  const rows = rad.fraLim
    .filter((r) => r["Airspace"] === acc)
    .map((r) => ({
      id: r["RAD Application ID"],
      vertLimit: r["Airspace Vert. Limit"],
      dctLimit: r["DCT Horiz. Limit"],
      crossBorder: r["Cross-border DCT Limits"],
    }));
  const minFL = Math.min(...rows.map((r) => parseFL(r.vertLimit)).filter((n) => typeof n === "number" && n > 0), 999);
  const out = { rows, minFL };
  fraCache.set(acc, out);
  return out;
}

const segmentsFor = (point) =>
  enr
    .byPoint(point)
    .sort((a, b) => a.airway.localeCompare(b.airway) || a.to.localeCompare(b.to));

const dctRowsFor = (point) =>
  rad.dct
    .filter((r) => r["From"] === point || r["To"] === point)
    .map((r) => ({
      id: r["ID"],
      from: r["From"],
      to: r["To"],
      minFL: parseFL(r["Lower Vert. Limit (FL)"]),
      maxFL: parseFL(r["Upper Vert. Limit (FL)"]),
      available: /^y/i.test(r["Available or Not (Y/N)"] ?? ""),
      remarks: (r["Remarks"] ?? "").trim(),
    }));

// --- listas blancas de DCT en FRA (Annex 2B), por punto
const ruleCache = new Map();
const OPEN = "(";
const CLOSE = ")";

function tokensBetween(text, start, end) {
  return text
    .slice(start, end)
    .replace(/[()]/g, " ")
    .split(/[\s,]+/)
    .filter((t) => /^[A-Z0-9]{2,6}$/.test(t));
}

function targetsAfter(text, needle) {
  const found = [];
  let idx = 0;
  while ((idx = text.indexOf(needle, idx)) >= 0) {
    const after = idx + needle.length;
    if (text[after] === OPEN) {
      const close = text.indexOf(CLOSE, after);
      if (close > after) found.push(...tokensBetween(text, after + 1, close));
      idx = close > after ? close : after;
    } else {
      const token = text.slice(after).match(/^[A-Z0-9]{2,6}/);
      if (token) found.push(token[0]);
      idx = after;
    }
  }
  return found;
}

function targetsBefore(text, needle) {
  const found = [];
  let idx = 0;
  while ((idx = text.indexOf(needle, idx)) >= 0) {
    let end = idx;
    while (end > 0 && text[end - 1] === " ") end--;
    if (text[end - 1] === CLOSE) {
      let depth = 0;
      for (let i = end - 1; i >= 0; i--) {
        if (text[i] === CLOSE) depth++;
        else if (text[i] === OPEN) {
          depth--;
          if (depth === 0) {
            found.push(...tokensBetween(text, i + 1, end - 1));
            break;
          }
        }
      }
    } else {
      const before = text.slice(0, end).match(/[A-Z0-9]{2,6}$/);
      if (before) found.push(before[0]);
    }
    idx += needle.length;
  }
  return found;
}

function fraDctRules(point) {
  if (ruleCache.has(point)) return ruleCache.get(point);
  const out = { allowed: null, ids: [], crossBorder: false, remarks: [] };
  const inb = { allowed: null, ids: [], crossBorder: false, remarks: [] };
  for (const r of rad.airwayRules) {
    const u = r["Utilization"];
    if (!u) continue;
    const isOut = u.includes(`${point} DCT *`);
    const isIn = u.includes(`* DCT ${point}`);
    if (!isOut && !isIn) continue;
    const exc = u.indexOf("EXC") >= 0 ? u.slice(u.indexOf("EXC")) : "";
    const bucket = isOut ? out : inb;
    bucket.allowed = bucket.allowed ?? [];
    if (!bucket.ids.includes(r["ID"])) bucket.ids.push(r["ID"]);
    const remark = (r["Remarks"] ?? "").trim();
    if (remark && !bucket.remarks.includes(remark)) bucket.remarks.push(remark);
    const targets = isOut ? targetsAfter(exc, `${point} DCT `) : targetsBefore(exc, `DCT ${point}`);
    for (const t of targets) if (t !== point && !bucket.allowed.includes(t)) bucket.allowed.push(t);
    if (exc.includes("BDRY")) bucket.crossBorder = true;
  }
  for (const bucket of [out, inb]) {
    if (bucket.crossBorder && bucket.allowed && bucket.allowed.length === 0) bucket.allowed = null;
  }
  const rules = { out, in: inb };
  ruleCache.set(point, rules);
  return rules;
}

/**
 * Bandas de nivel en que el RAD permite el directo from -> to.
 *
 *  - RAD 3B: cada fila publicada da su banda [inferior, superior]. El directo
 *    se admite exactamente dentro de esa banda, no fuera de ella.
 *  - RAD 2B: si no esta en 3B, el directo solo se admite por encima del limite
 *    FRA del ACC, y con las listas blancas de 2B en ambos sentidos.
 *
 * Devuelve { bands: [[lo, hi], ...], note } con note "" cuando el RAD publica
 * el directo tal cual, o una observacion del RAD cuando depende de 2B.
 */
// Los Remarks del RAD mezclan avisos utiles ("VASTO DCT BAROK replaces...",
// "Cross GCD79B/C/N/E/T") con parrafos de boilerplate FRA que no caben en una
// nota del plugin. Se queda solo lo corto y con contenido operativo.
const REMARK_NOISE = /HISPAFRA|ESPORTFRA|Annex|DCT ID|AD relevance|Please check|structural constraint|Some DCTs continue|RAD Annex|connectivity/i;
function cleanRemarks(list) {
  const out = [];
  for (const raw of list) {
    for (const piece of String(raw).split(/;\s*/)) {
      const text = piece.replace(/\s+/g, " ").replace(/[.;]+$/, "").trim();
      if (!text || text.length > 110 || REMARK_NOISE.test(text)) continue;
      if (!out.includes(text)) out.push(text);
    }
  }
  return out.slice(0, 3);
}

function dctBands(from, to, acc, fraMinFL) {
  const bands = [];
  const remarks = [];
  for (const r of dctRowsFor(from)) {
    if (r.from !== from || r.to !== to || !r.available) continue;
    bands.push([r.minFL ?? 0, r.maxFL ?? 660]);
    if (r.remarks && !remarks.includes(r.remarks)) remarks.push(r.remarks);
  }
  const o = fraDctRules(from).out;
  const i = fraDctRules(to).in;
  const outOk = o.allowed ? o.allowed.includes(to) : o.crossBorder === true;
  const inOk = i.allowed ? i.allowed.includes(from) : i.crossBorder === true;
  if (outOk && inOk) {
    bands.push([fraMinFL, 660]);
    for (const r of [...o.remarks, ...i.remarks]) if (!remarks.includes(r)) remarks.push(r);
  }

  // El limite de nivel ya va en min/max, asi que el unico aviso que se escribe
  // es el que publica el propio RAD en la columna Remarks (si lo hay).
  const note = cleanRemarks(remarks).join("; ");
  return { bands, note };
}

// ------------------------------------------------------------------ lectura
const AIRWAY_RE = /^[A-Z]{1,2}\d{1,4}$/;
/** Banda de niveles de un tramo, para las notas. */
const flBand = (s) => `FL${s.minFL ?? "?"}-${s.maxFL ?? "?"}`;

function readSourceRows(ad) {
  const path = join(SOURCE_DIR, ad + ".txt");
  const rows = [];
  if (!existsSync(path)) return rows;
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const routeM = line.match(/route="([^"]*)"/);
    const noteM = line.match(/note="([^"]*)"/);
    const head = line.replace(/route="[^"]*"/, "").replace(/note="[^"]*"/, "").trim();
    const tokens = head.split(/\s+/).filter(Boolean);
    const point = (tokens[0] ?? "").toUpperCase();
    if (!/^[A-Z0-9]{2,12}$/.test(point)) continue;
    const row = { point, sids: [], dir: "", min: null, max: null, dests: [], nodests: [], route: [], note: "" };
    for (const t of tokens.slice(1)) {
      const eq = t.indexOf("=");
      if (eq < 0) {
        row.sids.push(t);
        continue;
      }
      const k = t.slice(0, eq).toLowerCase();
      const v = t.slice(eq + 1);
      if (k === "dir") row.dir = v.toLowerCase();
      else if (k === "min") row.min = Number(v);
      else if (k === "max") row.max = Number(v);
      else if (k === "dests") row.dests = v.split(",").filter(Boolean);
      else if (k === "nodests") row.nodests = v.split(",").filter(Boolean);
    }
    if (routeM) row.route = routeM[1].split(";").map((s) => s.trim()).filter(Boolean);
    if (noteM) row.note = noteM[1];
    rows.push(row);
  }
  return rows;
}

/** Punto de salida -> designadores SID publicados en el AIP. */
function readSids(ad) {
  const path = join(SIDS_DIR, ad + ".json");
  if (!existsSync(path)) return { byExit: new Map(), count: 0 };
  const data = JSON.parse(readFileSync(path, "utf8"));
  const byExit = new Map();
  for (const sid of data.sids ?? []) {
    const list = byExit.get(sid.exit) ?? [];
    list.push(sid.designator);
    byExit.set(sid.exit, list);
  }
  for (const list of byExit.values()) list.sort();
  return { byExit, count: (data.sids ?? []).length };
}

// ----------------------------------------------------------- filas de salida
function buildRow(row, ctx, sidsFor) {
  const { acc, fraMinFL } = ctx;
  const lo = row.min ?? 0;
  const hi = row.max ?? 660;
  const adjacentSegs = segmentsFor(row.point);
  const outSegs = adjacentSegs.filter((s) => s.direction === "out");

  // vFPC quita el punto de salida SID del principio de la ruta antes de
  // compararla, y descarta los tokens "DCT". Por eso cada alternativa se
  // escribe como lo que sigue al punto: "N861" (aerovia) o "RODRA" (directo),
  // nunca "GALAT N861" ni "DCT RODRA".
  const declaredAirways = [];
  const declaredDcts = [];
  for (const alt of row.route) {
    const t = alt.split(/[ ]+/).filter(Boolean);
    if (!t.length) continue;
    if (t[0] === row.point) {
      for (let i = 1; i < t.length; i++) {
        if (t[i] === "DCT") {
          if (t[i + 1]) declaredDcts.push(t[i + 1]);
          i++;
        } else if (t[i]) declaredAirways.push(t[i]);
      }
      continue;
    }
    if (t[0] === "DCT") {
      if (t[1]) declaredDcts.push(t[1]);
      continue;
    }
    if (t.every((x) => AIRWAY_RE.test(x))) {
      declaredAirways.push(...t);
      continue;
    }
    if (t.length === 1) declaredDcts.push(t[0]);
  }

  /** token -> { bands, note } */
  const items = new Map();
  const add = (token, bands, note = "") => {
    const prev = items.get(token);
    if (!prev) {
      items.set(token, { bands: bands.map(([a, b]) => [a, b]), note });
      return;
    }
    for (const [a, b] of bands) prev.bands.push([a, b]);
    if (!prev.note && note) prev.note = note;
  };
  const clip = (bands) =>
    bands
      .map(([a, b]) => [Math.max(a, lo), Math.min(b, hi)])
      .filter(([a, b]) => b > a);

  // 1) aerovias declaradas. Se eliminan las que el AIP solo publica de entrada
  //    al punto: no son continuaciones validas de una salida SID. Las que el
  //    AIP no publica desde el punto (SID de carta, red vecina) se conservan.
  for (const a of declaredAirways) {
    const matching = adjacentSegs.filter((s) => normAirway(a) === normAirway(s.airway));
    if (matching.length && !matching.some((s) => s.direction === "out")) continue;
    // Lo que el AIP no confirma desde este punto no puede ir en silencio: el
    // RAD no publica aerovias, asi que solo el AIP puede dar el OK.
    const note = !matching.length
      ? AIP_AIRWAYS.has(normAirway(a))
        ? `${a} no consta en el AIP desde ${row.point} ni en el RAD`
        : `${a} no consta en el AIP ni en el RAD (solo carta SID)`
      : "";
    add(a, [[lo, hi]], note);
  }

  // 2) directos: se admite cada uno en la banda de niveles que publica el RAD
  //    (3B) o, si no esta en 3B, por encima del limite FRA con las listas 2B.
  //    Un directo que en realidad es el tramo de una aerovia se convierte.
  for (const target of declaredDcts) {
    const { bands, note } = dctBands(row.point, target, acc, fraMinFL);
    const kept = clip(bands);
    if (kept.length) {
      add(target, kept, note);
      continue;
    }
    const asAirway = outSegs.find((s) => s.to === target || s.from === target);
    if (asAirway) add(asAirway.airway, [[lo, hi]]);
    // Ni 3B ni 2B lo publican: se conserva, pero con aviso (el plugin dara WRN).
    else add(target, [[lo, hi]], `DCT ${target} no consta en el RAD ni en el AIP`);
  }

  // 3) directos publicados en RAD 3B desde este punto que la fuente no declara
  //    (asi los puntos nuevos no se quedan sin sus continuaciones permitidas).
  for (const r of dctRowsFor(row.point)) {
    if (r.from !== row.point || !r.available) continue;
    if (r.to === row.point || items.has(r.to)) continue;
    if (AIRWAY_RE.test(r.to)) continue;
    // Mismo calculo que un directo declarado (bandas 3B/2B y Remarks), para que
    // el aviso del RAD no dependa de si la fuente lo nombraba: si no, al
    // regenerar se fusionaba con las rutas sin aviso y el fichero oscilaba.
    const { bands, note } = dctBands(row.point, r.to, acc, fraMinFL);
    const kept = clip(bands.length ? bands : [[r.minFL ?? 0, r.maxFL ?? 660]]);
    if (kept.length) add(r.to, kept, note);
  }

  // 4) aerovias publicadas en el AIP: solo las que salen del punto y caen
  //    dentro de la banda de niveles de la fila.
  const outInBand = outSegs.filter((s) => {
    const sMin = s.minFL ?? 0;
    const sMax = s.maxFL ?? 660;
    return sMax > lo && sMin < hi;
  });
  for (const s of outInBand) {
    const dup = [...items.keys()].some((t) => normAirway(t) === normAirway(s.airway));
    if (!dup) add(s.airway, [[Math.max(s.minFL ?? 0, lo), Math.min(s.maxFL ?? 660, hi)]]);
  }

  // ---- trocear la fila por bandas de nivel: cada tramo lleva solo las rutas
  //      que el RAD permite en esa banda, y note=- cuando no hay observaciones
  const cuts = new Set([lo, hi]);
  for (const it of items.values()) {
    for (const [a, b] of it.bands) {
      const s = Math.max(a, lo);
      const e = Math.min(b, hi);
      if (e > s) { cuts.add(s); cuts.add(e); }
    }
  }
  const marks = [...cuts].sort((x, y) => x - y);
  const segments = [];
  for (let i = 0; i < marks.length - 1; i++) {
    const a = marks[i];
    const b = marks[i + 1];
    // Las rutas confirmadas no pueden heredar el aviso de otra que no lo esta:
    // se agrupan por aviso, de modo que una fila solo lleva rutas con el mismo
    // nivel de confianza (note=- o el aviso concreto).
    const groups = new Map();
    for (const [t, it] of items) {
      if (!it.bands.some(([x, y]) => x <= a && y >= b)) continue;
      const key = it.note || "";
      groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    for (const key of [...groups.keys()].sort()) {
      const tokens = groups.get(key).sort();
      const last = segments[segments.length - 1];
      if (last && last.note === key && last.route.join(";") === tokens.join(";")) {
        last.max = b;
      } else {
        segments.push({ min: a, max: b, route: tokens, note: key });
      }
    }
  }
  // fila sin ninguna continuacion admitida: se conserva la restriccion original
  if (!segments.length) segments.push({ min: lo, max: hi, route: [], note: "" });

  const sids = [...new Set([...row.sids, ...(sidsFor(row.point) ?? [])])].sort();
  const base = {
    ...(row.dir ? { dir: row.dir.toUpperCase() } : {}),
    ...(row.dests.length ? { dests: row.dests } : {}),
    ...(row.nodests.length ? { nodests: row.nodests } : {}),
  };
  return segments.map((seg) => ({
    sids,
    route: seg.route,
    constraint: {
      ...base,
      ...(seg.min > 0 ? { min: seg.min } : {}),
      ...(seg.max < 660 ? { max: seg.max } : {}),
      ...(seg.route.length ? { route: seg.route } : {}),
      // note "-" = lo que el RAD publica se cumple tal cual: el plugin da OK.
      alerts: [{ warn: true, note: seg.note || "-" }],
    },
  }));
}

/** Filas para un punto de salida SID que no estaba en la fuente: una por
 *  tramo de aerovia saliente del AIP, con los niveles de ese tramo. */
function rowsForNewPoint(point, sids) {
  const outSegs = segmentsFor(point).filter((s) => s.direction === "out");
  if (!outSegs.length) {
    return [{ sids, route: [], constraint: { alerts: [{ warn: true, note: "-" }] } }];
  }
  return outSegs.map((s) => ({
    sids,
    route: [s.airway],
    constraint: {
      ...(s.minFL != null ? { min: s.minFL } : {}),
      ...(s.maxFL != null ? { max: s.maxFL } : {}),
      route: [s.airway],
      alerts: [{ warn: true, note: "-" }],
    },
  }));
}

// ------------------------------------------------------------------- salida
const NL = String.fromCharCode(10);
const padS = (s, n) => String(s).padEnd(n);

const sourceFiles = existsSync(SOURCE_DIR)
  ? readdirSync(SOURCE_DIR)
      .filter((f) => /^[A-Z]{4}\.txt$/.test(f))
      .map((f) => f.slice(0, 4))
  : [];
const sidFiles = existsSync(SIDS_DIR)
  ? readdirSync(SIDS_DIR)
      .filter((f) => /^[A-Z]{4}\.json$/.test(f))
      .map((f) => f.slice(0, 4))
  : [];

let airports = [...new Set([...sourceFiles, ...sidFiles])].sort();
if (only.length) airports = airports.filter((a) => only.includes(a));
if (!airports.length) throw new Error("no hay aerodromos en source/ ni en get-airac/sids/");

mkdirSync(SOURCE_DIR, { recursive: true });
const report = [];

for (const ad of airports) {
  const acc = ACC_BY_AD[ad] ?? (ad.startsWith("GC") ? "GCCCACC" : "LECMACC");
  const { minFL: fraMinFL } = fraFor(acc);
  const ctx = { ad, acc, fraMinFL };

  const sids = readSids(ad);
  const sidsFor = (point) => sids.byExit.get(point);
  ctx.hasSids = sids.count > 0;
  const existing = readSourceRows(ad);
  const knownAd = existing.length > 0;

  const rows = existing.flatMap((row) =>
    buildRow(row, ctx, sidsFor).map((entry) => ({ point: row.point, ...entry }))
  );

  // puntos de salida SID que faltaban en la fuente
  const present = new Set(existing.map((r) => r.point));
  const added = [];
  for (const [point, list] of [...sids.byExit].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (present.has(point)) continue;
    for (const entry of rowsForNewPoint(point, list)) {
      rows.push({ point, ...entry });
      added.push(point);
    }
  }

  // deduplicar filas identicas (mismo punto, restriccion y SID). La ruta es un
  // conjunto de alternativas, asi que el orden no cuenta: STG no necesita cinco
  // filas iguales con las aerovias en distinto orden.
  const seen = new Set();
  let kept = rows.filter((r) => {
    const route = [...(r.constraint.route ?? [])].sort().join(";");
    const { route: _ignored, ...rest } = r.constraint;
    const key = `${r.point}|${JSON.stringify(rest)}|${route}|${r.sids.join(" ")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  // una fila sin ninguna continuacion admitida solo aporta ruido: si el punto
  // tiene otras filas con ruta, se tira. Si todas estan vacias, se conserva una
  // para que el punto siga documentado.
  const withRoute = new Set(kept.filter((r) => r.constraint.route?.length).map((r) => r.point));
  const noRouteKept = new Set();
  kept = kept.filter((r) => {
    if (r.constraint.route?.length) return true;
    if (withRoute.has(r.point)) return false;
    if (noRouteKept.has(r.point)) return false;
    noRouteKept.add(r.point);
    return true;
  });

  // Orden total dentro de cada punto: el orden del RAD no basta para desempatar
  // filas con los mismos niveles y aviso, y sin un criterio fijo el fichero
  // oscila entre dos ordenaciones al regenerarlo. Los puntos conservan el orden
  // en que aparecen (RAD/ENR), pero sus filas salen siempre igual.
  const rank = (r) => [
    r.constraint.min ?? 0,
    r.constraint.max ?? 660,
    r.constraint.dir ?? "",
    (r.constraint.dests ?? []).join(","),
    (r.constraint.nodests ?? []).join(","),
    [...(r.constraint.route ?? [])].sort().join(";"),
    r.constraint.alerts[0].note,
    r.sids.join(" "),
  ];
  const byPoint = new Map();
  for (const r of kept) {
    if (!byPoint.has(r.point)) byPoint.set(r.point, []);
    byPoint.get(r.point).push(r);
  }
  kept = [...byPoint.values()].flatMap((list) =>
    list.sort((a, b) => {
      const x = rank(a);
      const y = rank(b);
      for (let i = 0; i < x.length; i++) {
        const c = typeof x[i] === "number" ? x[i] - y[i] : String(x[i]).localeCompare(String(y[i]));
        if (c) return c;
      }
      return 0;
    })
  );

  // ---------------------------------------------------------------- TXT
  const segmentNote = (point) => {
    const segs = segmentsFor(point);
    if (!segs.length) return "sin tramos de aerovia en el AIP";
    const fl = (v) => (v == null ? "?" : v);
    return segs
      .map((s) =>
        s.direction === "out"
          ? `${s.airway} -> ${s.to} FL${fl(s.minFL)}-${fl(s.maxFL)}`
          : `${s.airway} <- ${s.from} FL${fl(s.minFL)}-${fl(s.maxFL)}`
      )
      .join(" | ");
  };

  const lines = [];
  lines.push(`# ${ad} - puntos de salida SID: SID del AIP, aerovias y directos permitidos`);
  lines.push(`# Fuentes: ${rad.cover} + ${enr.file} + AIP AD 2 cartas SID`);
  lines.push(`# Formato fuente vFPC: punto [SIDs] dir=odd|even min=NNN max=NNN dests=... route="..."`);
  lines.push(`# route= es lo que sigue al punto, sin el punto y sin "DCT": "N861;RODRA" = aerovia N861 o directo a RODRA.`);
  lines.push(`# note="-" = sin aviso: lo que publica el RAD se cumple tal cual y el plugin da OK.`);
  lines.push(`# note="..." solo para observaciones del RAD (limites de nivel, FRA, cruce de frontera).`);
  lines.push(`# Niveles de aerovia: limite inferior-superior del tramo en el AIP, en FL.`);
  lines.push(`# Valores en FL (centenas de pies). "<-" = solo sentido de entrada al punto.`);
  lines.push("");
  let currentPoint = "";
  for (const entry of kept) {
    if (entry.point !== currentPoint) {
      currentPoint = entry.point;
      lines.push(`# ${entry.point}: ${segmentNote(entry.point)}`);
    }
    const parts = [padS(entry.point, 7)];
    if (entry.sids.length) parts.push(padS(entry.sids.join(" "), 14));
    if (entry.constraint.dir) parts.push(padS(`dir=${entry.constraint.dir.toLowerCase()}`, 10));
    if (entry.constraint.min != null) parts.push(padS(`min=${entry.constraint.min}`, 9));
    if (entry.constraint.max != null) parts.push(padS(`max=${entry.constraint.max}`, 9));
    if (entry.constraint.dests?.length) parts.push(`dests=${entry.constraint.dests.join(",")} `);
    if (entry.constraint.nodests?.length) parts.push(`nodests=${entry.constraint.nodests.join(",")} `);
    if (entry.route.length) parts.push(`route="${entry.route.join(";")}"`);
    const note = entry.constraint.alerts[0].note.replace(/"/g, "'");
    if (note) parts.push(`note="${note}"`);
    lines.push(parts.join(" ").trimEnd());
  }
  lines.push("");

  const text = lines.join(NL);
  if (!dry) writeFileSync(join(SOURCE_DIR, `${ad}.txt`), text);

  const points = new Set(kept.map((r) => r.point));
  report.push({ ad, points: points.size, rows: kept.length, sids: sids.count, added: added.length, knownAd });
  console.log(
    `${ad}: ${points.size} puntos · ${kept.length} filas · ${sids.count} SID del AIP` +
      (added.length ? ` · +${added.length} filas nuevas` : "") +
      (knownAd ? "" : " · aerodromo nuevo")
  );
}

console.log("");
console.log(
  `${report.length} aerodromos · ${report.reduce((n, r) => n + r.rows, 0)} filas · ` +
    `${report.reduce((n, r) => n + r.sids, 0)} SID del AIP`
);
const fresh = report.filter((r) => !r.knownAd);
if (fresh.length) console.log(`Aerodromos nuevos: ${fresh.map((r) => r.ad).join(" ")}`);
if (dry) console.log("(--dry: no se ha escrito nada)");
else console.log("Escrito en source/<ICAO>.txt · siguiente: bun tools/build-airports.mjs");
