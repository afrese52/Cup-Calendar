import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import {
  createSearchConsoleClient,
  buildSearchConsolePerformanceTrend,
  CUPCAL_SEARCH_CONSOLE_PROPERTY,
  getSearchConsoleRecommendationBasis,
  hasCrawlStatusSnapshotChanged,
  hasCanonicalSnapshotChanged,
  isSearchConsoleCrawlProblem,
  SearchConsoleError,
  shouldRecordCrawlStatusSnapshot,
  shouldRecordCanonicalSnapshot,
  summarizeSearchConsoleCrawlStatusHistory,
  validateSearchConsoleReportRequest,
} from "./searchConsole.ts";

test("classifies search impressions below and at the directional-review threshold", () => {
  assert.deepEqual(getSearchConsoleRecommendationBasis(99), {
    status: "limited",
    minimumImpressions: 100,
  });
  assert.deepEqual(getSearchConsoleRecommendationBasis(100), {
    status: "directional",
    minimumImpressions: 100,
  });
});

const now = new Date("2026-11-21T12:00:00.000Z");
const validRequest = {
  urls: ["https://cupcal.af-software.app/", "https://cupcal.af-software.app/turnierkalender-app/"],
  startDate: "2026-10-25",
  endDate: "2026-11-21",
  comparisonStartDate: "2026-09-27",
  comparisonEndDate: "2026-10-24",
};

function serviceAccountEnv() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    GOOGLE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: "cupcal-gsc@sample-project.iam.gserviceaccount.com",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
      token_uri: "https://oauth2.googleapis.com/token",
    }),
  };
}

test("validates reports to only allow CupCal HTTPS URLs and dates", () => {
  assert.deepEqual(validateSearchConsoleReportRequest(validRequest, now), validRequest);
  const leapYearRequest = {
    ...validRequest,
    startDate: "2024-02-29",
    endDate: "2024-03-01",
    comparisonStartDate: "2024-02-28",
    comparisonEndDate: "2024-02-29",
  };
  assert.deepEqual(validateSearchConsoleReportRequest(leapYearRequest, now), leapYearRequest);
  for (const url of [
    "http://cupcal.af-software.app/",
    "https://example.com/",
    "https://cupcal.af-software.app/?q=private",
    "https://cupcal.af-software.app.evil.test/",
  ]) {
    assert.throws(
      () => validateSearchConsoleReportRequest({ ...validRequest, urls: [url] }, now),
      /CupCal-Domain/,
    );
  }
  assert.throws(
    () => validateSearchConsoleReportRequest({ ...validRequest, endDate: "2026-11-22" }, now),
    /Zukunft/,
  );
  assert.throws(
    () => validateSearchConsoleReportRequest({ ...validRequest, startDate: "2025-06-01" }, now),
    /16 Monate/,
  );
});

test("speichert nur vollständige und veränderte Canonical-Zustände in der Historie", () => {
  const previous = {
    userCanonical: "https://cupcal.af-software.app/",
    googleCanonical: "https://www.cupcal.af-software.app/",
  };

  assert.equal(hasCanonicalSnapshotChanged(previous, { ...previous }), false);
  const changed = {
    ...previous,
    googleCanonical: "https://cupcal.af-software.app/",
  };
  assert.equal(hasCanonicalSnapshotChanged(previous, changed), true);
  assert.equal(shouldRecordCanonicalSnapshot(null, previous), true);
  assert.equal(shouldRecordCanonicalSnapshot(previous, { ...previous }), false);
  assert.equal(shouldRecordCanonicalSnapshot(previous, changed), true);
  assert.equal(shouldRecordCanonicalSnapshot(previous, {
    userCanonical: "https://cupcal.af-software.app/",
    googleCanonical: null,
  }), false);
});

