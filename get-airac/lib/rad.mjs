/**
 * Documento RAD del Network Manager (Eurocontrol): descarga, lectura del XLSX
 * sin dependencias y utilidades de las hojas que usa el generador.
 *
 * Hojas utilizadas:
 *   Annex 3A DEP     restricciones de salida por aerodromo (ultimo punto SID, DCT)
 *   Annex 3B DCT     directos punto a punto con banda de niveles
 *   Annex 3B FRA LIM limite FRA y limite de DCT de cada ACC
 *   Annex 2B         listas blancas de DCT en FRA
 */
import { inflateRawSync } from "node:zlib";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const RAD_INDEX = "https://www.nm.eurocontrol.int/RAD/index.html";

// ------------------------------------------------------------------ ZIP / XLSX
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("XLSX invalido: no hay directorio central");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error("XLSX invalido: entrada corrupta");
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString("utf8", off + 46, off + 46 + nameLen);
    const lnameLen = buf.readUInt16LE(localOff + 26);
    const lextraLen = buf.readUInt16LE(localOff + 28);
    const start = localOff + 30 + lnameLen + lextraLen;
    const raw = buf.subarray(start, start + compSize);
    files.set(name, method === 0 ? raw : inflateRawSync(raw));
    off += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const unesc = (s) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");

export const clean = (s) =>
  String(s ?? "")
    .replace(/_x000D_/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const colIndex = (ref) => {
  let n = 0;
  for (const ch of ref.match(/^[A-Z]+/)[0]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

/** Devuelve Map(nombreHoja -> filas). Cada fila es un array de celdas. */
export function readXlsx(path) {
  const zip = readZip(readFileSync(path));
  const sharedFile = zip.get("xl/sharedStrings.xml");
  const shared = sharedFile
    ? [...sharedFile.toString("utf8").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
        unesc([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(""))
      )
    : [];
  const rels = zip.get("xl/_rels/workbook.xml.rels").toString("utf8");
  const relMap = new Map([...rels.matchAll(/Id="([^"]+)"[^>]*Target="([^"]+)".*?/g)].map((m) => [m[1], m[2]]));
  const workbook = zip.get("xl/workbook.xml").toString("utf8");
  const sheets = new Map();
  for (const m of workbook.matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) {
    const target = zip.get("xl/" + relMap.get(m[2]));
    if (!target) continue;
    const xml = target.toString("utf8");
    const rows = [];
    for (const rm of xml.matchAll(/<row[^>]*r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const cm of rm[2].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cm[1];
        const body = cm[2] ?? "";
        const ref = (attrs.match(/r="([A-Z]+\d+)"/) || [])[1];
        const type = (attrs.match(/t="([^"]+)"/) || [])[1];
        let val = "";
        if (type === "inlineStr") {
          val = unesc([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(""));
        } else {
          const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
          if (v !== undefined) val = type === "s" ? shared[+v] ?? "" : unesc(v);
        }
        if (ref) cells[colIndex(ref)] = clean(val);
      }
      rows[+rm[1] - 1] = cells;
    }
    sheets.set(m[1], rows.filter(Boolean));
  }
  return sheets;
}

/** Filas de datos de una hoja, como objetos con la cabecera de la fila 1. */
export function table(sheets, name) {
  const rows = sheets.get(name);
  if (!rows) throw new Error(`el RAD no trae la hoja "${name}"`);
  const header = rows[0].map((h) => clean(h));
  return rows
    .slice(1)
    .filter((r) => r.some((c) => c !== ""))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, clean(r[i] ?? "")])))
    .filter((r) => Object.values(r).some(Boolean));
}

// ------------------------------------------------------------------ utilidades
/** "FL055" -> 55, "FLFL145" -> 145, "FLMSA" / "" -> null */
export const parseFL = (value) => {
  if (!value) return null;
  const nums = value.match(/\d{2,3}/g);
  return nums ? +nums[nums.length - 1] : null;
};

/** designadores de un campo tipo "GALAT" o "(A1, A2)" */
export const designators = (value) =>
  clean(value)
    .replace(/[()]/g, " ")
    .split(/[\s,;]+/)
    .filter((t) => /^[A-Z0-9]{2,10}$/.test(t) && !/^(AND|THEN|DCT|VIA|EXC)$/.test(t));

// ------------------------------------------------------------------- descarga
/** Descarga (o reutiliza) el RAD vigente y devuelve {path, airac, file}. */
export async function ensureRad(cache, { offline = false, refresh = false } = {}) {
  mkdirSync(cache, { recursive: true });
  const memo = join(cache, ".rad");
  if (offline) {
    let cached = "";
    try {
      cached = readFileSync(memo, "utf8").trim();
    } catch {
      /* sin memo */
    }
    if (cached && existsSync(join(cache, cached))) return { path: join(cache, cached), file: cached, airac: airacOf(cached) };
    const any = [...(await import("node:fs")).readdirSync(cache)].find((f) => /^RAD_\d{4}_v[\d_]+\.xlsx$/.test(f));
    if (!any) throw new Error(`no hay RAD en ${cache} y estas en --offline`);
    return { path: join(cache, any), file: any, airac: airacOf(any) };
  }

  const html = await (await fetch(RAD_INDEX)).text();
  const m = html.match(/assets\/AIRAC-RAD_DATA\/CURRENT_AIRAC\/(RAD_(\d{4})_v[\d_]+\.xlsx)/);
  if (!m) throw new Error("no se encontro el RAD vigente en la web del NM");
  const [, file, airac] = m;
  const dest = join(cache, file);
  const isZip = () => existsSync(dest) && readFileSync(dest).subarray(0, 2).toString() === "PK";
  if (!isZip() || refresh) {
    console.log(`Descargando ${file} (AIRAC ${airac})...`);
    const res = await fetch(`https://www.nm.eurocontrol.int/RAD/${m[0]}`);
    if (!res.ok) throw new Error(`descarga del RAD: HTTP ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.subarray(0, 2).toString() !== "PK") throw new Error("la web del RAD no devolvio el XLSX (login?)");
    writeFileSync(dest, bytes);
  }
  writeFileSync(memo, file + "\n");
  return { path: dest, file, airac };
}

const airacOf = (file) => (file.match(/RAD_(\d{4})_/) ?? [])[1] ?? "actual";

/** Carga el RAD completo con las cuatro hojas que usa el generador. */
export async function loadRad(cache, opts = {}) {
  const { path, file, airac } = await ensureRad(cache, opts);
  const sheets = readXlsx(path);
  return {
    path,
    file,
    airac,
    cover: sheets.get("Cover")?.[0]?.[0] ?? "",
    sheets,
    dep: table(sheets, "Annex 3A DEP"),
    dct: table(sheets, "Annex 3B DCT"),
    fraLim: table(sheets, "Annex 3B FRA LIM"),
    airwayRules: table(sheets, "Annex 2B"),
  };
}
