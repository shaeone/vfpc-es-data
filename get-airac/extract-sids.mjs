#!/usr/bin/env bun
/**
 * Extrae las SID publicadas en el AIP de ENAIRE (AD 2, cartas SID) y escribe
 * get-airac/sids/<ICAO>.json.
 *
 * Fuente: las cartas "SALIDA NORMALIZADA POR INSTRUMENTOS (SID)" del AIP, que
 * se leen con pdftotext. En Espana la SID se llama como su punto de salida
 * (BAVER6G sale por BAVER, CDP2L por CDP), asi que el designador da el punto
 * de salida sin depender de como salga maquetada la tabla.
 *
 * Solo se aceptan designadores cuyo nombre sea un punto del data set En-route
 * del AIP: eso descarta etiquetas de espacio aereo (LED17A, LER71B...) y deja
 * justo los puntos que vFPC valida en la fase en ruta.
 *
 * Uso:
 *   bun get-airac/extract-sids.mjs                 # todos los del AIP
 *   bun get-airac/extract-sids.mjs LEMD LEBB       # solo esos
 *   bun get-airac/extract-sids.mjs --offline       # sin red: cache + sids/
 *   bun get-airac/extract-sids.mjs --refresh       # vuelve a bajar cartas
 *
 * Depende de pdftotext (poppler o xpdf). Las cartas y el indice del AIP quedan
 * en get-airac/cache/aip/ (ignorado por git); lo que se versiona es sids/.
 */
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const OUT_DIR = join(import.meta.dir, "sids");
const CACHE = join(import.meta.dir, "cache");
const AIP_CACHE = join(CACHE, "aip");
const INDEX = join(AIP_CACHE, "index.html");
const AIP = "https://aip.enaire.es/AIP/";

const argv = process.argv.slice(2);
const offline = argv.includes("--offline");
const refresh = argv.includes("--refresh");
const only = argv.filter((a) => /^[A-Z]{4}$/i.test(a)).map((a) => a.toUpperCase());

/** Secciones AD 2 que comparten cartas (LEPA/LESJ es un unico aerodromo). */
const SAME_AD = { LESJ: "LEPA" };

// --------------------------------------------------------------- indice AIP
async function aipIndex() {
  if (!existsSync(INDEX) || refresh) {
    if (offline) throw new Error(`falta ${INDEX} y estas en --offline`);
    console.log("Descargando el indice del AIP...");
    const res = await fetch(AIP + "AIP-es.html");
    if (!res.ok) throw new Error(`indice del AIP: HTTP ${res.status}`);
    mkdirSync(AIP_CACHE, { recursive: true });
    writeFileSync(INDEX, await res.text());
  }
  const html = readFileSync(INDEX, "utf8");

  // LE_AD_2_<ICAO>[_<ICAO2>]_SID_<n>_<es|en>.pdf
  const charts = new Map(); // ICAO -> Map(n -> {url, file})
  for (const m of html.matchAll(
    /href="(contenido_AIP\/AD\/AD2\/[^/]+\/(LE_AD_2_([A-Z_]+?)_SID_(\d+)_([a-z]{2})\.pdf))"/g
  )) {
    const [, path, , icaos, n] = m;
    const icaoList = icaos.split("_").map((i) => SAME_AD[i] ?? i);
    for (const icao of new Set(icaoList)) {
      if (!/^[A-Z]{4}$/.test(icao)) continue;
      if (!charts.has(icao)) charts.set(icao, new Map());
      const prev = charts.get(icao).get(n);
      // se prefiere la carta en espanol cuando existe
      if (prev && prev.file.includes("_es.pdf")) continue;
      charts.get(icao).set(n, { url: AIP + path, file: path.split("/").pop() });
    }
  }
  return charts;
}

// ------------------------------------------------- puntos del AIP (En-route)
// El conjunto de puntos del AIP sirve de lista blanca: una SID solo se acepta
// si su nombre es un punto publicado.
async function aipPoints() {
  const enr = (await import("./lib/aixm.mjs")).loadEnroute;
  const { points } = await enr({ cache: CACHE, offline });
  return new Set(points.values());
}