test("prüft nur eindeutige CupCal-URLs und speichert Canonical-Snapshots", async () => {
  const calls = [];
  const snapshots = [];
  const client = createSearchConsoleClient({
    env: serviceAccountEnv(),
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), body: init?.body });
      if (String(url) === "https://oauth2.googleapis.com/token") {
        return Response.json({ access_token: "test-token", expires_in: 3600 });
      }
      return Response.json({
        inspectionResult: {
          indexStatusResult: {
            userCanonical: "https://cupcal.af-software.app/turnierkalender-app/",
            googleCanonical: "https://cupcal.af-software.app/turnierkalender-app/",
          },
        },
      });
    },
    canonicalHistoryStore: async (snapshot) => {
      snapshots.push(snapshot);
      return { firstDetectedAt: null, lastChangedAt: null, entries: [] };
    },
  });

  await client.inspectCanonicalPages([
    "https://cupcal.af-software.app/turnierkalender-app/",
    "https://cupcal.af-software.app/turnierkalender-app/",
  ]);

  assert.equal(calls.length, 2);
  assert.equal(snapshots.length, 1);
  assert.deepEqual(snapshots[0], {
    url: "https://cupcal.af-software.app/turnierkalender-app/",
    userCanonical: "https://cupcal.af-software.app/turnierkalender-app/",
    googleCanonical: "https://cupcal.af-software.app/turnierkalender-app/",
  });
  await assert.rejects(
    client.inspectCanonicalPages(["https://example.com/"]),
    /CupCal-Domain/,
  );
});

test("speichert Crawlingstatus nur bei einer Änderung", () => {
  const healthy = {
    verdict: "PASS",
    coverageState: "Submitted and indexed",
    robotsTxtState: "ALLOWED",
    indexingState: "INDEXING_ALLOWED",
    pageFetchState: "SUCCESSFUL",
  };
  const blocked = {
    ...healthy,
    verdict: "FAIL",
    indexingState: "BLOCKED_BY_ROBOTS_TXT",
    pageFetchState: "BLOCKED_ROBOTS_TXT",
  };

  assert.equal(hasCrawlStatusSnapshotChanged(healthy, { ...healthy }), false);
  assert.equal(hasCrawlStatusSnapshotChanged(healthy, blocked), true);
  assert.equal(shouldRecordCrawlStatusSnapshot(null, healthy), true);
  assert.equal(shouldRecordCrawlStatusSnapshot(healthy, { ...healthy }), false);
  assert.equal(shouldRecordCrawlStatusSnapshot(healthy, blocked), true);
  assert.equal(shouldRecordCrawlStatusSnapshot(null, {
    verdict: null,
    coverageState: null,
    robotsTxtState: null,
    indexingState: null,
    pageFetchState: null,
  }), false);
  assert.equal(isSearchConsoleCrawlProblem(blocked), true);
  assert.equal(isSearchConsoleCrawlProblem(healthy), false);
});

test("fasst Beginn und letzte Änderung des aktuellen Crawlingproblems zusammen", () => {
  const blocked = {
    verdict: "FAIL",
    coverageState: "Crawled - currently not indexed",
    robotsTxtState: "DISALLOWED",
    indexingState: "BLOCKED_BY_ROBOTS_TXT",
    pageFetchState: "BLOCKED_ROBOTS_TXT",
  };
  const changedWhileBlocked = { ...blocked, pageFetchState: "NOT_FOUND" };
  const healthy = {
    verdict: "PASS",
    coverageState: "Submitted and indexed",
    robotsTxtState: "ALLOWED",
    indexingState: "INDEXING_ALLOWED",
    pageFetchState: "SUCCESSFUL",
  };
  const history = [
    { ...changedWhileBlocked, observedAt: "2026-11-21T12:00:00.000Z" },
    { ...blocked, observedAt: "2026-11-20T12:00:00.000Z" },
    { ...healthy, observedAt: "2026-11-19T12:00:00.000Z" },
  ];

  assert.deepEqual(summarizeSearchConsoleCrawlStatusHistory(history), {
    problemStartedAt: "2026-11-20T12:00:00.000Z",
    problemLastChangedAt: "2026-11-21T12:00:00.000Z",
  });
  assert.deepEqual(summarizeSearchConsoleCrawlStatusHistory([
    { ...healthy, observedAt: "2026-11-22T12:00:00.000Z" },
    ...history,
  ]), {
    problemStartedAt: null,
    problemLastChangedAt: null,
  });
});

