import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSearchConsoleCsv } from "./search-console-csv.ts";

const periods = {
  startDate: "2026-10-25",
  endDate: "2026-11-21",
  comparisonStartDate: "2026-09-27",
  comparisonEndDate: "2026-10-24",
};

function reportItem(
  queryComparisons,
  userCanonical = null,
  googleCanonical = null,
  url = "https://cupcal.af-software.app/turnierkalender-app/",
  indexing = {},
) {
  return {
    url,
    indexing: {
      verdict: null,
      coverageState: null,
      robotsTxtState: null,
      indexingState: null,
      lastCrawlTime: null,
      pageFetchState: null,
      userCanonical,
      googleCanonical,
      ...indexing,
    },
    queryComparisons,
  };
}

function parseGermanCsv(csv) {
  const text = csv.replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inQuotes) {
      if (character === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') {
        inQuotes = false;
      } else {
        cell += character;
      }
    } else if (character === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (character === ";") {
      row.push(cell);
      cell = "";
    } else if (character === "\r" && text[index + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      index += 1;
    } else {
      cell += character;
    }
  }

  assert.equal(inQuotes, false, "CSV endet innerhalb eines zitierten Feldes");
  assert.equal(cell, "", "CSV endet ohne abschließenden Zeilenumbruch");
  assert.deepEqual(row, [], "CSV endet mit einer unvollständigen Zeile");
  return rows;
}

test("exportiert beide Zeiträume mit Position und verständlichen Hinweisen", () => {
  const csv = buildSearchConsoleCsv([reportItem([{
    query: "cupcal kalender",
    currentClicks: 8,
    currentImpressions: 100,
    currentPosition: 4.5,
    comparisonClicks: 3,
    comparisonImpressions: 50,
    comparisonPosition: 5.5,
    status: "both",
  }])], periods);

  assert.ok(csv.startsWith("\uFEFF"));
  assert.ok(csv.includes(
    '"Seite";"Zeitraum";"Suchbegriff";"Klicks";"Impressionen";"Position";"Website-Canonical";"Google-Canonical";"Canonical-Status";"Indexierungsstatus";"Indexierung";"Google-Abruf";"Robots.txt";"Letzter Crawl"',
  ));
  assert.ok(csv.includes('"Aktuell: 2026-10-25 bis 2026-11-21";"cupcal kalender";"8";"100";"4.5"'));
  assert.ok(csv.includes('"Vergleich: 2026-09-27 bis 2026-10-24";"cupcal kalender";"3";"50";"5.5"'));
  assert.ok(csv.includes("Google blendet seltene oder anonymisierte Suchanfragen möglicherweise aus."));
});

test("hält die Positionsspalte numerisch und erklärt den Import mit deutscher Region", () => {
  const csv = buildSearchConsoleCsv([reportItem([{
    query: "cupcal kalender",
    currentClicks: 1,
    currentImpressions: 10,
    currentPosition: 3.5,
    comparisonClicks: null,
    comparisonImpressions: null,
    comparisonPosition: null,
    status: "new",
  }])], periods);
  const [headers, ...rows] = parseGermanCsv(csv);
  const positionIndex = headers.indexOf("Position");
  const positionCells = rows.map((row) => row[positionIndex]).filter(Boolean);

  assert.deepEqual(positionCells, ["3.5"]);
  assert.ok(positionCells.every((value) => Number.isFinite(Number(value))));
  assert.ok(rows.some((row) => row[2].includes("Für deutsches Excel den XLSX-Export direkt öffnen")));
  assert.ok(rows.some((row) => row[2].includes("Excel: Daten > Aus Text/CSV")));
  assert.ok(rows.some((row) => row[2].includes("Google Tabellen: vor dem CSV-Import")));
  assert.ok(rows.every((row) => row[2].includes("Positionen verwenden den Dezimalpunkt")
    ? row[positionIndex] === ""
    : true));
});

