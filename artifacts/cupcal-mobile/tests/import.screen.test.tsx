import React from 'react';
import { afterAll, afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { Alert, Dimensions, Platform, StyleSheet } from 'react-native';
import * as Sharing from 'expo-sharing';
import AdminImportScreen from '../app/admin/import';

const mockGetDocumentAsync = jest.fn<(...args: any[]) => Promise<any>>();
const mockReadFile = jest.fn<(...args: any[]) => Promise<string>>();
const mockPreviewImport = jest.fn<(...args: any[]) => Promise<any>>();
const mockImportSchedule = jest.fn<(...args: any[]) => Promise<any>>();
const mockImportAttemptKeys: string[] = [];
const mockImportHistory = jest.fn<(...args: any[]) => any>();
const mockWriteImportHistoryCsv = jest.fn<(...args: any[]) => void>();
const mockCorrectionHistory = jest.fn<(...args: any[]) => any>();
const mockSearchStoredEvents = jest.fn<(...args: any[]) => any>();
const mockPreviewTournamentTypeCorrection = jest.fn<(...args: any[]) => Promise<any>>();
const mockSaveTournamentTypeCorrection = jest.fn<(...args: any[]) => Promise<any>>();
const mockInvalidateQueries = jest.fn<(...args: any[]) => Promise<void>>();
let mockAdminImportAccess: any;
let mockNativeFileSize: number | null = null;
const originalPlatformOS = Platform.OS;
const defaultWindowDimensions = Dimensions.get('window');
const defaultScreenDimensions = Dimensions.get('screen');

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('expo-router', () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ canGoBack: () => true, back: jest.fn(), replace: jest.fn() }),
}));
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: (...args: any[]) => mockGetDocumentAsync(...args),
}));
jest.mock('expo-file-system', () => ({
  File: jest.fn().mockImplementation((...args: any[]) => {
    const uri = args[1] === undefined
      ? args[0] as string
      : `file:///cache/${String(args[1])}`;
    return {
      uri,
      create: jest.fn(),
      write: (...writeArgs: any[]) => mockWriteImportHistoryCsv(...writeArgs),
      get size() {
        return mockNativeFileSize;
      },
      text: () => mockReadFile(uri),
    };
  }),
  Paths: { cache: {} },
}));
jest.mock('expo-sharing', () => ({ shareAsync: jest.fn(async () => undefined) }));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidateQueries }),
}));
jest.mock('@workspace/api-client-react', () => ({
  getGetEventsQueryKey: () => ['events'],
  getGetAdminTournamentTypeCorrectionHistoryQueryKey: () => ['admin-tournament-type-correction-history'],
  getSearchAdminTournamentTypeEventsQueryKey: (params: unknown) => ['admin-tournament-type-search', params],
  TournamentType: {
    FNCS: 'FNCS',
    Cash_Cup: 'Cash Cup',
    Ranked_Cup: 'Ranked Cup',
    Community: 'Community',
  },
  useGetAdminImportAccess: () => mockAdminImportAccess,
  useGetAdminTournamentTypeCorrectionHistory: (...args: any[]) => mockCorrectionHistory(...args),
  useSearchAdminTournamentTypeEvents: (...args: any[]) => mockSearchStoredEvents(...args),
  usePreviewTournamentTypeCorrection: () => ({
    mutateAsync: mockPreviewTournamentTypeCorrection,
    isPending: false,
  }),
  useUpdateTournamentTypeCorrection: () => ({
    mutateAsync: mockSaveTournamentTypeCorrection,
    isPending: false,
  }),
  getGetAdminImportHistoryQueryKey: () => ['admin-import-history'],
  useGetAdminImportHistory: (...args: any[]) => mockImportHistory(...args),
  usePreviewMhtImport: () => ({ mutateAsync: mockPreviewImport, isPending: false }),
  useImportMhtSchedule: (options: any) => {
    return {
      mutateAsync: (...args: any[]) => {
        mockImportAttemptKeys.push(options?.request?.headers?.['Idempotency-Key']);
        return mockImportSchedule(...args);
      },
      isPending: false,
    };
  },
}));
jest.mock('@/services/accountAuth', () => ({
  watchAuthSession: (_auth: unknown, callbacks: {
    onSession: (session: { access_token: string }) => void;
    onReady: () => void;
  }) => {
    callbacks.onSession({ access_token: 'test-token' });
    callbacks.onReady();
    return () => {};
  },
}));
jest.mock('@/services/supabase', () => ({ supabase: { auth: {} } }));
jest.mock('@/hooks/useColors', () => ({
  useColors: () => ({
    background: '#fff',
    foreground: '#111',
    mutedForeground: '#666',
    primary: '#06c',
    primaryForeground: '#fff',
    secondary: '#eee',
    secondaryForeground: '#333',
    destructive: '#c00',
    success: '#080',
    warning: '#a60',
    accent: '#def',
    card: '#fff',
    border: '#ddd',
    input: '#fff',
    categoryLeague: '#90c',
  }),
}));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});
jest.mock('react-native-keyboard-controller', () => {
  const { ScrollView } = require('react-native');
  return { KeyboardAwareScrollView: ScrollView };
});

const preview = {
  importableCount: 0,
  newCount: 0,
  updateCount: 0,
  warningCount: 0,
  invalidCount: 0,
  cardCount: 0,
  upcomingCount: 0,
  events: [],
  issues: [],
  region: 'EU',
  snapshotAt: null,
  snapshotAgeMs: null,
  isSnapshotStale: false,
  timeZone: 'Europe/Berlin',
  startDate: '2026-11-12',
  endDate: '2026-11-12',
  outOfRangeCount: 0,
  sourceUrl: null,
};

function selectedFile(name: string, size = 128) {
  return {
    canceled: false,
    assets: [{
      name,
      size,
      uri: 'content://com.android.providers.downloads.documents/document/msf%3A123456',
    }],
  };
}

function selectedWebFile(name: string, size = 128) {
  return {
    canceled: false,
    assets: [{
      name,
      size,
      uri: 'blob:test-file',
      file: {
        size,
        text: async () => 'MIME-Version: 1.0\n',
      },
    }],
  };
}

function selectedFileWithoutSize(name: string) {
  return {
    canceled: false,
    assets: [{
      name,
      uri: 'content://com.android.providers.downloads.documents/document/msf%3A123456',
    }],
  };
}

function setPlatformOS(os: string) {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
}

async function openImportScreen() {
  const screen = await render(<AdminImportScreen />);
  await waitFor(() => expect(screen.getByText('Spielplan-Datei')).toBeTruthy());
  return screen;
}

async function prepareImportForConfirmation() {
  mockGetDocumentAsync.mockResolvedValue(
    Platform.OS === 'web' ? selectedWebFile('plan.mht') : selectedFile('plan.mht'),
  );
  mockPreviewImport.mockResolvedValue({ ...preview, importableCount: 1 });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));
  await waitFor(() => expect(screen.getByTestId('confirm-import-button')).toBeTruthy());
  return screen;
}

beforeEach(() => {
  setPlatformOS('android');
  mockAdminImportAccess = {
    data: { authorized: true, reason: null },
    isLoading: false,
    isError: false,
  };
  mockNativeFileSize = null;
  mockGetDocumentAsync.mockReset();
  mockReadFile.mockReset().mockResolvedValue('MIME-Version: 1.0\n');
  mockPreviewImport.mockReset().mockResolvedValue(preview);
  mockImportSchedule.mockReset();
  mockImportAttemptKeys.length = 0;
  mockSearchStoredEvents.mockReset().mockImplementation(() => ({
    data: { events: [] },
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: jest.fn(),
  }));
  mockPreviewTournamentTypeCorrection.mockReset();
  mockSaveTournamentTypeCorrection.mockReset();
  mockInvalidateQueries.mockReset().mockResolvedValue(undefined);
  mockImportHistory.mockReset().mockReturnValue({
    data: { entries: [] },
    isLoading: false,
    isError: false,
  });
  mockWriteImportHistoryCsv.mockReset();
  jest.mocked(Sharing.shareAsync).mockClear();
  mockCorrectionHistory.mockReset().mockReturnValue({
    data: { entries: [] },
    isLoading: false,
    isError: false,
  });
});

afterAll(() => setPlatformOS(originalPlatformOS));

afterEach(() => {
  Dimensions.set({
    window: defaultWindowDimensions,
    screen: defaultScreenDimensions,
  });
});

test('findet einen Termin, zeigt die Turnierartvorschau und aktualisiert die Terminansicht', async () => {
  const storedEvent = {
    id: 'epic:community-solo-cup:round-1',
    title: 'Community Solo Cup',
    region: 'EU',
    startTime: '2026-12-01T18:00:00.000Z',
    tournamentType: 'FNCS',
  };
  mockSearchStoredEvents.mockImplementation((params: { q: string }) => ({
    data: { events: params.q ? [storedEvent] : [] },
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: jest.fn(),
  }));
  mockPreviewTournamentTypeCorrection.mockResolvedValue({
    eventId: storedEvent.id,
    title: storedEvent.title,
    previousTournamentType: 'FNCS',
    tournamentType: 'Community',
  });
  mockSaveTournamentTypeCorrection.mockImplementation(async ({ data }) => {
    storedEvent.tournamentType = data.tournamentType;
    return {
      eventId: data.eventId,
      previousTournamentType: data.expectedTournamentType,
      tournamentType: data.tournamentType,
    };
  });

  const screen = await openImportScreen();
  await fireEvent.changeText(screen.getByTestId('correction-search-input'), 'Community Solo Cup');
  await fireEvent.press(screen.getByTestId('correction-search-button'));
  expect(await screen.findByText('Community Solo Cup')).toBeTruthy();
  expect(screen.getByText('Aktuelle Turnierart: FNCS')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('correction-event-0'));
  await fireEvent.press(screen.getByTestId('correction-type-Community'));
  await fireEvent.press(screen.getByTestId('correction-preview-button'));

  expect(await screen.findByTestId('tournament-type-correction-preview')).toBeTruthy();
  expect(screen.getByText('Bisher: FNCS')).toBeTruthy();
  expect(screen.getByText('Neu: Community')).toBeTruthy();
  expect(mockPreviewTournamentTypeCorrection).toHaveBeenCalledWith({
    data: { eventId: storedEvent.id, tournamentType: 'Community' },
  });

  await fireEvent.press(screen.getByTestId('correction-save-button'));

  expect(await screen.findByTestId('correction-success')).toBeTruthy();
  expect(screen.getByText('Aktuelle Turnierart: Community')).toBeTruthy();
  expect(mockSaveTournamentTypeCorrection).toHaveBeenCalledWith({
    data: {
      eventId: storedEvent.id,
      expectedTournamentType: 'FNCS',
      tournamentType: 'Community',
    },
  });
  expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['events'] });
  expect(mockInvalidateQueries).toHaveBeenCalledWith({
    queryKey: ['admin-tournament-type-correction-history'],
  });
  expect(mockInvalidateQueries).toHaveBeenCalledWith({
    queryKey: ['admin-tournament-type-search', { q: 'Community Solo Cup' }],
  });
});

test('zeigt Korrektur, Admin und Zeitpunkt in der Adminhistorie', async () => {
  mockCorrectionHistory.mockReturnValue({
    data: {
      entries: [{
        id: 17,
        eventId: 'epic:community-solo-cup:round-1',
        eventTitle: 'Community Solo Cup',
        previousTournamentType: 'FNCS',
        tournamentType: 'Community',
        adminUserId: '10000000-0000-0000-0000-000000000001',
        adminEmail: 'admin@cupcal.test',
        correctedAt: '2026-11-30T12:00:00.000Z',
      }],
    },
    isLoading: false,
    isError: false,
  });

  const screen = await openImportScreen();

  expect(screen.getByTestId('correction-history-entry-17')).toBeTruthy();
  expect(screen.getByTestId('correction-history-title-17').props.children).toBe('Community Solo Cup');
  expect(screen.getByText('Bisher: FNCS')).toBeTruthy();
  expect(screen.getByText('Neu: Community')).toBeTruthy();
  expect(screen.getByText('Admin: admin@cupcal.test')).toBeTruthy();
  expect(screen.getByTestId('correction-history-time-17').props.accessibilityLabel).toContain('Geändert am');
  expect(mockCorrectionHistory).toHaveBeenLastCalledWith(expect.objectContaining({
    query: expect.objectContaining({ enabled: true, retry: false }),
    request: { headers: { Authorization: 'Bearer test-token' } },
  }));
});

test('zeigt einen verständlichen Ladezustand der Korrekturhistorie', async () => {
  mockCorrectionHistory.mockReturnValue({
    data: undefined,
    isLoading: true,
    isError: false,
  });
  const screen = await openImportScreen();
  expect(screen.getByTestId('correction-history-loading')).toBeTruthy();
  expect(screen.getByText('Korrekturhistorie wird geladen …')).toBeTruthy();
});

test('zeigt einen verständlichen Fehlerzustand der Korrekturhistorie', async () => {
  mockCorrectionHistory.mockReturnValue({
    data: undefined,
    isLoading: false,
    isError: true,
  });
  const screen = await openImportScreen();
  expect(screen.getByTestId('correction-history-error')).toBeTruthy();
  expect(screen.getByText(/Änderungsprotokoll konnte nicht geladen werden/)).toBeTruthy();
});

test('zeigt die Korrekturhistorie nicht für nicht berechtigte Konten', async () => {
  mockAdminImportAccess = {
    data: { authorized: false, reason: 'not_admin' },
    isLoading: false,
    isError: false,
  };

  const screen = await render(<AdminImportScreen />);

  expect(await screen.findByText('Kein Importzugriff')).toBeTruthy();
  expect(screen.queryByTestId('admin-tournament-type-correction-history')).toBeNull();
  expect(mockCorrectionHistory).not.toHaveBeenCalled();
});