test("aggregates weekly trends and leaves unreported periods unknown", () => {
  const trend = buildSearchConsolePerformanceTrend([
    { keys: ["2026-10-01"], clicks: 2, impressions: 11 },
    { keys: ["2026-10-03"], clicks: 1, impressions: 7 },
    { keys: ["2026-10-10"], clicks: 4, impressions: 20 },
    { keys: ["2026-10-10"], clicks: 99, impressions: 99 },
    { keys: ["2027-01-01"], clicks: 8, impressions: 30 },
  ], "2026-10-01", "2026-12-31", Date.parse("2027-01-10T12:00:00Z"));

  assert.equal(trend.granularity, "week");
  assert.equal(trend.status, "partial");
  assert.equal(trend.possiblyDelayed, false);
  assert.equal(trend.latestReportedDate, "2026-10-10");
  assert.deepEqual(trend.points.slice(0, 3), [
    {
      startDate: "2026-10-01",
      endDate: "2026-10-04",
      clicks: 3,
      impressions: 18,
      reportedDays: 2,
      periodDays: 4,
    },
    {
      startDate: "2026-10-05",
      endDate: "2026-10-11",
      clicks: 4,
      impressions: 20,
      reportedDays: 1,
      periodDays: 7,
    },
    {
      startDate: "2026-10-12",
      endDate: "2026-10-18",
      clicks: null,
      impressions: null,
      reportedDays: 0,
      periodDays: 7,
    },
  ]);
});

test("markiert leere aktuelle Zeiträume als möglicherweise verspätet", () => {
  const trend = buildSearchConsolePerformanceTrend(
    [],
    "2026-11-19",
    "2026-11-21",
    now.getTime(),
  );

  assert.equal(trend.status, "empty");
  assert.equal(trend.possiblyDelayed, true);
  assert.equal(trend.latestReportedDate, null);
  assert.ok(trend.points.every((point) => point.clicks === null && point.impressions === null));
});