test("erhält ä, ö, ü und ß im Suchbegriff samt CSV-Formatierung", () => {
  const query = 'Bär, zwölf, grün, süß; "Finale"';
  const csv = buildSearchConsoleCsv([reportItem([{
    query,
    currentClicks: 1,
    currentImpressions: 2,
    currentPosition: 3,
    comparisonClicks: null,
    comparisonImpressions: null,
    comparisonPosition: null,
    status: "new",
  }])], periods);

  assert.ok(csv.startsWith("\uFEFF"));
  assert.ok(csv.includes(`;"${query.replaceAll('"', '""')}"`));
  const queryRow = parseGermanCsv(csv).find((row) => row[2] === query);
  assert.ok(queryRow, "alle Umlaute und ß bleiben im importierten Suchbegriff erhalten");
});

test("erhält Akzentzeichen und nichtlateinische Schrift im UTF-8-CSV", () => {
  const query = 'café, mañana, déjà vu; 東京, Привет, مرحبا';
  const csv = buildSearchConsoleCsv([reportItem([{
    query,
    currentClicks: 4,
    currentImpressions: 19,
    currentPosition: 6.2,
    comparisonClicks: null,
    comparisonImpressions: null,
    comparisonPosition: null,
    status: "new",
  }])], periods);
  const utf8RoundTrip = Buffer.from(csv, "utf8").toString("utf8");

  assert.ok(utf8RoundTrip.startsWith("\uFEFF"));
  assert.ok(utf8RoundTrip.includes(`;"${query}"`));
  const rows = parseGermanCsv(utf8RoundTrip);
  const queryRow = rows.find((row) => row[2] === query);
  assert.ok(queryRow, "Akzentzeichen, Japanisch, Kyrillisch und Arabisch bleiben erhalten");
  assert.equal(queryRow.length, 14, "das Semikolon bleibt innerhalb einer CSV-Zelle");
});

test("hält arabische und lateinische Suchbegriffe samt Spaltenzuordnung lesbar", () => {
  const query = 'بطولة Fortnite 2026; "cupcal.af-software.app" التسجيل';
  const pageUrl = "https://cupcal.af-software.app/turnierkalender-app/2026/";
  const websiteCanonical = "https://www.cupcal.af-software.app/turnierkalender-app/";
  const googleCanonical = "https://cupcal.af-software.app/turnierkalender-app/";
  const csv = buildSearchConsoleCsv([reportItem([{
    query,
    currentClicks: 7,
    currentImpressions: 41,
    currentPosition: 3.5,
    comparisonClicks: null,
    comparisonImpressions: null,
    comparisonPosition: null,
    status: "new",
  }], websiteCanonical, googleCanonical, pageUrl)], periods);
  const utf8RoundTrip = Buffer.from(csv, "utf8").toString("utf8");
  const [headers, ...rows] = parseGermanCsv(utf8RoundTrip);
  const queryRow = rows.find((row) => row[2] === query);

  assert.ok(utf8RoundTrip.startsWith("\uFEFF"));
  assert.ok(utf8RoundTrip.includes(`;"${query.replaceAll('"', '""')}"`));
  assert.ok(queryRow, "arabische und lateinische Zeichen bleiben in ihrer ursprünglichen Reihenfolge");
  assert.equal(headers.length, 14);
  assert.equal(queryRow.length, 14);
  assert.ok(rows.every((row) => row.length === 14), "jede importierte Zeile hat vierzehn Spalten");
  assert.equal(queryRow[0], pageUrl);
  assert.equal(queryRow[2], query);
  assert.equal(queryRow[3], "7");
  assert.equal(queryRow[4], "41");
  assert.equal(queryRow[5], "3.5");
  assert.equal(queryRow[6], websiteCanonical);
  assert.equal(queryRow[7], googleCanonical);
  assert.equal(queryRow[8], "Abweichend");
  assert.equal(queryRow[9], "Kein Indexierungsstatus verfügbar");
});

