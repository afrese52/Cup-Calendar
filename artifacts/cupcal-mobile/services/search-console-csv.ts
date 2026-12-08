import type { SearchConsoleReportItem } from '@workspace/api-client-react';

export type SearchConsoleCsvPeriods = {
  startDate: string;
  endDate: string;
  comparisonStartDate: string;
  comparisonEndDate: string;
};

const CSV_HEADERS = [
  'Seite',
  'Zeitraum',
  'Suchbegriff',
  'Klicks',
  'Impressionen',
  'Position',
  'Website-Canonical',
  'Google-Canonical',
  'Canonical-Status',
  'Indexierungsstatus',
  'Indexierung',
  'Google-Abruf',
  'Robots.txt',
  'Letzter Crawl',
];
const INSPECTION_VALUE_NOT_AVAILABLE = 'Nicht verfügbar (Google hat keinen Wert geliefert)';
const INDEXING_STATE_LABELS: Record<string, string> = {
  INDEXING_ALLOWED: 'Indexierung erlaubt',
  BLOCKED_BY_META_TAG: 'Durch noindex-Meta-Angabe blockiert',
  BLOCKED_BY_HTTP_HEADER: 'Durch noindex-HTTP-Header blockiert',
  BLOCKED_BY_ROBOTS_TXT: 'Durch robots.txt blockiert',
  INDEXING_STATE_UNSPECIFIED: 'Google meldet keinen Indexierungsstatus',
};
const PAGE_FETCH_STATE_LABELS: Record<string, string> = {
  PAGE_FETCH_STATE_UNSPECIFIED: 'Google meldet keinen Abrufstatus',
  SUCCESSFUL: 'Abruf erfolgreich',
  SOFT_404: 'Seite scheint nicht vorhanden zu sein (Soft-404)',
  BLOCKED_ROBOTS_TXT: 'Durch robots.txt blockiert',
  NOT_FOUND: 'Seite nicht gefunden',
  ACCESS_DENIED: 'Zugriff verweigert',
  SERVER_ERROR: 'Serverfehler beim Abruf',
  REDIRECT_ERROR: 'Weiterleitungsfehler',
  BLOCKED_4XX: 'Durch einen 4xx-Fehler blockiert',
  INTERNAL_CRAWL_ERROR: 'Interner Google-Crawlfehler',
};
const ROBOTS_TXT_STATE_LABELS: Record<string, string> = {
  ALLOWED: 'Abruf durch robots.txt erlaubt',
  DISALLOWED: 'Durch robots.txt nicht erlaubt',
  ROBOTS_TXT_STATE_UNSPECIFIED: 'Google meldet keinen Robotsstatus',
};
const HIDDEN_QUERIES_NOTICE =
  'Hinweis: Google blendet seltene oder anonymisierte Suchanfragen möglicherweise aus. Die Liste kann unvollständig sein.';
const POSITION_IMPORT_NOTICE =
  'Importhinweis: Positionen verwenden den Dezimalpunkt (z. B. 3.5). Für deutsches Excel den XLSX-Export direkt öffnen; Positionen bleiben Zahlen, ohne CSV-Trennzeichen- oder Zeichensatzauswahl. Beim CSV-Import in Excel: Daten > Aus Text/CSV; in Power Query bei „Position“ Typ ändern > Mit Gebietsschema > Dezimalzahl, Englisch (USA). Google Tabellen: vor dem CSV-Import unter Datei > Einstellungen das Gebietsschema USA wählen; danach bei Bedarf auf Deutschland zurückstellen.';

function canonicalCsvValues(item: SearchConsoleReportItem): [string, string, string] {
  const websiteCanonical = item.indexing?.userCanonical?.trim() || null;
  const googleCanonical = item.indexing?.googleCanonical?.trim() || null;
  const status = !websiteCanonical || !googleCanonical
    ? 'Unvollständig'
    : websiteCanonical === googleCanonical
      ? 'Übereinstimmend'
      : 'Abweichend';

  return [
    websiteCanonical ?? 'Nicht verfügbar',
    googleCanonical ?? 'Nicht verfügbar',
    status,
  ];
}