test("uses the readonly OAuth scope and maps index and search performance data", async () => {
  const calls = [];
  const historySnapshots = [];
  const crawlStatusSnapshots = [];
  const env = serviceAccountEnv();
  const client = createSearchConsoleClient({
    env,
    now: () => now.getTime(),
    canonicalHistoryStore: async (snapshot) => {
      historySnapshots.push(snapshot);
      return {
        firstDetectedAt: "2026-11-19T10:36:01.000Z",
        lastChangedAt: "2026-11-20T10:36:01.000Z",
        entries: [
          {
            observedAt: "2026-11-19T10:36:01.000Z",
            userCanonical: "https://www.cupcal.af-software.app/",
            googleCanonical: "https://cupcal.af-software.app/",
          },
          {
            observedAt: "2026-11-20T10:36:01.000Z",
            userCanonical: "https://cupcal.af-software.app/",
            googleCanonical: "https://cupcal.af-software.app/",
          },
        ],
      };
    },
    crawlStatusHistoryStore: async (snapshot) => {
      crawlStatusSnapshots.push(snapshot);
      return {
        problemStartedAt: "2026-11-18T10:36:01.000Z",
        problemLastChangedAt: "2026-11-20T10:36:01.000Z",
      };
    },
    fetchImpl: async (input, init = {}) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === "https://oauth2.googleapis.com/token") {
        const body = new URLSearchParams(String(init.body));
        const assertion = body.get("assertion");
        assert.ok(assertion);
        const claims = JSON.parse(Buffer.from(assertion.split(".")[1], "base64url").toString());
        assert.equal(claims.scope, "https://www.googleapis.com/auth/webmasters.readonly");
        return Response.json({ access_token: "mock-access-token", expires_in: 3600 });
      }
      if (url.endsWith("/urlInspection/index:inspect")) {
        const body = JSON.parse(String(init.body));
        assert.equal(body.siteUrl, CUPCAL_SEARCH_CONSOLE_PROPERTY);
        return Response.json({
          inspectionResult: {
            indexStatusResult: {
              verdict: "FAIL",
              coverageState: "Crawled - currently not indexed",
              robotsTxtState: "DISALLOWED",
              indexingState: "BLOCKED_BY_ROBOTS_TXT",
              pageFetchState: "BLOCKED_ROBOTS_TXT",
              lastCrawlTime: "2026-11-19T10:36:01Z",
              googleCanonical: "https://cupcal.af-software.app/",
              userCanonical: " https://www.cupcal.af-software.app/ ",
            },
          },
        });
      }
      assert.match(url, /searchAnalytics\/query$/);
      const body = JSON.parse(String(init.body));
      assert.deepEqual(body.dimensionFilterGroups, [{
        filters: [{
          dimension: "page",
          operator: "equals",
          expression: validRequest.urls[0],
        }],
      }]);
      if (body.dimensions[0] === "query") {
        assert.equal(body.rowLimit, 100);
        const comparisonPeriod = body.startDate === validRequest.comparisonStartDate;
        assert.equal(body.startDate, comparisonPeriod ? validRequest.comparisonStartDate : validRequest.startDate);
        assert.equal(body.endDate, comparisonPeriod ? validRequest.comparisonEndDate : validRequest.endDate);
        return Response.json({ rows: comparisonPeriod
          ? [
            { keys: ["cupcal kalender"], clicks: 3, impressions: 50, ctr: 0.06, position: 5.5 },
            { keys: ["alter cupcal begriff"], clicks: 1, impressions: 20, ctr: 0.05, position: 8.1 },
          ]
          : [
            { keys: ["cupcal kalender"], clicks: 8, impressions: 100, ctr: 0.08, position: 4.5 },
            { keys: ["fortnite cup termine"], clicks: 2, impressions: 30, ctr: 0.0667, position: 7.1 },
          ] });
      }
      const comparisonPeriod = body.startDate === validRequest.comparisonStartDate;
      assert.equal(body.startDate, comparisonPeriod ? validRequest.comparisonStartDate : validRequest.startDate);
      assert.equal(body.endDate, comparisonPeriod ? validRequest.comparisonEndDate : validRequest.endDate);
      if (body.dimensions[0] === "date") {
        assert.equal(body.rowLimit, 500);
        return Response.json({
          rows: [
            { keys: ["2026-11-19"], clicks: 2, impressions: 11 },
            { keys: ["2026-11-21"], clicks: 4, impressions: 21 },
          ],
        });
      }
      if (body.dimensions[0] === "country") {
        assert.equal(body.rowLimit, 250);
        return Response.json({
          rows: comparisonPeriod
            ? [
              { keys: ["deu"], clicks: 4, impressions: 100, ctr: 0.04, position: 9.1 },
              { keys: ["fra"], clicks: 1, impressions: 30, ctr: 0.033, position: 12.2 },
            ]
            : [
              { keys: ["deu"], clicks: 9, impressions: 280, ctr: 0.032, position: 8.1 },
              { keys: ["usa"], clicks: 2, impressions: 20, ctr: 0.1, position: 6.4 },
            ],
        });
      }
      if (body.dimensions[0] === "device") {
        assert.equal(body.rowLimit, 3);
        return Response.json({
          rows: comparisonPeriod
            ? [
              { keys: ["MOBILE"], clicks: 4, impressions: 120, ctr: 0.033, position: 7.1 },
              { keys: ["DESKTOP"], clicks: 2, impressions: 50, ctr: 0.04, position: 9.2 },
            ]
            : [
              { keys: ["MOBILE"], clicks: 7, impressions: 180, ctr: 0.0389, position: 6.4 },
              { keys: ["TABLET"], clicks: 1, impressions: 15, ctr: 0.067, position: 14.3 },
            ],
        });
      }
      if (body.dimensions[0] === "date") {
        assert.equal(body.rowLimit, 500);
        return Response.json({
          rows: [
            { keys: ["2026-11-21"], clicks: 0, impressions: 4 },
            { keys: ["2026-11-20"], clicks: 3, impressions: 17 },
          ],
        });
      }
      assert.deepEqual(body.dimensions, ["page"]);
      return Response.json({ rows: [{ clicks: 12, impressions: 340, ctr: 0.035, position: 8.2 }] });
    },
  });

  const result = await client.getReport({ ...validRequest, urls: [validRequest.urls[0]] });
  const { performanceTrend, ...reportWithoutTrend } = result[0];
  assert.deepEqual(reportWithoutTrend, {
    url: validRequest.urls[0],
    indexing: {
      verdict: "FAIL",
      coverageState: "Crawled - currently not indexed",
      robotsTxtState: "DISALLOWED",
      indexingState: "BLOCKED_BY_ROBOTS_TXT",
      lastCrawlTime: "2026-11-19T10:36:01Z",
      pageFetchState: "BLOCKED_ROBOTS_TXT",
      googleCanonical: "https://cupcal.af-software.app/",
      userCanonical: "https://www.cupcal.af-software.app/",
      canonicalHistory: {
        firstDetectedAt: "2026-11-19T10:36:01.000Z",
        lastChangedAt: "2026-11-20T10:36:01.000Z",
        entries: [
          {
            observedAt: "2026-11-19T10:36:01.000Z",
            userCanonical: "https://www.cupcal.af-software.app/",
            googleCanonical: "https://cupcal.af-software.app/",
          },
          {
            observedAt: "2026-11-20T10:36:01.000Z",
            userCanonical: "https://cupcal.af-software.app/",
            googleCanonical: "https://cupcal.af-software.app/",
          },
        ],
      },
      crawlStatusHistory: {
        problemStartedAt: "2026-11-18T10:36:01.000Z",
        problemLastChangedAt: "2026-11-20T10:36:01.000Z",
      },
    },
    performance: {
      clicks: 12,
      impressions: 340,
      ctr: 0.035,
      position: 8.2,
      recommendationBasis: { status: "directional", minimumImpressions: 100 },
    },
    countries: [
      { country: "DEU", clicks: 9, impressions: 280, ctr: 0.032, position: 8.1 },
      { country: "USA", clicks: 2, impressions: 20, ctr: 0.1, position: 6.4 },
    ],
    countryComparisons: [
      {
        country: "DEU",
        currentClicks: 9,
        currentImpressions: 280,
        currentCtr: 0.032,
        currentPosition: 8.1,
        comparisonClicks: 4,
        comparisonImpressions: 100,
        comparisonCtr: 0.04,
        comparisonPosition: 9.1,
      },
      {
        country: "FRA",
        currentClicks: null,
        currentImpressions: null,
        currentCtr: null,
        currentPosition: null,
        comparisonClicks: 1,
        comparisonImpressions: 30,
        comparisonCtr: 0.033,
        comparisonPosition: 12.2,
      },
      {
        country: "USA",
        currentClicks: 2,
        currentImpressions: 20,
        currentCtr: 0.1,
        currentPosition: 6.4,
        comparisonClicks: null,
        comparisonImpressions: null,
        comparisonCtr: null,
        comparisonPosition: null,
      },
    ],
    devices: [
      { device: "MOBILE", clicks: 7, impressions: 180, ctr: 0.0389, position: 6.4 },
      { device: "TABLET", clicks: 1, impressions: 15, ctr: 0.067, position: 14.3 },
    ],
    deviceComparisons: [
      {
        device: "MOBILE",
        currentClicks: 7,
        currentImpressions: 180,
        currentCtr: 0.0389,
        currentPosition: 6.4,
        comparisonClicks: 4,
        comparisonImpressions: 120,
        comparisonCtr: 0.033,
        comparisonPosition: 7.1,
      },
      {
        device: "DESKTOP",
        currentClicks: null,
        currentImpressions: null,
        currentCtr: null,
        currentPosition: null,
        comparisonClicks: 2,
        comparisonImpressions: 50,
        comparisonCtr: 0.04,
        comparisonPosition: 9.2,
      },
      {
        device: "TABLET",
        currentClicks: 1,
        currentImpressions: 15,
        currentCtr: 0.067,
        currentPosition: 14.3,
        comparisonClicks: null,
        comparisonImpressions: null,
        comparisonCtr: null,
        comparisonPosition: null,
      },
    ],
    queries: [
      { query: "cupcal kalender", clicks: 8, impressions: 100, ctr: 0.08, position: 4.5 },
      { query: "fortnite cup termine", clicks: 2, impressions: 30, ctr: 0.0667, position: 7.1 },
    ],
    queryComparisons: [
      {
        query: "cupcal kalender",
        currentClicks: 8,
        currentImpressions: 100,
        currentPosition: 4.5,
        comparisonClicks: 3,
        comparisonImpressions: 50,
        comparisonPosition: 5.5,
        status: "both",
      },
      {
        query: "fortnite cup termine",
        currentClicks: 2,
        currentImpressions: 30,
        currentPosition: 7.1,
        comparisonClicks: null,
        comparisonImpressions: null,
        comparisonPosition: null,
        status: "new",
      },
      {
        query: "alter cupcal begriff",
        currentClicks: null,
        currentImpressions: null,
        currentPosition: null,
        comparisonClicks: 1,
        comparisonImpressions: 20,
        comparisonPosition: 8.1,
        status: "not_visible",
      },
    ],
    queryLimitReached: { current: false, comparison: false },
  });
  assert.deepEqual(performanceTrend, {
    startDate: validRequest.startDate,
    endDate: validRequest.endDate,
    granularity: "day",
    status: "partial",
    possiblyDelayed: true,
    latestReportedDate: "2026-11-21",
    points: performanceTrend.points,
  });
  assert.equal(performanceTrend.points.length, 28);
  assert.deepEqual(performanceTrend.points.find(({ startDate }) => startDate === "2026-11-19"), {
    startDate: "2026-11-19",
    endDate: "2026-11-19",
    clicks: 2,
    impressions: 11,
    reportedDays: 1,
    periodDays: 1,
  });
  assert.deepEqual(performanceTrend.points.find(({ startDate }) => startDate === "2026-11-20"), {
    startDate: "2026-11-20",
    endDate: "2026-11-20",
    clicks: null,
    impressions: null,
    reportedDays: 0,
    periodDays: 1,
  });
  assert.deepEqual(performanceTrend.points.find(({ startDate }) => startDate === "2026-11-21"), {
    startDate: "2026-11-21",
    endDate: "2026-11-21",
    clicks: 4,
    impressions: 21,
    reportedDays: 1,
    periodDays: 1,
  });
  assert.deepEqual(historySnapshots, [{
    url: validRequest.urls[0],
    userCanonical: "https://www.cupcal.af-software.app/",
    googleCanonical: "https://cupcal.af-software.app/",
  }]);
  assert.deepEqual(crawlStatusSnapshots, [{
    url: validRequest.urls[0],
    verdict: "FAIL",
    coverageState: "Crawled - currently not indexed",
    robotsTxtState: "DISALLOWED",
    indexingState: "BLOCKED_BY_ROBOTS_TXT",
    pageFetchState: "BLOCKED_ROBOTS_TXT",
  }]);
  assert.equal(calls.length, 10);
  assert.ok(calls.slice(1).every(({ init }) => init.headers.authorization === "Bearer mock-access-token"));
  assert.ok(calls.slice(1).every(({ init }) => init.method === "POST"));
  for (const { init } of calls.slice(2)) {
    const body = JSON.parse(String(init.body));
    if (body.startDate === validRequest.comparisonStartDate) {
      assert.equal(body.endDate, validRequest.comparisonEndDate);
    } else {
      assert.equal(body.startDate, validRequest.startDate);
      assert.equal(body.endDate, validRequest.endDate);
    }
    assert.equal(body.dimensionFilterGroups[0].filters[0].expression, validRequest.urls[0]);
  }
});

