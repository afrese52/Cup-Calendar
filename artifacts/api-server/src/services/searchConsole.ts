import { createSign } from "node:crypto";

export const CUPCAL_SEARCH_CONSOLE_PROPERTY = "https://cupcal.af-software.app/";
export const SEARCH_CONSOLE_CANONICAL_MONITOR_URLS = [
  CUPCAL_SEARCH_CONSOLE_PROPERTY,
  `${CUPCAL_SEARCH_CONSOLE_PROPERTY}turnierkalender-app/`,
  `${CUPCAL_SEARCH_CONSOLE_PROPERTY}turniertermine-organisieren/`,
  `${CUPCAL_SEARCH_CONSOLE_PROPERTY}turnierzeiten-zeitzone/`,
] as const;
const SEARCH_CONSOLE_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API_BASE_URL = "https://searchconsole.googleapis.com";
const MAX_REPORT_DAYS = 16 * 31;
const SEARCH_QUERY_ROW_LIMIT = 100;
const SEARCH_TREND_ROW_LIMIT = 500;
const SEARCH_TREND_DAILY_LIMIT = 62;
const SEARCH_CONSOLE_DELAY_DAYS = 3;
export const SEARCH_CONSOLE_MIN_IMPRESSIONS_FOR_DIRECTIONAL_ASSESSMENT = 100;

export function getSearchConsoleRecommendationBasis(impressions: number) {
  return {
    status: impressions >= SEARCH_CONSOLE_MIN_IMPRESSIONS_FOR_DIRECTIONAL_ASSESSMENT
      ? "directional" as const
      : "limited" as const,
    minimumImpressions: SEARCH_CONSOLE_MIN_IMPRESSIONS_FOR_DIRECTIONAL_ASSESSMENT,
  };
}

export type SearchConsoleReportRequest = {
  urls: string[];
  startDate: string;
  endDate: string;
  comparisonStartDate: string;
  comparisonEndDate: string;
};

export type SearchConsoleReportItem = {
  url: string;
  indexing: {
    verdict: string | null;
    coverageState: string | null;
    robotsTxtState: string | null;
    indexingState: string | null;
    lastCrawlTime: string | null;
    pageFetchState: string | null;
    googleCanonical: string | null;
    userCanonical: string | null;
    canonicalHistory: SearchConsoleCanonicalHistorySummary;
    crawlStatusHistory: SearchConsoleCrawlStatusHistorySummary;
  };
  performance: {
    clicks: number;
    impressions: number;
    ctr: number;
    position: number | null;
    recommendationBasis: {
      status: "limited" | "directional";
      minimumImpressions: number;
    };
  };
  performanceTrend: SearchConsolePerformanceTrend;
  queries: SearchConsoleQuery[];
  queryComparisons: SearchConsoleQueryComparison[];
  queryLimitReached: {
    current: boolean;
    comparison: boolean;
  };
  countries: SearchConsoleCountry[];
  countryComparisons: SearchConsoleCountryComparison[];
  devices: SearchConsoleDevice[];
  deviceComparisons: SearchConsoleDeviceComparison[];
};

export type SearchConsolePerformanceTrendPoint = {
  startDate: string;
  endDate: string;
  clicks: number | null;
  impressions: number | null;
  reportedDays: number;
  periodDays: number;
};

export type SearchConsolePerformanceTrend = {
  startDate: string;
  endDate: string;
  granularity: "day" | "week";
  status: "complete" | "partial" | "empty";
  possiblyDelayed: boolean;
  latestReportedDate: string | null;
  points: SearchConsolePerformanceTrendPoint[];
};

export type SearchConsoleCanonicalHistoryInput = {
  url: string;
  userCanonical: string | null;
  googleCanonical: string | null;
};

export type SearchConsoleCanonicalHistoryEntry = {
  observedAt: string;
  userCanonical: string | null;
  googleCanonical: string | null;
};

export type SearchConsoleCanonicalHistorySummary = {
  firstDetectedAt: string | null;
  lastChangedAt: string | null;
  entries: SearchConsoleCanonicalHistoryEntry[];
};

export type SearchConsoleCrawlStatusSnapshot = {
  verdict: string | null;
  coverageState: string | null;
  robotsTxtState: string | null;
  indexingState: string | null;
  pageFetchState: string | null;
};

