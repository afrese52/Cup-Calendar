import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  compareSearchConsoleTypeDrift,
  checkSearchConsoleTypeDrift,
} from "./check-search-console-type-drift.mjs";

const workspaceRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const openApiText = readFileSync(
  path.join(workspaceRoot, "lib/api-spec/openapi.yaml"),
  "utf8",
);
const generatedTypesText = readFileSync(
  path.join(
    workspaceRoot,
    "lib/api-client-react/src/generated/api.schemas.ts",
  ),
  "utf8",
);

function replaceOnce(source, before, after) {
  assert.ok(source.includes(before), `Test-Fixture nicht gefunden: ${before}`);
  return source.replace(before, after);
}

function updateInterface(source, interfaceName, update) {
  const start = source.indexOf(`export interface ${interfaceName} {`);
  assert.notEqual(start, -1, `Interface nicht gefunden: ${interfaceName}`);
  const closingBrace = source.indexOf("\n}", start);
  assert.notEqual(closingBrace, -1, `Interface nicht abgeschlossen: ${interfaceName}`);
  const end = closingBrace + 2;
  return `${source.slice(0, start)}${update(source.slice(start, end))}${source.slice(end)}`;
}

test("Search-Console-Vertrag und generierte Typen stimmen überein", () => {
  assert.deepEqual(compareSearchConsoleTypeDrift(openApiText, generatedTypesText), []);
  assert.deepEqual(checkSearchConsoleTypeDrift(), { ok: true, errors: [] });
});

test("meldet zusätzliche OpenAPI-Felder, die im generierten Typ fehlen", () => {
  const changedOpenApi = replaceOnce(
    openApiText,
    '        position: { type: ["number", "null"] }\n      required: [query, clicks, impressions, ctr, position]',
    '        position: { type: ["number", "null"] }\n        newMetric: { type: number }\n      required: [query, clicks, impressions, ctr, position]',
  );

  const errors = compareSearchConsoleTypeDrift(changedOpenApi, generatedTypesText);
  assert.ok(errors.includes("Feld fehlt in SearchConsoleQuery: newMetric"));
});

test("meldet fehlende Felder im generierten Typ", () => {
  const changedGeneratedTypes = updateInterface(
    generatedTypesText,
    "SearchConsoleQuery",
    (declaration) =>
      declaration.replace(
        "  /** @nullable */\n  position: number | null;",
        "",
      ),
  );

  const errors = compareSearchConsoleTypeDrift(openApiText, changedGeneratedTypes);
  assert.ok(errors.includes("Feld fehlt in SearchConsoleQuery: position"));
});

test("meldet abweichende Feldtypen und Pflichtstatus", () => {
  const changedGeneratedTypes = updateInterface(
    generatedTypesText,
    "SearchConsoleQuery",
    (declaration) =>
      declaration
        .replace("  query: string;", "  query?: string;")
        .replace(
          "  /** @nullable */\n  position: number | null;",
          "  position: number;",
        ),
  );

  const errors = compareSearchConsoleTypeDrift(openApiText, changedGeneratedTypes);
  assert.ok(
    errors.includes(
      "Pflichtstatus abweichend bei SearchConsoleQuery.query: OpenAPI pflichtig, TypeScript optional.",
    ),
  );
  assert.ok(
    errors.includes(
      "Typ abweichend bei SearchConsoleQuery.position: OpenAPI null|number, TypeScript number.",
    ),
  );
});

test("meldet geänderte Enum-Werte im OpenAPI-Vertrag", () => {
  const changedOpenApi = replaceOnce(
    openApiText,
    "enum: [both, new, not_visible]",
    "enum: [both, updated, not_visible]",
  );

  const errors = compareSearchConsoleTypeDrift(changedOpenApi, generatedTypesText);
  assert.ok(
    errors.some((error) =>
      error.startsWith("Typ abweichend bei SearchConsoleQueryComparison.status:"),
    ),
  );
});

test("meldet fehlende Felder in verschachtelten Berichtstypen", () => {
  const changedGeneratedTypes = replaceOnce(
    generatedTypesText,
    "  robotsTxtState: string | null;",
    "",
  );

  const errors = compareSearchConsoleTypeDrift(openApiText, changedGeneratedTypes);
  assert.ok(
    errors.includes(
      "Feld fehlt in SearchConsoleReportItemIndexing: robotsTxtState",
    ),
  );
});