test("returns zeros when Search Console has no performance row", async () => {
  const env = serviceAccountEnv();
  const client = createSearchConsoleClient({
    env,
    fetchImpl: async (input) => String(input) === "https://oauth2.googleapis.com/token"
      ? Response.json({ access_token: "mock-access-token", expires_in: 3600 })
      : Response.json(String(input).endsWith("/urlInspection/index:inspect")
        ? { inspectionResult: { indexStatusResult: { verdict: "NEUTRAL" } } }
        : {}),
  });

  const [result] = await client.getReport({ ...validRequest, urls: [validRequest.urls[0]] });
  assert.deepEqual(result?.performance, {
    clicks: 0,
    impressions: 0,
    ctr: 0,
    position: null,
    recommendationBasis: { status: "limited", minimumImpressions: 100 },
  });
  assert.deepEqual(result?.queries, []);
  assert.deepEqual(result?.queryComparisons, []);
  assert.deepEqual(result?.queryLimitReached, { current: false, comparison: false });
  assert.deepEqual(result?.countries, []);
  assert.deepEqual(result?.countryComparisons, []);
  assert.deepEqual(result?.devices, []);
  assert.deepEqual(result?.deviceComparisons, []);
});

test("erkennt die 100er-Grenze für jeden Zeitraum und jede Seite getrennt", async () => {
  const env = serviceAccountEnv();
  const client = createSearchConsoleClient({
    env,
    fetchImpl: async (input, init = {}) => {
      const url = String(input);
      if (url === "https://oauth2.googleapis.com/token") {
        return Response.json({ access_token: "mock-access-token", expires_in: 3600 });
      }
      if (url.endsWith("/urlInspection/index:inspect")) {
        return Response.json({ inspectionResult: { indexStatusResult: {} } });
      }

      const body = JSON.parse(String(init.body));
      if (body.dimensions[0] !== "query") return Response.json({ rows: [] });

      assert.equal(body.rowLimit, 100);
      const pageUrl = body.dimensionFilterGroups[0].filters[0].expression;
      const comparisonPeriod = body.startDate === validRequest.comparisonStartDate;
      const firstPage = pageUrl === validRequest.urls[0];
      const rowCount = firstPage
        ? comparisonPeriod ? 99 : 100
        : comparisonPeriod ? 100 : 99;
      return Response.json({
        rows: Array.from({ length: rowCount }, (_, index) => ({
          keys: [`${pageUrl}-${comparisonPeriod ? "compare" : "current"}-${index}`],
          clicks: 0,
          impressions: 1,
        })),
      });
    },
  });

  const result = await client.getReport(validRequest);
  assert.deepEqual(result.map(({ queryLimitReached }) => queryLimitReached), [
    { current: true, comparison: false },
    { current: false, comparison: true },
  ]);
});