test("erhält zusammengesetzte und kombinierte Akzente im CSV unverändert", () => {
  const composedQuery = "café; déjà";
  const decomposedQuery = "cafe\u0301; de\u0301ja\u0300";
  assert.equal(composedQuery.normalize("NFD"), decomposedQuery);

  const csv = buildSearchConsoleCsv([reportItem([
    {
      query: composedQuery,
      currentClicks: 2,
      currentImpressions: 8,
      currentPosition: 3,
      comparisonClicks: null,
      comparisonImpressions: null,
      comparisonPosition: null,
      status: "new",
    },
    {
      query: decomposedQuery,
      currentClicks: 1,
      currentImpressions: 4,
      currentPosition: 5,
      comparisonClicks: null,
      comparisonImpressions: null,
      comparisonPosition: null,
      status: "new",
    },
  ])], periods);
  const utf8RoundTrip = Buffer.from(csv, "utf8").toString("utf8");
  const [headers, ...rows] = parseGermanCsv(utf8RoundTrip);
  const composedRow = rows.find((row) => row[2] === composedQuery);
  const decomposedRow = rows.find((row) => row[2] === decomposedQuery);

  assert.equal(headers.length, 14);
  assert.ok(composedRow, "der zusammengesetzte Suchbegriff bleibt unverändert");
  assert.ok(decomposedRow, "die getrennten Kombinationszeichen bleiben unverändert");
  assert.equal(composedRow[2], composedQuery);
  assert.equal(decomposedRow[2], decomposedQuery);
  assert.equal(composedRow.length, 14);
  assert.equal(decomposedRow.length, 14);
  assert.ok(rows.every((row) => row.length === 14), "jede CSV-Zeile hat vierzehn Spalten");
});

test("hält Zeilenumbrüche im Suchbegriff innerhalb eines CSV-Feldes", () => {
  const query = 'fortnite\nmeisterschaft\r\n"Finale"; live';
  const nextQuery = "cupcal kalender nächstes Jahr";
  const csv = buildSearchConsoleCsv([
    reportItem([{
      query,
      currentClicks: 7,
      currentImpressions: 41,
      currentPosition: 3.5,
      comparisonClicks: 2,
      comparisonImpressions: 15,
      comparisonPosition: 5.2,
      status: "both",
    }], "https://cupcal.af-software.app/", "https://cupcal.af-software.app/"),
    reportItem([{
      query: nextQuery,
      currentClicks: 4,
      currentImpressions: 20,
      currentPosition: 6,
      comparisonClicks: null,
      comparisonImpressions: null,
      comparisonPosition: null,
      status: "new",
    }]),
  ], periods);
  const [headers, ...rows] = parseGermanCsv(csv);
  const queryRows = rows.filter((row) => row[2] === query);
  const followingRow = rows.find((row) => row[2] === nextQuery);

  assert.ok(csv.includes(`;"${query.replaceAll('"', '""')}"`));
  assert.equal(headers.length, 14);
  assert.equal(queryRows.length, 2, "der mehrzeilige Suchbegriff bleibt je Zeitraum ein Feld");
  assert.ok(queryRows.every((row) => row.length === 14), "beide Zeitraumzeilen behalten alle Spalten");
  assert.deepEqual(queryRows.map((row) => [row[3], row[4], row[5]]), [
    ["7", "41", "3.5"],
    ["2", "15", "5.2"],
  ]);
  assert.ok(followingRow, "der folgende Bericht bleibt als eigene Zeile erhalten");
  assert.equal(followingRow.length, 14);
  assert.equal(followingRow[0], "https://cupcal.af-software.app/turnierkalender-app/");
  assert.equal(followingRow[3], "4");
  assert.equal(followingRow[4], "20");
  assert.equal(followingRow[5], "6");
  assert.ok(rows.every((row) => row.length === 14), "jede importierte Berichtszeile hat alle Spalten");
});

test("exportiert übereinstimmende und abweichende Canonical-Adressen", () => {
  const matchingCanonical = "https://cupcal.af-software.app/";
  const mismatchedReport = reportItem(
    [],
    "https://www.cupcal.af-software.app/",
    matchingCanonical,
  );
  const matchingReport = reportItem([], matchingCanonical, matchingCanonical);
  const csv = buildSearchConsoleCsv([mismatchedReport, matchingReport], periods);

  assert.ok(csv.includes(
    '"https://www.cupcal.af-software.app/";"https://cupcal.af-software.app/";"Abweichend"',
  ));
  assert.ok(csv.includes(
    '"https://cupcal.af-software.app/";"https://cupcal.af-software.app/";"Übereinstimmend"',
  ));
});

