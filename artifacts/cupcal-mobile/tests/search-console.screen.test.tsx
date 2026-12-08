import React from 'react';
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setAuthTokenGetter, setBaseUrl } from '@workspace/api-client-react';
import type { SearchConsoleReportItem } from '@workspace/api-client-react';
import { strFromU8, unzipSync } from 'fflate';
import * as Clipboard from 'expo-clipboard';
import * as Sharing from 'expo-sharing';
import SearchConsoleScreen from '../app/admin/search-console';
import { shareSearchConsoleCsv } from '../services/share-search-console-csv';
import { Alert, Platform, StyleSheet } from 'react-native';

const mockRouter = { back: jest.fn() };
const mockFetch = jest.fn<typeof fetch>();
const originalDomain = process.env.EXPO_PUBLIC_DOMAIN;
const originalPlatformOS = Platform.OS;

function dateDaysAgo(days: number) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function addDays(value: string, days: number) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function parseTestCsv(csv: string) {
  return csv
    .slice(1)
    .split('\r\n')
    .filter(Boolean)
    .map((line) => {
      const cells: string[] = [];
      let cell = '';
      let inQuotes = false;

      for (let index = 0; index < line.length; index += 1) {
        const character = line[index];
        if (character === '"') {
          if (inQuotes && line[index + 1] === '"') {
            cell += '"';
            index += 1;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (character === ';' && !inQuotes) {
          cells.push(cell);
          cell = '';
        } else {
          cell += character;
        }
      }

      cells.push(cell);
      return cells;
    });
}

const reportStartDate = dateDaysAgo(28);
const reportEndDate = dateDaysAgo(1);
const emptyPerformanceTrend = {
  startDate: reportStartDate,
  endDate: reportEndDate,
  granularity: 'day' as const,
  status: 'empty' as const,
  possiblyDelayed: false,
  latestReportedDate: null,
  points: [],
};
const samplePerformanceTrend = {
  startDate: reportStartDate,
  endDate: reportEndDate,
  granularity: 'day' as const,
  status: 'partial' as const,
  possiblyDelayed: true,
  latestReportedDate: reportEndDate,
  points: Array.from({ length: 28 }, (_, index) => {
    const date = addDays(reportStartDate, index);
    const hasData = index === 26 || index === 27;
    return {
      startDate: date,
      endDate: date,
      clicks: hasData ? index - 24 : null,
      impressions: hasData ? (index - 24) * 10 : null,
      reportedDays: hasData ? 1 : 0,
      periodDays: 1,
    };
  }),
};

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('expo-file-system', () => {
  const files = new Map<string, { content: string; bytes?: Uint8Array; lastModified: number }>();
  const fileInstances = new Map<string, object>();
  let writeError: Error | null = null;
  const File = jest.fn().mockImplementation((_directory, filename) => {
    const uri = `file:///cache/${String(filename)}`;
    const file = {
      uri,
      name: String(filename),
      create: jest.fn((options: { overwrite?: boolean } = {}) => {
        if (files.has(uri) && !options.overwrite) {
          throw new Error('File already exists');
        }
        files.set(uri, { content: '', lastModified: Date.now() });
      }),
      write: jest.fn((contents: string | Uint8Array) => {
        if (writeError) throw writeError;
        const existingFile = files.get(uri);
        if (existingFile) {
          files.set(uri, typeof contents === 'string'
            ? { content: contents, lastModified: Date.now() }
            : { content: '', bytes: contents, lastModified: Date.now() });
        }
      }),
      delete: jest.fn(() => files.delete(uri)),
      get content() {
        return files.get(uri)?.content;
      },
      get bytes() {
        return files.get(uri)?.bytes;
      },
      get lastModified() {
        return files.get(uri)?.lastModified ?? null;
      },
      get exists() {
        return files.has(uri);
      },
    };
    Object.setPrototypeOf(file, File.prototype);
    fileInstances.set(uri, file);
    return file;
  });
  const Directory = jest.fn().mockImplementation(() => ({
    list: () => [...fileInstances.values()].filter(
      (file: { exists?: boolean }) => file.exists,
    ),
  }));
  Object.assign(File, {
    resetFiles: () => {
      files.clear();
      fileInstances.clear();
      writeError = null;
    },
    setWriteError: (error: Error | null) => {
      writeError = error;
    },
    setLastModified: (uri: string, timestamp: number) => {
      const existingFile = files.get(uri);
      if (existingFile) files.set(uri, { ...existingFile, lastModified: timestamp });
    },
  });
  return { Directory, File, Paths: { cache: {} } };
});
jest.mock('expo-sharing', () => ({ shareAsync: jest.fn(async () => undefined) }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => undefined) }));
jest.mock('expo-router', () => ({
  Stack: { Screen: () => null },
  useRouter: () => mockRouter,
}));
jest.mock('expo/virtual/env', () => ({ env: process.env }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});
jest.mock('@/hooks/useColors', () => ({
  useColors: () => ({
    background: '#080b10',
    foreground: '#f5f7fa',
    mutedForeground: '#8f99a7',
    primary: '#d2f52b',
    primaryForeground: '#10140a',
    success: '#d2f52b',
    warning: '#f0b24b',
    destructive: '#f47788',
    card: '#10161e',
    border: '#26303b',
    input: '#0b1017',
  }),
}));
beforeEach(() => {
  process.env.EXPO_PUBLIC_DOMAIN = 'cupcal.example.test';
  setBaseUrl('https://cupcal.example.test');
  setAuthTokenGetter(() => 'cupcal-session-token');
  globalThis.fetch = mockFetch as unknown as typeof fetch;
  mockFetch.mockReset();
  jest.mocked(Clipboard.setStringAsync).mockClear();
  jest.mocked(Sharing.shareAsync).mockClear();
  const MockFile = (jest.requireMock('expo-file-system') as {
    File: jest.Mock & { resetFiles: () => void };
  }).File;
  MockFile.mockClear();
  MockFile.resetFiles();
});

afterEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  setBaseUrl(null);
  setAuthTokenGetter(null);
  if (originalDomain === undefined) delete process.env.EXPO_PUBLIC_DOMAIN;
  else process.env.EXPO_PUBLIC_DOMAIN = originalDomain;
});

async function renderScreen() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false, gcTime: 0 },
    },
  });
  return await render(
    <QueryClientProvider client={queryClient}>
      <SearchConsoleScreen />
    </QueryClientProvider>,
  );
}

async function renderCanonicalReport(
  userCanonical: string | null,
  googleCanonical: string | null,
  pageFetchState: string | null = null,
  robotsTxtState: string | null = null,
  indexingState: string | null = 'INDEXING_ALLOWED',
  impressions = 0,
  crawlStatusHistory = { problemStartedAt: null as string | null, problemLastChangedAt: null as string | null },
  canonicalHistory: SearchConsoleReportItem['indexing']['canonicalHistory'] = {
    firstDetectedAt: null,
    lastChangedAt: null,
    entries: [],
  },
) {
  mockFetch
    .mockResolvedValueOnce(Response.json({
      configured: true,
      property: 'https://cupcal.af-software.app/',
      serviceAccountEmail: 'cupcal-search@project.iam.gserviceaccount.com',
    }))
    .mockResolvedValueOnce(Response.json({
      property: 'https://cupcal.af-software.app/',
      data: [{
        url: 'https://cupcal.af-software.app/turnierkalender-app/',
        indexing: {
          verdict: crawlStatusHistory.problemStartedAt ? 'FAIL' : 'PASS',
          coverageState: crawlStatusHistory.problemStartedAt ? 'Nicht indexiert' : 'Indexiert',
          robotsTxtState: crawlStatusHistory.problemStartedAt ? 'DISALLOWED' : robotsTxtState,
          indexingState: crawlStatusHistory.problemStartedAt ? 'BLOCKED_BY_ROBOTS_TXT' : indexingState,
          lastCrawlTime: null,
          pageFetchState: crawlStatusHistory.problemStartedAt ? 'BLOCKED_ROBOTS_TXT' : pageFetchState,
          googleCanonical,
          userCanonical,
          canonicalHistory,
          crawlStatusHistory,
        },
        performance: {
          clicks: 0,
          impressions,
          ctr: 0,
          position: null,
          recommendationBasis: {
            status: impressions >= 100 ? 'directional' : 'limited',
            minimumImpressions: 100,
          },
        },
        performanceTrend: emptyPerformanceTrend,
        countries: [],
        countryComparisons: [],
        devices: [],
        deviceComparisons: [],
        queries: [],
        queryComparisons: [],
        queryLimitReached: { current: false, comparison: false },
      }],
    }));
  const view = await renderScreen();
  await view.findByText('Google-Dienstkonto ist eingerichtet.');
  await fireEvent.press(view.getByLabelText('Suchdaten abrufen'));
  return view;
}

async function renderShareableNativeReport(canonicals = {
  googleCanonical: null as string | null,
  userCanonical: null as string | null,
}) {
  mockFetch
    .mockResolvedValueOnce(Response.json({
      configured: true,
      property: 'https://cupcal.af-software.app/',
      serviceAccountEmail: 'cupcal-search@project.iam.gserviceaccount.com',
    }))
    .mockResolvedValueOnce(Response.json({
      property: 'https://cupcal.af-software.app/',
      data: [{
        url: 'https://cupcal.af-software.app/turnierkalender-app/',
        indexing: {
          verdict: 'PASS',
          coverageState: 'Indexiert',
          robotsTxtState: 'ALLOWED',
          indexingState: 'INDEXING_ALLOWED',
          lastCrawlTime: null,
          pageFetchState: 'SUCCESSFUL',
          googleCanonical: canonicals.googleCanonical,
          userCanonical: canonicals.userCanonical,
          canonicalHistory: { firstDetectedAt: null, lastChangedAt: null, entries: [] },
          crawlStatusHistory: { problemStartedAt: null, problemLastChangedAt: null },
        },
        performance: {
          clicks: 12,
          impressions: 80,
          ctr: 0.15,
          position: 4.2,
          recommendationBasis: { status: 'limited', minimumImpressions: 100 },
        },
        performanceTrend: emptyPerformanceTrend,
        countries: [],
        countryComparisons: [],
        devices: [],
        deviceComparisons: [],
        queries: [{ query: 'Mädchen Cup', clicks: 12, impressions: 80, ctr: 0.15, position: 4.2 }],
        queryComparisons: [{
          query: 'Mädchen Cup',
          currentClicks: 12,
          currentImpressions: 80,
          currentPosition: 4.2,
          comparisonClicks: 5,
          comparisonImpressions: 60,
          comparisonPosition: 7.1,
          status: 'both',
        }],
        queryLimitReached: { current: false, comparison: false },
      }],
    }));

  const view = await renderScreen();
  await view.findByText('Google-Dienstkonto ist eingerichtet.');
  await fireEvent.press(view.getByLabelText('Suchdaten abrufen'));
  await view.findByText('Mädchen Cup');

  return {
    view,
    periods: {
      startDate: String(view.getByLabelText('Startdatum').props.value),
      endDate: String(view.getByLabelText('Enddatum').props.value),
      comparisonStartDate: String(view.getByLabelText('Vergleich Startdatum').props.value),
      comparisonEndDate: String(view.getByLabelText('Vergleich Enddatum').props.value),
    },
  };
}

