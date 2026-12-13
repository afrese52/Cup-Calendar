#!/usr/bin/env node
// Prüft die Lizenzen aller installierten Abhängigkeiten des pnpm-Workspace.
// Aufruf: pnpm licenses list --json | node .github/scripts/check-dependency-licenses.mjs
// oder:   node .github/scripts/check-dependency-licenses.mjs pfad/zu/licenses.json

import { readFileSync } from "node:fs";

// Starke Copyleft-Lizenzen bzw. Lizenzen mit Nutzungsbeschränkung, die in einer
// geschlossenen App (Play Store) nicht verwendet werden dürfen.
const DENIED = [
  /^A?GPL/i,
  /^LGPL/i,
  /^SSPL/i,
  /^EUPL/i,
  /^OSL/i,
  /^CC-BY-NC/i,
  /^CC-BY-.*-NC/i,
  /^BUSL/i,
  /^Commons-Clause/i,
];

// Pakete ohne erkennbare Lizenzangabe, die geprüft und freigegeben wurden.
// Neue Einträge nur nach manueller Prüfung ergänzen.
const REVIEWED_UNKNOWN = new Set([
  "@replit/connectors-sdk", // Replit-Entwicklungswerkzeug, nicht im App-Bundle
  "@replit/vite-plugin-cartographer", // nur Dev-Server
  "@replit/vite-plugin-dev-banner", // nur Dev-Server
  "@replit/vite-plugin-runtime-error-modal", // nur Dev-Server
  "create-launch", // Werkzeug, nicht im App-Bundle
]);

function isDenied(id) {
  return DENIED.some((re) => re.test(id));
}

// Bewertet einen SPDX-Ausdruck: OR genügt eine erlaubte Alternative,
// AND verlangt, dass alle Teile erlaubt sind.
export function evaluateLicense(expr) {
  const cleaned = String(expr).trim().replace(/^\((.*)\)$/, "$1").trim();
  if (/\sOR\s/i.test(cleaned)) {
    return cleaned.split(/\s+OR\s+/i).some((p) => evaluateLicense(p));
  }
  if (/\sAND\s/i.test(cleaned)) {
    return cleaned.split(/\s+AND\s+/i).every((p) => evaluateLicense(p));
  }
  return !isDenied(cleaned.replace(/[()]/g, "").trim());
}

export function audit(report) {
  const problems = [];
  let total = 0;
  for (const [license, packages] of Object.entries(report)) {
    for (const pkg of packages) {
      total += 1;
      const label = `${pkg.name}@${(pkg.versions ?? []).join(",")}`;
      if (/^unknown$/i.test(license) || /^UNLICENSED$/i.test(license)) {
        if (!REVIEWED_UNKNOWN.has(pkg.name)) {
          problems.push(`${label}: keine Lizenzangabe (${license})`);
        }
      } else if (!evaluateLicense(license)) {
        problems.push(`${label}: nicht erlaubte Lizenz ${license}`);
      }
    }
  }
  return { total, problems };
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const input = process.argv[2] ? readFileSync(process.argv[2], "utf8") : readFileSync(0, "utf8");
  const { total, problems } = audit(JSON.parse(input));
  if (problems.length > 0) {
    console.error(`Lizenzprüfung fehlgeschlagen (${problems.length} von ${total} Paketen):`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`Lizenzprüfung bestanden: ${total} Pakete geprüft, keine verbotenen Lizenzen.`);
}