test('erklärt eine veraltete Vorschau und lässt den aktuellen Wert erneut prüfen', async () => {
  const storedEvent = {
    id: 'epic:community-solo-cup:round-1',
    title: 'Community Solo Cup',
    region: 'EU',
    startTime: '2026-12-01T18:00:00.000Z',
    tournamentType: 'FNCS',
  };
  mockSearchStoredEvents.mockImplementation((params: { q: string }) => ({
    data: { events: params.q ? [storedEvent] : [] },
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: jest.fn(),
  }));
  mockPreviewTournamentTypeCorrection
    .mockResolvedValueOnce({
      eventId: storedEvent.id,
      title: storedEvent.title,
      previousTournamentType: 'FNCS',
      tournamentType: 'Community',
    })
    .mockResolvedValueOnce({
      eventId: storedEvent.id,
      title: storedEvent.title,
      previousTournamentType: 'Cash Cup',
      tournamentType: 'Community',
    });
  mockSaveTournamentTypeCorrection.mockRejectedValue(
    Object.assign(new Error('Der Termin wurde inzwischen geändert.'), { status: 409 }),
  );

  const screen = await openImportScreen();
  await fireEvent.changeText(screen.getByTestId('correction-search-input'), 'Community Solo Cup');
  await fireEvent.press(screen.getByTestId('correction-search-button'));
  await screen.findByText('Community Solo Cup');
  await fireEvent.press(screen.getByTestId('correction-event-0'));
  await fireEvent.press(screen.getByTestId('correction-type-Community'));
  await fireEvent.press(screen.getByTestId('correction-preview-button'));
  await screen.findByText('Bisher: FNCS');

  await fireEvent.press(screen.getByTestId('correction-save-button'));

  expect(
    await screen.findByText(/Dieser Termin wurde seit der Vorschau geändert oder gelöscht/),
  ).toBeTruthy();
  expect(screen.queryByTestId('tournament-type-correction-preview')).toBeNull();
  expect(mockSaveTournamentTypeCorrection).toHaveBeenCalledWith({
    data: {
      eventId: storedEvent.id,
      expectedTournamentType: 'FNCS',
      tournamentType: 'Community',
    },
  });

  await fireEvent.press(screen.getByTestId('correction-preview-button'));
  expect(await screen.findByText('Bisher: Cash Cup')).toBeTruthy();
  expect(mockPreviewTournamentTypeCorrection).toHaveBeenCalledTimes(2);
});

test.each(['plan.mht', 'plan.mhtml'])('liest %s ein und zeigt die Vorschau', async (name) => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile(name));
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  expect(await screen.findByText(name)).toBeTruthy();
  expect(mockGetDocumentAsync).toHaveBeenCalledWith({
    type: '*/*',
    copyToCacheDirectory: false,
    multiple: false,
  });
  expect(mockReadFile).toHaveBeenCalledWith(
    'content://com.android.providers.downloads.documents/document/msf%3A123456',
  );
  expect(screen.getByText('maximal 25 MB', { exact: false })).toBeTruthy();

  await fireEvent.press(screen.getByTestId('preview-import-file-button'));
  await waitFor(() => expect(mockPreviewImport).toHaveBeenCalledWith({
    data: 'MIME-Version: 1.0\n',
    params: undefined,
  }));
  expect(await screen.findByText('Prüfergebnis')).toBeTruthy();
  expect(screen.getByTestId('import-start-date').props.value).toBe('12.11.2026');
  expect(screen.getByTestId('import-end-date').props.value).toBe('12.11.2026');
});

test('erklärt, wenn alle gültigen ICS-Termine vor dem Snapshot liegen', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('events.ics'));
  mockPreviewImport.mockResolvedValue({
    ...preview,
    cardCount: 505,
    snapshotAt: '2026-12-05T14:56:00.000Z',
    snapshotAgeMs: 0,
    startDate: null,
    endDate: null,
  });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));

  const explanation = await screen.findByTestId('empty-import-explanation');
  expect(within(explanation).getByText(
    'Keine zukünftigen Termine: Alle 505 gültigen Termine liegen vor dem Snapshot. Lege den Importzeitraum über diese Termine, um sie ins Archiv zu übernehmen.',
  )).toBeTruthy();
  expect(screen.getByTestId('confirm-import-button').props.accessibilityState?.disabled ?? screen.getByTestId('confirm-import-button').props.disabled).toBe(true);
});

test('zeigt Nullwerte nicht als aktuell an, wenn der Importzeitraum geändert wurde', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('events.ics'));
  mockPreviewImport.mockResolvedValue({
    ...preview,
    cardCount: 505,
    snapshotAt: '2026-12-05T14:56:00.000Z',
    snapshotAgeMs: 0,
    startDate: '2026-11-12',
    endDate: '2026-11-12',
  });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));
  await screen.findByTestId('empty-import-explanation');
  await fireEvent.changeText(screen.getByTestId('import-start-date'), '04.11.2026');
  await fireEvent.changeText(screen.getByTestId('import-end-date'), '31.12.2026');

  expect(screen.getAllByText('—')).toHaveLength(4);
  expect(screen.getByText(/Zahlen gehören noch zur vorherigen Spanne/)).toBeTruthy();
  expect(screen.queryByTestId('empty-import-explanation')).toBeNull();
});

test.each([
  [
    'einen ungültigen Kalendertag',
    '31.02.2026',
    '12.11.2026',
    'Bitte gib beide Daten gültig im Format TT.MM.JJJJ ein.',
  ],
  [
    'einen Starttag nach dem Endtag',
    '13.11.2026',
    '12.11.2026',
    'Das Startdatum darf nicht nach dem Enddatum liegen.',
  ],
])(
  'verhindert Vorschau und Import bei %s und kennzeichnet alte Zahlen als veraltet',
  async (_caseName, startDate, endDate, expectedError) => {
    mockGetDocumentAsync.mockResolvedValue(selectedFile('events.ics'));
    mockPreviewImport.mockResolvedValue({
      ...preview,
      importableCount: 2,
      newCount: 1,
      updateCount: 1,
      cardCount: 2,
      snapshotAt: '2026-11-12T12:00:00.000Z',
      snapshotAgeMs: 0,
      startDate: '2026-11-12',
      endDate: '2026-11-12',
    });
    const screen = await openImportScreen();

    await fireEvent.press(screen.getByTestId('choose-import-file-button'));
    await fireEvent.press(screen.getByTestId('preview-import-file-button'));
    await screen.findByTestId('confirm-import-button');
    expect(mockPreviewImport).toHaveBeenCalledTimes(1);

    await fireEvent.changeText(screen.getByTestId('import-start-date'), startDate);
    await fireEvent.changeText(screen.getByTestId('import-end-date'), endDate);

    expect(screen.getByTestId('import-date-range-error').props.children).toBe(expectedError);
    expect(screen.getByTestId('stale-import-preview-warning')).toBeTruthy();
    expect(screen.getAllByText('—')).toHaveLength(4);
    await fireEvent.press(screen.getByTestId('preview-import-file-button'));
    expect(mockPreviewImport).toHaveBeenCalledTimes(1);

    const confirmButton = screen.getByTestId('confirm-import-button');
    expect(confirmButton.props.accessibilityState?.disabled ?? confirmButton.props.disabled).toBe(true);
    await act(async () => {
      await confirmButton.props.onPress?.();
    });
    expect(mockPreviewImport).toHaveBeenCalledTimes(1);
    expect(mockImportSchedule).not.toHaveBeenCalled();
  },
);

test.each([
  {
    name: 'Europe/Berlin mit Sommerzeitwechsel',
    region: 'EU',
    timeZone: 'Europe/Berlin',
    startDate: '2026-03-28',
    endDate: '2026-03-29',
    newCount: 3,
    updateCount: 1,
    events: [
      { id: 'berlin-before-midnight', title: 'Berlin kurz vor Mitternacht', startTime: '2026-03-28T22:59:00.000Z' },
      { id: 'berlin-after-midnight', title: 'Berlin kurz nach Mitternacht', startTime: '2026-03-28T23:01:00.000Z' },
      { id: 'berlin-before-clock-change', title: 'Berlin vor der Zeitumstellung', startTime: '2026-03-29T00:59:00.000Z' },
      { id: 'berlin-after-clock-change', title: 'Berlin nach der Zeitumstellung', startTime: '2026-03-29T01:01:00.000Z', willUpdate: true },
    ],
    expectedTimes: [
      ['berlin-before-midnight', '28.03.2026, 23:59'],
      ['berlin-after-midnight', '29.03.2026, 00:01'],
      ['berlin-before-clock-change', '29.03.2026, 01:59'],
      ['berlin-after-clock-change', '29.03.2026, 03:01'],
    ],
  },
  {
    name: 'Asia/Kolkata ohne Sommerzeitwechsel',
    region: 'ASIA',
    timeZone: 'Asia/Kolkata',
    startDate: '2026-03-28',
    endDate: '2026-03-29',
    newCount: 1,
    updateCount: 1,
    events: [
      { id: 'kolkata-before-midnight', title: 'Kolkata kurz vor Mitternacht', startTime: '2026-03-28T18:29:00.000Z' },
      { id: 'kolkata-after-midnight', title: 'Kolkata kurz nach Mitternacht', startTime: '2026-03-28T18:31:00.000Z', willUpdate: true },
    ],
    expectedTimes: [
      ['kolkata-before-midnight', '28.03.2026, 23:59'],
      ['kolkata-after-midnight', '29.03.2026, 00:01'],
    ],
  },
])(
  'zeigt Mitternachtsgrenzen und Zähler passend zur Vorschau in $name',
  async ({ name: _name, region, timeZone, startDate, endDate, newCount, updateCount, events, expectedTimes }) => {
    setPlatformOS('android');
    mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
    const previewEvents = events.map((event) => ({
      ...event,
      endTime: event.startTime,
      previousTitle: null,
      previousGameMode: null,
      previousTeamFormat: null,
      previousTournamentType: null,
      previousCategory: null,
      previousStartTime: null,
      previousEndTime: null,
      gameMode: 'Battle Royale',
      teamFormat: 'Solo',
      tournamentType: 'Cash Cup',
      category: 'Turnier',
      warnings: [],
      willUpdate: event.willUpdate ?? false,
    }));
    mockPreviewImport.mockResolvedValue({
      ...preview,
      region,
      timeZone,
      startDate,
      endDate,
      events: previewEvents,
      cardCount: previewEvents.length,
      importableCount: previewEvents.length,
      newCount,
      updateCount,
      warningCount: 0,
      upcomingCount: previewEvents.length,
      snapshotAt: '2026-03-27T12:00:00.000Z',
      snapshotAgeMs: 0,
    });
    const screen = await openImportScreen();

    await fireEvent.press(screen.getByTestId('choose-import-file-button'));
    await fireEvent.press(screen.getByTestId('preview-import-file-button'));

    await waitFor(() => expect(screen.getByTestId('import-event-count-summary').props.accessibilityLabel)
      .toBe(`${previewEvents.length} Termine insgesamt. Davon 0 geändert.`));
    expect(mockPreviewImport).toHaveBeenCalledWith({
      data: 'MIME-Version: 1.0\n',
      params: undefined,
    });
    expect(screen.getByTestId('import-start-date').props.value).toBe('28.03.2026');
    expect(screen.getByTestId('import-end-date').props.value).toBe('29.03.2026');
    expect(screen.getByText(`${previewEvents.length} Termine importieren`)).toBeTruthy();
    const expectStatValue = (label: string, value: number) => {
      const labelText = screen.getByText(label);
      expect(within(labelText.parent!).getByText(String(value))).toBeTruthy();
    };
    expectStatValue('importierbar', previewEvents.length);
    expectStatValue('neu', newCount);
    expectStatValue('aktualisiert', updateCount);
    expectStatValue('Warnungen', 0);

    for (const event of previewEvents) {
      expect(screen.getByTestId(`event-title-${event.id}`)).toBeTruthy();
    }
    for (const [eventId, expectedTime] of expectedTimes) {
      expect(screen.getByTestId(`event-meta-${eventId}`).props.accessibilityLabel)
        .toContain(`Beginn: ${expectedTime} Uhr.`);
    }
  },
);

test('erklärt einen Zeitraum ohne Treffer, ohne alle vergangenen Termine gleichzusetzen', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('events.ics'));
  mockPreviewImport.mockResolvedValue({
    ...preview,
    cardCount: 505,
    snapshotAt: '2026-12-05T14:56:00.000Z',
    snapshotAgeMs: 0,
    startDate: '2026-12-20',
    endDate: '2026-12-31',
  });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));

  expect(await screen.findByText(
    'Im gewählten Zeitraum wurden keine Termine gefunden. Die Datei enthält 505 gültige Termine. Prüfe den Zeitraum und aktualisiere die Vorschau.',
  )).toBeTruthy();
});

test.each(['android', 'ios'])(
  'behält Datei und Prüfergebnis nach Abbruch der nativen Bestätigung auf %s',
  async (os) => {
    setPlatformOS(os);
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});

    try {
      const screen = await prepareImportForConfirmation();
      await fireEvent.press(screen.getByTestId('confirm-import-button'));
      await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));

      const buttons = alertSpy.mock.calls[0]?.[2] ?? [];
      expect(buttons.map((button) => button.text)).toContain('Abbrechen');
      buttons.find((button) => button.text === 'Abbrechen')?.onPress?.();

      expect(mockImportSchedule).not.toHaveBeenCalled();
      expect(screen.getByText('plan.mht')).toBeTruthy();
      expect(screen.getByText('Prüfergebnis')).toBeTruthy();
      expect(screen.getByTestId('confirm-import-button')).toBeTruthy();
      expect(screen.getByTestId('import-start-date').props.value).toBe('12.11.2026');
      expect(screen.getByTestId('import-end-date').props.value).toBe('12.11.2026');

      await fireEvent.press(screen.getByTestId('confirm-import-button'));
      await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(2));
      expect(mockImportSchedule).not.toHaveBeenCalled();
    } finally {
      alertSpy.mockRestore();
    }
  },
  15_000,
);

test('behält Datei und Prüfergebnis nach Abbruch der Web-Bestätigung', async () => {
  setPlatformOS('web');
  const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const confirmSpy = jest.fn<(message: string) => boolean>().mockReturnValue(false);
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { confirm: confirmSpy },
  });

  try {
    const screen = await prepareImportForConfirmation();
    await fireEvent.press(screen.getByTestId('confirm-import-button'));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));
    expect(mockImportSchedule).not.toHaveBeenCalled();
    expect(screen.getByText('plan.mht')).toBeTruthy();
    expect(screen.getByText('Prüfergebnis')).toBeTruthy();
    expect(screen.getByTestId('confirm-import-button')).toBeTruthy();
    expect(screen.getByTestId('import-start-date').props.value).toBe('12.11.2026');
    expect(screen.getByTestId('import-end-date').props.value).toBe('12.11.2026');

    await fireEvent.press(screen.getByTestId('confirm-import-button'));
    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(2));
    expect(mockImportSchedule).not.toHaveBeenCalled();
  } finally {
    if (originalWindowDescriptor) {
      Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  }
});