test("kennzeichnet fehlende Canonical-Adressen im CSV ausdrücklich", () => {
  const csv = buildSearchConsoleCsv([
    reportItem([], null, "https://cupcal.af-software.app/"),
    reportItem([]),
  ], periods);

  assert.ok(csv.includes(
    '"Nicht verfügbar";"https://cupcal.af-software.app/";"Unvollständig"',
  ));
  assert.ok(csv.includes('"Nicht verfügbar";"Nicht verfügbar";"Unvollständig"'));
});

test("Tabellenimport trennt Canonicals, Sonderzeichen und lange URLs korrekt", () => {
  const matchingCanonical = "https://cupcal.af-software.app/turniere/";
  const longPageUrl = `https://cupcal.af-software.app/${"kalender/".repeat(22)}turnierkalender-für-europäische-meisterschaften/`;
  const csv = buildSearchConsoleCsv([
    reportItem([{
      query: 'Fußball für München; "Finale" – nächstes Jahr',
      currentClicks: 7,
      currentImpressions: 41,
      currentPosition: 3.5,
      comparisonClicks: null,
      comparisonImpressions: null,
      comparisonPosition: null,
      status: "both",
    }], matchingCanonical, matchingCanonical, longPageUrl),
    reportItem([], "https://www.cupcal.af-software.app/turniere/", matchingCanonical),
    reportItem([], null, matchingCanonical),
    reportItem([], null, null),
  ], periods);

  const [headers, ...rows] = parseGermanCsv(csv);
  assert.equal(headers.length, 14);
  assert.deepEqual(headers.slice(6), [
    "Website-Canonical",
    "Google-Canonical",
    "Canonical-Status",
    "Indexierungsstatus",
    "Indexierung",
    "Google-Abruf",
    "Robots.txt",
    "Letzter Crawl",
  ]);
  assert.ok(rows.every((row) => row.length === 14), "jede importierte Zeile hat alle Spalten");

  const queryRow = rows.find((row) => row[2] === 'Fußball für München; "Finale" – nächstes Jahr');
  assert.ok(queryRow, "Umlaute, Semikolon und Anführungszeichen bleiben lesbar");
  assert.equal(queryRow.length, 14);
  assert.equal(queryRow[0], longPageUrl);
  assert.equal(queryRow[6], matchingCanonical);
  assert.equal(queryRow[7], matchingCanonical);
  assert.equal(queryRow[8], "Übereinstimmend");
  assert.equal(queryRow[9], "Kein Indexierungsstatus verfügbar");

  const canonicalRows = rows.filter((row) => row[2] === "Keine sichtbaren Suchbegriffe für diesen Zeitraum gemeldet");
  assert.ok(canonicalRows.some((row) => row[6] === "https://www.cupcal.af-software.app/turniere/"
    && row[7] === matchingCanonical
    && row[8] === "Abweichend"));
  assert.ok(canonicalRows.some((row) => row[6] === "Nicht verfügbar"
    && row[7] === matchingCanonical
    && row[8] === "Unvollständig"));
  assert.ok(canonicalRows.some((row) => row[6] === "Nicht verfügbar"
    && row[7] === "Nicht verfügbar"
    && row[8] === "Unvollständig"));
});