test('zeigt den Hinweis, wenn Google-Zugangsdaten noch nicht eingerichtet sind', async () => {
  mockFetch.mockResolvedValueOnce(Response.json({
    configured: false,
    property: 'https://cupcal.af-software.app/',
    serviceAccountEmail: null,
  }));

  const view = await renderScreen();

  expect(await view.findByText(/Google-Dienstkonto und Leseberechtigung/)).toBeTruthy();
  expect(view.getByLabelText('Suchdaten abrufen').props.accessibilityState.disabled).toBe(true);
  expect(mockFetch.mock.calls[0]?.[0]).toBe(
    'https://cupcal.example.test/api/v1/admin/search-console/status',
  );
});

test('lädt Suchdaten mit Admin-Sitzung und zeigt deutsche Ländernamen mit ISO-Fallback', async () => {
  mockFetch
    .mockResolvedValueOnce(Response.json({
      configured: true,
      property: 'https://cupcal.af-software.app/',
      serviceAccountEmail: 'cupcal-search@project.iam.gserviceaccount.com',
    }))
    .mockResolvedValueOnce(Response.json({
      property: 'https://cupcal.af-software.app/',
      data: [{
        url: 'https://cupcal.af-software.app/',
        indexing: {
          verdict: 'PASS',
          coverageState: 'Eingereicht und indexiert',
          robotsTxtState: 'ALLOWED',
          indexingState: 'INDEXING_ALLOWED',
          lastCrawlTime: '2026-11-19T10:36:01Z',
          pageFetchState: 'SUCCESSFUL',
          googleCanonical: 'https://cupcal.af-software.app/',
          userCanonical: 'https://www.cupcal.af-software.app/',
          canonicalHistory: {
            firstDetectedAt: '2026-11-19T10:36:01Z',
            lastChangedAt: '2026-11-20T10:36:01Z',
            entries: [
              {
                observedAt: '2026-11-19T10:36:01Z',
                userCanonical: 'https://www.cupcal.af-software.app/',
                googleCanonical: 'https://cupcal.af-software.app/',
              },
              {
                observedAt: '2026-11-20T10:36:01Z',
                userCanonical: 'https://cupcal.af-software.app/',
                googleCanonical: 'https://cupcal.af-software.app/',
              },
            ],
          },
          crawlStatusHistory: { problemStartedAt: null, problemLastChangedAt: null },
        },
        performance: {
          clicks: 12,
          impressions: 340,
          ctr: 0.035,
          position: 8.2,
          recommendationBasis: { status: 'directional', minimumImpressions: 100 },
        },
        performanceTrend: samplePerformanceTrend,
        countries: [
          { country: 'DEU', clicks: 9, impressions: 280, ctr: 0.032, position: 8.1 },
          { country: 'USA', clicks: 2, impressions: 15, ctr: 0.133, position: 5.2 },
          { country: 'ZZZ', clicks: 1, impressions: 5, ctr: 0.2, position: 12 },
        ],
        countryComparisons: [
          {
            country: 'DEU',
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
            country: 'USA',
            currentClicks: 2,
            currentImpressions: 15,
            currentCtr: 0.133,
            currentPosition: null,
            comparisonClicks: null,
            comparisonImpressions: null,
            comparisonCtr: null,
            comparisonPosition: null,
          },
          {
            country: 'ZZZ',
            currentClicks: 1,
            currentImpressions: 5,
            currentCtr: 0.2,
            currentPosition: 12,
            comparisonClicks: null,
            comparisonImpressions: null,
            comparisonCtr: null,
            comparisonPosition: null,
          },
        ],
        devices: [
          { device: 'MOBILE', clicks: 7, impressions: 180, ctr: 0.0389, position: 6.4 },
          { device: 'DESKTOP', clicks: 3, impressions: 50, ctr: 0.06, position: null },
          { device: 'TABLET', clicks: 1, impressions: 20, ctr: 0.05, position: 12.4 },
        ],
        deviceComparisons: [
          {
            device: 'MOBILE',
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
            device: 'DESKTOP',
            currentClicks: 3,
            currentImpressions: 50,
            currentCtr: 0.06,
            currentPosition: null,
            comparisonClicks: 2,
            comparisonImpressions: 35,
            comparisonCtr: 0.057,
            comparisonPosition: 11.2,
          },
          {
            device: 'TABLET',
            currentClicks: 1,
            currentImpressions: 20,
            currentCtr: 0.05,
            currentPosition: 12.4,
            comparisonClicks: null,
            comparisonImpressions: null,
            comparisonCtr: null,
            comparisonPosition: null,
          },
        ],
        queries: [
          { query: 'cupcal kalender', clicks: 8, impressions: 100, ctr: 0.08, position: 4.5 },
          { query: 'fortnite cup termine', clicks: 2, impressions: 30, ctr: 0.0667, position: 7.1 },
        ],
        queryComparisons: [
          {
            query: 'cupcal kalender',
            currentClicks: 8,
            currentImpressions: 100,
            currentPosition: 4.5,
            comparisonClicks: 3,
            comparisonImpressions: 50,
            comparisonPosition: 5.5,
            status: 'both',
          },
          {
            query: 'neuer cupcal begriff',
            currentClicks: 2,
            currentImpressions: 30,
            currentPosition: 7.1,
            comparisonClicks: null,
            comparisonImpressions: null,
            comparisonPosition: null,
            status: 'new',
          },
        ],
        queryLimitReached: { current: true, comparison: true },
      }],
    }));

  const view = await renderScreen();
  expect(await view.findByText('Google-Dienstkonto ist eingerichtet.')).toBeTruthy();
  const selectedPeriods = {
    startDate: view.getByLabelText('Startdatum').props.value,
    endDate: view.getByLabelText('Enddatum').props.value,
    comparisonStartDate: view.getByLabelText('Vergleich Startdatum').props.value,
    comparisonEndDate: view.getByLabelText('Vergleich Enddatum').props.value,
  };
  expect(view.getByLabelText('Seiten-URLs').props.value).toBe(
    'https://cupcal.af-software.app/turnierkalender-app/',
  );
  await fireEvent.press(view.getByText('Suchdaten abrufen'));

  expect(await view.findByText('Eingereicht und indexiert')).toBeTruthy();
  expect(await view.findByText('Indexierung: Indexierung erlaubt')).toBeTruthy();
  expect(await view.findByText('Google-Abruf: Abruf erfolgreich')).toBeTruthy();
  expect(await view.findByText('Robots.txt: Abruf durch robots.txt erlaubt')).toBeTruthy();
  const fetchStatus = view.getByTestId('search-console-fetch-status');
  expect(fetchStatus.props.accessibilityLabel).toBe('Google-Abrufstatus: Erfolgreich');
  expect(StyleSheet.flatten(fetchStatus.props.style).color).toBe('#d2f52b');
  expect(view.getByText('Website-Canonical')).toBeTruthy();
  expect(view.getByLabelText(
    'Website-Canonical: \u2068https://www.cupcal.af-software.app/\u2069',
  )).toBeTruthy();
  expect(view.getByLabelText(
    'Google-Canonical: \u2068https://cupcal.af-software.app/\u2069',
  )).toBeTruthy();
  expect(await view.findByText('Abweichung: Google verwendet eine andere Canonical-Adresse')).toBeTruthy();
  expect(view.getByTestId('canonical-comparison-status').props.accessibilityLabel).toBe(
    'Vergleichsstatus: Abweichung: Google verwendet eine andere Canonical-Adresse',
  );
  expect(await view.findByText(/Abweichung erstmals erfasst: 19\.11\.2026, 11:36/)).toBeTruthy();
  expect(await view.findByText(/Canonical-Werte zuletzt geändert: 20\.11\.2026, 11:36/)).toBeTruthy();
  const historyToggle = view.getByTestId('canonical-history-toggle');
  expect(historyToggle.props.accessibilityState).toEqual({ expanded: false });
  await fireEvent.press(historyToggle);
  expect(view.getByText(/Chronologisch sortiert, älteste Werte zuerst/)).toBeTruthy();
  expect(await view.findByText('12 Klicks · 340 Impressionen')).toBeTruthy();
  expect(JSON.stringify(view.getByTestId('search-console-trend-period').props.children)).toMatch(/täglich/);
  expect(view.getByTestId('search-console-trend-partial')).toBeTruthy();
  expect(view.getByTestId('search-console-trend-delay')).toBeTruthy();
  expect(view.getByText(/Search-Console-Klicks sind keine Seitenaufrufe/)).toBeTruthy();
  expect(view.getByTestId(`search-console-trend-${reportEndDate}`).props.accessibilityLabel).toContain(
    '3 Klicks · 30 Impressionen',
  );
  expect(await view.findByText(
    `Aktuell (${selectedPeriods.startDate} bis ${selectedPeriods.endDate}) · Vergleich (${selectedPeriods.comparisonStartDate} bis ${selectedPeriods.comparisonEndDate})`,
  )).toBeTruthy();
  expect(await view.findByText('Deutschland')).toBeTruthy();
  expect(view.queryByText('DEU')).toBeNull();
  expect(await view.findByText('Vereinigte Staaten von Amerika')).toBeTruthy();
  expect(await view.findByText('ZZZ')).toBeTruthy();
  expect(await view.findByText(
    'Aktuell: 2 Klicks · 15 Impressionen · CTR 13.3 % · Pos. –',
  )).toBeTruthy();
  expect(await view.findByText('Mobilgerät')).toBeTruthy();
  expect(await view.findByText('Computer')).toBeTruthy();
  expect(await view.findByText('Tablet')).toBeTruthy();
  expect(await view.findByText(
    'Aktuell: 9 Klicks · 280 Impressionen · CTR 3.2 % · Pos. 8.1',
  )).toBeTruthy();
  expect(await view.findByText(
    'Vergleich: 4 Klicks · 100 Impressionen · CTR 4.0 % · Pos. 9.1',
  )).toBeTruthy();
  expect(await view.findAllByText('Vergleich: Keine Daten')).toHaveLength(3);
  expect(await view.findByText(
    'Aktuell: 7 Klicks · 180 Impressionen · CTR 3.9 % · Pos. 6.4',
  )).toBeTruthy();
  expect(await view.findByText(
    'Vergleich: 4 Klicks · 120 Impressionen · CTR 3.3 % · Pos. 7.1',
  )).toBeTruthy();
  expect(await view.findByText(
    'Aktuell: 3 Klicks · 50 Impressionen · CTR 6.0 % · Pos. –',
  )).toBeTruthy();
  expect(await view.findByText(
    'Vergleich: 2 Klicks · 35 Impressionen · CTR 5.7 % · Pos. 11.2',
  )).toBeTruthy();
  expect(await view.findByText('cupcal kalender')).toBeTruthy();
  expect(await view.findByText('Aktuell: 8 Klicks · 100 Impressionen')).toBeTruthy();
  expect(await view.findByText('Vergleich: 3 Klicks · 50 Impressionen')).toBeTruthy();
  expect(await view.findByText('Neu')).toBeTruthy();
  expect(view.getByText(/anonymisierte Suchanfragen möglicherweise aus/)).toBeTruthy();
  expect(view.getByTestId('query-limit-warning-current').props.children).toMatch(/aktuellen Zeitraum/);
  expect(view.getByTestId('query-limit-warning-comparison').props.children).toMatch(/Vergleichszeitraum/);
  expect(view.getByText(/CSV-Positionen nutzen den Punkt/)).toBeTruthy();
  expect(view.getByText(/Für Excel mit deutschem Gebietsschema empfiehlt sich der XLSX-Export/)).toBeTruthy();
  await waitFor(() => {
    const reportCall = mockFetch.mock.calls[1];
    const reportRequest = reportCall?.[1];
    const reportUrl = reportCall?.[0];
    expect(reportUrl).toBe('https://cupcal.example.test/api/v1/admin/search-console/report');
    expect(new Headers(reportRequest?.headers).get('authorization')).toBe('Bearer cupcal-session-token');
    expect(reportRequest?.method).toBe('POST');
    expect(JSON.parse(String(reportRequest?.body))).toMatchObject({
      urls: ['https://cupcal.af-software.app/turnierkalender-app/'],
      ...selectedPeriods,
    });
  });

  await fireEvent.press(view.getByLabelText('Suchbericht als CSV exportieren'));
  await waitFor(() => {
    expect(Sharing.shareAsync).toHaveBeenCalledWith(
      expect.stringMatching(/^file:\/\/\/cache\/cupcal-suchbegriffe-.*\.csv$/),
      expect.objectContaining({ mimeType: 'text/csv' }),
    );
  });
  const mockedFile = (jest.requireMock('expo-file-system') as { File: jest.Mock }).File;
  const fileInstance = mockedFile.mock.results.at(-1)?.value as { write: jest.Mock };
  expect(fileInstance.write).toHaveBeenCalledWith(expect.stringContaining(
    '"Seite";"Zeitraum";"Suchbegriff";"Klicks";"Impressionen";"Position";"Website-Canonical";"Google-Canonical";"Canonical-Status";"Indexierungsstatus";"Indexierung";"Google-Abruf";"Robots.txt";"Letzter Crawl"',
  ));
  expect(fileInstance.write).toHaveBeenCalledWith(expect.stringContaining(
    '"Eingereicht und indexiert";"Indexierung erlaubt";"Abruf erfolgreich";"Abruf durch robots.txt erlaubt";"2026-11-19T10:36:01Z"',
  ));
  expect(fileInstance.write).toHaveBeenCalledWith(expect.stringContaining(
    '"https://www.cupcal.af-software.app/";"https://cupcal.af-software.app/";"Abweichend"',
  ));
  expect(fileInstance.write).toHaveBeenCalledWith(expect.stringContaining(
    '"Aktuell: ',
  ));
  expect(fileInstance.write).toHaveBeenCalledWith(expect.stringContaining(
    '"cupcal kalender";"8";"100";"4.5"',
  ));
  expect(fileInstance.write).toHaveBeenCalledWith(expect.stringContaining(
    'Google blendet seltene oder anonymisierte Suchanfragen möglicherweise aus.',
  ));
});