test('prüft ICS-Dateien mit der ausgewählten Region', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('turniere.ics'));
  mockReadFile.mockResolvedValue([
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'END:VCALENDAR',
  ].join('\r\n'));
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  expect(await screen.findByText('Region dieser ICS-Datei')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('import-region-NAE'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));

  await waitFor(() => expect(mockPreviewImport).toHaveBeenCalledWith({
    data: 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR',
    params: { region: 'NAE' },
  }));
});

test('zeigt automatisch gesetzte Standardwerte als importierbare Prüfhinweise', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('turniere.ics'));
  mockPreviewImport.mockResolvedValue({
    ...preview,
    importableCount: 1,
    newCount: 1,
    events: [{
      id: 'defaulted-event',
      title: 'Mobile Test Cup Event 3',
      startTime: '2026-11-12T18:00:00.000Z',
      endTime: '2026-11-12T19:30:00.000Z',
      gameMode: 'Battle Royale',
      teamFormat: 'Solo',
      tournamentType: 'Community',
      category: 'Turnier',
      warnings: [],
      reviewNotes: [
        'Turnierart nicht erkennbar; Standardwert „Community“ wurde gesetzt.',
      ],
      willUpdate: false,
    }],
  });
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));

  expect(await screen.findByText('Standardwert')).toBeTruthy();
  expect(screen.getByText('Turnierart nicht erkennbar; Standardwert „Community“ wurde gesetzt.')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('confirm-import-button'));

  await waitFor(() => expect(alertSpy).toHaveBeenCalledWith(
    'Termine importieren?',
    expect.stringContaining('1 Termin enthält automatisch gesetzte Standardwerte und wird mit Hinweis importiert.'),
    expect.any(Array),
  ));
  expect(screen.getByText(/Automatisch gesetzte Standardwerte sind markiert/)).toBeTruthy();
  alertSpy.mockRestore();
});

test('wendet den gewählten Datumsbereich auf Vorschau, Bestätigung und Import an', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  mockPreviewImport.mockImplementation(async ({ params }: { params?: { startDate?: string; endDate?: string } }) => ({
    ...preview,
    importableCount: 1,
    outOfRangeCount: params ? 4 : 0,
    startDate: params?.startDate ?? preview.startDate,
    endDate: params?.endDate ?? preview.endDate,
  }));
  mockImportSchedule.mockResolvedValue({
    importedCount: 1,
    insertedCount: 1,
    updatedCount: 0,
    skippedWarningCount: 0,
    skippedPastCount: 0,
    skippedInvalidCount: 0,
    skippedCount: 0,
  });
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation((_title, message, buttons) => {
    expect(message).toContain('15.11.2026 bis 15.11.2026');
    expect(message).toContain('4 Termine außerhalb der Spanne bleiben unverändert.');
    buttons?.find((button) => button.text === 'Importieren')?.onPress?.();
  });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));
  await fireEvent.changeText(screen.getByTestId('import-start-date'), '15.11.2026');
  await fireEvent.changeText(screen.getByTestId('import-end-date'), '15.11.2026');
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));
  await waitFor(() => expect(mockPreviewImport).toHaveBeenLastCalledWith({
    data: 'MIME-Version: 1.0\n',
    params: { startDate: '2026-11-15', endDate: '2026-11-15' },
  }));
  await fireEvent.press(screen.getByTestId('confirm-import-button'));

  await waitFor(() => expect(mockImportSchedule).toHaveBeenCalledWith({
    data: 'MIME-Version: 1.0\n',
    params: {
      startDate: '2026-11-15',
      endDate: '2026-11-15',
      confirmStaleSnapshot: false,
    },
  }));
  expect(mockPreviewImport).toHaveBeenCalledWith({
    data: 'MIME-Version: 1.0\n',
    params: { startDate: '2026-11-15', endDate: '2026-11-15' },
  });
  alertSpy.mockRestore();
});

test('bricht bei fehlgeschlagener Vorschau vor der Bestätigung ab und erlaubt eine neue Dateiauswahl', async () => {
  mockGetDocumentAsync
    .mockResolvedValueOnce(selectedFile('plan.mht'))
    .mockResolvedValueOnce(selectedFile('neuer-plan.mht'));
  mockPreviewImport
    .mockResolvedValueOnce({ ...preview, importableCount: 1 })
    .mockRejectedValueOnce(new Error('temporärer Vorschaufehler'));
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));
  await fireEvent.press(await screen.findByTestId('confirm-import-button'));

  expect(await screen.findByText(
    'Die Vorschau konnte vor der Bestätigung nicht aktualisiert werden. Bitte prüfe deine Verbindung und versuche es erneut.',
  )).toBeTruthy();
  expect(mockPreviewImport).toHaveBeenCalledTimes(2);
  expect(mockImportSchedule).not.toHaveBeenCalled();
  expect(screen.getByTestId('choose-import-file-button').props.accessibilityState.disabled).not.toBe(true);

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  expect(await screen.findByText('neuer-plan.mht')).toBeTruthy();
  expect(mockGetDocumentAsync).toHaveBeenCalledTimes(2);
});

test('behält die Datei nach einem fehlgeschlagenen Bestätigungscheck und verlangt eine erneute Vorschau', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  mockPreviewImport
    .mockResolvedValueOnce({ ...preview, importableCount: 1 })
    .mockRejectedValueOnce(new Error('temporärer Vorschaufehler'))
    .mockResolvedValue({ ...preview, importableCount: 1 });
  mockImportSchedule.mockResolvedValue({
    importedCount: 1,
    insertedCount: 1,
    updatedCount: 0,
    skippedWarningCount: 0,
    skippedPastCount: 0,
    skippedInvalidCount: 0,
    skippedCount: 0,
  });
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));
  await fireEvent.press(screen.getByTestId('confirm-import-button'));

  expect(await screen.findByText(
    'Die Vorschau konnte vor der Bestätigung nicht aktualisiert werden. Bitte prüfe deine Verbindung und versuche es erneut.',
  )).toBeTruthy();
  expect(screen.queryByTestId('confirm-import-button')).toBeNull();
  expect(screen.getByText('plan.mht')).toBeTruthy();
  expect(mockPreviewImport).toHaveBeenCalledTimes(2);
  expect(mockImportSchedule).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByTestId('preview-import-file-button'));

  await waitFor(() => expect(mockPreviewImport).toHaveBeenCalledTimes(3));
  expect(screen.queryByText(
    'Die Vorschau konnte vor der Bestätigung nicht aktualisiert werden. Bitte prüfe deine Verbindung und versuche es erneut.',
  )).toBeNull();
  expect(screen.getByText('plan.mht')).toBeTruthy();
  expect(mockGetDocumentAsync).toHaveBeenCalledTimes(1);

  await fireEvent.press(screen.getByTestId('confirm-import-button'));
  await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));
  expect(mockImportSchedule).not.toHaveBeenCalled();
  const buttons = alertSpy.mock.calls[0]?.[2];
  buttons?.find((button) => button.text === 'Importieren')?.onPress?.();

  await waitFor(() => expect(mockImportSchedule).toHaveBeenCalledTimes(1));
  expect(mockPreviewImport).toHaveBeenCalledTimes(5);
  alertSpy.mockRestore();
});

test('hält den Import nach erfolgreicher Wiederholungsprüfung ohne importierbare Termine gesperrt', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  mockPreviewImport
    .mockResolvedValueOnce({ ...preview, importableCount: 1, cardCount: 1, upcomingCount: 1 })
    .mockRejectedValueOnce(new Error('temporärer Vorschaufehler'))
    .mockResolvedValueOnce({ ...preview, cardCount: 1, invalidCount: 1 });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));
  expect(await screen.findByTestId('confirm-import-button')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('confirm-import-button'));
  expect(await screen.findByText(
    'Die Vorschau konnte vor der Bestätigung nicht aktualisiert werden. Bitte prüfe deine Verbindung und versuche es erneut.',
  )).toBeTruthy();
  expect(screen.queryByTestId('confirm-import-button')).toBeNull();
  expect(mockImportSchedule).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByTestId('preview-import-file-button'));
  await waitFor(() => expect(mockPreviewImport).toHaveBeenCalledTimes(3));

  const confirmationButton = screen.getByTestId('confirm-import-button');
  expect(screen.getByText('0 Termine importieren')).toBeTruthy();
  expect(confirmationButton.props.accessibilityState?.disabled ?? confirmationButton.props.disabled).toBe(true);
  expect(mockGetDocumentAsync).toHaveBeenCalledTimes(1);
  expect(mockImportSchedule).not.toHaveBeenCalled();
});

test('wiederverwendet den Versuchsschlüssel bei einem Retry und erneuert ihn nach erfolgreichem Import', async () => {
  mockGetDocumentAsync
    .mockResolvedValueOnce(selectedFile('plan.mht'))
    .mockResolvedValueOnce(selectedFile('plan.mht'));
  mockPreviewImport.mockResolvedValue({ ...preview, importableCount: 1 });
  mockImportSchedule
    .mockRejectedValueOnce(new Error('Verbindung unterbrochen'))
    .mockResolvedValue({
      importedCount: 1,
      insertedCount: 1,
      updatedCount: 0,
      skippedWarningCount: 0,
      skippedPastCount: 0,
      skippedInvalidCount: 0,
      skippedCount: 0,
    });
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));
  await fireEvent.press(screen.getByTestId('confirm-import-button'));
  await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));
  await act(async () => {
    await alertSpy.mock.calls[0]?.[2]?.find((button) => button.text === 'Importieren')?.onPress?.();
  });

  await waitFor(() => expect(mockImportSchedule).toHaveBeenCalledTimes(1));
  const firstAttemptKey = mockImportAttemptKeys[0];
  expect(firstAttemptKey).toMatch(/^[A-Za-z0-9._-]{1,128}$/);
  expect(await screen.findByText('Verbindung unterbrochen')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('confirm-import-button'));
  await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(2));
  await act(async () => {
    await alertSpy.mock.calls[1]?.[2]?.find((button) => button.text === 'Importieren')?.onPress?.();
  });

  await waitFor(() => expect(mockImportSchedule).toHaveBeenCalledTimes(2));
  expect(mockImportAttemptKeys[1]).toBe(firstAttemptKey);

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));
  await fireEvent.press(screen.getByTestId('confirm-import-button'));
  await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(3));
  await act(async () => {
    await alertSpy.mock.calls[2]?.[2]?.find((button) => button.text === 'Importieren')?.onPress?.();
  });

  await waitFor(() => expect(mockImportSchedule).toHaveBeenCalledTimes(3));
  expect(mockImportAttemptKeys[2]).not.toBe(firstAttemptKey);
  alertSpy.mockRestore();
});

test('zeigt Titel, Eventkennung und Prüfgrund für nicht importierte Karten', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  mockPreviewImport.mockResolvedValue({
    ...preview,
    issues: [{
      id: 'epic:solo-cash-cup:round-1',
      title: 'Solo Cash Cup',
      errors: ['Das offizielle Eventlink-Format wird nicht erkannt; Link vor dem Import prüfen.'],
    }],
  });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));

  expect(await screen.findByText('Solo Cash Cup')).toBeTruthy();
  expect(screen.getByTestId('import-issue-id-0').props.children).toContain('epic:solo-cash-cup:round-1');
  expect(screen.getByText('Prüfgrund: Das offizielle Eventlink-Format wird nicht erkannt; Link vor dem Import prüfen.')).toBeTruthy();
  expect(screen.queryByTestId('import-issue-event-url-0')).toBeNull();
});

test('zeigt den bereinigten Eventlink für nicht unterstützte offizielle Karten kopierbar an', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  mockPreviewImport.mockResolvedValue({
    ...preview,
    issues: [{
      id: null,
      title: 'Solo Cash Cup mit unbekanntem Linkformat',
      eventUrl: 'https://www.fortnite.com/competition/events/solo-cash-cup?round=round-1',
      errors: ['Das offizielle Eventlink-Format wird nicht erkannt; Link vor dem Import prüfen.'],
    }],
  });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));

  const eventLink = await screen.findByTestId('import-issue-event-url-0');
  expect(eventLink.props.children).toBe(
    'https://www.fortnite.com/competition/events/solo-cash-cup?round=round-1',
  );
  expect(eventLink.props.selectable).toBe(true);
});

test('zeigt alle Eventlink-Prüfgründe mit dem jeweiligen Link im Bereich nicht importierter Karten', async () => {
  const eventUrl = 'https://www.fortnite.com/competition/events/solo-cash-cup?round=round-1';
  const pathReason = 'Der Eventpfad ist unbekannt; prüfe, ob Fortnite den Pfad geändert hat.';
  const roundReason = 'Die Rundenkennung fehlt oder heißt anders; prüfe den Parameter „round“ im Link.';
  const protocolReason = 'Das Protokoll wird nicht unterstützt; prüfe, ob Fortnite weiterhin HTTPS-Links verwendet.';
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  mockPreviewImport.mockResolvedValue({
    ...preview,
    issues: [
      {
        id: null,
        title: 'Unbekannter Eventpfad',
        eventUrl,
        errors: [pathReason],
      },
      {
        id: null,
        title: 'Fehlende Rundenkennung',
        errors: [roundReason],
      },
      {
        id: null,
        title: 'Nicht unterstütztes Protokoll',
        errors: [protocolReason],
      },
    ],
  });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));

  expect(await screen.findByText('Nicht importierte Karten')).toBeTruthy();
  expect(screen.getByText(`Prüfgrund: ${pathReason}`)).toBeTruthy();
  expect(screen.getByText(`Prüfgrund: ${roundReason}`)).toBeTruthy();
  expect(screen.getByText(`Prüfgrund: ${protocolReason}`)).toBeTruthy();

  const linkedIssue = within(screen.getByTestId('import-issue-row-0'));
  expect(linkedIssue.getByTestId('import-issue-event-url-0').props.children).toBe(eventUrl);
  expect(linkedIssue.getByText(`Prüfgrund: ${pathReason}`)).toBeTruthy();
});