test("erhält lange Canonical-Adressen unverändert im Tabellenexport", () => {
  const longWebsiteCanonical = `https://www.cupcal.af-software.app/${"turnierkalender/".repeat(22)}europäische-meisterschaften/`;
  const longGoogleCanonical = `https://cupcal.af-software.app/${"turnierkalender/".repeat(22)}europäische-meisterschaften/`;
  const csv = buildSearchConsoleCsv([
    reportItem([], longWebsiteCanonical, longGoogleCanonical),
  ], periods);
  const rows = parseGermanCsv(csv);
  const canonicalRow = rows.find((row) => row[2] === "Keine sichtbaren Suchbegriffe für diesen Zeitraum gemeldet");

  assert.ok(longWebsiteCanonical.length > 300);
  assert.ok(longGoogleCanonical.length > 300);
  assert.ok(canonicalRow, "der Canonical-Datensatz bleibt als Tabellenzeile erhalten");
  assert.equal(canonicalRow[6], longWebsiteCanonical);
  assert.equal(canonicalRow[7], longGoogleCanonical);
  assert.equal(canonicalRow[8], "Abweichend");
  assert.ok(csv.includes(`"${longWebsiteCanonical}"`));
  assert.ok(csv.includes(`"${longGoogleCanonical}"`));
});

test("kennzeichnet leere Zeiträume und schützt Suchbegriffe vor Tabellenformeln", () => {
  const csv = buildSearchConsoleCsv([
    reportItem([]),
    reportItem([{
      query: "=HYPERLINK(\"https://example.test\")",
      currentClicks: 1,
      currentImpressions: 2,
      currentPosition: 3,
      comparisonClicks: null,
      comparisonImpressions: null,
      comparisonPosition: null,
      status: "new",
    }]),
  ], periods);

  assert.equal(
    csv.match(/Keine sichtbaren Suchbegriffe für diesen Zeitraum gemeldet/g)?.length,
    3,
  );
  assert.ok(csv.includes(`"'=HYPERLINK(""https://example.test"")"`));
  assert.ok(csv.includes("Google blendet seltene oder anonymisierte Suchanfragen möglicherweise aus."));
});

test("schützt Formel-Suchbegriffe nach Tabulator oder Zeilenumbruch als einzelnes CSV-Feld", () => {
  const tabPrefixedQuery = '\t=HYPERLINK("https://example.test","Tab")';
  const newlinePrefixedQuery = '\n=SUM(1,2)';
  const csv = buildSearchConsoleCsv([reportItem([
    {
      query: tabPrefixedQuery,
      currentClicks: 5,
      currentImpressions: 23,
      currentPosition: 3.5,
      comparisonClicks: null,
      comparisonImpressions: null,
      comparisonPosition: null,
      status: "new",
    },
    {
      query: newlinePrefixedQuery,
      currentClicks: 2,
      currentImpressions: 11,
      currentPosition: 6,
      comparisonClicks: null,
      comparisonImpressions: null,
      comparisonPosition: null,
      status: "new",
    },
  ])], periods);
  const [headers, ...rows] = parseGermanCsv(Buffer.from(csv, "utf8").toString("utf8"));
  const tabRow = rows.find((row) => row[2] === `'${tabPrefixedQuery}`);
  const newlineRow = rows.find((row) => row[2] === `'${newlinePrefixedQuery}`);

  assert.equal(headers.length, 14);
  assert.ok(tabRow, "der Tabulatorwert bleibt ein einzelnes, entschärftes Suchbegriff-Feld");
  assert.ok(newlineRow, "der Zeilenumbruchwert bleibt ein einzelnes, entschärftes Suchbegriff-Feld");
  assert.deepEqual(tabRow.slice(2, 6), [`'${tabPrefixedQuery}`, "5", "23", "3.5"]);
  assert.deepEqual(newlineRow.slice(2, 6), [`'${newlinePrefixedQuery}`, "2", "11", "6"]);
  assert.equal(rows.filter((row) => row[2] === `'${tabPrefixedQuery}`).length, 1);
  assert.equal(rows.filter((row) => row[2] === `'${newlinePrefixedQuery}`).length, 1);
  assert.ok(rows.every((row) => row.length === 14), "jede CSV-Zeile behält alle 14 Spalten");
});

