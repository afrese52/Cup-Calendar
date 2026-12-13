export type ImportHistoryCsvEntry = {
  importedAt: string;
  startDate: string | null;
  endDate: string | null;
  sourceHint: string | null;
  insertedCount: number;
  updatedCount: number;
  skippedCount: number;
  skippedWarningCount?: number | null;
  skippedPastCount?: number | null;
  skippedInvalidCount?: number | null;
};

const CSV_HEADERS = [
  'Importzeitpunkt',
  'Zeitraum von',
  'Zeitraum bis',
  'Quelle',
  'Neu',
  'Aktualisiert',
  'Übersprungen',
  'Unklare Zuordnung',
  'Vergangene Termine',
  'Fehlerhafte Karten',
];

function protectSpreadsheetFormula(value: string) {
  return /^[\s\u0000-\u001f]*[=+\-@]/.test(value) ? `'${value}` : value;
}

function quoteCsvCell(value: string | number | null) {
  const text = value == null ? '' : String(value);
  const safeText = typeof value === 'string' ? protectSpreadsheetFormula(text) : text;
  return `"${safeText.replaceAll('"', '""')}"`;
}

function csvRow(values: Array<string | number | null | undefined>) {
  return values.map((value) => quoteCsvCell(value ?? null)).join(';');
}

export function buildImportHistoryCsv(entries: ImportHistoryCsvEntry[]) {
  const rows = [
    csvRow(CSV_HEADERS),
    ...entries.map((entry) => csvRow([
      entry.importedAt,
      entry.startDate,
      entry.endDate,
      entry.sourceHint,
      entry.insertedCount,
      entry.updatedCount,
      entry.skippedCount,
      entry.skippedWarningCount,
      entry.skippedPastCount,
      entry.skippedInvalidCount,
    ])),
  ];

  return `\uFEFF${rows.join('\r\n')}\r\n`;
}