test.each(['ios', 'android'] as const)(
  'übergibt auf %s die vollständige CSV mit verständlichem Dateinamen an die Teilen-Funktion',
  async (platform) => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const { view, periods } = await renderShareableNativeReport();

    await fireEvent.press(view.getByLabelText('Suchbericht als CSV exportieren'));
    await waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalledTimes(1));

    const [uri, options] = jest.mocked(Sharing.shareAsync).mock.calls[0] ?? [];
    expect(uri).toMatch(/^file:\/\/\/cache\/cupcal-suchbegriffe-.*\.csv$/);
    expect(options).toEqual(expect.objectContaining({
      dialogTitle: 'CupCal-Suchbegriffe exportieren',
      mimeType: 'text/csv',
      UTI: 'public.comma-separated-values-text',
    }));

    const mockFileModule = jest.requireMock('expo-file-system') as {
      File: jest.Mock & { mock: { results: Array<{ value: { uri: string; name: string; content: string } }> } };
    };
    const file = mockFileModule.File.mock.results.at(-1)?.value as
      | { uri: string; name: string; content: string }
      | undefined;
    expect(file).toBeDefined();
    expect(file!.uri).toBe(uri);
    expect(file!.name).toMatch(
      new RegExp(`^cupcal-suchbegriffe-${periods.startDate}-${periods.endDate}-\\d+-\\d+\\.csv$`),
    );
    expect(file!.content).toContain(
      `"https://cupcal.af-software.app/turnierkalender-app/";"Aktuell: ${periods.startDate} bis ${periods.endDate}";"Mädchen Cup";"12";"80";"4.2"`,
    );
    expect(file!.content).toContain(
      `"https://cupcal.af-software.app/turnierkalender-app/";"Vergleich: ${periods.comparisonStartDate} bis ${periods.comparisonEndDate}";"Mädchen Cup";"5";"60";"7.1"`,
    );
    expect(file!.content).toContain(
      'Google blendet seltene oder anonymisierte Suchanfragen möglicherweise aus.',
    );
  },
);

test('teilt eine echte XLSX-Datei mit getrennten Spalten und numerischen Positionen', async () => {
  const { view, periods } = await renderShareableNativeReport({
    userCanonical: 'https://cupcal.af-software.app/',
    googleCanonical: 'https://www.cupcal.af-software.app/',
  });

  await fireEvent.press(view.getByLabelText('Suchbericht als Excel-Datei exportieren'));

  await waitFor(() => {
    expect(Sharing.shareAsync).toHaveBeenCalledWith(
      expect.stringMatching(/^file:\/\/\/cache\/cupcal-suchbegriffe-.*\.xlsx$/),
      expect.objectContaining({
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        UTI: 'org.openxmlformats.spreadsheetml.sheet',
      }),
    );
  });

  const mockFileModule = jest.requireMock('expo-file-system') as {
    File: jest.Mock & {
      mock: { results: Array<{ value: { uri: string; name: string; bytes?: Uint8Array } }> };
    };
  };
  const file = mockFileModule.File.mock.results.at(-1)?.value as
    | { uri: string; name: string; bytes?: Uint8Array }
    | undefined;
  expect(file?.name).toMatch(
    new RegExp(`^cupcal-suchbegriffe-${periods.startDate}-${periods.endDate}-\\d+-\\d+\\.xlsx$`),
  );
  expect(file?.bytes).toBeInstanceOf(Uint8Array);

  const workbook = unzipSync(file!.bytes!);
  expect(workbook['[Content_Types].xml']).toBeInstanceOf(Uint8Array);
  const sheet = strFromU8(workbook['xl/worksheets/sheet1.xml']!);
  expect(sheet).toContain('Seite');
  expect(sheet).toContain('Website-Canonical');
  expect(sheet).toContain('Canonical-Status');
  expect(sheet).toContain('Mädchen Cup');
  expect(sheet).toContain('https://www.cupcal.af-software.app/');
  expect(sheet).toContain('https://cupcal.af-software.app/');
  expect(sheet).toContain(
    '<c r="D2"><v>12</v></c><c r="E2"><v>80</v></c><c r="F2"><v>4.2</v></c>',
  );
  expect(sheet).not.toContain('Excel: Daten &gt; Aus Text/CSV');
  expect(sheet).toContain(
    '<c r="I2" t="inlineStr"><is><t xml:space="preserve">Abweichend</t></is></c>',
  );
});

test('lädt den Suchbericht im Web mit XLSX-Dateityp herunter', async () => {
  const originalPlatformOS = Platform.OS;
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const createObjectUrlDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const anchor = {
    href: '',
    download: '',
    click: jest.fn(),
    remove: jest.fn(),
  };
  const createObjectURL = jest.fn((_value: Blob | MediaSource) => 'blob:cupcal-xlsx');
  const mockDocument = {
    createElement: jest.fn(() => anchor),
    body: { appendChild: jest.fn() },
  };
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: mockDocument,
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { setTimeout: jest.fn() },
  });
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: createObjectURL as typeof URL.createObjectURL,
  });

  let view: Awaited<ReturnType<typeof renderScreen>> | undefined;
  try {
    const report = await renderShareableNativeReport();
    view = report.view;
    await fireEvent.press(view.getByLabelText('Suchbericht als Excel-Datei exportieren'));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0]?.[0] as Blob | undefined;
    expect(blob?.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(anchor.download).toBe(
      `cupcal-suchbegriffe-${report.periods.startDate}-${report.periods.endDate}.xlsx`,
    );
    expect(anchor.click).toHaveBeenCalledTimes(1);
    expect(mockDocument.body.appendChild).toHaveBeenCalledWith(anchor);
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
    const workbook = unzipSync(new Uint8Array(await blob!.arrayBuffer()));
    expect(workbook['xl/worksheets/sheet1.xml']).toBeInstanceOf(Uint8Array);
  } finally {
    if (view) await view.unmount();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else Reflect.deleteProperty(globalThis, 'document');
    if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
    else Reflect.deleteProperty(globalThis, 'window');
    if (createObjectUrlDescriptor) Object.defineProperty(URL, 'createObjectURL', createObjectUrlDescriptor);
    else Reflect.deleteProperty(URL, 'createObjectURL');
  }
});

