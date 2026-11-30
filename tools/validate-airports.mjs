#!/usr/bin/env bun
/**
 * Valida airports/*.json contra el esquema que el plugin espera de
 * "airport?icao=". Sale con código 1 si algo no es válido, para poder usarlo
 * como comprobación antes de publicar datos.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, basename } from "node:path";

const root = join(import.meta.dir, "..");
const dir = join(root, "airports");

const CONSTRAINT_KEYS = new Set([
  "dir", "min", "max", "dests", "nodests", "route", "points", "nopoints",
  "restrictions", "alerts",
]);
const AIRPORT_KEYS = new Set(["icao", "sids"]);

const errors = [];
const fail = (where, message) => errors.push(`${where}: ${message}`);

const isStringArray = (v) => Array.isArray(v) && v.every((s) => typeof s === "string");

const files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".json")).sort();
if (files.length === 0) {
  console.error(`No hay ficheros JSON en ${dir}`);
  process.exit(1);
}

for (const file of files) {
  const where = `airports/${file}`;
  let doc;
  try {
    doc = JSON.parse(readFileSync(join(dir, file), "utf8"));
  } catch (e) {
    fail(where, `JSON inválido: ${e.message}`);
    continue;
  }

  for (const key of Object.keys(doc)) {
    if (!AIRPORT_KEYS.has(key)) fail(where, `clave desconocida '${key}'`);
  }

  if (typeof doc.icao !== "string" || !/^[A-Z]{4}$/.test(doc.icao)) {
    fail(where, "icao debe ser 4 letras mayúsculas");
  } else if (basename(file, ".json") !== doc.icao) {
    fail(where, `el nombre del fichero no coincide con icao '${doc.icao}'`);
  }

  if (!Array.isArray(doc.sids) || doc.sids.length === 0) {
    fail(where, "sids debe ser un array no vacío");
    continue;
  }

  const seen = new Set();
  doc.sids.forEach((sid, i) => {
    const at = `${where} sids[${i}]`;
    if (!sid || typeof sid !== "object" || Array.isArray(sid)) return fail(at, "debe ser un objeto");
    if (typeof sid.point !== "string" || sid.point.length === 0) {
      fail(at, "point debe ser una cadena no vacía");
    } else {
      if (sid.point !== sid.point.toUpperCase()) fail(at, `point '${sid.point}' debe ir en mayúsculas`);
      if (seen.has(sid.point)) fail(at, `point '${sid.point}' duplicado`);
      seen.add(sid.point);
    }
    if (!Array.isArray(sid.constraints) || sid.constraints.length === 0) {
      return fail(at, "constraints debe ser un array no vacío");
    }
    sid.constraints.forEach((c, j) => {
      const cat = `${at}.constraints[${j}]`;
      if (!c || typeof c !== "object" || Array.isArray(c)) return fail(cat, "debe ser un objeto");
      for (const key of Object.keys(c)) {
        if (!CONSTRAINT_KEYS.has(key)) fail(cat, `clave desconocida '${key}'`);
      }
      if (c.dir !== undefined && c.dir !== "ODD" && c.dir !== "EVEN") {
        fail(cat, "dir debe ser 'ODD' o 'EVEN' (el plugin compara en mayusculas)");
      }
      for (const key of ["min", "max"]) {
        if (c[key] !== undefined && (!Number.isInteger(c[key]) || c[key] < 0 || c[key] > 660)) {
          fail(cat, `${key} debe ser entero entre 0 y 660 (centenas de pies)`);
        }
      }
      if (c.min !== undefined && c.max !== undefined && c.min > c.max) {
        fail(cat, "min no puede ser mayor que max");
      }
      for (const key of ["dests", "nodests", "route", "points", "nopoints"]) {
        if (c[key] !== undefined && !isStringArray(c[key])) fail(cat, `${key} debe ser un array de cadenas`);
      }
      if (c.alerts !== undefined) {
        if (!Array.isArray(c.alerts)) fail(cat, "alerts debe ser un array");
        else c.alerts.forEach((a, k) => {
          if (!a || typeof a !== "object") return fail(`${cat}.alerts[${k}]`, "debe ser un objeto");
          if (a.warn !== undefined && typeof a.warn !== "boolean") fail(`${cat}.alerts[${k}]`, "warn debe ser booleano");
          if (a.note !== undefined && typeof a.note !== "string") fail(`${cat}.alerts[${k}]`, "note debe ser una cadena");
        });
      }
    });
  });
}

if (errors.length) {
  console.error(`Validación fallida (${errors.length} error(es)):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`OK: ${files.length} aeródromo(s) válidos -> ${files.map((f) => basename(f, ".json")).join(", ")}`);