test("filters visible search terms separately for each selected CupCal page", async () => {
  const requestedPages = [];
  const client = createSearchConsoleClient({
    env: serviceAccountEnv(),
    fetchImpl: async (input, init = {}) => {
      const url = String(input);
      if (url === "https://oauth2.googleapis.com/token") {
        return Response.json({ access_token: "mock-access-token", expires_in: 3600 });
      }
      if (url.endsWith("/urlInspection/index:inspect")) {
        return Response.json({ inspectionResult: { indexStatusResult: {} } });
      }
      const body = JSON.parse(String(init.body));
      const pageUrl = body.dimensionFilterGroups[0].filters[0].expression;
      const comparisonPeriod = body.startDate === validRequest.comparisonStartDate;
      requestedPages.push({
        pageUrl,
        dimensions: body.dimensions,
        startDate: body.startDate,
        endDate: body.endDate,
        comparisonPeriod,
      });
      if (body.dimensions[0] === "country") {
        return Response.json({
          rows: [{ keys: [pageUrl === validRequest.urls[0] ? "deu" : "fra"], clicks: comparisonPeriod ? 2 : 1, impressions: comparisonPeriod ? 8 : 4 }],
        });
      }
      if (body.dimensions[0] === "device") {
        return Response.json({
          rows: [{ keys: ["MOBILE"], clicks: comparisonPeriod ? 2 : 1, impressions: comparisonPeriod ? 8 : 4 }],
        });
      }
      return body.dimensions[0] === "query"
        ? Response.json({ rows: [{ keys: [`Suchbegriff ${comparisonPeriod ? "Vergleich" : "aktuell"} für ${pageUrl}`], clicks: 1, impressions: 4 }] })
        : Response.json({ rows: [{ clicks: 1, impressions: 4 }] });
    },
  });

  const result = await client.getReport(validRequest);
  assert.deepEqual(result.map((item) => item.queries[0]?.query), [
    `Suchbegriff aktuell für ${validRequest.urls[0]}`,
    `Suchbegriff aktuell für ${validRequest.urls[1]}`,
  ]);
  assert.deepEqual(result.map((item) => item.queryComparisons.map(({ query, status }) => [query, status])), [
    [
      [`Suchbegriff aktuell für ${validRequest.urls[0]}`, "new"],
      [`Suchbegriff Vergleich für ${validRequest.urls[0]}`, "not_visible"],
    ],
    [
      [`Suchbegriff aktuell für ${validRequest.urls[1]}`, "new"],
      [`Suchbegriff Vergleich für ${validRequest.urls[1]}`, "not_visible"],
    ],
  ]);
  assert.deepEqual(result.map((item) => item.countries[0]?.country), ["DEU", "FRA"]);
  assert.deepEqual(result.map((item) => item.countryComparisons[0]?.country), ["DEU", "FRA"]);
  assert.deepEqual(result.map((item) => item.devices[0]?.device), ["MOBILE", "MOBILE"]);
  assert.deepEqual(result.map((item) => item.deviceComparisons[0]?.device), ["MOBILE", "MOBILE"]);
  for (const dimension of ["query", "country", "device"]) {
    assert.equal(
      requestedPages.filter(({ dimensions }) => dimensions[0] === dimension).length,
      4,
    );
  }
  assert.ok(requestedPages.every(({ pageUrl }) => validRequest.urls.includes(pageUrl)));
  assert.ok(requestedPages.every(({ startDate, endDate, comparisonPeriod }) =>
    comparisonPeriod
      ? startDate === validRequest.comparisonStartDate && endDate === validRequest.comparisonEndDate
      : startDate === validRequest.startDate && endDate === validRequest.endDate));
});