test('bewahrt zusammengesetzte und kombinierte Akzente in der geteilten Exportdatei', async () => {
  const url = 'https://cupcal.af-software.app/turnierkalender-app/';
  const composedQuery = 'Mädchen Cup';
  const decomposedQuery = 'Ma\u0308dchen Cup';
  const periods = {
    startDate: '2026-10-25',
    endDate: '2026-11-21',
    comparisonStartDate: '2026-09-27',
    comparisonEndDate: '2026-10-24',
  };
  const report: SearchConsoleReportItem = {
    url,
    indexing: {
      verdict: null,
      coverageState: null,
      robotsTxtState: null,
      indexingState: null,
      lastCrawlTime: null,
      pageFetchState: null,
      googleCanonical: null,
      userCanonical: null,
      canonicalHistory: { firstDetectedAt: null, lastChangedAt: null, entries: [] },
      crawlStatusHistory: { problemStartedAt: null, problemLastChangedAt: null },
    },
    performance: {
      clicks: 12,
      impressions: 80,
      ctr: 0.15,
      position: 4.2,
      recommendationBasis: { status: 'limited', minimumImpressions: 100 },
    },
    performanceTrend: emptyPerformanceTrend,
    queries: [],
    queryComparisons: [composedQuery, decomposedQuery].map((query) => ({
      query,
      currentClicks: 12,
      currentImpressions: 80,
      currentPosition: 4.2,
      comparisonClicks: 5,
      comparisonImpressions: 60,
      comparisonPosition: 7.1,
      status: 'both' as const,
    })),
    queryLimitReached: { current: false, comparison: false },
    countries: [],
    countryComparisons: [],
    devices: [],
    deviceComparisons: [],
  };

  const result = await shareSearchConsoleCsv([report], periods);
  const fileModule = jest.requireMock('expo-file-system') as {
    File: jest.Mock & {
      mock: { results: Array<{ value: unknown }> };
    };
  };
  const file = fileModule.File.mock.results.at(-1)?.value as
    | { uri: string; content: string }
    | undefined;

  expect(file).toBeDefined();
  expect(file!.uri).toBe(result.uri);
  expect(file!.content.charCodeAt(0)).toBe(0xfeff);
  expect(file!.content.match(/\uFEFF/g)).toHaveLength(1);
  expect(file!.content.endsWith('\r\n')).toBe(true);
  expect(Sharing.shareAsync).toHaveBeenCalledTimes(1);
  expect(Sharing.shareAsync).toHaveBeenCalledWith(
    file!.uri,
    expect.objectContaining({ mimeType: 'text/csv' }),
  );

  const rows = parseTestCsv(file!.content);
  const expectedHeaders = [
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
  expect(rows[0]).toEqual(expectedHeaders);
  expect(rows.every((row) => row.length === expectedHeaders.length)).toBe(true);

  const exportedQueries = rows.slice(1).map((row) => row[2]);
  expect(exportedQueries).toContain(composedQuery);
  expect(exportedQueries).toContain(decomposedQuery);
});

test.each(['ios', 'android'] as const)(
  'beendet einen abgebrochenen Teilen-Dialog auf %s ohne Fehlermeldung',
  async (platform) => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    jest.mocked(Sharing.shareAsync).mockResolvedValueOnce(undefined);
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});

    try {
      const { view } = await renderShareableNativeReport();
      await fireEvent.press(view.getByLabelText('Suchbericht als CSV exportieren'));

      await waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalledTimes(1));
      await waitFor(() => {
        expect(view.getByLabelText('Suchbericht als CSV exportieren').props.accessibilityState.disabled)
          .toBe(false);
      });
      expect(alertSpy).not.toHaveBeenCalled();
    } finally {
      alertSpy.mockRestore();
    }
  },
);

test.each(['ios', 'android'] as const)(
  'ermöglicht nach einem abgelehnten Teilen-Aufruf auf %s einen neuen Export',
  async (platform) => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    jest.mocked(Sharing.shareAsync).mockRejectedValueOnce(new Error('No share target available'));
    jest.mocked(Sharing.shareAsync).mockResolvedValueOnce(undefined);
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});

    try {
      const { view } = await renderShareableNativeReport();
      const exportButton = view.getByLabelText('Suchbericht als CSV exportieren');
      await fireEvent.press(exportButton);

      await waitFor(() => expect(alertSpy).toHaveBeenCalledWith(
        'Export fehlgeschlagen',
        'Der Export wurde nicht abgeschlossen. Bitte versuche es erneut oder wähle eine andere Teilen-App.',
      ));
      await waitFor(() => {
        expect(exportButton.props.accessibilityState.disabled).toBe(false);
      });

      await fireEvent.press(exportButton);

      await waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalledTimes(2));
      await waitFor(() => {
        expect(exportButton.props.accessibilityState.disabled).toBe(false);
      });
    } finally {
      alertSpy.mockRestore();
    }
  },
);

test.each(['ios', 'android'] as const)(
  'zeigt bei einem Schreibfehler auf %s den Exportfehler und öffnet keinen Teilen-Dialog',
  async (platform) => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const mockFileModule = jest.requireMock('expo-file-system') as {
      File: jest.Mock & { setWriteError: (error: Error | null) => void };
    };
    mockFileModule.File.setWriteError(new Error('Speicher nicht verfügbar'));
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});

    try {
      const { view } = await renderShareableNativeReport();
      const exportButton = view.getByLabelText('Suchbericht als CSV exportieren');

      await fireEvent.press(exportButton);

      await waitFor(() => expect(alertSpy).toHaveBeenCalledWith(
        'Export fehlgeschlagen',
        'Der Export wurde nicht abgeschlossen. Bitte versuche es erneut oder wähle eine andere Teilen-App.',
      ));
      expect(Sharing.shareAsync).not.toHaveBeenCalled();
      await waitFor(() => {
        expect(exportButton.props.accessibilityState.disabled).toBe(false);
      });
    } finally {
      alertSpy.mockRestore();
    }
  },
);