export type SearchConsoleCrawlStatusHistorySummary = {
  problemStartedAt: string | null;
  problemLastChangedAt: string | null;
};

type SearchConsoleCrawlStatusHistoryEntry = SearchConsoleCrawlStatusSnapshot & {
  observedAt: string;
};

type SearchConsoleCrawlStatusHistoryStore = (
  snapshot: SearchConsoleCrawlStatusSnapshot & { url: string },
) => Promise<SearchConsoleCrawlStatusHistorySummary>;

export function hasCrawlStatusSnapshotChanged(
  previous: SearchConsoleCrawlStatusSnapshot,
  current: SearchConsoleCrawlStatusSnapshot,
): boolean {
  return previous.verdict !== current.verdict
    || previous.coverageState !== current.coverageState
    || previous.robotsTxtState !== current.robotsTxtState
    || previous.indexingState !== current.indexingState
    || previous.pageFetchState !== current.pageFetchState;
}

export function shouldRecordCrawlStatusSnapshot(
  previous: SearchConsoleCrawlStatusSnapshot | null,
  current: SearchConsoleCrawlStatusSnapshot,
): boolean {
  if (!Object.values(current).some((value) => value !== null)) return false;
  return previous === null || hasCrawlStatusSnapshotChanged(previous, current);
}

export function isSearchConsoleCrawlProblem(snapshot: SearchConsoleCrawlStatusSnapshot): boolean {
  return snapshot.verdict === "FAIL"
    || snapshot.verdict === "PARTIAL"
    || (snapshot.indexingState !== null
      && snapshot.indexingState !== "INDEXING_ALLOWED"
      && snapshot.indexingState !== "INDEXING_STATE_UNSPECIFIED")
    || (snapshot.pageFetchState !== null && snapshot.pageFetchState !== "SUCCESSFUL")
    || snapshot.robotsTxtState === "DISALLOWED";
}

export function summarizeSearchConsoleCrawlStatusHistory(
  history: SearchConsoleCrawlStatusHistoryEntry[],
): SearchConsoleCrawlStatusHistorySummary {
  const latest = history[0];
  if (!latest || !isSearchConsoleCrawlProblem(latest)) {
    return { problemStartedAt: null, problemLastChangedAt: null };
  }

  let firstProblem = latest;
  for (const entry of history.slice(1)) {
    if (!isSearchConsoleCrawlProblem(entry)) break;
    firstProblem = entry;
  }

  return {
    problemStartedAt: firstProblem.observedAt,
    problemLastChangedAt: latest.observedAt,
  };
}

type SearchConsoleCanonicalHistoryStore = (
  snapshot: SearchConsoleCanonicalHistoryInput,
) => Promise<SearchConsoleCanonicalHistorySummary>;

export function hasCanonicalSnapshotChanged(
  previous: Pick<SearchConsoleCanonicalHistoryInput, "userCanonical" | "googleCanonical">,
  current: Pick<SearchConsoleCanonicalHistoryInput, "userCanonical" | "googleCanonical">,
): boolean {
  return previous.userCanonical !== current.userCanonical
    || previous.googleCanonical !== current.googleCanonical;
}

export function shouldRecordCanonicalSnapshot(
  previous: Pick<SearchConsoleCanonicalHistoryInput, "userCanonical" | "googleCanonical"> | null,
  current: Pick<SearchConsoleCanonicalHistoryInput, "userCanonical" | "googleCanonical">,
): boolean {
  if (current.userCanonical === null || current.googleCanonical === null) return false;
  return previous === null || hasCanonicalSnapshotChanged(previous, current);
}

export type SearchConsoleQuery = {
  query: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number | null;
};

export type SearchConsoleQueryComparison = {
  query: string;
  currentClicks: number | null;
  currentImpressions: number | null;
  currentPosition: number | null;
  comparisonClicks: number | null;
  comparisonImpressions: number | null;
  comparisonPosition: number | null;
  status: "both" | "new" | "not_visible";
};

export type SearchConsoleCountry = {
  country: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number | null;
};

export type SearchConsoleDeviceType = "DESKTOP" | "MOBILE" | "TABLET";

export type SearchConsoleDevice = {
  device: SearchConsoleDeviceType;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number | null;
};