function formatInspectionState(value: string | null, labels: Record<string, string>) {
  const normalizedValue = value?.trim();
  if (!normalizedValue) return INSPECTION_VALUE_NOT_AVAILABLE;
  return labels[normalizedValue] ?? normalizedValue
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (character) => character.toLocaleUpperCase('de-DE'));
}

function crawlCsvValues(item: SearchConsoleReportItem): [string, string, string, string, string] {
  const coverageState = item.indexing.coverageState?.trim()
    || item.indexing.verdict?.trim()
    || null;
  const lastCrawlTime = item.indexing.lastCrawlTime?.trim() || null;
  return [
    coverageState ?? 'Kein Indexierungsstatus verfügbar',
    formatInspectionState(item.indexing.indexingState, INDEXING_STATE_LABELS),
    formatInspectionState(item.indexing.pageFetchState, PAGE_FETCH_STATE_LABELS),
    formatInspectionState(item.indexing.robotsTxtState, ROBOTS_TXT_STATE_LABELS),
    lastCrawlTime ?? INSPECTION_VALUE_NOT_AVAILABLE,
  ];
}

function protectSpreadsheetFormula(value: string) {
  return /^[\s\u0000-\u001f]*[=+\-@]/.test(value) ? `'${value}` : value;
}

function quoteCsvCell(value: string | number | null) {
  const text = value == null ? '' : String(value);
  // Apply the guard to every string field, including page and canonical URLs.
  const safeText = typeof value === 'string' ? protectSpreadsheetFormula(text) : text;
  return `"${safeText.replaceAll('"', '""')}"`;
}

function csvRow(values: Array<string | number | null>) {
  return values.map(quoteCsvCell).join(';');
}

export type SearchConsoleExportCell = string | number | null;
export type SearchConsoleRowsOptions = {
  includeCsvImportNotice?: boolean;
};

export function buildSearchConsoleRows(
  items: SearchConsoleReportItem[],
  periods: SearchConsoleCsvPeriods,
  options: SearchConsoleRowsOptions = {},
): SearchConsoleExportCell[][] {
  const rows: SearchConsoleExportCell[][] = [CSV_HEADERS];
  const reportPeriods = [
    {
      label: 'Aktuell',
      startDate: periods.startDate,
      endDate: periods.endDate,
      clicks: 'currentClicks',
      impressions: 'currentImpressions',
      position: 'currentPosition',
    },
    {
      label: 'Vergleich',
      startDate: periods.comparisonStartDate,
      endDate: periods.comparisonEndDate,
      clicks: 'comparisonClicks',
      impressions: 'comparisonImpressions',
      position: 'comparisonPosition',
    },
  ] as const;

  for (const item of items) {
    const canonicalValues = canonicalCsvValues(item);
    const crawlValues = crawlCsvValues(item);
    for (const period of reportPeriods) {
      const periodLabel = `${period.label}: ${period.startDate} bis ${period.endDate}`;
      const visibleQueries = item.queryComparisons.filter(
        (query) => query[period.clicks] !== null
          || query[period.impressions] !== null
          || query[period.position] !== null,
      );

      if (visibleQueries.length === 0) {
        rows.push([
          item.url,
          periodLabel,
          'Keine sichtbaren Suchbegriffe für diesen Zeitraum gemeldet',
          null,
          null,
          null,
          ...canonicalValues,
          ...crawlValues,
        ]);
        continue;
      }

      for (const query of visibleQueries) {
        rows.push([
          item.url,
          periodLabel,
          query.query,
          query[period.clicks],
          query[period.impressions],
          query[period.position],
          ...canonicalValues,
          ...crawlValues,
        ]);
      }
    }

    rows.push([
      item.url,
      '',
      HIDDEN_QUERIES_NOTICE,
      null,
      null,
      null,
      ...canonicalValues,
      ...crawlValues,
    ]);
    if (options.includeCsvImportNotice !== false) {
      rows.push([
        item.url,
        '',
        POSITION_IMPORT_NOTICE,
        null,
        null,
        null,
        ...canonicalValues,
        ...crawlValues,
      ]);
    }
  }

  return rows;
}

export function buildSearchConsoleCsv(
  items: SearchConsoleReportItem[],
  periods: SearchConsoleCsvPeriods,
) {
  const rows = buildSearchConsoleRows(items, periods).map(csvRow);
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}