test.each([
  [
    'leeres Datum',
    'Vergleich Enddatum',
    '',
    'Bitte fülle Start- und Enddatum für beide Zeiträume aus.',
  ],
  [
    'ungültiges Kalenderdatum',
    'Vergleich Startdatum',
    '2026-02-30',
    'Bitte gib gültige Kalenderdaten im Format JJJJ-MM-TT ein.',
  ],
])('erklärt %s und sendet keine ungültige Suchanfrage', async (_case, label, value, expectedMessage) => {
  mockFetch.mockResolvedValueOnce(Response.json({
    configured: true,
    property: 'https://cupcal.af-software.app/',
    serviceAccountEmail: 'cupcal-search@project.iam.gserviceaccount.com',
  }));

  const view = await renderScreen();
  await view.findByText('Google-Dienstkonto ist eingerichtet.');
  await fireEvent.changeText(view.getByLabelText(label), value);
  await fireEvent.press(view.getByLabelText('Suchdaten abrufen'));

  expect(await view.findByText(expectedMessage)).toBeTruthy();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test('erklärt, wenn ein Zeitraum vor seinem Startdatum endet', async () => {
  mockFetch.mockResolvedValueOnce(Response.json({
    configured: true,
    property: 'https://cupcal.af-software.app/',
    serviceAccountEmail: 'cupcal-search@project.iam.gserviceaccount.com',
  }));

  const view = await renderScreen();
  await view.findByText('Google-Dienstkonto ist eingerichtet.');
  const endDate = view.getByLabelText('Vergleich Enddatum').props.value as string;
  const dayAfterEnd = new Date(`${endDate}T00:00:00.000Z`);
  dayAfterEnd.setUTCDate(dayAfterEnd.getUTCDate() + 1);
  await fireEvent.changeText(
    view.getByLabelText('Vergleich Startdatum'),
    dayAfterEnd.toISOString().slice(0, 10),
  );
  await fireEvent.press(view.getByLabelText('Suchdaten abrufen'));

  expect(await view.findByText(
    'In beiden Zeiträumen muss das Startdatum vor oder am Enddatum liegen.',
  )).toBeTruthy();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test('zeigt den letzten Canonical-Prüferfolg und einen aktuellen Fehler im Adminstatus', async () => {
  mockFetch.mockResolvedValueOnce(Response.json({
    configured: true,
    property: 'https://cupcal.af-software.app/',
    serviceAccountEmail: 'cupcal-search@project.iam.gserviceaccount.com',
    canonicalMonitoring: {
      intervalHours: 6,
      isRunning: false,
      lastAttemptAt: '2026-12-07T12:00:00.000Z',
      lastSuccessAt: '2026-12-07T11:30:00.000Z',
      lastError: 'Die Google-Anmeldung ist fehlgeschlagen. Prüfe die Dienstkonto-Konfiguration.',
      nextRunAt: '2026-12-07T18:00:00.000Z',
    },
  }));

  const view = await renderScreen();
  expect(await view.findByTestId('search-console-canonical-monitor-status')).toBeTruthy();
  expect(await view.findByText(
    'Letzter Fehler: Die Google-Anmeldung ist fehlgeschlagen. Prüfe die Dienstkonto-Konfiguration.',
  )).toBeTruthy();
  expect(view.getByText(/Letzter erfolgreicher Lauf:/)).toBeTruthy();
});

test('zeigt gemischte arabisch-lateinische Suchbegriffe auf Android unverändert und ohne Abschneiden', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const query = 'بطولة Fortnite 2026; "https://cupcal.af-software.app/turnierkalender-app/?q=global", التسجيل!';
  const accessibilityLabel = `Suchbegriff: \u2068${query}\u2069`;
  const rowAccessibilityLabel =
    `${accessibilityLabel}. Seite: \u2068https://cupcal.af-software.app/turnierkalender-app/\u2069. Aktuell: 7 Klicks · 41 Impressionen. Vergleich: 3 Klicks · 12 Impressionen. In beiden Zeiträumen`;
  mockFetch
    .mockResolvedValueOnce(Response.json({
      configured: true,
      property: 'https://cupcal.af-software.app/',
      serviceAccountEmail: 'cupcal-search@project.iam.gserviceaccount.com',
    }))
    .mockResolvedValueOnce(Response.json({
      property: 'https://cupcal.af-software.app/',
      data: [{
        url: 'https://cupcal.af-software.app/turnierkalender-app/',
        indexing: {
          verdict: 'PASS',
          coverageState: 'Indexiert',
          robotsTxtState: null,
          indexingState: 'INDEXING_ALLOWED',
          lastCrawlTime: null,
          pageFetchState: 'SUCCESSFUL',
          googleCanonical: null,
          userCanonical: null,
          canonicalHistory: { firstDetectedAt: null, lastChangedAt: null, entries: [] },
          crawlStatusHistory: { problemStartedAt: null, problemLastChangedAt: null },
        },
        performance: {
          clicks: 7,
          impressions: 41,
          ctr: 0.17,
          position: 3.5,
          recommendationBasis: { status: 'limited', minimumImpressions: 100 },
        },
        performanceTrend: emptyPerformanceTrend,
        countries: [],
        countryComparisons: [],
        devices: [],
        deviceComparisons: [],
        queries: [{ query, clicks: 7, impressions: 41, ctr: 0.17, position: 3.5 }],
        queryComparisons: [{
          query,
          currentClicks: 7,
          currentImpressions: 41,
          currentPosition: 3.5,
          comparisonClicks: 3,
          comparisonImpressions: 12,
          comparisonPosition: 5.2,
          status: 'both',
        }],
        queryLimitReached: { current: false, comparison: false },
      }],
    }));

  const view = await renderScreen();
  await view.findByText('Google-Dienstkonto ist eingerichtet.');
  await fireEvent.press(view.getByLabelText('Suchdaten abrufen'));

  const queryRow = await view.findByLabelText(rowAccessibilityLabel);
  expect(queryRow.props.accessibilityRole).toBe('text');
  expect(queryRow.props.accessibilityLabel).toBe(rowAccessibilityLabel);
  expect(queryRow.props.accessible).toBe(true);
  expect(queryRow.props.accessibilityLabel.indexOf('Suchbegriff:')).toBeLessThan(
    queryRow.props.accessibilityLabel.indexOf('Aktuell:'),
  );
  expect(queryRow.props.accessibilityLabel.indexOf('Aktuell:')).toBeLessThan(
    queryRow.props.accessibilityLabel.indexOf('Vergleich:'),
  );
  const queryNode = view.getByText(query);
  expect(queryNode.props.accessible).toBe(false);
  expect(queryNode.props.children).toBe(query);
  expect(queryNode.props.numberOfLines).toBeUndefined();
  expect(queryNode.props.ellipsizeMode).toBeUndefined();
  expect(view.getByText('Aktuell: 7 Klicks · 41 Impressionen').props.accessible).toBe(false);
  expect(view.getByText('Vergleich: 3 Klicks · 12 Impressionen').props.accessible).toBe(false);
  expect(queryNode.props.style).toEqual(expect.arrayContaining([
    expect.objectContaining({ writingDirection: 'auto' }),
  ]));
  expect(await view.findByText(query)).toBeTruthy();
  expect(await view.findByText('Aktuell: 7 Klicks · 41 Impressionen')).toBeTruthy();
  expect(await view.findByText('Vergleich: 3 Klicks · 12 Impressionen')).toBeTruthy();
  expect(await view.findByText('In beiden Zeiträumen')).toBeTruthy();

  await fireEvent.press(view.getByLabelText('Suchbericht als CSV exportieren'));
  await waitFor(() => {
    expect(Sharing.shareAsync).toHaveBeenCalledWith(
      expect.stringMatching(/^file:\/\/\/cache\/cupcal-suchbegriffe-.*\.csv$/),
      expect.objectContaining({ mimeType: 'text/csv' }),
    );
  });
  const mockedFile = (jest.requireMock('expo-file-system') as { File: jest.Mock }).File;
  const fileInstance = mockedFile.mock.results.at(-1)?.value as { write: jest.Mock };
  const escapedQueryCell = `"${query.replaceAll('"', '""')}"`;
  expect(fileInstance.write).toHaveBeenCalledWith(expect.stringContaining(escapedQueryCell));
  const exportedFile = mockedFile.mock.results.at(-1)?.value as { content: string };
  const exportedQueryRows = parseTestCsv(exportedFile.content).filter(
    (row) => row[0] === 'https://cupcal.af-software.app/turnierkalender-app/'
      && row[2] === query
      && (row[1]?.startsWith('Aktuell:') || row[1]?.startsWith('Vergleich:')),
  );
  expect(exportedQueryRows).toHaveLength(2);
  expect(exportedQueryRows.every((row) => row.length === 14 && row[2] === query)).toBe(true);
});

test('unterscheidet denselben Suchbegriff auf zwei Seiten im Screenreader', async () => {
  const firstUrl = 'https://cupcal.af-software.app/turnierkalender-app/';
  const secondUrl = 'https://cupcal.af-software.app/anderer-turnierkalender/';
  const decomposedQuery = 'Ma\u0308dchen Cup';
  const accessibilityLabelForPage = (pageUrl: string) =>
    `Suchbegriff: \u2068${decomposedQuery}\u2069. Seite: \u2068${pageUrl}\u2069. Aktuell: 7 Klicks · 41 Impressionen. Vergleich: – Klicks · – Impressionen. Neu`;
  const reportFor = (
    url: string,
    query: string,
    clicks: number,
    impressions: number,
  ): SearchConsoleReportItem => ({
    url,
    indexing: {
      verdict: 'PASS',
      coverageState: 'Indexiert',
      robotsTxtState: 'ALLOWED',
      indexingState: 'INDEXING_ALLOWED',
      lastCrawlTime: null,
      pageFetchState: 'SUCCESSFUL',
      googleCanonical: url,
      userCanonical: url,
      canonicalHistory: { firstDetectedAt: null, lastChangedAt: null, entries: [] },
      crawlStatusHistory: { problemStartedAt: null, problemLastChangedAt: null },
    },
    performance: {
      clicks,
      impressions,
      ctr: clicks / impressions,
      position: 3.5,
      recommendationBasis: { status: 'limited', minimumImpressions: 100 },
    },
    performanceTrend: emptyPerformanceTrend,
    queries: [{ query, clicks, impressions, ctr: clicks / impressions, position: 3.5 }],
    queryComparisons: [{
      query,
      currentClicks: clicks,
      currentImpressions: impressions,
      currentPosition: 3.5,
      comparisonClicks: null,
      comparisonImpressions: null,
      comparisonPosition: null,
      status: 'new',
    }],
    queryLimitReached: { current: false, comparison: false },
    countries: [],
    countryComparisons: [],
    devices: [],
    deviceComparisons: [],
  });
  mockFetch
    .mockResolvedValueOnce(Response.json({
      configured: true,
      property: 'https://cupcal.af-software.app/',
      serviceAccountEmail: 'cupcal-search@project.iam.gserviceaccount.com',
    }))
    .mockResolvedValueOnce(Response.json({
      property: 'https://cupcal.af-software.app/',
      data: [
        reportFor(firstUrl, decomposedQuery, 7, 41),
        reportFor(secondUrl, decomposedQuery, 7, 41),
      ],
    }));

  const view = await renderScreen();
  await view.findByText('Google-Dienstkonto ist eingerichtet.');
  await fireEvent.press(view.getByLabelText('Suchdaten abrufen'));

  const firstQueryRow = await view.findByLabelText(accessibilityLabelForPage(firstUrl));
  const secondQueryRow = await view.findByLabelText(accessibilityLabelForPage(secondUrl));
  expect(firstQueryRow.props.accessible).toBe(true);
  expect(secondQueryRow.props.accessible).toBe(true);
  expect(firstQueryRow.props.accessibilityLabel).not.toBe(secondQueryRow.props.accessibilityLabel);
  const firstVisibleQuery = within(firstQueryRow).getByText(decomposedQuery, { exact: true });
  const secondVisibleQuery = within(secondQueryRow).getByText(decomposedQuery, { exact: true });
  expect(firstVisibleQuery.props.accessible).toBe(false);
  expect(secondVisibleQuery.props.accessible).toBe(false);
  expect(firstVisibleQuery.props.children).toBe(decomposedQuery);
  expect(secondVisibleQuery.props.children).toBe(decomposedQuery);
  expect(firstVisibleQuery.props.style).toEqual(expect.arrayContaining([
    expect.objectContaining({ writingDirection: 'auto' }),
  ]));
  const firstQueryCard = firstQueryRow.parent?.parent;
  const secondQueryCard = secondQueryRow.parent?.parent;
  expect(firstQueryCard).toBeDefined();
  expect(secondQueryCard).toBeDefined();
  expect(within(firstQueryCard!).getAllByText(firstUrl).length).toBeGreaterThan(0);
  expect(within(firstQueryCard!).queryByText(secondUrl)).toBeNull();
  expect(within(secondQueryCard!).getAllByText(secondUrl).length).toBeGreaterThan(0);
  expect(within(secondQueryCard!).queryByText(firstUrl)).toBeNull();
  expect(within(firstQueryCard!).getByText(decomposedQuery, { exact: true })).toBeTruthy();
  expect(within(secondQueryCard!).getByText(decomposedQuery, { exact: true })).toBeTruthy();

  await fireEvent.press(view.getByLabelText('Suchbericht als CSV exportieren'));
  await waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalledTimes(1));

  const fileModule = jest.requireMock('expo-file-system') as {
    File: jest.Mock & {
      mock: { results: Array<{ value: unknown }> };
    };
  };
  const file = fileModule.File.mock.results.at(-1)?.value as
    | { uri: string; content: string }
    | undefined;
  expect(file).toBeDefined();
  expect(jest.mocked(Sharing.shareAsync).mock.calls[0]?.[0]).toBe(file!.uri);
  const rows = parseTestCsv(file!.content);
  const exportedQuery = rows.find(
    (row) => row[0] === firstUrl && row[2] === decomposedQuery && row[1]?.startsWith('Aktuell:'),
  );
  expect(exportedQuery?.slice(3, 6)).toEqual(['7', '41', '3.5']);
});

test('teilt gleich datierte Berichte mit verschiedenen URLs ohne die erste Datei zu überschreiben', async () => {
  const firstUrl = 'https://cupcal.af-software.app/turnierkalender-app/';
  const secondUrl = 'https://cupcal.af-software.app/anderer-turnierkalender/';
  const reportFor = (url: string, query: string) => ({
    property: 'https://cupcal.af-software.app/',
    data: [{
      url,
      indexing: {
        verdict: 'PASS',
        coverageState: 'Indexiert',
        robotsTxtState: null,
        indexingState: 'INDEXING_ALLOWED',
        lastCrawlTime: null,
        pageFetchState: 'SUCCESSFUL',
        googleCanonical: url,
        userCanonical: url,
        canonicalHistory: { firstDetectedAt: null, lastChangedAt: null, entries: [] },
        crawlStatusHistory: { problemStartedAt: null, problemLastChangedAt: null },
      },
      performance: {
        clicks: 1,
        impressions: 2,
        ctr: 0.5,
        position: 3,
        recommendationBasis: { status: 'limited', minimumImpressions: 100 },
      },
      performanceTrend: emptyPerformanceTrend,
      countries: [],
      countryComparisons: [],
      devices: [],
      deviceComparisons: [],
      queries: [{ query, clicks: 1, impressions: 2, ctr: 0.5, position: 3 }],
      queryComparisons: [{
        query,
        currentClicks: 1,
        currentImpressions: 2,
        currentPosition: 3,
        comparisonClicks: null,
        comparisonImpressions: null,
        comparisonPosition: null,
        status: 'new',
      }],
      queryLimitReached: { current: false, comparison: false },
    }],
  });

  mockFetch
    .mockResolvedValueOnce(Response.json({
      configured: true,
      property: 'https://cupcal.af-software.app/',
      serviceAccountEmail: 'cupcal-search@project.iam.gserviceaccount.com',
    }))
    .mockResolvedValueOnce(Response.json(reportFor(firstUrl, 'erster Bericht')))
    .mockResolvedValueOnce(Response.json(reportFor(secondUrl, 'zweiter Bericht')));

  const view = await renderScreen();
  await view.findByText('Google-Dienstkonto ist eingerichtet.');
  await fireEvent.changeText(view.getByLabelText('Seiten-URLs'), firstUrl);
  await fireEvent.press(view.getByLabelText('Suchdaten abrufen'));
  await view.findByText('erster Bericht');
  await fireEvent.press(view.getByLabelText('Suchbericht als CSV exportieren'));
  await waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalledTimes(1));

  const mockFileModule = jest.requireMock('expo-file-system') as {
    File: jest.Mock & { mock: { results: Array<{ value: { uri: string; content: string } }> } };
  };
  const firstFile = mockFileModule.File.mock.results[0]?.value;
  expect(firstFile).toBeDefined();
  const firstContents = firstFile!.content;
  expect(firstContents).toContain(firstUrl);
  expect(firstContents).toContain('erster Bericht');

  await fireEvent.changeText(view.getByLabelText('Seiten-URLs'), secondUrl);
  await fireEvent.press(view.getByLabelText('Suchdaten abrufen'));
  await view.findByText('zweiter Bericht');
  await fireEvent.press(view.getByLabelText('Suchbericht als CSV exportieren'));
  await waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalledTimes(2));

  const secondFile = mockFileModule.File.mock.results[1]?.value;
  expect(secondFile).toBeDefined();
  expect(secondFile!.uri).not.toBe(firstFile!.uri);
  expect(firstFile!.content).toBe(firstContents);
  expect(secondFile!.content).toContain(secondUrl);
  expect(secondFile!.content).toContain('zweiter Bericht');
  expect(jest.mocked(Sharing.shareAsync).mock.calls[0]?.[0]).toBe(firstFile!.uri);
  expect(jest.mocked(Sharing.shareAsync).mock.calls[1]?.[0]).toBe(secondFile!.uri);
});

