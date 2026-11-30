#!/usr/bin/env bun
/**
 * Genera airports/<ICAO>.json (lo que sirve el worker al plugin) a partir de
 * source/<ICAO>.txt.
 *
 * Formato TXT (una linea por punto, opciones clave=valor):
 *   BARDI  BARDI3V BARDI3B  dir=odd min=240 max=340 dests=LE,GC route="NANDO2U SIE2U;SIE3B" note="Texto con espacios"
 *
 *   - Lo que va tras el punto y no lleva "=" son designadores SID (solo
 *     documentacion: el plugin no los usa).
 *   - Opciones: dir, min, max, dests, nodests, route, note.
 *   - dests/nodests: lista separada por comas o espacios.
 *   - route: alternativas separadas por ";", puntos separados por espacios.
 *     Entre comillas si el valor lleva espacios.
 *   - note: "-" = sin aviso; vacio = aviso ES por defecto; texto = ese aviso.
 *   - "#" inicia un comentario (de linea completa o al final).
 *
 * Varias filas/lineas con el mismo `point` se convierten en restricciones
 * alternativas de ese punto (se evaluan en orden).
 *
 * Tambien acepta .csv (point,sids,dir,min,max,dests,nodests,route,note) por si
 * alguien prepara un aerodromo a mano en hoja de calculo.
 *
 * Los ficheros que empiezan por "_" (p. ej. _ARCHIVO-MADRE.txt) se ignoran:
 * sirven de plantilla y no se convierten en aerodromo.
 */
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, basename } from "node:path";

process.on("uncaughtException", (error) => {
  console.error(`error: ${error?.message ?? error}`);
  process.exit(1);
});

const root = join(import.meta.dir, "..");
const sourceDir = join(root, "source");
const outDir = join(root, "airports");

const DEFAULT_ADVISORY =
  "Datos ES: restricciones pendientes de verificar contra el AIP.";

const stripBom = (text) => text.replace(/^\uFEFF/, "");

const parseCsv = (text) => {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === ",") { row.push(field); field = ""; continue; }
    if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; continue; }
    if (ch === "\r") continue;
    field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ""));
};

const list = (value) =>
  (value ?? "").split(";").map((s) => s.trim()).filter(Boolean);

/** Divide una linea TXT en tokens, respetando comillas dobles y comentarios. */
const tokenizeTxtLine = (line) => {
  const tokens = [];
  let cur = "";
  let quoted = false;
  let started = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else quoted = false;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"') { quoted = true; started = true; continue; }
    if (ch === "#") break;
    if (/\s/.test(ch)) {
      if (started || cur) { tokens.push(cur); cur = ""; started = false; }
      continue;
    }
    cur += ch;
  }
  if (started || cur) tokens.push(cur);
  return tokens;
};

const buildConstraint = (row, where) => {
  const constraint = {};

  if (row.dir) {
    const dir = row.dir.toLowerCase();
    if (dir !== "odd" && dir !== "even") {
      throw new Error(`dir invalido '${row.dir}' (${where})`);
    }
    // El plugin compara 'dir' con "EVEN"/"ODD" exactos (Constant.hpp), aunque
    // en los .txt se escriba en minusculas.
    constraint.dir = dir.toUpperCase();
  }
  if (row.min) constraint.min = Number(row.min);
  if (row.max) constraint.max = Number(row.max);
  if (row.dests) constraint.dests = list(row.dests);
  if (row.nodests) constraint.nodests = list(row.nodests);
  if (row.route) constraint.route = list(row.route);

  const note = (row.note ?? "").trim();
  if (note !== "-") {
    constraint.alerts = [{ warn: true, note: note || DEFAULT_ADVISORY }];
  }
  return constraint;
};

const parseCsvRows = (text, file) => {
  const parsed = parseCsv(stripBom(text));
  if (!parsed.length) return [];

  const header = parsed.shift().map((h) => h.trim().toLowerCase());
  const col = (name) => {
    const idx = header.indexOf(name);
    if (idx < 0) throw new Error(`${file}: falta la columna '${name}'`);
    return idx;
  };

  const pointIdx = col("point");
  const idx = {
    dir: header.indexOf("dir"),
    min: header.indexOf("min"),
    max: header.indexOf("max"),
    dests: header.indexOf("dests"),
    nodests: header.indexOf("nodests"),
    route: header.indexOf("route"),
    note: header.indexOf("note"),
  };
  const pick = (cells, i) => (i >= 0 ? (cells[i] ?? "").trim() : "");

  const rows = [];
  parsed.forEach((cells, i) => {
    const point = (cells[pointIdx] ?? "").trim().toUpperCase();
    if (!point) return;
    rows.push({
      point,
      dir: pick(cells, idx.dir),
      min: pick(cells, idx.min),
      max: pick(cells, idx.max),
      dests: pick(cells, idx.dests),
      nodests: pick(cells, idx.nodests),
      route: pick(cells, idx.route),
      note: pick(cells, idx.note),
      line: i + 2,
    });
  });
  return rows;
};

