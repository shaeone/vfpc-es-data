#!/usr/bin/env bun
// One-off helper: turns the SID designators read from the ENAIRE AIP SID charts
// (one per line: "ICAO DESIGNATOR") into one authoring CSV per aerodrome.
// Not needed at runtime: data/source/*.csv is the maintained source of truth.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";

const input = process.argv[2];
if (!input) {
  console.error("usage: bun build-source-csv.mjs <icao-designators.txt> [outDir]");
  process.exit(2);
}
const outDir = process.argv[3] ?? join(import.meta.dir, "..", "source");
mkdirSync(outDir, { recursive: true });

const byAirport = new Map();
for (const line of readFileSync(input, "utf8").split(/\r?\n/)) {
  const [icao, designator] = line.trim().split(/\s+/);
  if (!icao || !designator) continue;
  if (!byAirport.has(icao)) byAirport.set(icao, new Set());
  byAirport.get(icao).add(designator);
}

const base = (d) => d.slice(0, d.search(/[0-9]/));
const isOneInsertionAway = (longer, shorter) => {
  if (longer.length !== shorter.length + 1) return false;
  for (let i = 0; i < longer.length; i++) {
    if (longer.slice(0, i) + longer.slice(i + 1) === shorter) return true;
  }
  return false;
};

let total = 0;
const summary = [];
for (const icao of [...byAirport.keys()].sort()) {
  let names = [...byAirport.get(icao)].sort();
  const counts = new Map();
  for (const n of names) counts.set(base(n), (counts.get(base(n)) ?? 0) + 1);

  // Drop PDF layout artefacts: a base seen once that is another well-used base
  // with one extra character (e.g. DIPIES3Q next to ten DIPESxx SIDs).
  const dropped = [];
  names = names.filter((n) => {
    const b = base(n);
    if ((counts.get(b) ?? 0) > 1) return true;
    for (const [other, count] of counts) {
      if (count >= 3 && isOneInsertionAway(b, other)) {
        dropped.push(`${n} (base ${b} -> ${other})`);
        return false;
      }
    }
    return true;
  });

  const groups = new Map();
  for (const n of names) {
    const b = base(n);
    if (!groups.has(b)) groups.set(b, []);
    groups.get(b).push(n);
  }

  const rows = [["point", "sids", "dir", "min", "max", "dests", "nodests", "route", "note"]];
  for (const [point, list] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
    rows.push([point, list.join(";"), "", "", "", "", "", "", ""]);
    total++;
  }

  const csv = rows.map((r) => r.join(",")).join("\n") + "\n";
  writeFileSync(join(outDir, `${icao}.csv`), csv);
  summary.push(`${icao}: ${names.length} SID designators, ${groups.size} exit points` +
    (dropped.length ? ` (dropped artefact: ${dropped.join(", ")})` : ""));
}
console.log(summary.join("\n"));
console.log(`\n${total} exit-point rows written to ${outDir}`);