test('teilt parallele Exporte desselben Zeitraums aus getrennten unveränderten Dateien', async () => {
  const periods = {
    startDate: '2026-10-25',
    endDate: '2026-11-21',
    comparisonStartDate: '2026-09-27',
    comparisonEndDate: '2026-10-24',
  };
  const reportFor = (url: string, query: string): SearchConsoleReportItem => ({
    url,
    indexing: {
      verdict: null,
      coverageState: null,
      robotsTxtState: null,
      indexingState: null,
      lastCrawlTime: null,
      pageFetchState: null,
      googleCanonical: null,
      userCanonical: url,
      canonicalHistory: { firstDetectedAt: null, lastChangedAt: null, entries: [] },
      crawlStatusHistory: { problemStartedAt: null, problemLastChangedAt: null },
    },
    performance: {
      clicks: 1,
      impressions: 2,
      ctr: 0.5,
      position: 3,
      recommendationBasis: { status: 'limited', minimumImpressions: 100 },
    },
    performanceTrend: emptyPerformanceTrend,
    queries: [],
    queryComparisons: [{
      query,
      currentClicks: 1,
      currentImpressions: 2,
      currentPosition: 3,
      comparisonClicks: null,
      comparisonImpressions: null,
      comparisonPosition: null,
      status: 'new',
    }],
    queryLimitReached: { current: false, comparison: false },
    countries: [],
    countryComparisons: [],
    devices: [],
    deviceComparisons: [],
  });
  const pendingShares: Array<() => void> = [];
  const holdShare = () => new Promise<void>((resolve) => pendingShares.push(resolve));
  const fixedNow = jest.spyOn(Date, 'now').mockReturnValue(1_764_000_000_000);
  jest.mocked(Sharing.shareAsync)
    .mockImplementationOnce(holdShare)
    .mockImplementationOnce(holdShare);

  try {
    const firstExport = shareSearchConsoleCsv(
      [reportFor('https://cupcal.af-software.app/erste-seite/', 'erster paralleler Bericht')],
      periods,
    );
    const secondExport = shareSearchConsoleCsv(
      [reportFor('https://cupcal.af-software.app/zweite-seite/', 'zweiter paralleler Bericht')],
      periods,
    );
    const exports = Promise.all([firstExport, secondExport]);

    await waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalledTimes(2));

    const mockFileModule = jest.requireMock('expo-file-system') as {
      File: jest.Mock & { mock: { results: Array<{ value: { uri: string; content: string } }> } };
    };
    const firstFile = mockFileModule.File.mock.results[0]?.value;
    const secondFile = mockFileModule.File.mock.results[1]?.value;
    expect(firstFile).toBeDefined();
    expect(secondFile).toBeDefined();
    expect(firstFile!.uri).not.toBe(secondFile!.uri);

    const firstContents = firstFile!.content;
    const secondContents = secondFile!.content;
    expect(firstContents).toContain('erste-seite');
    expect(firstContents).toContain('erster paralleler Bericht');
    expect(secondContents).toContain('zweite-seite');
    expect(secondContents).toContain('zweiter paralleler Bericht');
    expect(jest.mocked(Sharing.shareAsync).mock.calls.map(([uri]) => uri).sort()).toEqual(
      [firstFile!.uri, secondFile!.uri].sort(),
    );

    pendingShares.forEach((resolve) => resolve());
    await exports;

    expect(firstFile!.content).toBe(firstContents);
    expect(secondFile!.content).toBe(secondContents);
  } finally {
    pendingShares.forEach((resolve) => resolve());
    fixedNow.mockRestore();
  }
});

test('bereinigt nur abgelaufene CSV-Berichte nach erfolgreichem Teilen', async () => {
  const retentionMs = 7 * 24 * 60 * 60 * 1000;
  const mockFileModule = jest.requireMock('expo-file-system') as {
    File: jest.Mock & {
      resetFiles: () => void;
      setLastModified: (uri: string, timestamp: number) => void;
    };
    Directory: jest.Mock;
  };
  const expiredFile = new mockFileModule.File({}, 'cupcal-suchbegriffe-alt.csv') as {
    uri: string;
    create: () => void;
    exists: boolean;
  };
  expiredFile.create();
  mockFileModule.File.setLastModified(expiredFile.uri, Date.now() - retentionMs - 1);

  const recentFile = new mockFileModule.File({}, 'cupcal-suchbegriffe-neu.csv') as {
    uri: string;
    create: () => void;
    exists: boolean;
  };
  recentFile.create();
  mockFileModule.File.setLastModified(recentFile.uri, Date.now() - retentionMs + 60_000);

  const unrelatedFile = new mockFileModule.File({}, 'anderer-export.csv') as {
    uri: string;
    create: () => void;
    exists: boolean;
  };
  unrelatedFile.create();
  mockFileModule.File.setLastModified(unrelatedFile.uri, Date.now() - retentionMs - 1);

  let completeShare!: () => void;
  jest.mocked(Sharing.shareAsync).mockImplementationOnce(
    () => new Promise<void>((resolve) => { completeShare = resolve; }),
  );

  const exportPromise = shareSearchConsoleCsv([], {
    startDate: '2026-10-25',
    endDate: '2026-11-21',
    comparisonStartDate: '2026-09-27',
    comparisonEndDate: '2026-10-24',
  });
  await waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalledTimes(1));

  expect(expiredFile.exists).toBe(true);
  completeShare();
  const result = await exportPromise;
  const currentFile = mockFileModule.File.mock.results.find(
    (call) => (call.value as { uri?: string }).uri === result.uri,
  )?.value as { exists: boolean } | undefined;

  expect(expiredFile.exists).toBe(false);
  expect(recentFile.exists).toBe(true);
  expect(unrelatedFile.exists).toBe(true);
  expect(currentFile?.exists).toBe(true);
});

test('begrenzt gespeicherte Suchberichte auf 20 und behält den aktuellen Export', async () => {
  const mockFileModule = jest.requireMock('expo-file-system') as {
    File: jest.Mock & {
      setLastModified: (uri: string, timestamp: number) => void;
      mock: { results: Array<{ value: { uri: string; exists: boolean } }> };
    };
    Directory: jest.Mock;
  };
  const existingFiles = Array.from({ length: 24 }, (_, index) => {
    const file = new mockFileModule.File({}, `cupcal-suchbegriffe-alt-${index}.csv`) as {
      uri: string;
      create: () => void;
      exists: boolean;
    };
    file.create();
    mockFileModule.File.setLastModified(file.uri, Date.now() - (24 - index) * 1_000);
    return file;
  });

  const result = await shareSearchConsoleCsv([], {
    startDate: '2026-10-25',
    endDate: '2026-11-21',
    comparisonStartDate: '2026-09-27',
    comparisonEndDate: '2026-10-24',
  });

  const fileResults = mockFileModule.File.mock.results as unknown as
    Array<{ value: { uri: string; exists: boolean } }>;
  const currentFile = fileResults.find(
    ({ value }) => value.uri === result.uri,
  )?.value;
  const cachedReports = (new mockFileModule.Directory({}) as unknown as {
    list: () => Array<{ name: string }>;
  }).list()
    .filter((file) => file.name.startsWith('cupcal-suchbegriffe-'));

  expect(currentFile?.exists).toBe(true);
  expect(cachedReports).toHaveLength(20);
  expect(existingFiles.slice(0, 5).every((file) => !file.exists)).toBe(true);
  expect(existingFiles.slice(5).every((file) => file.exists)).toBe(true);
});