// ------------------------------------------------------------- pdftotext
async function pdfToText(file) {
  let proc;
  try {
    proc = Bun.spawn(["pdftotext", "-layout", "-enc", "UTF-8", file, "-"], {
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch {
    throw new Error("no encuentro pdftotext: instala poppler (o xpdf) y anade su carpeta al PATH");
  }
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`pdftotext fallo en ${file}: ${err.trim()}`);
  return out;
}

// --------------------------------------------------------------- parser
const RUNWAY = /\b(?:PISTA|RWY|RUNWAY)\s+(\d{2}[LRC]?)\b/;
const ROW = /^\s*(\d{3})\s+([A-Z]{2,3})\s+([A-Z0-9]{2,7})\b/;
/** Encabezado de tabla: "SIE2U", "SIE2U:" o "BUDIT3R RNAV1". */
const DES_LINE = /^\s*([A-Zl]{2,6}\d{1,2}[A-Zl])\s*(?::|(?:RNAV|RNP)\S*.*)?$/;
/** Designador SID: 2-6 letras + 1-2 digitos + letra (BAVER6G, CDP2L, RBO2U). */
const SID_TOKEN = /\b([A-Zl]{2,6}\d{1,2}[A-Zl])\b/g;
const ODP = /SALIDA DE CONTINGENCIA|CONTINGENCY DEPARTURE|\bODP\b/;

// En algunas cartas la "I" se extrae como "l" minuscula (BARDl3V).
const fixDesignator = (t) => (/[l]/.test(t) ? t.replace(/l/g, "I").toUpperCase() : t);

const nameOf = (designator) => designator.replace(/\d{1,2}[A-Z]$/, "");

/**
 * Secuencias de puntos que se pueden leer de la tabla. Solo se usan para
 * completar los puntos intermedios; la salida se toma del nombre de la SID.
 */
function parseTables(text) {
  const found = [];
  let current = null;
  let lastSerial = 0;

  const close = () => {
    if (current && current.designator && current.points.length) found.push(current);
    current = null;
  };

  for (const page of text.split(/\f/)) {
    // la pista y el encabezado de la SID son de la pagina: al cambiar de pagina
    // no se arrastran (evita etiquetar una tabla con la SID de la anterior)
    let runway = page.match(RUNWAY)?.[1] ?? null;
    let candidate = null;
    close();

    for (const raw of page.split(/\r?\n/)) {
      const line = raw.replace(/\s+$/, "");

      const des = line.match(DES_LINE);
      if (des) {
        close();
        candidate = { designator: fixDesignator(des[1]), runway };
        continue;
      }

      const row = line.match(ROW);
      if (!row) continue;
      const serial = Number(row[1]);
      const point = row[3];
      if (serial === 1) {
        close();
        current = { designator: candidate?.designator ?? null, runway: candidate?.runway ?? runway, points: [] };
        lastSerial = 0;
      }
      if (!current || !candidate) continue;
      if (serial <= lastSerial) continue;
      lastSerial = serial;
      if (!/^(RW|AD|AP)\d/.test(point) && !current.points.includes(point)) current.points.push(point);
    }
  }
  close();
  return found;
}

/** Designadores y pistas de una carta, pagina a pagina. */
function chartDesignators(text) {
  const found = new Map(); // designator -> Set(runway)
  for (const page of text.split(/\f/)) {
    const rw = page.match(RUNWAY);
    for (const m of page.matchAll(SID_TOKEN)) {
      const designator = fixDesignator(m[1]);
      if (!found.has(designator)) found.set(designator, new Set());
      found.get(designator).add(rw?.[1] ?? null);
    }
  }
  return found;
}

// ------------------------------------------------------------------- main
const knowPoints = await aipPoints();
const links = await aipIndex();
let airports = [...links.keys()].sort();
if (only.length) airports = airports.filter((i) => only.includes(i));
if (!airports.length) throw new Error("no hay aerodromos con cartas SID en el indice del AIP");

mkdirSync(OUT_DIR, { recursive: true });
const summary = [];

for (const icao of airports) {
  const charts = [...links.get(icao).values()];
  const dir = join(AIP_CACHE, icao);
  mkdirSync(dir, { recursive: true });

  const byDesignator = new Map(); // designator -> {runways:Set, points:[]}
  const rejected = new Set();

  for (const chart of charts) {
    const file = join(dir, chart.file);
    if (!existsSync(file) || refresh) {
      if (offline) {
        console.log(`  ${icao}: falta ${chart.file} y estas en --offline`);
        continue;
      }
      const res = await fetch(chart.url);
      if (!res.ok) {
        console.log(`  ${icao}: ${chart.file} HTTP ${res.status}`);
        continue;
      }
      writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    }

    const text = await pdfToText(file);
    const sequences = parseTables(text);

    for (const [designator, runways] of chartDesignators(text)) {
      const exit = nameOf(designator);
      const seq = sequences.find((s) => s.designator === designator && s.points.at(-1) === exit);
      if (!knowPoints.has(exit) && !seq) {
        if (ODP.test(designator)) continue;
        rejected.add(designator);
        continue;
      }
      const entry = byDesignator.get(designator) ?? { exit, runways: new Set(), points: [] };
      for (const r of runways) if (r) entry.runways.add(r);
      if (seq && seq.points.length > entry.points.length) entry.points = seq.points;
      byDesignator.set(designator, entry);
    }
  }

  const sids = [...byDesignator.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([designator, entry]) => ({
      designator,
      exit: entry.exit,
      runways: [...entry.runways].sort(),
      ...(entry.points.length ? { points: entry.points } : {}),
    }));

  const out = {
    icao,
    source: "ENAIRE AIP AD 2, cartas SID (https://aip.enaire.es/AIP/)",
    charts: charts.map((c) => c.file),
    sids,
    ...(rejected.size ? { ignored: [...rejected].sort() } : {}),
  };
  writeFileSync(join(OUT_DIR, `${icao}.json`), JSON.stringify(out, null, 2) + "\n");

  const exits = [...new Set(sids.map((s) => s.exit))];
  summary.push({ icao, sids: sids.length, exits: exits.length });
  console.log(
    `${icao}: ${sids.length} SID · ${exits.length} puntos de salida` +
      (sids.length ? ` (${exits.slice(0, 8).join(" ")}${exits.length > 8 ? " ..." : ""})` : "")
  );
}

const withSids = summary.filter((s) => s.sids > 0);
console.log("");
console.log(`${withSids.length}/${summary.length} aerodromos con SID en el AIP`);
const empty = summary.filter((s) => !s.sids);
if (empty.length) console.log(`El AIP solo publica la carta grafica en: ${empty.map((s) => s.icao).join(" ")}`);