export type SearchConsoleMetricComparison = {
  currentClicks: number | null;
  currentImpressions: number | null;
  currentCtr: number | null;
  currentPosition: number | null;
  comparisonClicks: number | null;
  comparisonImpressions: number | null;
  comparisonCtr: number | null;
  comparisonPosition: number | null;
};

export type SearchConsoleCountryComparison = SearchConsoleMetricComparison & {
  country: string;
};

export type SearchConsoleDeviceComparison = SearchConsoleMetricComparison & {
  device: SearchConsoleDeviceType;
};

export class SearchConsoleError extends Error {
  readonly kind: "not_configured" | "google_auth_failed" | "google_api_failed";

  constructor(kind: "not_configured" | "google_auth_failed" | "google_api_failed") {
    super(kind);
    this.name = "SearchConsoleError";
    this.kind = kind;
  }
}

type ServiceAccount = {
  client_email: string;
  private_key: string;
};

function getServiceAccount(raw: string | undefined): ServiceAccount {
  if (!raw) throw new SearchConsoleError("not_configured");

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SearchConsoleError("not_configured");
  }
  if (!parsed || typeof parsed !== "object") throw new SearchConsoleError("not_configured");

  const candidate = parsed as Partial<ServiceAccount>;
  if (
    typeof candidate.client_email !== "string"
    || !candidate.client_email.includes("@")
    || typeof candidate.private_key !== "string"
    || !candidate.private_key.includes("PRIVATE KEY")
  ) {
    throw new SearchConsoleError("not_configured");
  }
  return {
    client_email: candidate.client_email,
    private_key: candidate.private_key,
  };
}

function encodeBase64Url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

function createServiceAccountAssertion(
  account: ServiceAccount,
  nowSeconds: number,
): string {
  const header = encodeBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = encodeBase64Url(JSON.stringify({
    iss: account.client_email,
    scope: SEARCH_CONSOLE_SCOPE,
    aud: TOKEN_URL,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  }));
  const unsignedToken = `${header}.${claims}`;
  const signature = createSign("RSA-SHA256")
    .update(unsignedToken)
    .sign(account.private_key)
    .toString("base64url");
  return `${unsignedToken}.${signature}`;
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year!, month! - 1, day!));
  return parsed.getUTCFullYear() === year
    && parsed.getUTCMonth() === month! - 1
    && parsed.getUTCDate() === day;
}

function addCalendarDays(value: string, count: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

function startOfIsoWeek(value: string): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - daysSinceMonday);
  return date.toISOString().slice(0, 10);
}

function daysBetweenInclusive(startDate: string, endDate: string): number {
  return Math.floor(
    (Date.parse(`${endDate}T00:00:00.000Z`) - Date.parse(`${startDate}T00:00:00.000Z`))
      / (24 * 60 * 60 * 1000),
  ) + 1;
}

export function buildSearchConsolePerformanceTrend(
  rows: unknown[],
  startDate: string,
  endDate: string,
  now = Date.now(),
): SearchConsolePerformanceTrend {
  const periodDays = daysBetweenInclusive(startDate, endDate);
  const granularity = periodDays <= SEARCH_TREND_DAILY_LIMIT ? "day" : "week";
  const buckets: Array<{
    startDate: string;
    endDate: string;
    clicks: number;
    impressions: number;
    reportedDates: Set<string>;
  }> = [];
  const bucketsByStartDate = new Map<string, (typeof buckets)[number]>();

  for (let cursor = startDate; cursor <= endDate;) {
    const weekStart = startOfIsoWeek(cursor);
    const bucketStart = granularity === "day" || weekStart < startDate ? cursor : weekStart;
    const weekEnd = addCalendarDays(weekStart, 6);
    const bucketEnd = granularity === "day" || weekEnd > endDate ? cursor : weekEnd;
    const bucket = {
      startDate: bucketStart,
      endDate: bucketEnd,
      clicks: 0,
      impressions: 0,
      reportedDates: new Set<string>(),
    };
    buckets.push(bucket);
    bucketsByStartDate.set(bucketStart, bucket);
    cursor = addCalendarDays(bucketEnd, 1);
  }

  let latestReportedDate: string | null = null;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const data = row as Record<string, unknown>;
    const keys = data["keys"];
    const date = Array.isArray(keys) && typeof keys[0] === "string" ? keys[0] : "";
    if (!isCalendarDate(date) || date < startDate || date > endDate) continue;
    const weekStart = startOfIsoWeek(date);
    const bucketStart = granularity === "day"
      ? date
      : weekStart < startDate
        ? startDate
        : weekStart;
    const bucket = bucketsByStartDate.get(bucketStart);
    if (!bucket || bucket.reportedDates.has(date)) continue;

    bucket.reportedDates.add(date);
    bucket.clicks += asNumber(data["clicks"]);
    bucket.impressions += asNumber(data["impressions"]);
    if (latestReportedDate === null || date > latestReportedDate) latestReportedDate = date;
  }

  const points = buckets.map((bucket): SearchConsolePerformanceTrendPoint => ({
    startDate: bucket.startDate,
    endDate: bucket.endDate,
    clicks: bucket.reportedDates.size ? bucket.clicks : null,
    impressions: bucket.reportedDates.size ? bucket.impressions : null,
    reportedDays: bucket.reportedDates.size,
    periodDays: daysBetweenInclusive(bucket.startDate, bucket.endDate),
  }));
  const reportedPoints = points.filter((point) => point.reportedDays > 0);
  const status = reportedPoints.length === 0
    ? "empty"
    : points.every((point) => point.reportedDays === point.periodDays)
      ? "complete"
      : "partial";
  const today = new Date(now).toISOString().slice(0, 10);
  const daysSinceEnd = daysBetweenInclusive(endDate, today) - 1;

  return {
    startDate,
    endDate,
    granularity,
    status,
    possiblyDelayed: daysSinceEnd >= 0 && daysSinceEnd <= SEARCH_CONSOLE_DELAY_DAYS,
    latestReportedDate,
    points,
  };
}