test('schützt parallele Freigaben und erreicht danach wieder das Speicherlimit', async () => {
  const mockFileModule = jest.requireMock('expo-file-system') as {
    File: jest.Mock & {
      setLastModified: (uri: string, timestamp: number) => void;
      mock: { results: Array<{ value: { uri: string; name: string; exists: boolean } }> };
    };
    Directory: jest.Mock;
  };
  for (let index = 0; index < 20; index += 1) {
    const file = new mockFileModule.File({}, `cupcal-suchbegriffe-parallel-${index}.csv`) as {
      uri: string;
      create: () => void;
    };
    file.create();
    mockFileModule.File.setLastModified(file.uri, Date.now() - (20 - index) * 1_000);
  }

  const pendingShares: Array<() => void> = [];
  jest.mocked(Sharing.shareAsync)
    .mockImplementationOnce(() => new Promise<void>((resolve) => pendingShares.push(resolve)))
    .mockImplementationOnce(() => new Promise<void>((resolve) => pendingShares.push(resolve)));

  const firstExport = shareSearchConsoleCsv([], {
    startDate: '2026-10-25',
    endDate: '2026-11-21',
    comparisonStartDate: '2026-09-27',
    comparisonEndDate: '2026-10-24',
  });
  const secondExport = shareSearchConsoleCsv([], {
    startDate: '2026-10-25',
    endDate: '2026-11-21',
    comparisonStartDate: '2026-09-27',
    comparisonEndDate: '2026-10-24',
  });

  try {
    await waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalledTimes(2));
    const exports = (mockFileModule.File.mock.results as unknown as
      Array<{ value: { uri: string; name: string; exists: boolean } }>)
      .slice(-2)
      .map(({ value }) => value);
    expect(exports.every((file) => file.exists)).toBe(true);

    pendingShares[0]?.();
    await firstExport;

    expect(exports[1]?.exists).toBe(true);
    expect((new mockFileModule.Directory({}) as unknown as {
      list: () => Array<{ name: string }>;
    }).list()
      .filter((file) => file.name.startsWith('cupcal-suchbegriffe-'))).toHaveLength(20);

    pendingShares[1]?.();
    await secondExport;

    expect(exports.every((file) => file.exists)).toBe(true);
    expect((new mockFileModule.Directory({}) as unknown as {
      list: () => Array<{ name: string }>;
    }).list()
      .filter((file) => file.name.startsWith('cupcal-suchbegriffe-'))).toHaveLength(20);
  } finally {
    pendingShares.forEach((resolve) => resolve());
  }
});

test('hält auch nach einem fehlgeschlagenen Teilen die Speichergrenze ein', async () => {
  const mockFileModule = jest.requireMock('expo-file-system') as {
    File: jest.Mock & {
      setLastModified: (uri: string, timestamp: number) => void;
      mock: { results: Array<{ value: { uri: string; exists: boolean } }> };
    };
    Directory: jest.Mock;
  };
  for (let index = 0; index < 24; index += 1) {
    const file = new mockFileModule.File({}, `cupcal-suchbegriffe-fehler-${index}.csv`) as {
      uri: string;
      create: () => void;
    };
    file.create();
    mockFileModule.File.setLastModified(file.uri, Date.now() - (24 - index) * 1_000);
  }
  jest.mocked(Sharing.shareAsync).mockRejectedValueOnce(new Error('Teilen abgebrochen'));

  await expect(shareSearchConsoleCsv([], {
    startDate: '2026-10-25',
    endDate: '2026-11-21',
    comparisonStartDate: '2026-09-27',
    comparisonEndDate: '2026-10-24',
  })).rejects.toThrow('Teilen abgebrochen');

  const fileResults = mockFileModule.File.mock.results as unknown as
    Array<{ value: { uri: string; exists: boolean } }>;
  const currentFile = fileResults.at(-1)?.value;
  const cachedReports = (new mockFileModule.Directory({}) as unknown as {
    list: () => Array<{ name: string }>;
  }).list()
    .filter((file) => file.name.startsWith('cupcal-suchbegriffe-'));
  expect(currentFile?.exists).toBe(true);
  expect(cachedReports).toHaveLength(20);
});

test('behält den Bericht und überspringt die Bereinigung, wenn das Teilen fehlschlägt', async () => {
  const retentionMs = 7 * 24 * 60 * 60 * 1000;
  const mockFileModule = jest.requireMock('expo-file-system') as {
    File: jest.Mock & {
      setLastModified: (uri: string, timestamp: number) => void;
    };
  };
  const expiredFile = new mockFileModule.File({}, 'cupcal-suchbegriffe-abgelaufen.csv') as {
    uri: string;
    create: () => void;
    exists: boolean;
  };
  expiredFile.create();
  mockFileModule.File.setLastModified(expiredFile.uri, Date.now() - retentionMs - 1);
  jest.mocked(Sharing.shareAsync).mockRejectedValueOnce(new Error('Teilen abgebrochen'));

  await expect(shareSearchConsoleCsv([], {
    startDate: '2026-10-25',
    endDate: '2026-11-21',
    comparisonStartDate: '2026-09-27',
    comparisonEndDate: '2026-10-24',
  })).rejects.toThrow('Teilen abgebrochen');

  const currentFile = jest.requireMock('expo-file-system') as {
    File: jest.Mock & { mock: { results: Array<{ value: { exists: boolean } }> } };
  };
  const currentInstance = currentFile.File.mock.results.at(-1)?.value as unknown as
    | { exists: boolean }
    | undefined;
  expect(currentInstance?.exists).toBe(true);
  expect(expiredFile.exists).toBe(true);
});

test('kennzeichnet übereinstimmende Canonical-Adressen klar', async () => {
  const canonical = 'https://cupcal.af-software.app/turnierkalender-app/';
  const view = await renderCanonicalReport(canonical, canonical);

  expect(await view.findByText('Canonical-Adressen stimmen überein')).toBeTruthy();
  expect(view.getAllByText(canonical)).toHaveLength(3);
  expect(view.getByTestId('website-canonical-value').props.accessibilityLabel).toBe(
    `Website-Canonical: \u2068${canonical}\u2069`,
  );
  expect(view.getByTestId('google-canonical-value').props.accessibilityLabel).toBe(
    `Google-Canonical: \u2068${canonical}\u2069`,
  );
  expect(view.getByTestId('canonical-comparison-status').props.accessibilityLabel).toBe(
    'Vergleichsstatus: Canonical-Adressen stimmen überein',
  );
});

test('zeigt Beginn und letzte Änderung eines Crawlingproblems', async () => {
  const view = await renderCanonicalReport(
    null,
    null,
    null,
    null,
    'INDEXING_ALLOWED',
    0,
    {
      problemStartedAt: '2026-11-19T10:36:01Z',
      problemLastChangedAt: '2026-11-20T10:36:01Z',
    },
  );

  expect(await view.findByText(/Crawling- oder Indexierungsproblem erstmals erfasst: 19\.11\.2026, 11:36/)).toBeTruthy();
  expect(await view.findByText(/Status zuletzt geändert: 20\.11\.2026, 11:36/)).toBeTruthy();
  expect(view.getByTestId('search-console-crawl-status-history')).toBeTruthy();
});

test('behält lange Canonical-Adressen vollständig und getrennt vom Status', async () => {
  const websiteCanonical = `https://www.cupcal.af-software.app/${'turnierkalender/'.repeat(14)}مرحبا?quelle=website`;
  const googleCanonical = `https://cupcal.af-software.app/${'turnierkalender/'.repeat(14)}مرحبا?quelle=google`;
  const view = await renderCanonicalReport(websiteCanonical, googleCanonical);

  expect(view.getByTestId('website-canonical-value').props.children).toBe(websiteCanonical);
  expect(view.getByTestId('website-canonical-value').props.accessibilityLabel).toBe(
    `Website-Canonical: \u2068${websiteCanonical}\u2069`,
  );
  expect(view.getByTestId('google-canonical-value').props.children).toBe(googleCanonical);
  expect(view.getByTestId('google-canonical-value').props.accessibilityLabel).toBe(
    `Google-Canonical: \u2068${googleCanonical}\u2069`,
  );
  expect(view.getByTestId('canonical-comparison-status').props.accessibilityLabel).toBe(
    'Vergleichsstatus: Abweichung: Google verwendet eine andere Canonical-Adresse',
  );
});

test('zeigt Canonical-Verlauf chronologisch, mit Status und seitenweiser Anzeige', async () => {
  const entries = Array.from({ length: 12 }, (_, index) => {
    const observedAt = new Date(Date.UTC(2026, 10, index + 1, 10, 36)).toISOString();
    if (index === 0) {
      return {
        observedAt,
        userCanonical: 'https://cupcal.af-software.app/gleich/',
        googleCanonical: 'https://cupcal.af-software.app/gleich/',
      };
    }
    if (index === 1) {
      return {
        observedAt,
        userCanonical: 'https://www.cupcal.af-software.app/abweichend/',
        googleCanonical: 'https://cupcal.af-software.app/abweichend/',
      };
    }
    if (index === 2) {
      return {
        observedAt,
        userCanonical: null,
        googleCanonical: 'https://cupcal.af-software.app/unvollstaendig/',
      };
    }
    return {
      observedAt,
      userCanonical: `https://cupcal.af-software.app/historie/${index}/`,
      googleCanonical: `https://cupcal.af-software.app/historie/${index}/`,
    };
  });
  const canonicalHistory: SearchConsoleReportItem['indexing']['canonicalHistory'] = {
    firstDetectedAt: '2026-11-02T10:36:00Z',
    lastChangedAt: '2026-11-12T10:36:00Z',
    entries,
  };
  const view = await renderCanonicalReport(
    'https://cupcal.af-software.app/aktuell/',
    'https://cupcal.af-software.app/aktuell/',
    null,
    null,
    'INDEXING_ALLOWED',
    0,
    undefined,
    canonicalHistory,
  );

  const toggle = await view.findByTestId('canonical-history-toggle');
  expect(toggle.props.accessibilityState).toEqual({ expanded: false });
  expect(view.queryByTestId('canonical-history-entry')).toBeNull();

  await fireEvent.press(toggle);
  expect(view.getByTestId('canonical-history-list')).toBeTruthy();
  expect(view.getAllByTestId('canonical-history-entry')).toHaveLength(10);
  expect(view.getAllByTestId('canonical-history-status').slice(0, 3).map((status) =>
    status.props.accessibilityLabel)).toEqual([
    'Verlaufstatus: Übereinstimmend',
    'Verlaufstatus: Abweichend',
    'Verlaufstatus: Unvollständig',
  ]);
  const formatTimestamp = new Intl.DateTimeFormat('de-DE', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Europe/Berlin',
  });
  expect(view.getAllByTestId('canonical-history-timestamp').map((date) =>
    date.props.children)).toEqual(entries.slice(0, 10).map((entry) =>
    formatTimestamp.format(new Date(entry.observedAt))));

  const showMore = view.getByTestId('canonical-history-show-more');
  expect(showMore).toBeTruthy();
  await fireEvent.press(showMore);
  expect(view.getAllByTestId('canonical-history-entry')).toHaveLength(12);
  expect(view.getAllByTestId('canonical-history-timestamp').map((date) =>
    date.props.children)).toEqual(entries.map((entry) =>
    formatTimestamp.format(new Date(entry.observedAt))));
  expect(view.getByText(/Chronologisch sortiert, älteste Werte zuerst/)).toBeTruthy();
});