test('zeigt unbekannte und widersprüchliche Turnierarten getrennt von gültigen Terminen', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  mockPreviewImport.mockResolvedValue({
    ...preview,
    importableCount: 1,
    invalidCount: 2,
    events: [{
      id: 'valid-cash-cup',
      title: 'Gültiger Solo Cash Cup',
      startTime: '2026-11-12T18:00:00.000Z',
      endTime: '2026-11-12T20:00:00.000Z',
      previousTitle: null,
      previousGameMode: null,
      previousTeamFormat: null,
      previousTournamentType: null,
      previousCategory: null,
      previousStartTime: null,
      previousEndTime: null,
      gameMode: 'Battle Royale',
      teamFormat: 'Solo',
      tournamentType: 'Cash Cup',
      category: 'Turnier',
      warnings: [],
      willUpdate: false,
    }],
    issues: [
      {
        id: 'epic:unknown-invitational:round-1',
        title: 'Battle Royale Solo Invitational',
        errors: ['Turnierart fehlt oder ist nicht eindeutig angegeben.'],
      },
      {
        id: 'epic:conflicting-fncs-cash-cup:round-1',
        title: 'Battle Royale Solo FNCS Cash Cup',
        errors: ['Turnierart fehlt oder ist nicht eindeutig angegeben.'],
      },
    ],
  });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));

  expect(await screen.findByText('Nicht importierte Karten')).toBeTruthy();
  expect(screen.getByText('Diese Karten werden wegen fehlender oder widersprüchlicher Angaben nicht importiert. Gültige Termine bleiben davon unberührt.')).toBeTruthy();
  expect(screen.getByText('Battle Royale Solo Invitational')).toBeTruthy();
  expect(screen.getByText('Battle Royale Solo FNCS Cash Cup')).toBeTruthy();
  expect(screen.getAllByText('Prüfgrund: Turnierart fehlt oder ist nicht eindeutig angegeben.', { exact: false })).toHaveLength(2);
  expect(screen.getByTestId('import-issue-id-0').props.children).toContain('epic:unknown-invitational:round-1');
  expect(screen.getByTestId('import-issue-id-1').props.children).toContain('epic:conflicting-fncs-cash-cup:round-1');
  expect(screen.getByText('Gültiger Solo Cash Cup')).toBeTruthy();
  expect(screen.getByTestId('import-event-count-summary').props.children.join('')).toBe('1 Termin · 0 geändert');
  expect(screen.getByText('1 Termine importieren')).toBeTruthy();
});

test('zeigt das Alter und warnt vor einem mehr als 24 Stunden alten Snapshot', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  mockPreviewImport.mockResolvedValue({
    ...preview,
    importableCount: 1,
    snapshotAt: '2026-11-11T10:00:00.000Z',
    snapshotAgeMs: 25 * 60 * 60 * 1000,
    isSnapshotStale: true,
  });
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));

  expect(await screen.findByTestId('snapshot-age-warning')).toBeTruthy();
  expect(screen.getByText('Dieser Spielplan ist älter als 24 Stunden. Prüfe auf Fortnite eine aktuelle Version und lade sie erneut, bevor du speicherst.')).toBeTruthy();
  expect(screen.getByText('vor 1 Tag und 1 Stunde', { exact: false })).toBeTruthy();

  await fireEvent.press(screen.getByTestId('confirm-import-button'));
  expect(alertSpy).toHaveBeenCalledWith(
    'Veralteten Spielplan importieren?',
    expect.stringContaining('Achtung: Der Snapshot ist inzwischen älter als 24 Stunden.'),
    expect.any(Array),
  );
  alertSpy.mockRestore();
});

test('aktualisiert eine zunächst frische Vorschau und verlangt Bestätigung, wenn sie inzwischen veraltet ist', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  const freshPreview = {
    ...preview,
    importableCount: 1,
    snapshotAt: '2026-11-12T12:00:00.000Z',
    snapshotAgeMs: 23 * 60 * 60 * 1000,
    isSnapshotStale: false,
  };
  const stalePreview = {
    ...freshPreview,
    snapshotAgeMs: 24 * 60 * 60 * 1000 + 1,
    isSnapshotStale: true,
  };
  mockPreviewImport
    .mockResolvedValueOnce(freshPreview)
    .mockResolvedValueOnce(stalePreview)
    .mockResolvedValueOnce(stalePreview);
  mockImportSchedule.mockResolvedValue({
    importedCount: 1,
    insertedCount: 1,
    updatedCount: 0,
    skippedWarningCount: 0,
    skippedPastCount: 0,
    skippedInvalidCount: 0,
    skippedCount: 0,
  });
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
    buttons?.find((button) => button.text === 'Importieren')?.onPress?.();
  });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));
  await fireEvent.press(await screen.findByTestId('confirm-import-button'));

  expect(alertSpy).toHaveBeenCalledWith(
    'Veralteten Spielplan importieren?',
    expect.stringContaining('Der Snapshot ist inzwischen älter als 24 Stunden.'),
    expect.any(Array),
  );
  await waitFor(() => expect(mockImportSchedule).toHaveBeenCalledWith({
    data: 'MIME-Version: 1.0\n',
    params: {
      startDate: '2026-11-12',
      endDate: '2026-11-12',
      confirmStaleSnapshot: true,
    },
  }));
  expect(mockPreviewImport).toHaveBeenCalledTimes(3);
  alertSpy.mockRestore();
});

test('überträgt die Snapshot-Freigabe mit dem generierten API-Client im Query', async () => {
  const apiClient = jest.requireActual<typeof import('@workspace/api-client-react')>(
    '@workspace/api-client-react',
  );
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const importResult = {
    importedCount: 1,
    insertedCount: 1,
    updatedCount: 0,
    skippedWarningCount: 0,
    skippedPastCount: 0,
    skippedInvalidCount: 0,
    skippedCount: 0,
  };
  apiClient.setBaseUrl('https://cupcal-api.test');
  globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), init });
    return new Response(JSON.stringify(importResult), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    await apiClient.importMhtSchedule(
      'MIME-Version: 1.0\n',
      { confirmStaleSnapshot: false, startDate: '2026-11-12', endDate: '2026-11-12' },
      { headers: { Authorization: 'Bearer test-token', 'Idempotency-Key': 'unconfirmed-attempt' } },
    );
    await apiClient.importMhtSchedule(
      'MIME-Version: 1.0\n',
      { confirmStaleSnapshot: true, startDate: '2026-11-12', endDate: '2026-11-12' },
      { headers: { Authorization: 'Bearer test-token', 'Idempotency-Key': 'confirmed-attempt' } },
    );

    expect(requests).toHaveLength(2);
    const unconfirmedUrl = new URL(requests[0]!.url);
    expect(unconfirmedUrl.pathname).toBe('/api/v1/admin/events/import');
    expect(unconfirmedUrl.searchParams.get('confirmStaleSnapshot')).toBe('false');

    const confirmedUrl = new URL(requests[1]!.url);
    expect(confirmedUrl.pathname).toBe('/api/v1/admin/events/import');
    expect(confirmedUrl.searchParams.get('confirmStaleSnapshot')).toBe('true');
    expect(confirmedUrl.searchParams.get('startDate')).toBe('2026-11-12');
    expect(confirmedUrl.searchParams.get('endDate')).toBe('2026-11-12');
    expect(requests[1]!.init?.method).toBe('POST');
    expect(new Headers(requests[1]!.init?.headers).get('content-type')).toBe('text/plain');
    expect(new Headers(requests[1]!.init?.headers).get('idempotency-key')).toBe('confirmed-attempt');
  } finally {
    globalThis.fetch = originalFetch;
    apiClient.setBaseUrl(null);
  }
});

test('verlangt nach Vorschaufehler eine neue Bestätigung für den wieder veralteten Snapshot', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  const firstStalePreview = {
    ...preview,
    importableCount: 1,
    snapshotAt: '2026-11-11T10:00:00.000Z',
    snapshotAgeMs: 25 * 60 * 60 * 1000,
    isSnapshotStale: true,
  };
  const recoveredStalePreview = {
    ...firstStalePreview,
    importableCount: 2,
    snapshotAt: '2026-11-10T12:00:00.000Z',
  };
  mockPreviewImport
    .mockResolvedValueOnce(firstStalePreview)
    .mockResolvedValueOnce(firstStalePreview)
    .mockRejectedValueOnce(new Error('Verbindung unterbrochen'))
    .mockResolvedValueOnce(recoveredStalePreview)
    .mockResolvedValueOnce(recoveredStalePreview);
  mockImportSchedule.mockResolvedValue({
    importedCount: 2,
    insertedCount: 2,
    updatedCount: 0,
    skippedWarningCount: 0,
    skippedPastCount: 0,
    skippedInvalidCount: 0,
    skippedCount: 0,
  });
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const screen = await openImportScreen();

  try {
    await fireEvent.press(screen.getByTestId('choose-import-file-button'));
    await fireEvent.press(screen.getByTestId('preview-import-file-button'));
    await fireEvent.press(await screen.findByTestId('confirm-import-button'));
    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));

    const firstConfirmation = alertSpy.mock.calls[0]?.[2]
      ?.find((button) => button.text === 'Importieren');
    expect(firstConfirmation).toBeTruthy();
    await act(async () => {
      await firstConfirmation?.onPress?.();
    });
    expect(await screen.findByText('Verbindung unterbrochen')).toBeTruthy();
    expect(mockImportSchedule).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByTestId('confirm-import-button'));
    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(2));
    expect(alertSpy).toHaveBeenNthCalledWith(
      2,
      'Veralteten Spielplan importieren?',
      expect.stringContaining('2 geprüfte Termine importieren.'),
      expect.any(Array),
    );
    expect(mockPreviewImport).toHaveBeenCalledTimes(4);
    expect(mockImportSchedule).not.toHaveBeenCalled();

    const recoveredConfirmation = alertSpy.mock.calls[1]?.[2]
      ?.find((button) => button.text === 'Importieren');
    expect(recoveredConfirmation).toBeTruthy();
    await act(async () => {
      await recoveredConfirmation?.onPress?.();
    });
    await waitFor(() => expect(mockImportSchedule).toHaveBeenCalledTimes(1));
    expect(mockPreviewImport).toHaveBeenCalledTimes(5);
    expect(mockImportSchedule).toHaveBeenCalledWith({
      data: 'MIME-Version: 1.0\n',
      params: {
        startDate: '2026-11-12',
        endDate: '2026-11-12',
        confirmStaleSnapshot: true,
      },
    });
    expect(alertSpy).toHaveBeenCalledTimes(2);
  } finally {
    alertSpy.mockRestore();
  }
});

test('holt nach einem 409-Konflikt eine neue Vorschau ein und verlangt vor confirmStaleSnapshot eine erneute Freigabe', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  const freshPreview = {
    ...preview,
    importableCount: 1,
    snapshotAt: '2026-11-12T12:00:00.000Z',
    snapshotAgeMs: 23 * 60 * 60 * 1000,
    isSnapshotStale: false,
  };
  const stalePreview = {
    ...freshPreview,
    snapshotAt: '2026-11-11T10:00:00.000Z',
    snapshotAgeMs: 25 * 60 * 60 * 1000,
    isSnapshotStale: true,
  };
  mockPreviewImport
    .mockResolvedValueOnce(freshPreview)
    .mockResolvedValueOnce(freshPreview)
    .mockResolvedValueOnce(freshPreview)
    .mockResolvedValueOnce(stalePreview)
    .mockResolvedValueOnce(stalePreview);
  mockImportSchedule
    .mockRejectedValueOnce({ status: 409 })
    .mockResolvedValue({
      importedCount: 1,
      insertedCount: 1,
      updatedCount: 0,
      skippedWarningCount: 0,
      skippedPastCount: 0,
      skippedInvalidCount: 0,
      skippedCount: 0,
    });
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const screen = await openImportScreen();

  try {
    await fireEvent.press(screen.getByTestId('choose-import-file-button'));
    await fireEvent.press(screen.getByTestId('preview-import-file-button'));
    await fireEvent.press(await screen.findByTestId('confirm-import-button'));
    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));

    const firstImportButton = alertSpy.mock.calls[0]?.[2]
      ?.find((button) => button.text === 'Importieren');
    expect(firstImportButton).toBeTruthy();
    await act(async () => {
      await firstImportButton?.onPress?.();
    });
    expect(alertSpy).toHaveBeenCalledTimes(2);
    expect(mockPreviewImport).toHaveBeenCalledTimes(4);
    expect(alertSpy).toHaveBeenNthCalledWith(
      2,
      'Veralteten Spielplan importieren?',
      expect.stringContaining('Achtung: Der Snapshot ist inzwischen älter als 24 Stunden.'),
      expect.any(Array),
    );
    expect(mockImportSchedule).toHaveBeenCalledTimes(1);
    expect(mockImportSchedule).toHaveBeenNthCalledWith(1, {
      data: 'MIME-Version: 1.0\n',
      params: {
        startDate: '2026-11-12',
        endDate: '2026-11-12',
        confirmStaleSnapshot: false,
      },
    });

    const renewedImportButton = alertSpy.mock.calls[1]?.[2]
      ?.find((button) => button.text === 'Importieren');
    expect(renewedImportButton).toBeTruthy();
    await act(async () => {
      await renewedImportButton?.onPress?.();
    });
    expect(mockImportSchedule).toHaveBeenCalledTimes(2);
    expect(mockPreviewImport).toHaveBeenCalledTimes(5);
    expect(mockImportSchedule).toHaveBeenNthCalledWith(2, {
      data: 'MIME-Version: 1.0\n',
      params: {
        startDate: '2026-11-12',
        endDate: '2026-11-12',
        confirmStaleSnapshot: true,
      },
    });
  } finally {
    alertSpy.mockRestore();
  }
});