test("entschärft Formelzeichen in Seiten- und Canonical-Adressen im CSV-Rundlauf", () => {
  const pageUrl = '=HYPERLINK("https://example.test","Seite")';
  const websiteCanonical = '+HYPERLINK("https://example.test","Website")';
  const googleCanonical = '@SUM(1,2)';
  const csv = buildSearchConsoleCsv([reportItem([{
    query: "cupcal kalender",
    currentClicks: 4,
    currentImpressions: 18,
    currentPosition: 2.5,
    comparisonClicks: null,
    comparisonImpressions: null,
    comparisonPosition: null,
    status: "new",
  }], websiteCanonical, googleCanonical, pageUrl)], periods);

  const [headers, ...rows] = parseGermanCsv(Buffer.from(csv, "utf8").toString("utf8"));
  const queryRow = rows.find((row) => row[2] === "cupcal kalender");

  assert.equal(headers.length, 14);
  assert.ok(queryRow, "die Suchbegriffzeile bleibt im Tabellenexport erhalten");
  assert.deepEqual(queryRow.slice(0, 9), [
    `'${pageUrl}`,
    "Aktuell: 2026-10-25 bis 2026-11-21",
    "cupcal kalender",
    "4",
    "18",
    "2.5",
    `'${websiteCanonical}`,
    `'${googleCanonical}`,
    "Abweichend",
  ]);
  assert.ok(rows.every((row) => row.length === 14), "jede Zeile behält alle 14 Spalten");
  assert.ok(rows.every((row) => row[0] === `'${pageUrl}`));
  assert.ok(rows.every((row) => row[6] === `'${websiteCanonical}`));
  assert.ok(rows.every((row) => row[7] === `'${googleCanonical}`));
});

test("exportiert verständliche Crawlingstatus und kennzeichnet fehlende Werte", () => {
  const csv = buildSearchConsoleCsv([
    reportItem([], null, null, undefined, {
      verdict: "PASS",
      coverageState: "Eingereicht und indexiert",
      indexingState: "INDEXING_ALLOWED",
      pageFetchState: "SUCCESSFUL",
      robotsTxtState: "ALLOWED",
      lastCrawlTime: "2026-11-19T10:36:01Z",
    }),
    reportItem([], null, null, "https://cupcal.af-software.app/ohne-status/"),
    reportItem([], null, null, "https://cupcal.af-software.app/ohne-google-status/", {
      pageFetchState: "PAGE_FETCH_STATE_UNSPECIFIED",
      robotsTxtState: "ROBOTS_TXT_STATE_UNSPECIFIED",
    }),
  ], periods);
  const [headers, ...rows] = parseGermanCsv(csv);
  const populatedRow = rows.find((row) => row[0] === "https://cupcal.af-software.app/turnierkalender-app/"
    && row[2] === "Keine sichtbaren Suchbegriffe für diesen Zeitraum gemeldet");
  const missingRow = rows.find((row) => row[0] === "https://cupcal.af-software.app/ohne-status/"
    && row[2] === "Keine sichtbaren Suchbegriffe für diesen Zeitraum gemeldet");
  const unspecifiedRow = rows.find((row) => row[0] === "https://cupcal.af-software.app/ohne-google-status/"
    && row[2] === "Keine sichtbaren Suchbegriffe für diesen Zeitraum gemeldet");

  assert.deepEqual(headers.slice(9), [
    "Indexierungsstatus",
    "Indexierung",
    "Google-Abruf",
    "Robots.txt",
    "Letzter Crawl",
  ]);
  assert.ok(populatedRow);
  assert.deepEqual(populatedRow.slice(9), [
    "Eingereicht und indexiert",
    "Indexierung erlaubt",
    "Abruf erfolgreich",
    "Abruf durch robots.txt erlaubt",
    "2026-11-19T10:36:01Z",
  ]);
  assert.ok(missingRow);
  assert.deepEqual(missingRow.slice(9), [
    "Kein Indexierungsstatus verfügbar",
    "Nicht verfügbar (Google hat keinen Wert geliefert)",
    "Nicht verfügbar (Google hat keinen Wert geliefert)",
    "Nicht verfügbar (Google hat keinen Wert geliefert)",
    "Nicht verfügbar (Google hat keinen Wert geliefert)",
  ]);
  assert.ok(unspecifiedRow);
  assert.deepEqual(unspecifiedRow.slice(11, 13), [
    "Google meldet keinen Abrufstatus",
    "Google meldet keinen Robotsstatus",
  ]);
});