test.each([
  {
    userCanonical: null,
    googleCanonical: 'https://cupcal.af-software.app/',
    status: 'Vergleich nicht möglich: Website-Canonical fehlt',
  },
  {
    userCanonical: 'https://cupcal.af-software.app/',
    googleCanonical: null,
    status: 'Vergleich nicht möglich: Google-Canonical fehlt',
  },
  {
    userCanonical: null,
    googleCanonical: null,
    status: 'Vergleich nicht möglich: Website-Canonical und Google-Canonical fehlen',
  },
])('sagt fehlende Canonical-Werte eindeutig an', async ({ userCanonical, googleCanonical, status }) => {
  const view = await renderCanonicalReport(userCanonical, googleCanonical);

  expect(await view.findByText(status)).toBeTruthy();
  expect(view.getByTestId('canonical-comparison-status').props.accessibilityLabel)
    .toBe(`Vergleichsstatus: ${status}`);
  if (!userCanonical) {
    expect(view.getByLabelText('Website-Canonical: Nicht verfügbar')).toBeTruthy();
  }
  if (!googleCanonical) {
    expect(view.getByLabelText('Google-Canonical: Nicht verfügbar')).toBeTruthy();
  }
});

test('kopiert Website- und Google-Canonical über getrennte, beschriftete Aktionen', async () => {
  const websiteCanonical = 'https://www.cupcal.af-software.app/turnierkalender-app/?quelle=website';
  const googleCanonical = 'https://cupcal.af-software.app/turnierkalender-app/?quelle=google';
  const view = await renderCanonicalReport(websiteCanonical, googleCanonical);

  const websiteCopyButton = view.getByRole('button', { name: 'Website-Canonical kopieren' });
  const googleCopyButton = view.getByRole('button', { name: 'Google-Canonical kopieren' });
  expect(websiteCopyButton).toBeTruthy();
  expect(googleCopyButton).toBeTruthy();

  await fireEvent.press(websiteCopyButton);
  await fireEvent.press(googleCopyButton);

  expect(Clipboard.setStringAsync).toHaveBeenNthCalledWith(1, websiteCanonical);
  expect(Clipboard.setStringAsync).toHaveBeenNthCalledWith(2, googleCanonical);
});

test('bestätigt Website- und Google-Canonical nach dem Kopieren auf Android zugänglich', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const view = await renderCanonicalReport(
    'https://www.cupcal.af-software.app/turnierkalender-app/?quelle=website',
    'https://cupcal.af-software.app/turnierkalender-app/?quelle=google',
  );

  try {
    await fireEvent.press(view.getByTestId('website-canonical-copy'));
    let status = await view.findByTestId('canonical-copy-status');
    expect(status.props.accessible).toBe(true);
    expect(status.props.accessibilityRole).toBe('text');
    expect(status.props.accessibilityLiveRegion).toBe('polite');
    expect(status.props.children).toBe('Website-Canonical kopiert.');

    await fireEvent.press(view.getByTestId('google-canonical-copy'));
    await waitFor(() => {
      status = view.getByTestId('canonical-copy-status');
      expect(status.props.children).toBe('Google-Canonical kopiert.');
    });
    expect(status.props.accessible).toBe(true);
    expect(status.props.accessibilityRole).toBe('text');
    expect(status.props.accessibilityLiveRegion).toBe('polite');
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test('erklärt blockierte Abrufe und Robots-Freigaben verständlich', async () => {
  const view = await renderCanonicalReport(
    null,
    null,
    'BLOCKED_ROBOTS_TXT',
    'DISALLOWED',
  );

  expect(await view.findByText('Google-Abruf: Durch robots.txt blockiert')).toBeTruthy();
  expect(await view.findByText('Robots.txt: Durch robots.txt nicht erlaubt')).toBeTruthy();
  const fetchStatus = view.getByTestId('search-console-fetch-status');
  expect(fetchStatus.props.accessibilityLabel).toBe('Google-Abrufstatus: Blockiert');
  expect(StyleSheet.flatten(fetchStatus.props.style).color).toBe('#f0b24b');
});

test('kennzeichnet fehlgeschlagene Google-Abrufe', async () => {
  const view = await renderCanonicalReport(
    null,
    null,
    'SERVER_ERROR',
    'ALLOWED',
  );

  expect(await view.findByText('Google-Abruf: Serverfehler beim Abruf')).toBeTruthy();
  const fetchStatus = view.getByTestId('search-console-fetch-status');
  expect(fetchStatus.props.accessibilityLabel).toBe('Google-Abrufstatus: Fehlgeschlagen');
  expect(StyleSheet.flatten(fetchStatus.props.style).color).toBe('#f47788');
});

test('erklärt eine durch noindex blockierte Indexierung', async () => {
  const view = await renderCanonicalReport(
    null,
    null,
    'SUCCESSFUL',
    'ALLOWED',
    'BLOCKED_BY_META_TAG',
  );

  expect(await view.findByText('Indexierung: Durch noindex-Meta-Angabe blockiert')).toBeTruthy();
});

test('erklärt, wenn für eine Seite keine sichtbaren Suchbegriffe vorliegen', async () => {
  mockFetch
    .mockResolvedValueOnce(Response.json({
      configured: true,
      property: 'https://cupcal.af-software.app/',
      serviceAccountEmail: 'cupcal-search@project.iam.gserviceaccount.com',
    }))
    .mockResolvedValueOnce(Response.json({
      property: 'https://cupcal.af-software.app/',
      data: [{
        url: 'https://cupcal.af-software.app/',
        indexing: {
          verdict: 'PASS',
          coverageState: 'Indexiert',
          robotsTxtState: null,
          indexingState: null,
          lastCrawlTime: null,
          pageFetchState: null,
          googleCanonical: null,
          userCanonical: null,
          canonicalHistory: { firstDetectedAt: null, lastChangedAt: null, entries: [] },
          crawlStatusHistory: { problemStartedAt: null, problemLastChangedAt: null },
        },
        performance: {
          clicks: 0,
          impressions: 0,
          ctr: 0,
          position: null,
          recommendationBasis: { status: 'limited', minimumImpressions: 100 },
        },
        performanceTrend: emptyPerformanceTrend,
        countries: [],
        countryComparisons: [],
        devices: [],
        deviceComparisons: [],
        queries: [],
        queryComparisons: [],
        queryLimitReached: { current: false, comparison: false },
      }],
    }));

  const view = await renderScreen();
  await view.findByText('Google-Dienstkonto ist eingerichtet.');
  await fireEvent.press(await view.findByText('Suchdaten abrufen'));

  expect(await view.findByText(
    'Für diese Seite wurden in beiden Zeiträumen keine sichtbaren Suchbegriffe gemeldet.',
  )).toBeTruthy();
  expect(await view.findByTestId('search-console-trend-empty')).toBeTruthy();
  expect(await view.findByText(
    'Vergleich nicht möglich: Website-Canonical und Google-Canonical fehlen',
  )).toBeTruthy();
  expect(await view.findByText(
    'Indexierung: Nicht verfügbar (Google hat keinen Wert geliefert)',
  )).toBeTruthy();
  expect(await view.findByText(
    'Google-Abruf: Nicht verfügbar (Google hat keinen Wert geliefert)',
  )).toBeTruthy();
  expect(await view.findByText(
    'Robots.txt: Nicht verfügbar (Google hat keinen Wert geliefert)',
  )).toBeTruthy();
  expect(view.getByText(/Google blendet seltene oder anonymisierte Suchanfragen/)).toBeTruthy();
  expect(view.getByText(
    'Google hat für diese Seite in keinem der beiden Zeiträume Länderwerte geliefert.',
  )).toBeTruthy();
  expect(view.getByText(
    'Google hat für diese Seite in keinem der beiden Zeiträume Gerätedaten geliefert.',
  )).toBeTruthy();
});

test('kennzeichnet drei Impressionen als zu geringe Grundlage für SEO-Änderungen', async () => {
  const view = await renderCanonicalReport(null, null, null, null, 'INDEXING_ALLOWED', 3);

  expect(await view.findByText('0 Klicks · 3 Impressionen')).toBeTruthy();
  expect(view.getByTestId('search-performance-assessment').props.children).toContain('Geringe Datenbasis');
  expect(view.getByTestId('search-performance-assessment').props.children).toContain(
    'Ändere Titel oder Beschreibung nicht allein aufgrund dieser kleinen Stichprobe.',
  );
  expect(view.getByTestId('search-performance-assessment').props.children).toContain(
    'Eine erste Richtungsbewertung ist ab 100 Impressionen möglich.',
  );
});

test('kennzeichnet 100 Impressionen als Grundlage für eine erste Richtungsbewertung', async () => {
  const view = await renderCanonicalReport(null, null, null, null, 'INDEXING_ALLOWED', 100);

  expect(await view.findByText('0 Klicks · 100 Impressionen')).toBeTruthy();
  expect(view.getByTestId('search-performance-assessment').props.children).toContain(
    'Die Schwelle für eine erste Richtungsbewertung ist mit 100 Impressionen erreicht.',
  );
  expect(view.getByTestId('search-performance-assessment').props.children).toContain(
    'keine automatische SEO-Empfehlung',
  );
});