test('verlangt nach einem zweiten 409-Konflikt eine weitere einmalige Freigabe', async () => {
  setPlatformOS('android');
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  const stalePreview = {
    ...preview,
    importableCount: 1,
    snapshotAt: '2026-11-11T10:00:00.000Z',
    snapshotAgeMs: 25 * 60 * 60 * 1000,
    isSnapshotStale: true,
  };
  mockPreviewImport.mockResolvedValue(stalePreview);
  mockImportSchedule
    .mockRejectedValueOnce({ status: 409 })
    .mockRejectedValueOnce({ status: 409 })
    .mockResolvedValue({
      importedCount: 1,
      insertedCount: 1,
      updatedCount: 0,
      skippedWarningCount: 0,
      skippedPastCount: 0,
      skippedInvalidCount: 0,
      skippedCount: 0,
    });
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const screen = await openImportScreen();

  try {
    await fireEvent.press(screen.getByTestId('choose-import-file-button'));
    await fireEvent.press(screen.getByTestId('preview-import-file-button'));
    await fireEvent.press(await screen.findByTestId('confirm-import-button'));
    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));
    expect(mockImportSchedule).not.toHaveBeenCalled();

    const firstConfirmation = alertSpy.mock.calls[0]?.[2]
      ?.find((button) => button.text === 'Importieren');
    expect(firstConfirmation).toBeTruthy();
    await act(async () => {
      await firstConfirmation?.onPress?.();
    });
    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(2));
    expect(mockPreviewImport).toHaveBeenCalledTimes(4);
    expect(mockImportSchedule).toHaveBeenCalledTimes(1);
    expect(mockImportSchedule).toHaveBeenNthCalledWith(1, {
      data: 'MIME-Version: 1.0\n',
      params: {
        startDate: '2026-11-12',
        endDate: '2026-11-12',
        confirmStaleSnapshot: true,
      },
    });

    const secondConfirmation = alertSpy.mock.calls[1]?.[2]
      ?.find((button) => button.text === 'Importieren');
    expect(secondConfirmation).toBeTruthy();
    await act(async () => {
      await secondConfirmation?.onPress?.();
    });
    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(3));
    expect(mockPreviewImport).toHaveBeenCalledTimes(6);
    expect(mockImportSchedule).toHaveBeenCalledTimes(2);
    expect(mockImportSchedule).toHaveBeenNthCalledWith(2, {
      data: 'MIME-Version: 1.0\n',
      params: {
        startDate: '2026-11-12',
        endDate: '2026-11-12',
        confirmStaleSnapshot: true,
      },
    });

    expect(alertSpy).toHaveBeenNthCalledWith(
      3,
      'Veralteten Spielplan importieren?',
      expect.stringContaining('Achtung: Der Snapshot ist inzwischen älter als 24 Stunden.'),
      expect.any(Array),
    );
    expect(mockImportSchedule).toHaveBeenCalledTimes(2);

    const thirdConfirmation = alertSpy.mock.calls[2]?.[2]
      ?.find((button) => button.text === 'Importieren');
    expect(thirdConfirmation).toBeTruthy();
    await act(async () => {
      await thirdConfirmation?.onPress?.();
    });
    await waitFor(() => expect(mockImportSchedule).toHaveBeenCalledTimes(3));
    expect(mockPreviewImport).toHaveBeenCalledTimes(7);
    expect(mockImportSchedule).toHaveBeenNthCalledWith(3, {
      data: 'MIME-Version: 1.0\n',
      params: {
        startDate: '2026-11-12',
        endDate: '2026-11-12',
        confirmStaleSnapshot: true,
      },
    });
    expect(await screen.findByText(
      '1 Termine gespeichert: 1 neu, 0 aktualisiert. 0 mit unklarer Zuordnung, 0 vergangene Termine und 0 fehlerhafte Karten wurden übersprungen.',
    )).toBeTruthy();
  } finally {
    alertSpy.mockRestore();
  }
});

test('zeigt auf iOS die aktuelle Veraltung im nativen Dialog und übermittelt die Bestätigung', async () => {
  setPlatformOS('ios');
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  const freshPreview = {
    ...preview,
    importableCount: 1,
    snapshotAt: '2026-11-12T12:00:00.000Z',
    snapshotAgeMs: 23 * 60 * 60 * 1000,
    isSnapshotStale: false,
  };
  const stalePreview = {
    ...freshPreview,
    snapshotAt: '2026-11-11T10:00:00.000Z',
    snapshotAgeMs: 25 * 60 * 60 * 1000,
    isSnapshotStale: true,
  };
  mockPreviewImport.mockResolvedValueOnce(freshPreview).mockResolvedValue(stalePreview);
  mockImportSchedule.mockResolvedValue({
    importedCount: 1,
    insertedCount: 1,
    updatedCount: 0,
    skippedWarningCount: 0,
    skippedPastCount: 0,
    skippedInvalidCount: 0,
    skippedCount: 0,
  });
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation((_title, message, buttons) => {
    expect(message).toContain(
      'Achtung: Der Snapshot ist inzwischen älter als 24 Stunden. Prüfe eine aktuelle Datei oder bestätige ausdrücklich den Import dieser veralteten Vorschau.',
    );
    buttons?.find((button) => button.text === 'Importieren')?.onPress?.();
  });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));
  await fireEvent.press(await screen.findByTestId('confirm-import-button'));

  expect(alertSpy).toHaveBeenCalledWith(
    'Veralteten Spielplan importieren?',
    expect.stringContaining('Achtung: Der Snapshot ist inzwischen älter als 24 Stunden.'),
    expect.any(Array),
  );
  await waitFor(() => expect(mockImportSchedule).toHaveBeenCalledWith({
    data: 'MIME-Version: 1.0\n',
    params: {
      startDate: '2026-11-12',
      endDate: '2026-11-12',
      confirmStaleSnapshot: true,
    },
  }));
  alertSpy.mockRestore();
});

test('zeigt im Web dieselbe aktuelle Veraltungswarnung und übermittelt die Bestätigung', async () => {
  setPlatformOS('web');
  mockGetDocumentAsync.mockResolvedValue(selectedWebFile('plan.mht'));
  const freshPreview = {
    ...preview,
    importableCount: 1,
    snapshotAt: '2026-11-12T12:00:00.000Z',
    snapshotAgeMs: 23 * 60 * 60 * 1000,
    isSnapshotStale: false,
  };
  const stalePreview = {
    ...freshPreview,
    snapshotAt: '2026-11-11T10:00:00.000Z',
    snapshotAgeMs: 25 * 60 * 60 * 1000,
    isSnapshotStale: true,
  };
  mockPreviewImport.mockResolvedValueOnce(freshPreview).mockResolvedValue(stalePreview);
  mockImportSchedule.mockResolvedValue({
    importedCount: 1,
    insertedCount: 1,
    updatedCount: 0,
    skippedWarningCount: 0,
    skippedPastCount: 0,
    skippedInvalidCount: 0,
    skippedCount: 0,
  });
  const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const confirmSpy = jest.fn<(message: string) => boolean>().mockReturnValue(true);
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { confirm: confirmSpy },
  });

  try {
    const screen = await openImportScreen();
    await fireEvent.press(screen.getByTestId('choose-import-file-button'));
    await fireEvent.press(screen.getByTestId('preview-import-file-button'));
    await fireEvent.press(await screen.findByTestId('confirm-import-button'));

    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining(
      'Achtung: Der Snapshot ist inzwischen älter als 24 Stunden. Prüfe eine aktuelle Datei oder bestätige ausdrücklich den Import dieser veralteten Vorschau.',
    ));
    await waitFor(() => expect(mockImportSchedule).toHaveBeenCalledWith({
      data: 'MIME-Version: 1.0\n',
      params: {
        startDate: '2026-11-12',
        endDate: '2026-11-12',
        confirmStaleSnapshot: true,
      },
    }));
  } finally {
    if (originalWindowDescriptor) {
      Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  }
});

test('verwirft den Import auf iOS, wenn die Veraltungswarnung abgebrochen wird', async () => {
  setPlatformOS('ios');
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  const freshPreview = {
    ...preview,
    importableCount: 1,
    snapshotAt: '2026-11-12T12:00:00.000Z',
    snapshotAgeMs: 23 * 60 * 60 * 1000,
    isSnapshotStale: false,
  };
  const stalePreview = {
    ...freshPreview,
    snapshotAt: '2026-11-11T10:00:00.000Z',
    snapshotAgeMs: 25 * 60 * 60 * 1000,
    isSnapshotStale: true,
  };
  mockPreviewImport.mockResolvedValueOnce(freshPreview).mockResolvedValue(stalePreview);
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});

  try {
    const screen = await openImportScreen();
    await fireEvent.press(screen.getByTestId('choose-import-file-button'));
    await fireEvent.press(screen.getByTestId('preview-import-file-button'));
    await fireEvent.press(await screen.findByTestId('confirm-import-button'));

    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));
    expect(alertSpy).toHaveBeenCalledWith(
      'Veralteten Spielplan importieren?',
      expect.stringContaining('Achtung: Der Snapshot ist inzwischen älter als 24 Stunden.'),
      expect.any(Array),
    );
    expect(await screen.findByTestId('snapshot-age-warning')).toBeTruthy();
    const buttons = alertSpy.mock.calls[0]?.[2] ?? [];
    expect(buttons.map((button) => button.text)).toContain('Abbrechen');
    buttons.find((button) => button.text === 'Abbrechen')?.onPress?.();

    expect(mockImportSchedule).not.toHaveBeenCalled();
    expect(screen.getByText('plan.mht')).toBeTruthy();
    expect(screen.getByText('Prüfergebnis')).toBeTruthy();
  } finally {
    alertSpy.mockRestore();
  }
});

test('behält auf Android Datei und Prüfergebnis nach abgelehnter Veraltungswarnung', async () => {
  setPlatformOS('android');
  mockGetDocumentAsync
    .mockResolvedValueOnce(selectedFile('plan.mht'))
    .mockResolvedValueOnce(selectedFile('current-plan.mht'));
  const freshPreview = {
    ...preview,
    importableCount: 1,
    snapshotAt: '2026-11-12T12:00:00.000Z',
    snapshotAgeMs: 23 * 60 * 60 * 1000,
    isSnapshotStale: false,
  };
  const stalePreview = {
    ...freshPreview,
    snapshotAt: '2026-11-11T10:00:00.000Z',
    snapshotAgeMs: 25 * 60 * 60 * 1000,
    isSnapshotStale: true,
  };
  mockPreviewImport
    .mockResolvedValueOnce(freshPreview)
    .mockResolvedValueOnce(stalePreview)
    .mockResolvedValue(freshPreview);
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});

  try {
    const screen = await openImportScreen();
    await fireEvent.press(screen.getByTestId('choose-import-file-button'));
    await fireEvent.press(screen.getByTestId('preview-import-file-button'));
    await fireEvent.press(await screen.findByTestId('confirm-import-button'));

    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));
    expect(alertSpy).toHaveBeenCalledWith(
      'Veralteten Spielplan importieren?',
      expect.stringContaining('Achtung: Der Snapshot ist inzwischen älter als 24 Stunden.'),
      expect.any(Array),
    );
    expect(await screen.findByTestId('snapshot-age-warning')).toBeTruthy();

    const buttons = alertSpy.mock.calls[0]?.[2] ?? [];
    expect(buttons.map((button) => button.text)).toEqual(['Abbrechen', 'Importieren']);
    await act(async () => {
      buttons.find((button) => button.text === 'Abbrechen')?.onPress?.();
    });
    expect(mockImportSchedule).not.toHaveBeenCalled();
    expect(screen.getByText('plan.mht')).toBeTruthy();
    expect(screen.getByText('Prüfergebnis')).toBeTruthy();
    expect(screen.getByTestId('snapshot-age-warning')).toBeTruthy();
    expect(screen.getByTestId('confirm-import-button')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('choose-import-file-button'));
    expect(screen.getByText('current-plan.mht')).toBeTruthy();
    expect(screen.queryByText('plan.mht')).toBeNull();
    expect(screen.queryByTestId('snapshot-age-warning')).toBeNull();

    await fireEvent.press(screen.getByTestId('preview-import-file-button'));
    await waitFor(() => expect(screen.getByTestId('confirm-import-button')).toBeTruthy());
    expect(screen.queryByTestId('snapshot-age-warning')).toBeNull();
    expect(mockPreviewImport).toHaveBeenCalledTimes(3);
    expect(mockImportSchedule).not.toHaveBeenCalled();
  } finally {
    alertSpy.mockRestore();
  }
});

test('verwirft den Import im Web, wenn die Veraltungswarnung abgelehnt wird', async () => {
  setPlatformOS('web');
  mockGetDocumentAsync.mockResolvedValue(selectedWebFile('plan.mht'));
  const freshPreview = {
    ...preview,
    importableCount: 1,
    snapshotAt: '2026-11-12T12:00:00.000Z',
    snapshotAgeMs: 23 * 60 * 60 * 1000,
    isSnapshotStale: false,
  };
  const stalePreview = {
    ...freshPreview,
    snapshotAt: '2026-11-11T10:00:00.000Z',
    snapshotAgeMs: 25 * 60 * 60 * 1000,
    isSnapshotStale: true,
  };
  mockPreviewImport.mockResolvedValueOnce(freshPreview).mockResolvedValue(stalePreview);
  const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const confirmSpy = jest.fn<(message: string) => boolean>().mockReturnValue(false);
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { confirm: confirmSpy },
  });

  try {
    const screen = await openImportScreen();
    await fireEvent.press(screen.getByTestId('choose-import-file-button'));
    await fireEvent.press(screen.getByTestId('preview-import-file-button'));
    await fireEvent.press(await screen.findByTestId('confirm-import-button'));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1));
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining(
      'Achtung: Der Snapshot ist inzwischen älter als 24 Stunden.',
    ));
    expect(await screen.findByTestId('snapshot-age-warning')).toBeTruthy();
    expect(mockImportSchedule).not.toHaveBeenCalled();
    expect(screen.getByText('plan.mht')).toBeTruthy();
    expect(screen.getByText('Prüfergebnis')).toBeTruthy();
  } finally {
    if (originalWindowDescriptor) {
      Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  }
});