test("sendet identische, überlappende, jahresübergreifende und Schalttag-Zeiträume unverändert an Google", async () => {
  const observedRequests = [];
  const client = createSearchConsoleClient({
    env: serviceAccountEnv(),
    now: () => now.getTime(),
    fetchImpl: async (input, init = {}) => {
      const url = String(input);
      if (url === "https://oauth2.googleapis.com/token") {
        return Response.json({ access_token: "mock-access-token", expires_in: 3600 });
      }
      if (url.endsWith("/urlInspection/index:inspect")) {
        return Response.json({ inspectionResult: { indexStatusResult: {} } });
      }

      const body = JSON.parse(String(init.body));
      observedRequests.push({
        dimension: body.dimensions[0],
        startDate: body.startDate,
        endDate: body.endDate,
      });
      return Response.json({ rows: [] });
    },
  });
  const scenarios = [
    {
      name: "identical leap-day periods",
      startDate: "2024-02-29",
      endDate: "2024-03-01",
      comparisonStartDate: "2024-02-29",
      comparisonEndDate: "2024-03-01",
    },
    {
      name: "overlapping periods across a year boundary",
      startDate: "2024-12-30",
      endDate: "2025-01-02",
      comparisonStartDate: "2024-12-31",
      comparisonEndDate: "2025-01-03",
    },
  ];
  const compareRequests = (left, right) =>
    JSON.stringify(left).localeCompare(JSON.stringify(right));

  for (const scenario of scenarios) {
    const request = {
      ...validRequest,
      urls: [validRequest.urls[0]],
      startDate: scenario.startDate,
      endDate: scenario.endDate,
      comparisonStartDate: scenario.comparisonStartDate,
      comparisonEndDate: scenario.comparisonEndDate,
    };
    assert.deepEqual(validateSearchConsoleReportRequest(request, now), request, scenario.name);
    observedRequests.length = 0;
    await client.getReport(request);

    const currentPeriod = { startDate: scenario.startDate, endDate: scenario.endDate };
    const comparisonPeriod = {
      startDate: scenario.comparisonStartDate,
      endDate: scenario.comparisonEndDate,
    };
    const expectedRequests = [
      { dimension: "page", ...currentPeriod },
      { dimension: "date", ...currentPeriod },
      { dimension: "query", ...currentPeriod },
      { dimension: "query", ...comparisonPeriod },
      { dimension: "country", ...currentPeriod },
      { dimension: "country", ...comparisonPeriod },
      { dimension: "device", ...currentPeriod },
      { dimension: "device", ...comparisonPeriod },
    ];
    assert.deepEqual(
      observedRequests.sort(compareRequests),
      expectedRequests.sort(compareRequests),
      scenario.name,
    );
  }
});