const parseTxtRows = (text, file) => {
  const rows = [];

  stripBom(text).split(/\r?\n/).forEach((line, i) => {
    const lineNo = i + 1;
    const tokens = tokenizeTxtLine(line);
    if (!tokens.length) return;

    const point = (tokens.shift() ?? "").trim().toUpperCase();
    if (!point) return;
    if (!/^[A-Z0-9]{2,12}$/.test(point)) {
      throw new Error(`${file}:${lineNo}: punto '${point}' no valido`);
    }

    const row = {
      point,
      dir: "",
      min: "",
      max: "",
      dests: "",
      nodests: "",
      route: "",
      note: "",
      line: lineNo,
    };

    for (const token of tokens) {
      const eq = token.indexOf("=");
      if (eq < 0) continue; // designador SID, solo documentacion

      const key = token.slice(0, eq).trim().toLowerCase();
      const value = token.slice(eq + 1).trim();

      switch (key) {
        case "dir": {
          const dir = value.toLowerCase();
          if (dir !== "odd" && dir !== "even") {
            throw new Error(`${file}:${lineNo}: dir debe ser 'odd' o 'even'`);
          }
          row.dir = dir;
          break;
        }
        case "min":
        case "max":
          if (!/^\d+$/.test(value)) {
            throw new Error(`${file}:${lineNo}: ${key} debe ser un entero (centenas de pies)`);
          }
          row[key] = value;
          break;
        case "dests":
        case "nodests":
          row[key] = value.split(/[,\s]+/).filter(Boolean).join(";");
          break;
        case "route":
          row.route = value.split(";").map((s) => s.trim()).filter(Boolean).join(";");
          break;
        case "note":
          row.note = value;
          break;
        default:
          throw new Error(`${file}:${lineNo}: opcion desconocida '${key}'`);
      }
    }

    rows.push(row);
  });

  return rows;
};

mkdirSync(outDir, { recursive: true });

const files = readdirSync(sourceDir)
  .filter((f) => /\.(csv|txt)$/i.test(f) && !f.startsWith("_"))
  .sort();
if (files.length === 0) {
  console.error(`No hay ficheros CSV o TXT en ${sourceDir}`);
  process.exit(1);
}

const byIcao = new Map();
for (const file of files) {
  const icao = basename(file).replace(/\.(csv|txt)$/i, "").toUpperCase();
  if (!/^[A-Z]{4}$/.test(icao)) {
    throw new Error(`${file}: el nombre debe ser un ICAO de 4 letras (p. ej. LEVT.csv)`);
  }
  if (byIcao.has(icao)) {
    throw new Error(`${icao}: hay dos fuentes (${byIcao.get(icao)} y ${file}); deja solo una`);
  }
  byIcao.set(icao, file);
}

for (const [icao, file] of [...byIcao].sort((a, b) => a[0].localeCompare(b[0]))) {
  const text = readFileSync(join(sourceDir, file), "utf8");
  const rows = file.toLowerCase().endsWith(".csv")
    ? parseCsvRows(text, file)
    : parseTxtRows(text, file);

  const sids = [];
  const byPoint = new Map();

  for (const row of rows) {
    if (!byPoint.has(row.point)) {
      const entry = { point: row.point, constraints: [] };
      byPoint.set(row.point, entry);
      sids.push(entry);
    }
    byPoint.get(row.point).constraints.push(
      buildConstraint(row, `${file}:${row.line}`),
    );
  }

  if (sids.length === 0) throw new Error(`${file}: no contiene puntos de salida`);

  const document = { icao, sids };
  writeFileSync(join(outDir, `${icao}.json`), JSON.stringify(document, null, 2) + "\n");
  console.log(`${icao}: ${sids.length} punto(s) de salida -> airports/${icao}.json`);
}