test('meldet ein unbekanntes Snapshot-Alter, ohne es als veraltet auszugeben', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  mockPreviewImport.mockResolvedValue({
    ...preview,
    snapshotAt: null,
    snapshotAgeMs: null,
    isSnapshotStale: false,
  });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));

  expect(await screen.findByTestId('snapshot-age-warning')).toBeTruthy();
  expect(screen.getByText('Das Alter des Spielplans ist nicht bestimmbar. Prüfe die Datei vor dem Import.')).toBeTruthy();
  expect(screen.getByText('Alter nicht bestimmbar', { exact: false })).toBeTruthy();
});

test('zeigt geänderte Zeiten und Turnierdetails, aber keine Änderungen für neue oder gleiche Termine', async () => {
  setPlatformOS('android');
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  mockPreviewImport.mockResolvedValue({
    ...preview,
    importableCount: 3,
    newCount: 1,
    updateCount: 2,
    events: [
      {
        id: 'new-event',
        title: 'Neuer Termin',
        startTime: '2026-11-12T18:00:00.000Z',
        endTime: '2026-11-12T20:00:00.000Z',
        previousTitle: null,
        previousGameMode: null,
        previousTeamFormat: null,
        previousTournamentType: null,
        previousCategory: null,
        previousStartTime: null,
        previousEndTime: null,
        gameMode: 'Battle Royale',
        teamFormat: 'Solo',
        tournamentType: 'Cash Cup',
        category: 'Turnier',
        warnings: [],
        willUpdate: false,
      },
      {
        id: 'same-event',
        title: 'Unveränderter Termin',
        startTime: '2026-11-12T18:00:00.000Z',
        endTime: '2026-11-12T20:00:00.000Z',
        previousTitle: null,
        previousGameMode: null,
        previousTeamFormat: null,
        previousTournamentType: null,
        previousCategory: null,
        previousStartTime: null,
        previousEndTime: null,
        gameMode: 'Battle Royale',
        teamFormat: 'Solo',
        tournamentType: 'Cash Cup',
        category: 'Turnier',
        warnings: [],
        willUpdate: true,
      },
      {
        id: 'changed-event',
        title: 'Termin mit Zeitänderung',
        startTime: '2026-11-12T18:00:00.000Z',
        endTime: '2026-11-12T20:00:00.000Z',
        previousTitle: 'Alter Titel',
        previousGameMode: 'Reload',
        previousTeamFormat: 'Duos',
        previousTournamentType: 'FNCS',
        previousCategory: 'Liga',
        previousGameRuleset: 'Unranked',
        previousTournamentSeries: 'FNCS 2025',
        previousStartTime: '2026-11-12T17:00:00.000Z',
        previousEndTime: '2026-11-12T21:00:00.000Z',
        gameMode: 'Battle Royale',
        gameRuleset: 'Ranked',
        tournamentSeries: 'FNCS',
        teamFormat: 'Solo',
        tournamentType: 'Cash Cup',
        category: 'Turnier',
        warnings: ['Die Turnierzuordnung muss geprüft werden.'],
        reviewNotes: ['Kategorie nicht erkannt; Standardwert „Turnier“ wurde gesetzt.'],
        willUpdate: true,
      },
    ],
  });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));

  expect(await screen.findByTestId('event-time-changes-changed-event')).toBeTruthy();
  expect(screen.getByText(/Start 12\.11\.2026, 18:00 → 12\.11\.2026, 19:00/)).toBeTruthy();
  expect(screen.getByText(/Ende 12\.11\.2026, 22:00 → 12\.11\.2026, 21:00/)).toBeTruthy();
  expect(screen.queryByTestId('event-time-changes-new-event')).toBeNull();
  expect(screen.queryByTestId('event-time-changes-same-event')).toBeNull();
  expect(screen.getByTestId('event-detail-changes-changed-event')).toBeTruthy();
  expect(screen.getByText(/Titel „Alter Titel“ → „Termin mit Zeitänderung“/)).toBeTruthy();
  expect(screen.getByText(/Spielformat Duos → Solo/)).toBeTruthy();
  expect(screen.getByText(/Spielmodus Reload → Battle Royale/)).toBeTruthy();
  expect(screen.getByText(/Turniertyp FNCS → Cash Cup/)).toBeTruthy();
  expect(screen.getByText(/Kategorie Liga → Turnier/)).toBeTruthy();
  expect(screen.queryByTestId('event-detail-changes-new-event')).toBeNull();
  expect(screen.queryByTestId('event-detail-changes-same-event')).toBeNull();
  expect(screen.getByTestId('event-title-changed-event').props).toMatchObject({
    accessible: true,
    accessibilityRole: 'text',
    accessibilityLabel: 'Termin: Termin mit Zeitänderung',
  });
  expect(screen.getByTestId('event-meta-changed-event').props.accessibilityLabel)
    .toBe('Region: EU. Beginn: 12.11.2026, 19:00 Uhr. Spielformat: Solo. Regelwerk: Ranked. Turnierserie: FNCS.');
  expect(screen.getByTestId('event-detail-changes-changed-event').props.accessibilityLabel)
    .toBe('Geänderte Angaben für Termin mit Zeitänderung. Titel: vorher Alter Titel. Jetzt Termin mit Zeitänderung. Spielformat: vorher Duos. Jetzt Solo. Spielmodus: vorher Reload. Jetzt Battle Royale. Regelwerk: vorher Unranked. Jetzt Ranked. Turnierserie: vorher FNCS 2025. Jetzt FNCS. Turniertyp: vorher FNCS. Jetzt Cash Cup. Kategorie: vorher Liga. Jetzt Turnier.');
  expect(screen.getByTestId('event-time-changes-changed-event').props.accessibilityLabel)
    .toBe('Geänderte Zeiten für Termin mit Zeitänderung. Startzeit: vorher 12.11.2026, 18:00 Uhr. Jetzt 12.11.2026, 19:00 Uhr. Endzeit: vorher 12.11.2026, 22:00 Uhr. Jetzt 12.11.2026, 21:00 Uhr.');
  expect(screen.getByTestId('event-notes-changed-event').props.accessibilityLabel)
    .toBe('Hinweise für Termin mit Zeitänderung. Warnungen: Die Turnierzuordnung muss geprüft werden. Hinweise zu automatisch gesetzten Standardwerten: Kategorie nicht erkannt; Standardwert „Turnier“ wurde gesetzt.');
  expect(screen.getByTestId('event-state-changed-event').props.accessibilityLabel)
    .toBe('Importstatus für Termin mit Zeitänderung: Prüfen.');
  expect(screen.queryByTestId('event-notes-new-event')).toBeNull();
  expect(screen.queryByTestId('event-notes-same-event')).toBeNull();
});

test('zeigt auch geänderte Termine außerhalb der ersten zwanzig Vorschauzeilen', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  mockPreviewImport.mockResolvedValue({
    ...preview,
    importableCount: 21,
    events: [
      ...Array.from({ length: 20 }, (_, index) => ({
        id: `event-${index + 1}`,
        title: `Turnier ${index + 1}`,
        startTime: '2026-11-12T18:00:00.000Z',
        endTime: '2026-11-12T20:00:00.000Z',
        previousTitle: null,
        previousGameMode: null,
        previousTeamFormat: null,
        previousTournamentType: null,
        previousCategory: null,
        previousStartTime: null,
        previousEndTime: null,
        gameMode: 'Battle Royale',
        teamFormat: 'Solo',
        tournamentType: 'Cash Cup',
        category: 'Turnier',
        warnings: [],
        willUpdate: false,
      })),
      {
        id: 'changed-outside-limit',
        title: 'Turnier mit geänderter Kategorie',
        startTime: '2026-11-12T18:00:00.000Z',
        endTime: '2026-11-12T20:00:00.000Z',
        previousTitle: null,
        previousGameMode: null,
        previousTeamFormat: null,
        previousTournamentType: null,
        previousCategory: 'Liga',
        previousStartTime: null,
        previousEndTime: null,
        gameMode: 'Battle Royale',
        teamFormat: 'Solo',
        tournamentType: 'Cash Cup',
        category: 'Turnier',
        warnings: [],
        willUpdate: true,
      },
    ],
  });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));

  expect(await screen.findByTestId('event-detail-changes-changed-outside-limit')).toBeTruthy();
  expect(screen.getByText(/Kategorie Liga → Turnier/)).toBeTruthy();
  expect(screen.queryByText(/weitere Termine ohne Warnung/)).toBeNull();
});

test.each(['ios', 'android'])(
  'sagt den Vorschauterminfilter mit verständlichen Screenreader-Angaben auf %s an',
  async (platformOS) => {
    setPlatformOS(platformOS);
    mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
    const unchangedEvent = {
      id: 'unchanged-event',
      title: 'Unveränderter Termin',
      startTime: '2026-11-12T18:00:00.000Z',
      endTime: '2026-11-12T20:00:00.000Z',
      previousTitle: null,
      previousGameMode: null,
      previousTeamFormat: null,
      previousTournamentType: null,
      previousCategory: null,
      previousStartTime: null,
      previousEndTime: null,
      gameMode: 'Battle Royale',
      teamFormat: 'Solo',
      tournamentType: 'Cash Cup',
      category: 'Turnier',
      warnings: [],
      willUpdate: true,
    };
    const changedEvents = [
      { id: 'changed-start', title: 'Startzeit geändert', previousStartTime: '2026-11-12T17:00:00.000Z' },
      { id: 'changed-end', title: 'Endzeit geändert', previousEndTime: '2026-11-12T21:00:00.000Z' },
      { id: 'changed-title', title: 'Titel geändert', previousTitle: 'Alter Titel' },
      { id: 'changed-mode', title: 'Spielmodus geändert', previousGameMode: 'Reload' },
      { id: 'changed-format', title: 'Spielformat geändert', previousTeamFormat: 'Duos' },
      { id: 'changed-type', title: 'Turniertyp geändert', previousTournamentType: 'FNCS' },
      { id: 'changed-category', title: 'Kategorie geändert', previousCategory: 'Liga' },
    ].map((change) => ({ ...unchangedEvent, ...change }));
    mockPreviewImport.mockResolvedValue({
      ...preview,
      importableCount: 8,
      updateCount: 8,
      events: [unchangedEvent, ...changedEvents],
    });
    const screen = await openImportScreen();

    await fireEvent.press(screen.getByTestId('choose-import-file-button'));
    await fireEvent.press(screen.getByTestId('preview-import-file-button'));

    expect(await screen.findByText('Vorschautermine')).toBeTruthy();
    const countSummary = screen.getByTestId('import-event-count-summary');
    expect(countSummary.props.accessibilityRole).toBe('text');
    expect(countSummary.props.accessibilityLabel).toBe('8 Termine insgesamt. Davon 7 geändert.');
    expect(countSummary.props.children.join('')).toBe('8 Termine · 7 geändert');
    expect(screen.getByText('Unveränderter Termin')).toBeTruthy();
    const allFilter = screen.getByTestId('import-event-filter-all');
    const changedFilter = screen.getByTestId('import-event-filter-changed');
    expect(allFilter.props.accessibilityRole).toBe('button');
    expect(allFilter.props.accessibilityLabel).toBe('Alle Vorschautermine: 8');
    expect(allFilter.props.accessibilityState.selected).toBe(true);
    expect(changedFilter.props.accessibilityRole).toBe('button');
    expect(changedFilter.props.accessibilityLabel).toBe('Nur geänderte Termine: 7');
    expect(changedFilter.props.accessibilityState.selected).toBe(false);
    expect(screen.getByText('Alle (8)')).toBeTruthy();
    expect(screen.getByText('Geändert (7)')).toBeTruthy();

    await fireEvent.press(changedFilter);

    expect(screen.getByTestId('import-event-filter-changed').props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId('import-event-filter-all').props.accessibilityState.selected).toBe(false);
    expect(screen.getByTestId('import-event-count-summary').props.accessibilityLabel)
      .toBe('8 Termine insgesamt. Davon 7 geändert.');
    expect(screen.getByTestId('import-event-count-summary').props.children.join(''))
      .toBe('8 Termine · 7 geändert');
    expect(screen.queryByText('Unveränderter Termin')).toBeNull();
    for (const event of changedEvents) {
      expect(screen.getByText(event.title)).toBeTruthy();
    }

    await fireEvent.press(screen.getByTestId('import-event-filter-all'));
    expect(screen.getByTestId('import-event-filter-all').props.accessibilityState.selected).toBe(true);
    expect(screen.getByText('Unveränderter Termin')).toBeTruthy();
  },
);