test("validates the comparison period independently", () => {
  assert.throws(
    () => validateSearchConsoleReportRequest({ ...validRequest, comparisonStartDate: "" }, now),
    /Zeitraum ist ungültig/,
  );
  assert.throws(
    () => validateSearchConsoleReportRequest({ ...validRequest, comparisonStartDate: "2026-02-30" }, now),
    /Zeitraum ist ungültig/,
  );
  assert.throws(
    () => validateSearchConsoleReportRequest({ ...validRequest, comparisonEndDate: "2026-11-22" }, now),
    /Zukunft/,
  );
  assert.throws(
    () => validateSearchConsoleReportRequest({
      ...validRequest,
      comparisonStartDate: "2026-10-25",
      comparisonEndDate: "2026-10-24",
    }, now),
    /Startdatum muss vor oder am Enddatum liegen/,
  );
  assert.throws(
    () => validateSearchConsoleReportRequest({ ...validRequest, comparisonStartDate: "2025-06-01" }, now),
    /16 Monate/,
  );
});

test("does not reveal Google error response contents", async () => {
  const client = createSearchConsoleClient({
    env: serviceAccountEnv(),
    fetchImpl: async (input) => String(input) === "https://oauth2.googleapis.com/token"
      ? Response.json({ access_token: "mock-access-token", expires_in: 3600 })
      : new Response("private error payload", { status: 403 }),
  });

  await assert.rejects(
    client.getReport({ ...validRequest, urls: [validRequest.urls[0]] }),
    (error) => error instanceof SearchConsoleError
      && error.kind === "google_api_failed"
      && !error.message.includes("private"),
  );
});

test("rejects missing service-account credentials without exposing details", async () => {
  const client = createSearchConsoleClient({ env: {} });
  assert.equal(client.isConfigured(), false);
  await assert.rejects(
    client.getReport({ ...validRequest, urls: [validRequest.urls[0]] }),
    (error) => error instanceof SearchConsoleError && error.kind === "not_configured",
  );
});
