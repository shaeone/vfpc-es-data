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
  const out = { allowed: null, ids: [], crossBorder: false };
  const inb = { allowed: null, ids: [], crossBorder: false };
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
 * Veredicto de un DCT (from -> to) a un nivel dado.
 * OK   : publicado en 3B, o permitido expresamente por las listas de 2B
 * WRN  : FRA sin restriccion publicada
 * ERR  : no permitido (bajo el limite FRA el DCT es 0 NM, o 2B lo excluye)
 */
function verdict(from, to, fl, acc, fraMinFL) {
  const explicit = dctRowsFor(from).filter(
    (r) =>
      r.from === from &&
      r.to === to &&
      r.available &&
      (r.minFL == null || fl >= r.minFL) &&
      (r.maxFL == null || fl <= r.maxFL)
  );
  if (explicit.length) return { status: "OK", reason: `DCT publicado en RAD 3B (${explicit[0].id})` };

  if (fl < fraMinFL) {
    return { status: "ERR", reason: `${acc} por debajo de FL${fraMinFL} tiene limite de DCT 0 NM: no se admite directo` };
  }
  const o = fraDctRules(from).out;
  const i = fraDctRules(to).in;
  if (o.allowed === null && o.crossBorder) {
    return { status: "WRN", reason: `RAD 2B (${o.ids.join(", ")}): desde ${from} solo se admite DCT en cruce de frontera` };
  }
  if (o.allowed && o.allowed.length === 0) {
    return { status: "ERR", reason: `RAD 2B (${o.ids.join(", ")}): no se admite ningun DCT desde ${from}` };
  }
  if (o.allowed && !o.allowed.includes(to)) {
    return { status: "ERR", reason: `RAD 2B (${o.ids.join(", ")}): desde ${from} solo se admite DCT hacia ${o.allowed.join(", ")}` };
  }
  if (i.allowed && !i.allowed.includes(from)) {
    return {
      status: "ERR",
      reason: `RAD 2B (${i.ids.join(", ")}): hacia ${to} solo se admite DCT desde ${i.allowed.join(", ") || "ningun punto"}`,
    };
  }
  if (o.allowed || i.allowed) {
    return { status: "OK", reason: `FRA: permitido por RAD 2B (${[...o.ids, ...i.ids].join(", ")})` };
  }
  return { status: "WRN", reason: `FRA sin restriccion publicada en 2B para ${from}/${to}` };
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
  const options = [];
  const notes = [];
  const taken = new Set();
  const add = (v) => {
    if (!taken.has(v)) {
      taken.add(v);
      options.push(v);
    }
  };

  // vFPC quita el punto de salida SID del principio de la ruta antes de
  // compararla, y descarta los tokens "DCT". Por eso cada alternativa se
  // escribe como lo que sigue al punto: "N861" (aerovia) o "RODRA" (directo),
  // nunca "GALAT N861" ni "DCT RODRA".
  const declaredAirways = [];
  const declaredDcts = [];
  const kept = [];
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
    if (t.length === 1) {
      declaredDcts.push(t[0]);
      continue;
    }
    kept.push(alt.trim());
  }

  // 1) aerovias declaradas: se conservan siempre (pueden ser rutas de carta
  //    SID o designadores que el XML En-route no publica). Si el AIP solo las
  //    da de entrada al punto, se conservan pero se avisa; el caso de DEMOS
  //    se corrige en su propia fila, quitando N728 y poniendo los directos.
  for (const a of declaredAirways) {
    add(a);
    const matching = adjacentSegs.filter((s) => normAirway(a) === normAirway(s.airway));
    if (!matching.length) notes.push(`${a} no consta en el AIP desde ${row.point}`);
    else if (!matching.some((s) => s.direction === "out"))
      notes.push(`${a} solo en sentido de entrada al punto`);
  }
  for (const k of kept) add(k);

  // 2) directos: se conservan los publicados/permitidos, los que en realidad
  //    son una aerovia se convierten, y se quitan los que el RAD no admite
  const probe = Math.min(Math.max(lo, fraMinFL), hi);
  for (const target of declaredDcts) {
    const v = verdict(row.point, target, probe, acc, fraMinFL);
    if (v.status !== "ERR") {
      add(target);
      const same = outSegs.find((s) => s.to === target || s.from === target);
      if (same) notes.push(`DCT ${target} es el tramo de ${same.airway}`);
      else if (v.status === "WRN") notes.push(`DCT ${target} solo con aviso (${v.reason})`);
      else if (v.reason.includes("2B")) notes.push(`DCT ${target} (${v.reason})`);
      continue;
    }
    const asAirway = outSegs.find((s) => s.to === target || s.from === target);
    if (asAirway) {
      add(asAirway.airway);
      notes.push(`${target} no es directo: ${asAirway.airway} ${flBand(asAirway)}`);
    } else {
      notes.push(`quitado DCT ${target} (${v.reason})`);
    }
  }

  const knownAirways = () =>
    new Set(
      options
        .map((o) => o.split(" ")[0])
        .filter((v) => AIRWAY_RE.test(v))
        .map((v) => normAirway(v))
    );

  // 2b) directos publicados en RAD 3B desde este punto y que no estaban
  //     declarados en la fuente. Asi los puntos nuevos (DEMOS, RIVEM, NEXEP)
  //     no se quedan sin las continuaciones que el RAD si permite.
  const explicit = new Map();
  for (const r of dctRowsFor(row.point)) {
    if (r.from !== row.point || !r.available) continue;
    if (r.maxFL != null && r.maxFL <= lo) continue;
    if (r.minFL != null && r.minFL >= hi) continue;
    explicit.set(r.to, r.id);
  }
  for (const [target, id] of explicit) {
    if (target === row.point || options.includes(target)) continue;
    if (knownAirways().has(normAirway(target))) continue;
    add(target);
    notes.push(`DCT ${target} publicado en RAD 3B (${id})`);
  }

  // 3) aerovias publicadas en el AIP: solo las que salen del punto y caen
  //    dentro de la banda de niveles de la fila. Las de solo entrada no son
  //    continuaciones validas de una salida SID.
  const outInBand = outSegs.filter((s) => {
    const sMin = s.minFL ?? 0;
    const sMax = s.maxFL ?? 660;
    return sMax > lo && sMin < hi;
  });
  for (const s of outInBand) {
    if (!knownAirways().has(normAirway(s.airway))) add(s.airway);
  }

  const inOptions = new Set(
    options.map((o) => normAirway(o.split(" ")[0])).filter((v) => v !== "DCT")
  );
  const undeclared = [
    ...new Set(
      outInBand
        .filter((s) => !inOptions.has(normAirway(s.airway)))
        .map((s) => `${s.airway}->${s.to} ${flBand(s)}`)
    ),
  ];
  if (undeclared.length) notes.push(`AIP tambien (salida): ${undeclared.join(", ")}`);

  const sids = [...new Set([...row.sids, ...(sidsFor(row.point) ?? [])])].sort();
  const base = ctx.hasSids
    ? `ES: SID del AIP de ENAIRE, aerovias y niveles del AIP; directos del RAD.`
    : `ES: aerovias y niveles del AIP; directos del RAD. El AIP no publica cartas SID.`;
  const note = notes.length ? `${base} ${notes.join("; ")}` : base;
  return {
    sids,
    route: options,
    constraint: {
      ...(row.dir ? { dir: row.dir.toUpperCase() } : {}),
      ...(row.min != null ? { min: row.min } : {}),
      ...(row.max != null ? { max: row.max } : {}),
      ...(row.dests.length ? { dests: row.dests } : {}),
      ...(row.nodests.length ? { nodests: row.nodests } : {}),
      ...(options.length ? { route: options } : {}),
      alerts: [{ warn: true, note }],
    },
  };
}