test('aktualisiert Änderungsfilter und Vorschauzahlen nach einem Datumswechsel', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  const makeEvent = (
    id: string,
    title: string,
    previousTitle: string | null,
    previousGameRuleset: string | null = null,
    previousTournamentSeries: string | null = null,
  ) => ({
    id,
    title,
    startTime: '2026-11-15T18:00:00.000Z',
    endTime: '2026-11-15T20:00:00.000Z',
    previousTitle,
    previousGameRuleset,
    previousTournamentSeries,
    previousGameMode: null,
    previousTeamFormat: null,
    previousTournamentType: null,
    previousCategory: null,
    previousStartTime: null,
    previousEndTime: null,
    gameMode: 'Battle Royale',
    gameRuleset: 'Ranked',
    tournamentSeries: 'FNCS',
    teamFormat: 'Solo',
    tournamentType: 'Cash Cup',
    category: 'Turnier',
    warnings: [],
    willUpdate: previousTitle !== null || previousGameRuleset !== null || previousTournamentSeries !== null,
  });
  mockPreviewImport.mockImplementation(async ({ params }: { params?: { startDate?: string; endDate?: string } }) => {
    if (params?.startDate === '2026-11-15') {
      return {
        ...preview,
        startDate: params.startDate,
        endDate: params.endDate,
        importableCount: 6,
        newCount: 4,
        updateCount: 2,
        warningCount: 1,
        events: [
          makeEvent('new-changed-one', 'Neuer geänderter Termin 1', 'Alter Titel 1'),
          makeEvent('new-unchanged', 'Neuer unveränderter Termin', null),
          makeEvent('new-changed-two', 'Neuer geänderter Termin 2', 'Alter Titel 2'),
          makeEvent('new-ruleset-change', 'Regelwerk geändert', null, 'Unranked'),
          makeEvent('new-series-change', 'Turnierserie geändert', null, null, 'FNCS 2025'),
        ],
      };
    }

    return {
      ...preview,
      importableCount: 8,
      newCount: 5,
      updateCount: 3,
      warningCount: 2,
      events: [
        makeEvent('old-changed', 'Alter geänderter Termin', 'Früherer Titel'),
        makeEvent('old-unchanged', 'Alter unveränderter Termin', null),
      ],
    };
  });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));
  await fireEvent.press(screen.getByTestId('import-event-filter-changed'));

  expect(screen.getByText('Alter geänderter Termin')).toBeTruthy();
  expect(screen.getByText('8 Termine importieren')).toBeTruthy();

  await fireEvent.changeText(screen.getByTestId('import-start-date'), '15.11.2026');
  await fireEvent.changeText(screen.getByTestId('import-end-date'), '15.11.2026');
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));

  await waitFor(() => {
    expect(screen.getByTestId('import-event-count-summary').props.accessibilityLabel)
      .toBe('5 Termine insgesamt. Davon 4 geändert.');
  });
  expect(mockPreviewImport).toHaveBeenLastCalledWith({
    data: 'MIME-Version: 1.0\n',
    params: { startDate: '2026-11-15', endDate: '2026-11-15' },
  });
  expect(screen.queryByText('Alter geänderter Termin')).toBeNull();
  expect(screen.queryByText('Alter unveränderter Termin')).toBeNull();
  expect(screen.getByText('Neuer geänderter Termin 1')).toBeTruthy();
  expect(screen.getByText('Neuer geänderter Termin 2')).toBeTruthy();
  expect(screen.getByText('Regelwerk geändert')).toBeTruthy();
  expect(screen.getByText('Turnierserie geändert')).toBeTruthy();
  expect(screen.getByText(/Regelwerk Unranked → Ranked/)).toBeTruthy();
  expect(screen.getByText(/Turnierserie FNCS 2025 → FNCS/)).toBeTruthy();
  expect(screen.queryByText('Neuer unveränderter Termin')).toBeNull();
  expect(screen.getByText('Alle (5)')).toBeTruthy();
  expect(screen.getByText('Geändert (4)')).toBeTruthy();
  expect(screen.getByTestId('import-event-filter-changed').props.accessibilityLabel)
    .toBe('Nur geänderte Termine: 4');
  expect(screen.getByText('6 Termine importieren')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('import-event-filter-all'));
  expect(screen.getByText('Neuer unveränderter Termin')).toBeTruthy();
  expect(screen.getByTestId('import-event-count-summary').props.accessibilityLabel)
    .toBe('5 Termine insgesamt. Davon 4 geändert.');
  expect(screen.getByText('6 Termine importieren')).toBeTruthy();
});

test('meldet einen Abbruch verständlich und lässt die Auswahl erneut zu', async () => {
  mockGetDocumentAsync.mockResolvedValue({ canceled: true, assets: null });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));

  expect(await screen.findByText(
    'Dateiauswahl abgebrochen. Du kannst jederzeit erneut eine Datei auswählen.',
  )).toBeTruthy();
  expect(screen.getByTestId('choose-import-file-button').props.accessibilityState.disabled).not.toBe(true);
});

test.each([
  ['falscher Dateityp', selectedFile('plan.pdf'), 'Bitte wähle eine MHT-, MHTML- oder ICS-Datei aus.'],
  ['Datei über 25 MB', selectedFile('plan.mht', 25 * 1024 * 1024 + 1), 'Die Datei ist größer als 25 MB. Bitte wähle eine kleinere Datei aus.'],
])('weist %s mit verständlichem Hinweis zurück', async (_label, selection, message) => {
  mockGetDocumentAsync.mockResolvedValue(selection);
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));

  expect(await screen.findByText(message)).toBeTruthy();
  expect(mockReadFile).not.toHaveBeenCalled();
  expect(screen.getByTestId('choose-import-file-button').props.accessibilityState.disabled).not.toBe(true);
});

test('prüft die Dateigröße über die lokale Datei, wenn die Auswahl keine Größe meldet', async () => {
  setPlatformOS('ios');
  mockNativeFileSize = 25 * 1024 * 1024 + 1;
  mockGetDocumentAsync.mockResolvedValue(selectedFileWithoutSize('plan.mht'));
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));

  expect(await screen.findByText(
    'Die Datei ist größer als 25 MB. Bitte wähle eine kleinere Datei aus.',
  )).toBeTruthy();
  expect(mockReadFile).not.toHaveBeenCalled();
});

test('akzeptiert Dateien bis einschließlich 25 MB', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht', 25 * 1024 * 1024));
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));

  expect(await screen.findByText('plan.mht')).toBeTruthy();
  expect(mockReadFile).toHaveBeenCalledTimes(1);
});

test('zeigt einen verständlichen Hinweis, wenn die Datei fehlt oder nicht lesbar ist', async () => {
  mockGetDocumentAsync.mockResolvedValue(selectedFileWithoutSize('plan.mht'));
  mockNativeFileSize = null;
  mockReadFile.mockRejectedValue(new Error('native filesystem error'));
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));

  expect(await screen.findByText(
    'Die Datei konnte nicht gelesen werden. Bitte prüfe, ob sie noch verfügbar ist, und wähle sie erneut aus.',
  )).toBeTruthy();
  expect(screen.getByTestId('choose-import-file-button').props.accessibilityState.disabled).not.toBe(true);
});

test('liest native Dateien auf iOS weiterhin über die File API', async () => {
  setPlatformOS('ios');
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));

  expect(await screen.findByText('plan.mht')).toBeTruthy();
  expect(mockGetDocumentAsync).toHaveBeenCalledWith({
    type: '*/*',
    copyToCacheDirectory: true,
    multiple: false,
  });
  expect(mockReadFile).toHaveBeenCalledTimes(1);
});

test('meldet eine leere Dateiauswahl, ohne den Bildschirm zu blockieren', async () => {
  mockGetDocumentAsync.mockResolvedValue({ canceled: false, assets: [] });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));

  expect(await screen.findByText(
    'Es wurde keine Datei bereitgestellt. Bitte wähle sie erneut aus.',
  )).toBeTruthy();
  expect(screen.getByTestId('choose-import-file-button').props.accessibilityState.disabled).not.toBe(true);
});

test('filtert die Historie inklusive Grenztagen und erklärt ausgeschlossene alte Einträge', async () => {
  const matchingEntry = {
    id: 30,
    importedAt: '2026-11-14T12:00:00.000Z',
    adminUserId: '2d81b842-8d9c-4de3-8411-6787a91e68e9',
    adminEmail: 'admin@example.org',
    sourceHint: 'fortnite.com',
    startDate: '2026-11-12',
    endDate: '2026-11-18',
    insertedCount: 2,
    updatedCount: 1,
    skippedCount: 0,
  };
  const laterEntry = { ...matchingEntry, id: 31, startDate: '2026-11-19', endDate: '2026-11-20' };
  const legacyEntry = { ...matchingEntry, id: 32, startDate: null, endDate: null };
  mockImportHistory.mockImplementation((params?: { startDate: string; endDate: string }) => ({
    data: {
      entries: params
        ? [matchingEntry, laterEntry, legacyEntry].filter((entry) =>
          entry.startDate !== null
          && entry.endDate !== null
          && entry.startDate <= params.endDate
          && entry.endDate >= params.startDate)
        : [matchingEntry, laterEntry, legacyEntry],
    },
    isLoading: false,
    isError: false,
  }));

  const screen = await openImportScreen();
  expect(screen.getByTestId('import-history-date-32')).toBeTruthy();
  expect(screen.queryByTestId('import-history-period-32')).toBeNull();

  await fireEvent.changeText(screen.getByTestId('import-history-start-date-input'), '18.11.2026');
  await fireEvent.changeText(screen.getByTestId('import-history-end-date-input'), '18.11.2026');
  await fireEvent.press(screen.getByTestId('apply-import-history-filter'));

  expect(mockImportHistory).toHaveBeenLastCalledWith(
    { startDate: '2026-11-18', endDate: '2026-11-18' },
    expect.objectContaining({
      query: expect.objectContaining({ enabled: true, retry: false }),
      request: { headers: { Authorization: 'Bearer test-token' } },
    }),
  );
  expect(screen.getByTestId('import-history-period-30')).toBeTruthy();
  expect(screen.queryByTestId('import-history-date-31')).toBeNull();
  expect(screen.queryByTestId('import-history-date-32')).toBeNull();
  expect(screen.getByTestId('import-history-legacy-filter-note')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('clear-import-history-filter'));
  expect(mockImportHistory).toHaveBeenLastCalledWith(
    undefined,
    expect.objectContaining({ query: expect.objectContaining({ enabled: true, retry: false }) }),
  );
  expect(screen.getByTestId('import-history-date-32')).toBeTruthy();
  expect(screen.queryByTestId('import-history-legacy-filter-note')).toBeNull();
});

test.each(['android', 'ios'])(
  'liest Quelle und Importzeit auf %s verständlich und in Reihenfolge',
  async (platform) => {
    setPlatformOS(platform);
    mockImportHistory.mockReturnValue({
      data: {
        entries: [
          {
            id: 23,
            importedAt: '2026-11-11T12:00:00.000Z',
            adminUserId: '2d81b842-8d9c-4de3-8411-6787a91e68e9',
            adminEmail: 'admin@example.org',
            sourceHint: 'fortnite.com',
            startDate: null,
            endDate: null,
            insertedCount: 1,
            updatedCount: 0,
            skippedCount: 0,
          },
          {
            id: 24,
            importedAt: '2026-11-12T12:00:00.000Z',
            adminUserId: '2d81b842-8d9c-4de3-8411-6787a91e68e9',
            adminEmail: 'admin@example.org',
            sourceHint: null,
            startDate: null,
            endDate: null,
            insertedCount: 0,
            updatedCount: 0,
            skippedCount: 0,
          },
        ],
      },
      isLoading: false,
      isError: false,
    });

    const screen = await openImportScreen();
    const timestamp = screen.getByTestId('import-history-date-23');
    const source = screen.getByTestId('import-history-source-23');
    expect(timestamp.props).toMatchObject({
      accessible: true,
      accessibilityRole: 'text',
      accessibilityLabel: 'Importzeitpunkt: 11.11.2026, 13:00 Uhr',
    });
    expect(source.props).toMatchObject({
      accessible: true,
      accessibilityRole: 'text',
      accessibilityLabel: 'Importquelle: \u2068fortnite.com\u2069',
    });
    expect(timestamp.parent).toBe(source.parent);
    expect(timestamp.parent?.children.indexOf(timestamp)).toBeLessThan(
      timestamp.parent?.children.indexOf(source) ?? -1,
    );
    expect(screen.getByText('fortnite.com')).toBeTruthy();

    expect(screen.getByTestId('import-history-date-24').props.accessibilityLabel).toBe(
      'Importzeitpunkt: 12.11.2026, 13:00 Uhr',
    );
    const missingSource = screen.getByTestId('import-history-source-24');
    expect(missingSource.props).toMatchObject({
      accessible: true,
      accessibilityRole: 'text',
      accessibilityLabel: 'Importquelle: nicht angegeben',
    });
    expect(missingSource.props.accessibilityLabel).not.toMatch(/Fehler|fehlend/i);
    expect(screen.getByText('Quelle nicht angegeben')).toBeTruthy();
  },
);

test.each(['android', 'ios'])(
  'zeigt lange Importquellen auf %s vollständig und getrennt vom Datum',
  async (platform) => {
    setPlatformOS(platform);
    const longSource = `${'a'.repeat(63)}.${'b'.repeat(63)}.example`;
    mockImportHistory.mockReturnValue({
      data: {
        entries: [{
          id: 25,
          importedAt: '2026-11-11T12:00:00.000Z',
          adminUserId: '2d81b842-8d9c-4de3-8411-6787a91e68e9',
          adminEmail: 'admin@example.org',
          sourceHint: longSource,
          startDate: null,
          endDate: null,
          insertedCount: 0,
          updatedCount: 0,
          skippedCount: 0,
        }],
      },
      isLoading: false,
      isError: false,
    });

    const screen = await openImportScreen();
    const timestamp = screen.getByTestId('import-history-date-25');
    const source = screen.getByTestId('import-history-source-25');
    expect(source.props.children).toBe(longSource);
    expect(source.props.numberOfLines).toBeUndefined();
    expect(source.props.allowFontScaling).toBe(true);
    expect(source.props.accessibilityLabel).toBe(`Importquelle: \u2068${longSource}\u2069`);
    expect(source.props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ writingDirection: 'auto' })]),
    );
    expect(timestamp.props.allowFontScaling).toBe(true);
    expect(timestamp.parent).toBe(source.parent);
    expect(source.parent?.props.style).toMatchObject({
      flexDirection: 'column',
      alignItems: 'stretch',
    });
    expect(timestamp.parent?.children.indexOf(timestamp)).toBeLessThan(
      timestamp.parent?.children.indexOf(source) ?? -1,
    );
  },
);