export function validateSearchConsoleReportRequest(
  input: SearchConsoleReportRequest,
  now = new Date(),
): SearchConsoleReportRequest {
  if (input.urls.length < 1 || input.urls.length > 10) {
    throw new TypeError("Bitte gib zwischen einer und zehn CupCal-Seiten an.");
  }
  if (
    !isCalendarDate(input.startDate)
    || !isCalendarDate(input.endDate)
    || !isCalendarDate(input.comparisonStartDate)
    || !isCalendarDate(input.comparisonEndDate)
  ) {
    throw new TypeError("Der ausgewählte Zeitraum ist ungültig.");
  }
  const today = now.toISOString().slice(0, 10);
  if (
    input.startDate > input.endDate
    || input.comparisonStartDate > input.comparisonEndDate
  ) {
    throw new TypeError("Das Startdatum muss vor oder am Enddatum liegen.");
  }
  if (input.endDate > today || input.comparisonEndDate > today) {
    throw new TypeError("Der Zeitraum darf nicht in der Zukunft liegen.");
  }
  for (const [startDate, endDate] of [
    [input.startDate, input.endDate],
    [input.comparisonStartDate, input.comparisonEndDate],
  ]) {
    const startMillis = Date.parse(`${startDate}T00:00:00.000Z`);
    const endMillis = Date.parse(`${endDate}T00:00:00.000Z`);
    if (endMillis - startMillis > MAX_REPORT_DAYS * 24 * 60 * 60 * 1000) {
      throw new TypeError("Jeder Zeitraum darf höchstens 16 Monate umfassen.");
    }
  }

  const urls = input.urls.map((value) => {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new TypeError("Eine URL ist ungültig.");
    }
    if (
      parsed.protocol !== "https:"
      || parsed.hostname !== "cupcal.af-software.app"
      || parsed.port
      || parsed.username
      || parsed.password
      || parsed.search
      || parsed.hash
    ) {
      throw new TypeError("Es sind nur HTTPS-Seiten der CupCal-Domain erlaubt.");
    }
    return parsed.toString();
  });

  return { ...input, urls: [...new Set(urls)] };
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await response.json();
    return value && typeof value === "object" ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asCanonicalUrl(value: unknown): string | null {
  const canonical = asString(value)?.trim();
  return canonical || null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function createSearchConsoleClient(options: {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: () => number;
  canonicalHistoryStore?: SearchConsoleCanonicalHistoryStore;
  crawlStatusHistoryStore?: SearchConsoleCrawlStatusHistoryStore;
} = {}) {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  let cachedToken: { value: string; expiresAt: number; email: string } | null = null;

  async function getAccessToken(account: ServiceAccount): Promise<string> {
    if (
      cachedToken
      && cachedToken.email === account.client_email
      && cachedToken.expiresAt > now() + 60_000
    ) {
      return cachedToken.value;
    }

    let assertion: string;
    try {
      assertion = createServiceAccountAssertion(account, Math.floor(now() / 1000));
    } catch {
      throw new SearchConsoleError("not_configured");
    }
    let response: Response;
    try {
      response = await fetchImpl(TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new SearchConsoleError("google_auth_failed");
    }

    const payload = await readJson(response);
    if (!response.ok || typeof payload.access_token !== "string") {
      throw new SearchConsoleError("google_auth_failed");
    }
    const expiresIn = asNumber(payload.expires_in, 3600);
    cachedToken = {
      value: payload.access_token,
      expiresAt: now() + expiresIn * 1000,
      email: account.client_email,
    };
    return cachedToken.value;
  }

  async function googlePost(
    url: string,
    token: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new SearchConsoleError("google_api_failed");
    }
    if (!response.ok) throw new SearchConsoleError("google_api_failed");
    return await readJson(response);
  }

  return {
    isConfigured(): boolean {
      try {
        getServiceAccount(env["GOOGLE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON"]);
        return true;
      } catch {
        return false;
      }
    },

    async inspectCanonicalPages(inputUrls: readonly string[]): Promise<void> {
      const urls = [...new Set(inputUrls.map((value) => {
        let parsed: URL;
        try {
          parsed = new URL(value);
        } catch {
          throw new TypeError("Eine URL ist ungültig.");
        }
        if (
          parsed.protocol !== "https:"
          || parsed.hostname !== "cupcal.af-software.app"
          || parsed.port
          || parsed.username
          || parsed.password
          || parsed.search
          || parsed.hash
        ) {
          throw new TypeError("Es sind nur HTTPS-Seiten der CupCal-Domain erlaubt.");
        }
        return parsed.toString();
      }))];
      if (urls.length === 0) return;

      const account = getServiceAccount(env["GOOGLE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON"]);
      const token = await getAccessToken(account);
      const snapshots = await Promise.all(urls.map(async (url) => {
        const inspection = await googlePost(`${API_BASE_URL}/v1/urlInspection/index:inspect`, token, {
          inspectionUrl: url,
          siteUrl: CUPCAL_SEARCH_CONSOLE_PROPERTY,
          languageCode: "de-DE",
        });
        const inspectionResult = inspection["inspectionResult"];
        const indexResult = inspectionResult && typeof inspectionResult === "object"
          ? (inspectionResult as Record<string, unknown>)["indexStatusResult"]
          : null;
        const index = indexResult && typeof indexResult === "object"
          ? indexResult as Record<string, unknown>
          : {};
        return {
          url,
          userCanonical: asCanonicalUrl(index["userCanonical"]),
          googleCanonical: asCanonicalUrl(index["googleCanonical"]),
        };
      }));

      await Promise.all(snapshots.map((snapshot) =>
        options.canonicalHistoryStore?.(snapshot),
      ));
    },

    async getReport(input: SearchConsoleReportRequest): Promise<SearchConsoleReportItem[]> {
      const validated = validateSearchConsoleReportRequest(input);
      const account = getServiceAccount(env["GOOGLE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON"]);
      const token = await getAccessToken(account);
      const analyticsEndpoint =
        `${API_BASE_URL}/webmasters/v3/sites/${encodeURIComponent(CUPCAL_SEARCH_CONSOLE_PROPERTY)}/searchAnalytics/query`;

      return await Promise.all(validated.urls.map(async (url): Promise<SearchConsoleReportItem> => {
        const [
          inspection,
          analytics,
          trendAnalytics,
          queryAnalytics,
          comparisonQueryAnalytics,
          countryAnalytics,
          comparisonCountryAnalytics,
          deviceAnalytics,
          comparisonDeviceAnalytics,
        ] = await Promise.all([
          googlePost(`${API_BASE_URL}/v1/urlInspection/index:inspect`, token, {
            inspectionUrl: url,
            siteUrl: CUPCAL_SEARCH_CONSOLE_PROPERTY,
            languageCode: "de-DE",
          }),
          googlePost(analyticsEndpoint, token, {
            startDate: validated.startDate,
            endDate: validated.endDate,
            dimensions: ["page"],
            dimensionFilterGroups: [{
              filters: [{ dimension: "page", operator: "equals", expression: url }],
            }],
            rowLimit: 1,
          }),
          googlePost(analyticsEndpoint, token, {
            startDate: validated.startDate,
            endDate: validated.endDate,
            dimensions: ["date"],
            dimensionFilterGroups: [{
              filters: [{ dimension: "page", operator: "equals", expression: url }],
            }],
            rowLimit: SEARCH_TREND_ROW_LIMIT,
          }),
          googlePost(analyticsEndpoint, token, {
            startDate: validated.startDate,
            endDate: validated.endDate,
            dimensions: ["query"],
            dimensionFilterGroups: [{
              filters: [{ dimension: "page", operator: "equals", expression: url }],
            }],
            rowLimit: SEARCH_QUERY_ROW_LIMIT,
          }),
          googlePost(analyticsEndpoint, token, {
            startDate: validated.comparisonStartDate,
            endDate: validated.comparisonEndDate,
            dimensions: ["query"],
            dimensionFilterGroups: [{
              filters: [{ dimension: "page", operator: "equals", expression: url }],
            }],
            rowLimit: SEARCH_QUERY_ROW_LIMIT,
          }),
          googlePost(analyticsEndpoint, token, {
            startDate: validated.startDate,
            endDate: validated.endDate,
            dimensions: ["country"],
            dimensionFilterGroups: [{
              filters: [{ dimension: "page", operator: "equals", expression: url }],
            }],
            rowLimit: 250,
          }),
          googlePost(analyticsEndpoint, token, {
            startDate: validated.comparisonStartDate,
            endDate: validated.comparisonEndDate,
            dimensions: ["country"],
            dimensionFilterGroups: [{
              filters: [{ dimension: "page", operator: "equals", expression: url }],
            }],
            rowLimit: 250,
          }),
          googlePost(analyticsEndpoint, token, {
            startDate: validated.startDate,
            endDate: validated.endDate,
            dimensions: ["device"],
            dimensionFilterGroups: [{
              filters: [{ dimension: "page", operator: "equals", expression: url }],
            }],
            rowLimit: 3,
          }),
          googlePost(analyticsEndpoint, token, {
            startDate: validated.comparisonStartDate,
            endDate: validated.comparisonEndDate,
            dimensions: ["device"],
            dimensionFilterGroups: [{
              filters: [{ dimension: "page", operator: "equals", expression: url }],
            }],
            rowLimit: 3,
          }),
        ]);

        const inspectionResult = inspection["inspectionResult"];
        const indexResult = inspectionResult && typeof inspectionResult === "object"
          ? (inspectionResult as Record<string, unknown>)["indexStatusResult"]
          : null;
        const index = indexResult && typeof indexResult === "object"
          ? indexResult as Record<string, unknown>
          : {};
        const rows = Array.isArray(analytics["rows"]) ? analytics["rows"] : [];
        const trendRows = Array.isArray(trendAnalytics["rows"]) ? trendAnalytics["rows"] : [];
        const row = rows[0] && typeof rows[0] === "object"
          ? rows[0] as Record<string, unknown>
          : {};
        const queryRows = Array.isArray(queryAnalytics["rows"]) ? queryAnalytics["rows"] : [];
        const comparisonQueryRows = Array.isArray(comparisonQueryAnalytics["rows"])
          ? comparisonQueryAnalytics["rows"]
          : [];
        const countryRows = Array.isArray(countryAnalytics["rows"]) ? countryAnalytics["rows"] : [];
        const comparisonCountryRows = Array.isArray(comparisonCountryAnalytics["rows"])
          ? comparisonCountryAnalytics["rows"]
          : [];
        const deviceRows = Array.isArray(deviceAnalytics["rows"]) ? deviceAnalytics["rows"] : [];
        const comparisonDeviceRows = Array.isArray(comparisonDeviceAnalytics["rows"])
          ? comparisonDeviceAnalytics["rows"]
          : [];
        const position = row["position"];

        const queries = parseSearchConsoleQueries(queryRows);
        const comparisonQueries = parseSearchConsoleQueries(comparisonQueryRows);
        const countries = parseSearchConsoleCountries(countryRows);
        const comparisonCountries = parseSearchConsoleCountries(comparisonCountryRows);
        const devices = parseSearchConsoleDevices(deviceRows);
        const comparisonDevices = parseSearchConsoleDevices(comparisonDeviceRows);
        const currentByQuery = new Map(queries.map((query) => [query.query, query]));
        const comparisonByQuery = new Map(comparisonQueries.map((query) => [query.query, query]));
        const queryNames = new Set([...currentByQuery.keys(), ...comparisonByQuery.keys()]);
        const queryComparisons = [...queryNames].map((query): SearchConsoleQueryComparison => {
          const current = currentByQuery.get(query);
          const comparison = comparisonByQuery.get(query);
          return {
            query,
            currentClicks: current?.clicks ?? null,
            currentImpressions: current?.impressions ?? null,
            currentPosition: current?.position ?? null,
            comparisonClicks: comparison?.clicks ?? null,
            comparisonImpressions: comparison?.impressions ?? null,
            comparisonPosition: comparison?.position ?? null,
            status: current && comparison ? "both" : current ? "new" : "not_visible",
          };
        }).sort((a, b) =>
          (b.currentImpressions ?? 0) + (b.comparisonImpressions ?? 0)
          - (a.currentImpressions ?? 0) - (a.comparisonImpressions ?? 0)
          || a.query.localeCompare(b.query),
        );

        const userCanonical = asCanonicalUrl(index["userCanonical"]);
        const googleCanonical = asCanonicalUrl(index["googleCanonical"]);
        const statusSnapshot: SearchConsoleCrawlStatusSnapshot = {
          verdict: asString(index["verdict"]),
          coverageState: asString(index["coverageState"]),
          robotsTxtState: asString(index["robotsTxtState"]),
          indexingState: asString(index["indexingState"]),
          pageFetchState: asString(index["pageFetchState"]),
        };
        const clicks = asNumber(row["clicks"]);
        const impressions = asNumber(row["impressions"]);
        const canonicalHistory = await options.canonicalHistoryStore?.({
          url,
          userCanonical,
          googleCanonical,
        }) ?? { firstDetectedAt: null, lastChangedAt: null, entries: [] };
        const crawlStatusHistory = await options.crawlStatusHistoryStore?.({
          url,
          ...statusSnapshot,
        }) ?? { problemStartedAt: null, problemLastChangedAt: null };

        return {
          url,
          indexing: {
            ...statusSnapshot,
            lastCrawlTime: asString(index["lastCrawlTime"]),
            googleCanonical,
            userCanonical,
            canonicalHistory,
            crawlStatusHistory,
          },
          performance: {
            clicks,
            impressions,
            ctr: asNumber(row["ctr"]),
            position: typeof position === "number" && Number.isFinite(position) ? position : null,
            recommendationBasis: getSearchConsoleRecommendationBasis(impressions),
          },
          performanceTrend: buildSearchConsolePerformanceTrend(
            trendRows,
            validated.startDate,
            validated.endDate,
            now(),
          ),
          countries,
          countryComparisons: mergeMetricRows(
            countries,
            comparisonCountries,
            (country) => country.country,
          ).map(({ key, ...metrics }) => ({ country: key, ...metrics })),
          devices,
          deviceComparisons: mergeMetricRows(
            devices,
            comparisonDevices,
            (device) => device.device,
          ).map(({ key, ...metrics }) => ({ device: key as SearchConsoleDeviceType, ...metrics })),
          queries,
          queryComparisons,
          queryLimitReached: {
            current: queryRows.length >= SEARCH_QUERY_ROW_LIMIT,
            comparison: comparisonQueryRows.length >= SEARCH_QUERY_ROW_LIMIT,
          },
        };
      }));
    },
  };
}

function parseSearchConsoleQueries(rows: unknown[]): SearchConsoleQuery[] {
  return rows.flatMap((queryRow): SearchConsoleQuery[] => {
    if (!queryRow || typeof queryRow !== "object") return [];
    const queryData = queryRow as Record<string, unknown>;
    const keys = queryData["keys"];
    const query = Array.isArray(keys) && typeof keys[0] === "string"
      ? keys[0].trim()
      : "";
    if (!query) return [];
    const queryPosition = queryData["position"];
    return [{
      query,
      clicks: asNumber(queryData["clicks"]),
      impressions: asNumber(queryData["impressions"]),
      ctr: asNumber(queryData["ctr"]),
      position: typeof queryPosition === "number" && Number.isFinite(queryPosition)
        ? queryPosition
        : null,
    }];
  });
}

type SearchConsoleMetrics = {
  clicks: number;
  impressions: number;
  ctr: number;
  position: number | null;
};

function parseSearchConsoleMetrics(data: Record<string, unknown>): SearchConsoleMetrics {
  const position = data["position"];
  return {
    clicks: asNumber(data["clicks"]),
    impressions: asNumber(data["impressions"]),
    ctr: asNumber(data["ctr"]),
    position: typeof position === "number" && Number.isFinite(position) ? position : null,
  };
}

function parseSearchConsoleCountries(rows: unknown[]): SearchConsoleCountry[] {
  return rows.flatMap((countryRow): SearchConsoleCountry[] => {
    if (!countryRow || typeof countryRow !== "object") return [];
    const countryData = countryRow as Record<string, unknown>;
    const keys = countryData["keys"];
    const country = Array.isArray(keys) && typeof keys[0] === "string"
      ? keys[0].trim().toUpperCase()
      : "";
    if (!country) return [];
    return [{ country, ...parseSearchConsoleMetrics(countryData) }];
  });
}

function parseSearchConsoleDevices(rows: unknown[]): SearchConsoleDevice[] {
  return rows.flatMap((deviceRow): SearchConsoleDevice[] => {
    if (!deviceRow || typeof deviceRow !== "object") return [];
    const deviceData = deviceRow as Record<string, unknown>;
    const keys = deviceData["keys"];
    const device = Array.isArray(keys) && typeof keys[0] === "string"
      ? keys[0].trim().toUpperCase()
      : "";
    if (device !== "DESKTOP" && device !== "MOBILE" && device !== "TABLET") return [];
    return [{ device, ...parseSearchConsoleMetrics(deviceData) }];
  });
}

function mergeMetricRows<T extends SearchConsoleMetrics>(
  currentRows: T[],
  comparisonRows: T[],
  getKey: (row: T) => string,
): Array<{ key: string } & SearchConsoleMetricComparison> {
  const currentByKey = new Map(currentRows.map((row) => [getKey(row), row]));
  const comparisonByKey = new Map(comparisonRows.map((row) => [getKey(row), row]));
  const keys = new Set([...currentByKey.keys(), ...comparisonByKey.keys()]);

  return [...keys].map((key) => {
    const current = currentByKey.get(key);
    const comparison = comparisonByKey.get(key);
    return {
      key,
      currentClicks: current?.clicks ?? null,
      currentImpressions: current?.impressions ?? null,
      currentCtr: current?.ctr ?? null,
      currentPosition: current?.position ?? null,
      comparisonClicks: comparison?.clicks ?? null,
      comparisonImpressions: comparison?.impressions ?? null,
      comparisonCtr: comparison?.ctr ?? null,
      comparisonPosition: comparison?.position ?? null,
    };
  }).sort((left, right) =>
    (right.currentImpressions ?? 0) + (right.comparisonImpressions ?? 0)
    - (left.currentImpressions ?? 0) - (left.comparisonImpressions ?? 0)
    || left.key.localeCompare(right.key),
  );
}

const searchConsoleClient = createSearchConsoleClient({
  canonicalHistoryStore: async (snapshot) => {
    const { recordSearchConsoleCanonicalHistory } = await import("./searchConsoleCanonicalHistory");
    return await recordSearchConsoleCanonicalHistory(snapshot);
  },
  crawlStatusHistoryStore: async (snapshot) => {
    const { recordSearchConsoleCrawlStatusHistory } = await import("./searchConsoleCrawlStatusHistory");
    return await recordSearchConsoleCrawlStatusHistory(snapshot);
  },
});

export function isSearchConsoleConfigured(): boolean {
  return searchConsoleClient.isConfigured();
}

export function getSearchConsoleServiceAccountEmail(): string | null {
  try {
    return getServiceAccount(process.env["GOOGLE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON"]).client_email;
  } catch {
    return null;
  }
}

export function getSearchConsoleReport(
  input: SearchConsoleReportRequest,
): Promise<SearchConsoleReportItem[]> {
  return searchConsoleClient.getReport(input);
}

export function getSearchConsoleCanonicalSnapshots(
  urls: readonly string[] = SEARCH_CONSOLE_CANONICAL_MONITOR_URLS,
): Promise<void> {
  return searchConsoleClient.inspectCanonicalPages(urls);
}