/** Filas para un punto de salida SID que no estaba en la fuente: una por
 *  tramo de aerovia saliente del AIP, con los niveles de ese tramo. */
function rowsForNewPoint(point, sids, { knownAd }) {
  const outSegs = segmentsFor(point).filter((s) => s.direction === "out");
  const base = knownAd
    ? "ES: punto de salida SID del AIP de ENAIRE; aerovias y niveles del AIP."
    : "ES: aerodromo anadido desde el AIP de ENAIRE; punto de salida SID, aerovias y niveles del AIP.";
  const tail = " Sin restricciones de destino publicadas.";
  if (!outSegs.length) {
    return [
      {
        sids,
        route: [],
        constraint: { alerts: [{ warn: true, note: `${base} Sin tramos de aerovia en el AIP.${tail}` }] },
      },
    ];
  }
  return outSegs.map((s) => ({
    sids,
    route: [s.airway],
    constraint: {
      ...(s.minFL != null ? { min: s.minFL } : {}),
      ...(s.maxFL != null ? { max: s.maxFL } : {}),
      route: [s.airway],
      alerts: [{ warn: true, note: `${base} ${s.airway} hacia ${s.to} ${flBand(s)}.${tail}` }],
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

  const rows = existing.map((row) => ({ point: row.point, ...buildRow(row, ctx, sidsFor) }));

  // puntos de salida SID que faltaban en la fuente
  const present = new Set(existing.map((r) => r.point));
  const added = [];
  for (const [point, list] of [...sids.byExit].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (present.has(point)) continue;
    for (const entry of rowsForNewPoint(point, list, { knownAd })) {
      rows.push({ point, ...entry });
      added.push(point);
    }
  }

  // deduplicar filas identicas (mismo punto, restriccion y SID)
  const seen = new Set();
  const kept = rows.filter((r) => {
    const key = `${r.point}|${JSON.stringify(r.constraint)}|${r.sids.join(" ")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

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
  lines.push(`# note="..." es el mismo aviso (warn) que lleva el JSON del plugin.`);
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