test.each(['android', 'ios'])(
  'zeigt übersprungene Kartendetails auf kleinen %s-Bildschirmen getrennt und mitskalierbar',
  async (platform) => {
    setPlatformOS(platform);
    const compactDimensions = { width: 320, height: 480, scale: 1, fontScale: 2 };
    Dimensions.set({
      window: compactDimensions,
      screen: compactDimensions,
    });
    mockImportHistory.mockReturnValue({
      data: {
        entries: [{
          id: 19,
          importedAt: '2026-11-11T12:00:00.000Z',
          adminUserId: '2d81b842-8d9c-4de3-8411-6787a91e68e9',
          adminEmail: 'admin@example.org',
          sourceHint: 'fortnite.com',
          startDate: '2026-11-10',
          endDate: '2026-11-20',
          insertedCount: 2,
          updatedCount: 1,
          skippedCount: 4,
          skippedWarningCount: 2,
          skippedPastCount: 1,
          skippedInvalidCount: 1,
          skippedCards: [{
            id: 'epic:warning-cup:round-2',
            title: 'Battle Royale Duos Cash Cup',
            reason: 'Zuordnung manuell prüfen',
          }],
        }],
      },
      isLoading: false,
      isError: false,
    });
    const screen = await openImportScreen();

    expect(Dimensions.get('window')).toEqual(compactDimensions);
    const scrollView = screen.getByTestId('admin-import-screen-scroll-view');
    expect(scrollView.props.scrollEnabled).not.toBe(false);
    expect(StyleSheet.flatten(scrollView.props.contentContainerStyle)).toMatchObject({
      paddingHorizontal: 20,
    });
    expect(screen.getByTestId('admin-import-history')).toBeTruthy();
    expect(screen.getByText('Admin: admin@example.org')).toBeTruthy();
    expect(screen.getByText('fortnite.com')).toBeTruthy();
    expect(screen.getByTestId('import-history-period-19').props.allowFontScaling).toBe(true);
    expect(screen.getByText('Zeitraum: 10.11.2026 – 20.11.2026')).toBeTruthy();
    const totalCounts = screen.getByText('2 neu · 1 aktualisiert · 4 übersprungen');
    expect(totalCounts.props.allowFontScaling).toBe(true);
    for (const reason of [
      'Unklare Zuordnung: 2',
      'Vergangene Termine: 1',
      'Fehlerhafte Karten: 1',
    ]) {
      const reasonText = screen.getByText(reason);
      expect(reasonText.props.allowFontScaling).toBe(true);
      expect(reasonText.props.numberOfLines).toBeUndefined();
    }
    expect(screen.getByTestId('import-history-counts-19').props).toMatchObject({
      accessible: true,
      accessibilityRole: 'text',
      accessibilityLabel: 'Neu: 2. Aktualisiert: 1. Übersprungen insgesamt: 4. Unklare Zuordnung: 2. Vergangene Termine: 1. Fehlerhafte Karten: 1.',
    });
    const skippedCards = screen.getByTestId('import-history-skipped-cards-19');
    expect(skippedCards).toBeTruthy();
    expect(skippedCards.props.accessibilityLabel).toBeUndefined();
    const title = screen.getByTestId('import-history-skipped-card-title-19-0');
    const identifier = screen.getByTestId('import-history-skipped-card-id-19-0');
    const reason = screen.getByTestId('import-history-skipped-card-reason-19-0');
    expect(title.props).toMatchObject({
      accessible: true,
      accessibilityRole: 'text',
      accessibilityLabel: 'Titel: Battle Royale Duos Cash Cup',
      allowFontScaling: true,
      children: 'Battle Royale Duos Cash Cup',
    });
    expect(identifier.props).toMatchObject({
      accessible: true,
      accessibilityRole: 'text',
      accessibilityLabel: 'Kennung: epic:warning-cup:round-2',
      allowFontScaling: true,
      children: ['Kennung: ', 'epic:warning-cup:round-2'],
    });
    expect(reason.props).toMatchObject({
      accessible: true,
      accessibilityRole: 'text',
      accessibilityLabel: 'Prüfgrund: Zuordnung manuell prüfen',
      allowFontScaling: true,
      children: ['Prüfgrund: ', 'Zuordnung manuell prüfen'],
    });
    expect(title.parent).toBe(identifier.parent);
    expect(identifier.parent).toBe(reason.parent);
    expect(title.parent?.props.accessible).not.toBe(true);
    expect(title.parent?.children.indexOf(title)).toBeLessThan(
      title.parent?.children.indexOf(identifier) ?? -1,
    );
    expect(identifier.parent?.children.indexOf(identifier)).toBeLessThan(
      identifier.parent?.children.indexOf(reason) ?? -1,
    );
    for (const detail of [title, identifier, reason]) {
      expect(detail.props.numberOfLines).toBeUndefined();
      expect(StyleSheet.flatten(detail.props.style).flexShrink).toBe(1);
    }
  },
);

test('zeigt bei älteren Historieneinträgen weiterhin die Gesamtzahl ohne erfundene Aufschlüsselung', async () => {
  mockImportHistory.mockReturnValue({
    data: {
      entries: [{
        id: 20,
        importedAt: '2026-11-10T12:00:00.000Z',
        adminUserId: '2d81b842-8d9c-4de3-8411-6787a91e68e9',
        adminEmail: 'admin@example.org',
        sourceHint: null,
        startDate: null,
        endDate: null,
        insertedCount: 1,
        updatedCount: 0,
        skippedCount: 3,
        skippedWarningCount: null,
        skippedPastCount: null,
        skippedInvalidCount: null,
      }],
    },
    isLoading: false,
    isError: false,
  });
  const screen = await openImportScreen();

  expect(screen.getByText('1 neu · 0 aktualisiert · 3 übersprungen')).toBeTruthy();
  const historicalDetail = screen.getByText(
    'Für diesen älteren Eintrag ist keine Aufschlüsselung gespeichert.',
  );
  expect(historicalDetail.props.allowFontScaling).toBe(true);
  expect(historicalDetail.props.numberOfLines).toBeUndefined();
  expect(screen.getByTestId('import-history-counts-20').props).toMatchObject({
    accessible: true,
    accessibilityRole: 'text',
    accessibilityLabel: 'Neu: 1. Aktualisiert: 0. Übersprungen insgesamt: 3. Für diesen älteren Eintrag ist keine Aufschlüsselung gespeichert.',
  });
});

test('exportiert gefilterte Historieneinträge CSV-sicher und lässt alte Zeiträume leer', async () => {
  setPlatformOS('android');
  mockImportHistory.mockReturnValue({
    data: {
      entries: [
        {
          id: 40,
          importedAt: '2026-11-18T12:34:00.000Z',
          adminUserId: 'admin-id',
          adminEmail: 'admin@example.org',
          sourceHint: '=HYPERLINK("https://example.com";"X")',
          startDate: '2026-11-12',
          endDate: '2026-11-18',
          insertedCount: 2,
          updatedCount: 1,
          skippedCount: 3,
          skippedWarningCount: 1,
          skippedPastCount: 1,
          skippedInvalidCount: 1,
        },
        {
          id: 41,
          importedAt: '2026-11-10T09:00:00.000Z',
          adminUserId: 'admin-id',
          adminEmail: 'admin@example.org',
          sourceHint: null,
          startDate: null,
          endDate: null,
          insertedCount: 1,
          updatedCount: 0,
          skippedCount: 2,
          skippedWarningCount: null,
          skippedPastCount: null,
          skippedInvalidCount: null,
        },
      ],
    },
    isLoading: false,
    isError: false,
  });

  const screen = await openImportScreen();
  await fireEvent.press(screen.getByTestId('export-import-history-csv'));

  await waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalledWith(
    expect.stringMatching(/^file:\/\/\/cache\/cupcal-importverlauf-\d+-\d+\.csv$/),
    expect.objectContaining({ mimeType: 'text/csv' }),
  ));
  const csv = mockWriteImportHistoryCsv.mock.calls[0]?.[0] as string;
  expect(csv).toContain('\uFEFF"Importzeitpunkt";"Zeitraum von";"Zeitraum bis";"Quelle";"Neu";"Aktualisiert";"Übersprungen";"Unklare Zuordnung";"Vergangene Termine";"Fehlerhafte Karten"');
  expect(csv).toContain('"2026-11-18T12:34:00.000Z";"2026-11-12";"2026-11-18";"\'=HYPERLINK(""https://example.com"";""X"")";"2";"1";"3";"1";"1";"1"');
  expect(csv).toContain('"2026-11-10T09:00:00.000Z";"";"";"";"1";"0";"2";"";"";""');
});

test('lädt den Importverlauf im Web als CSV-Datei herunter', async () => {
  setPlatformOS('web');
  mockImportHistory.mockReturnValue({
    data: {
      entries: [{
        id: 42,
        importedAt: '2026-11-18T12:34:00.000Z',
        adminUserId: 'admin-id',
        adminEmail: 'admin@example.org',
        sourceHint: 'fortnite.com',
        startDate: '2026-11-12',
        endDate: '2026-11-18',
        insertedCount: 2,
        updatedCount: 1,
        skippedCount: 0,
      }],
    },
    isLoading: false,
    isError: false,
  });

  const link = { href: '', download: '', click: jest.fn(), remove: jest.fn() };
  const mockCreateObjectUrl = jest.fn((_blob: Blob) => 'blob:import-history');
  const mockRevokeObjectUrl = jest.fn();
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const createObjectUrlDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const revokeObjectUrlDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: jest.fn(() => link),
      body: { appendChild: jest.fn() },
    },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { setTimeout: jest.fn() },
  });
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: mockCreateObjectUrl });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: mockRevokeObjectUrl });

  try {
    const screen = await openImportScreen();
    await fireEvent.press(screen.getByTestId('export-import-history-csv'));

    await waitFor(() => expect(link.click).toHaveBeenCalledTimes(1));
    expect(mockCreateObjectUrl).toHaveBeenCalledWith(expect.any(Blob));
    expect(link.href).toBe('blob:import-history');
    expect(link.download).toMatch(/^cupcal-importverlauf-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(link.remove).toHaveBeenCalledTimes(1);
  } finally {
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else Reflect.deleteProperty(globalThis, 'document');
    if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
    else Reflect.deleteProperty(globalThis, 'window');
    if (createObjectUrlDescriptor) Object.defineProperty(URL, 'createObjectURL', createObjectUrlDescriptor);
    else Reflect.deleteProperty(URL, 'createObjectURL');
    if (revokeObjectUrlDescriptor) Object.defineProperty(URL, 'revokeObjectURL', revokeObjectUrlDescriptor);
    else Reflect.deleteProperty(URL, 'revokeObjectURL');
  }
});

test.each(['android', 'ios'])(
  'spricht Nullwerte in der Importhistorie auf %s vollständig und geordnet aus',
  async (platform) => {
    setPlatformOS(platform);
    mockImportHistory.mockReturnValue({
      data: {
        entries: [{
          id: 21,
          importedAt: '2026-11-10T12:00:00.000Z',
          adminUserId: '2d81b842-8d9c-4de3-8411-6787a91e68e9',
          adminEmail: 'admin@example.org',
          sourceHint: 'fortnite.com',
          startDate: null,
          endDate: null,
          insertedCount: 0,
          updatedCount: 0,
          skippedCount: 0,
          skippedWarningCount: 0,
          skippedPastCount: 0,
          skippedInvalidCount: 0,
        }],
      },
      isLoading: false,
      isError: false,
    });

    const screen = await openImportScreen();

    expect(screen.getByTestId('import-history-counts-21').props.accessibilityLabel).toBe(
      'Neu: 0. Aktualisiert: 0. Übersprungen insgesamt: 0. Unklare Zuordnung: 0. Vergangene Termine: 0. Fehlerhafte Karten: 0.',
    );
    expect(screen.getByText('0 neu · 0 aktualisiert · 0 übersprungen')).toBeTruthy();
    expect(screen.getByText('Unklare Zuordnung: 0')).toBeTruthy();
    expect(screen.getByText('Vergangene Termine: 0')).toBeTruthy();
    expect(screen.getByText('Fehlerhafte Karten: 0')).toBeTruthy();
  },
);

test.each(['android', 'ios'])(
  'gliedert große Importzähler auf %s und behält die Reihenfolge aller Gründe',
  async (platform) => {
    setPlatformOS(platform);
    mockImportHistory.mockReturnValue({
      data: {
        entries: [{
          id: 22,
          importedAt: '2026-11-10T12:00:00.000Z',
          adminUserId: '2d81b842-8d9c-4de3-8411-6787a91e68e9',
          adminEmail: 'admin@example.org',
          sourceHint: 'fortnite.com',
          startDate: null,
          endDate: null,
          insertedCount: 1234567,
          updatedCount: 2345678,
          skippedCount: 3456789,
          skippedWarningCount: 1234567,
          skippedPastCount: 2345678,
          skippedInvalidCount: 3456789,
        }],
      },
      isLoading: false,
      isError: false,
    });

    const screen = await openImportScreen();

    expect(screen.getByTestId('import-history-counts-22').props.accessibilityLabel).toBe(
      'Neu: 1.234.567. Aktualisiert: 2.345.678. Übersprungen insgesamt: 3.456.789. Unklare Zuordnung: 1.234.567. Vergangene Termine: 2.345.678. Fehlerhafte Karten: 3.456.789.',
    );
    expect(screen.getByText('1.234.567 neu · 2.345.678 aktualisiert · 3.456.789 übersprungen')).toBeTruthy();
    expect(screen.getByText('Unklare Zuordnung: 1.234.567')).toBeTruthy();
    expect(screen.getByText('Vergangene Termine: 2.345.678')).toBeTruthy();
    expect(screen.getByText('Fehlerhafte Karten: 3.456.789')).toBeTruthy();
  },
);

test('zeigt fehlerhafte Karten getrennt im Importergebnis an', async () => {
  setPlatformOS('android');
  mockGetDocumentAsync.mockResolvedValue(selectedFile('plan.mht'));
  mockPreviewImport.mockResolvedValue({
    ...preview,
    importableCount: 1,
    events: [{
      id: 'event-1',
      title: 'Turnier',
      startTime: '2026-11-12T18:00:00.000Z',
      endTime: '2026-11-12T20:00:00.000Z',
      previousTitle: null,
      previousGameMode: null,
      previousTeamFormat: null,
      previousTournamentType: null,
      previousCategory: null,
      gameMode: 'Battle Royale',
      teamFormat: 'Solo',
      tournamentType: 'Cash Cup',
      category: 'Turnier',
      warnings: [],
      willUpdate: false,
    }],
  });
  mockImportSchedule.mockResolvedValue({
    importedCount: 1,
    insertedCount: 1,
    updatedCount: 0,
    skippedWarningCount: 2,
    skippedPastCount: 3,
    skippedInvalidCount: 4,
    skippedCount: 9,
  });
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
    buttons?.find((button) => button.text === 'Importieren')?.onPress?.();
  });
  const screen = await openImportScreen();

  await fireEvent.press(screen.getByTestId('choose-import-file-button'));
  await fireEvent.press(screen.getByTestId('preview-import-file-button'));
  await fireEvent.press(await screen.findByTestId('confirm-import-button'));

  expect(await screen.findByText(
    '1 Termine gespeichert: 1 neu, 0 aktualisiert. 2 mit unklarer Zuordnung, 3 vergangene Termine und 4 fehlerhafte Karten wurden übersprungen.',
  )).toBeTruthy();
  alertSpy.mockRestore();
});
