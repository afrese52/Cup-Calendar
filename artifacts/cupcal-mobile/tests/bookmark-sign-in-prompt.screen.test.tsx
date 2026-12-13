import React from 'react';
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo, Alert, AppState, Dimensions, Linking, Platform, StyleSheet } from 'react-native';
import type { AppStateStatus } from 'react-native';
import { matchesEventFilter, sampleEvents, toLocalDateKey, type TournamentEvent } from '../data/events';
import { EventCard } from '../components/EventCard';
import CalendarScreen from '../app/(tabs)/index';
import SavedScreen from '../app/(tabs)/saved';
import EventDetailsScreen from '../app/event/[id]';
import { promptAccountSignIn } from '../services/accountSignInPrompt';

const mockContext: { current: Record<string, any> } = { current: {} };
const mockArchiveEventsQuery: { current: Record<string, any>; calls: unknown[][] } = {
  current: { data: undefined, isLoading: false, isError: false },
  calls: [],
};
const mockMergeCalendarEvents = jest.fn();

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn() }));
jest.mock('@workspace/api-client-react', () => ({
  useGetEvents: (...args: unknown[]) => {
    mockArchiveEventsQuery.calls.push(args);
    return mockArchiveEventsQuery.current;
  },
}));
jest.mock('../services/calendarRegionPreference', () => ({
  hasSeenLocationDisclosure: jest.fn(async () => true),
  loadCalendarRegionPreference: jest.fn(async () => null),
  saveLocationDisclosureShown: jest.fn(async () => undefined),
  saveCalendarRegionPreference: jest.fn(async () => undefined),
}));
jest.mock('../services/deviceRegion', () => ({
  resolveDeviceRegion: jest.fn(async () => ({
    status: 'permission-required',
    permission: {
      granted: false,
      status: 'denied',
      canAskAgain: true,
      expires: 'never',
    },
  })),
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => ({ id: 'preview-fncs-eu-duos' }),
}));
jest.mock('react-native-safe-area-context', () => {
  const { View: MockView } = require('react-native');
  return { SafeAreaView: MockView };
});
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
    accentForeground: '#123',
    heroHighlight: '#def',
    heroMeta: '#ddd',
    heroForeground: '#fff',
    card: '#fff',
    border: '#ddd',
    surfaceRaised: '#f5f5f5',
    categoryTournament: '#9c0',
    categoryLeague: '#09c',
    categoryQualification: '#c90',
    categoryTraining: '#90c',
  }),
}));
jest.mock('@/state/AppContext', () => ({
  useCupCal: () => {
    const React = require('react');
    const [calendarCategoryFilter, setCalendarCategoryFilter] = React.useState(
      mockContext.current.calendarCategoryFilter ?? 'Alle Termine',
    );
    const [calendarGameFeatureFilter, setCalendarGameFeatureFilter] = React.useState(
      mockContext.current.calendarGameFeatureFilter ?? 'Alle Spielmerkmale',
    );
    return {
      ...mockContext.current,
      mergeCalendarEvents: mockContext.current.mergeCalendarEvents ?? mockMergeCalendarEvents,
      calendarCategoryFilter,
      calendarGameFeatureFilter,
      setCalendarCategoryFilter,
      setCalendarGameFeatureFilter,
      resetCalendarFilters: () => {
        setCalendarCategoryFilter('Alle Termine');
        setCalendarGameFeatureFilter('Alle Spielmerkmale');
      },
    };
  },
}));
jest.mock('@/components/MonthCalendar', () => {
  const React = require('react');
  const ReactNative = require('react-native');
  return {
    MonthCalendar: ({ events }: { events: { title: string }[] }) =>
      React.createElement(ReactNative.View, {
        testID: 'month-calendar-events',
        accessibilityLabel: events.map(({ title }) => title).join(', '),
      }),
  };
});

const mockRouterPush = (jest.requireMock('expo-router') as {
  router: { push: jest.Mock };
}).router.push;
const mockRegionPreference = jest.requireMock('../services/calendarRegionPreference') as {
  hasSeenLocationDisclosure: jest.Mock;
  loadCalendarRegionPreference: jest.Mock;
  saveLocationDisclosureShown: jest.Mock;
  saveCalendarRegionPreference: jest.Mock;
};
const mockDeviceRegion = jest.requireMock('../services/deviceRegion') as {
  resolveDeviceRegion: jest.Mock;
};
const event = sampleEvents[0]!;
const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(Platform, 'OS');
const defaultWindowDimensions = Dimensions.get('window');
const defaultScreenDimensions = Dimensions.get('screen');
const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
const announceForAccessibilitySpy = jest
  .spyOn(AccessibilityInfo, 'announceForAccessibility')
  .mockImplementation(() => undefined);

function makeLegacyEvent(gameMode: TournamentEvent['gameMode']): TournamentEvent {
  const legacyEvent: TournamentEvent = { ...event, gameMode };
  delete legacyEvent.gameRuleset;
  delete legacyEvent.tournamentSeries;
  return legacyEvent;
}

function setPlatformOS(platform: 'android' | 'ios') {
  Object.defineProperty(Platform, 'OS', {
    configurable: true,
    value: platform,
  });
}

function getDialogButtons() {
  const [, , buttons] = alertSpy.mock.calls.at(-1)!;
  return buttons as { text: string; onPress?: () => void }[];
}

function setAuthState(isAuthenticated: boolean, bookmarkedIds: string[] = []) {
  mockContext.current = {
    authReady: true,
    isAuthenticated,
    events: [event],
    bookmarkedIds,
    toggleBookmark: mockToggleBookmark,
    calendarCategoryFilter: 'Alle Termine',
    calendarGameFeatureFilter: 'Alle Spielmerkmale',
    setCalendarCategoryFilter: jest.fn(),
    setCalendarGameFeatureFilter: jest.fn(),
    resetCalendarFilters: jest.fn(),
    calendarStorageError: null,
    bookmarkStorageError: null,
    isReady: true,
    bookmarkSyncError: null,
    bookmarkSyncStatus: 'local',
    bookmarkRealtimeUnavailable: false,
    clearBookmarks: jest.fn(async () => undefined),
    retryBookmarkSync: jest.fn(async () => undefined),
    retryLocalBookmarkLoad: jest.fn(async () => undefined),
    canRetryLocalBookmarkLoad: false,
    isRetryingLocalBookmarkLoad: false,
  };
}

function setAuthPending() {
  mockContext.current = {
    authReady: false,
    isAuthenticated: false,
    events: [event],
    bookmarkedIds: [],
    toggleBookmark: mockToggleBookmark,
    calendarCategoryFilter: 'Alle Termine',
    calendarGameFeatureFilter: 'Alle Spielmerkmale',
  };
}

const mockToggleBookmark = jest.fn(async (_eventId: string) => undefined);

beforeEach(() => {
  setAuthState(false);
  mockArchiveEventsQuery.current = { data: undefined, isLoading: false, isError: false };
  mockArchiveEventsQuery.calls.length = 0;
  mockMergeCalendarEvents.mockReset();
  mockRouterPush.mockReset();
  mockToggleBookmark.mockReset().mockResolvedValue(undefined);
  mockRegionPreference.loadCalendarRegionPreference.mockReset().mockResolvedValue(null as never);
  mockRegionPreference.hasSeenLocationDisclosure.mockReset().mockResolvedValue(true as never);
  mockRegionPreference.saveLocationDisclosureShown.mockReset().mockResolvedValue(undefined as never);
  mockRegionPreference.saveCalendarRegionPreference.mockReset().mockResolvedValue(undefined as never);
  mockDeviceRegion.resolveDeviceRegion.mockReset().mockResolvedValue({
    status: 'permission-required',
    permission: {
      granted: false,
      status: 'denied',
      canAskAgain: true,
      expires: 'never',
    },
  } as never);
  alertSpy.mockClear();
  announceForAccessibilitySpy.mockClear();
});

afterEach(() => {
  if (originalPlatformDescriptor) {
    Object.defineProperty(Platform, 'OS', originalPlatformDescriptor);
  }
  Dimensions.set({
    window: defaultWindowDimensions,
    screen: defaultScreenDimensions,
  });
});

test('zeigt den Ausfall der Live-Updates in der Merkliste verständlich an', async () => {
  setAuthState(true, [event.id]);
  mockContext.current.bookmarkRealtimeUnavailable = true;

  const view = await render(<SavedScreen />);
  expect(view.queryByTestId('agenda-realtime-unavailable')).toBeNull();
  await fireEvent.press(view.getByTestId('agenda-bookmarked'));

  expect(
    view.getByText(/Live-Updates sind gerade nicht verfügbar/),
  ).toBeTruthy();
  expect(view.getByTestId('agenda-realtime-unavailable').props.accessibilityRole).toBe('alert');
});

test('zeigt im Kalender keinen Hinweis auf manuellen Import', async () => {
  const view = await render(<CalendarScreen />);

  expect(view.queryByText('MANUELLER IMPORT')).toBeNull();
  expect(view.getByText('CUPCAL')).toBeTruthy();
});

test('erklärt die Standortnutzung vor der ersten Abfrage und erlaubt den manuellen Weg', async () => {
  mockRegionPreference.hasSeenLocationDisclosure.mockResolvedValue(false as never);

  const view = await render(<CalendarScreen />);

  expect(view.getByText('Region automatisch auswählen?')).toBeTruthy();
  expect(view.getByText(/Koordinaten werden weder gespeichert noch übertragen/)).toBeTruthy();
  expect(mockDeviceRegion.resolveDeviceRegion).not.toHaveBeenCalled();

  await fireEvent.press(view.getByTestId('location-disclosure-manual'));

  expect(mockDeviceRegion.resolveDeviceRegion).not.toHaveBeenCalled();
  expect(mockRegionPreference.saveLocationDisclosureShown).toHaveBeenCalledTimes(1);
  expect(mockRegionPreference.saveCalendarRegionPreference).toHaveBeenCalledWith({
    region: 'Alle Regionen',
    source: 'manual',
  });
  expect(view.getByTestId('calendar-filter-region-EU')).toBeTruthy();
});

test('fragt den Standort erst nach Zustimmung zur Erklärung ab', async () => {
  mockRegionPreference.hasSeenLocationDisclosure.mockResolvedValue(false as never);

  const view = await render(<CalendarScreen />);
  expect(mockDeviceRegion.resolveDeviceRegion).not.toHaveBeenCalled();

  await fireEvent.press(view.getByTestId('location-disclosure-continue'));

  await waitFor(() => expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledWith('initial'));
  expect(mockRegionPreference.saveLocationDisclosureShown).toHaveBeenCalledTimes(1);
});

test('zeigt den nativen Kalender-Cache-Fehler im Kalender, aber keinen Favoritenfehler', async () => {
  setAuthState(true);
  mockContext.current.calendarStorageError = 'Offline-Termine konnten nicht gespeichert werden.';
  mockContext.current.bookmarkStorageError = 'Favoriten konnten nicht geladen werden.';

  const view = await render(<CalendarScreen />);

  expect(view.getByText('Offline-Termine konnten nicht gespeichert werden.')).toBeTruthy();
  expect(view.queryByText('Favoriten konnten nicht geladen werden.')).toBeNull();
});

test('zeigt in der Merkliste den Favoritenfehler, aber keinen Kalender-Cache-Fehler', async () => {
  setAuthState(true, [event.id]);
  mockContext.current.calendarStorageError = 'Offline-Termine konnten nicht gespeichert werden.';
  mockContext.current.bookmarkStorageError =
    'Favorit konnte nicht gespeichert werden. Bitte versuche es erneut.';

  const view = await render(<SavedScreen />);

  expect(
    view.getByText('Favorit konnte nicht gespeichert werden. Bitte versuche es erneut.'),
  ).toBeTruthy();
  expect(view.queryByText('Offline-Termine konnten nicht gespeichert werden.')).toBeNull();
});

test('zeigt in der Agenda nur verfügbare Termine und kennzeichnet sie nicht als Beispieldaten', async () => {
  const expiredEvent: TournamentEvent = {
    ...event,
    id: 'expired-event',
    title: 'Abgelaufenes Turnier',
    startTime: new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString(),
    endTime: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
  };
  mockContext.current.events = [expiredEvent, event];

  const view = await render(<SavedScreen />);

  expect(view.getByText('1 verfügbarer Termin')).toBeTruthy();
  expect(view.getByText(event.title)).toBeTruthy();
  expect(view.queryByText(expiredEvent.title)).toBeNull();
  expect(view.queryByText(/Beispieltermine/)).toBeNull();
});

test('zeigt vergangene Termine im Kalender und ihre Marker', async () => {
  const expiredEvent: TournamentEvent = {
    ...event,
    id: 'expired-calendar-event',
    title: 'Abgelaufenes Kalenderturnier',
    startTime: new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString(),
    endTime: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
  };
  mockContext.current.events = [expiredEvent, event];

  const view = await render(<CalendarScreen />);

  expect(view.getByText(expiredEvent.title)).toBeTruthy();
  expect(view.getByTestId(`calendar-week-marker-${toLocalDateKey(new Date(expiredEvent.startTime))}-Turnier`)).toBeTruthy();
});

test('lädt beim Zurückblättern den Monat aus dem Terminarchiv', async () => {
  const now = new Date();
  const previousMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const previousMonthDay = Math.min(
    now.getDate(),
    new Date(previousMonth.getFullYear(), previousMonth.getMonth() + 1, 0).getDate(),
  );
  const archivedEvent: TournamentEvent = {
    ...event,
    id: 'archived-calendar-event',
    title: 'Archiviertes Turnier',
    startTime: new Date(
      previousMonth.getFullYear(),
      previousMonth.getMonth(),
      previousMonthDay,
      18,
    ).toISOString(),
    endTime: new Date(
      previousMonth.getFullYear(),
      previousMonth.getMonth(),
      previousMonthDay,
      20,
    ).toISOString(),
  };
  const view = await render(<CalendarScreen />);
  mockArchiveEventsQuery.current = {
    data: { data: [archivedEvent] },
    isLoading: false,
    isError: false,
  };

  await fireEvent.press(view.getByTestId('previous-month'));

  expect(await view.findByText(archivedEvent.title)).toBeTruthy();
  expect(view.getByTestId('calendar-archive-status').props.children).toBe(
    'Archivansicht · vergangene Turniere',
  );
  expect(mockMergeCalendarEvents).toHaveBeenCalledWith([archivedEvent]);
  const [params, options] = mockArchiveEventsQuery.calls.at(-1)! as [
    { from: string; to: string },
    { query: { enabled: boolean } },
  ];
  const expectedPreviousMonth = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1);
  expect(params.from).toBe(expectedPreviousMonth.toISOString());
  expect(options.query.enabled).toBe(true);
});

test('zeigt die Wochenleiste standardmäßig und öffnet den Monatskalender auf Wunsch', async () => {
  const today = new Date();
  const view = await render(<CalendarScreen />);
  const todayButton = view.getByTestId(`calendar-week-day-${toLocalDateKey(today)}`);

  expect(todayButton.props.accessibilityState.selected).toBe(true);
  expect(view.queryByTestId('month-calendar-events')).toBeNull();

  await fireEvent.press(view.getByTestId('month-calendar-toggle'));

  expect(view.getByTestId('month-calendar-events')).toBeTruthy();
  expect(view.getByTestId('month-calendar-toggle').props.accessibilityState.expanded).toBe(true);
});

test('zeigt farbige Terminmarker in der Wochenleiste und aktualisiert die Tagesagenda', async () => {
  const today = new Date();
  const nextDay = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const todayEvent: TournamentEvent = {
    ...event,
    id: 'today-tournament',
    title: 'Heutiges Turnier',
    category: 'Turnier',
    startTime: new Date().toISOString(),
    endTime: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
  };
  const nextDayEvent: TournamentEvent = {
    ...event,
    id: 'next-day-league',
    title: 'Liga morgen',
    category: 'Liga',
    startTime: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    endTime: new Date(Date.now() + 26 * 60 * 60 * 1000).toISOString(),
  };
  mockContext.current = {
    authReady: true,
    isAuthenticated: false,
    events: [todayEvent, nextDayEvent],
    bookmarkedIds: [],
    toggleBookmark: mockToggleBookmark,
    calendarCategoryFilter: 'Alle Termine',
    calendarGameFeatureFilter: 'Alle Spielmerkmale',
  };
  const view = await render(<CalendarScreen />);

  expect(view.getByTestId(`calendar-week-marker-${toLocalDateKey(today)}-Turnier`)).toBeTruthy();
  expect(view.getByText('Heutiges Turnier')).toBeTruthy();

  await fireEvent.press(view.getByTestId(`calendar-week-day-${toLocalDateKey(nextDay)}`));

  expect(view.getByText('Liga morgen')).toBeTruthy();
  expect(view.getByText('1 Termin')).toBeTruthy();
});

test.each(['android', 'ios'] as const)(
  'Kalenderkarte zeigt Gästen den Dialog und erhält den Zustand auf %s',
  async (platform) => {
    setPlatformOS(platform);
    const onBookmarkToggle = jest.fn();
    const view = await render(
      <EventCard event={event} isBookmarked={false} onBookmarkToggle={onBookmarkToggle} />,
    );
    const bookmarkButton = view.getByTestId(`bookmark-${event.id}`);

    expect(bookmarkButton.props.accessibilityLabel).toBe(`${event.title}, Zum Speichern anmelden`);
    expect(bookmarkButton.props.accessibilityState).toMatchObject({
      disabled: false,
      busy: false,
      selected: false,
    });
    await fireEvent.press(bookmarkButton);
    expect(alertSpy).toHaveBeenCalledWith(
      'Anmeldung erforderlich',
      expect.stringContaining('persönlichen Merkliste'),
      expect.any(Array),
    );

    getDialogButtons().find((button) => button.text === 'Später')?.onPress?.();
    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(view.getByTestId(`bookmark-${event.id}`)).toBeTruthy();

    await fireEvent.press(view.getByTestId(`bookmark-${event.id}`));
    getDialogButtons().find((button) => button.text === 'Anmelden')?.onPress?.();
    expect(mockRouterPush).toHaveBeenCalledWith({
      pathname: '/(tabs)/settings',
      params: { focusAccount: 'true' },
    });
    expect(onBookmarkToggle).not.toHaveBeenCalled();

    setAuthState(true);
    await view.rerender(
      <EventCard event={event} isBookmarked={false} onBookmarkToggle={onBookmarkToggle} />,
    );
    expect(view.getByTestId(`bookmark-${event.id}`).props.accessibilityLabel)
      .toBe(`${event.title}, In Merkliste speichern`);

    await fireEvent.press(view.getByTestId(`bookmark-${event.id}`));
    expect(onBookmarkToggle).toHaveBeenCalledWith(event.id);

    await view.rerender(
      <EventCard event={event} isBookmarked onBookmarkToggle={onBookmarkToggle} />,
    );
    expect(view.getByTestId(`bookmark-${event.id}`).props.accessibilityLabel)
      .toBe(`${event.title}, Aus Merkliste entfernen`);
    expect(view.getByTestId(`bookmark-${event.id}`).props.accessibilityState.selected).toBe(true);

    setAuthState(false);
    await view.rerender(
      <EventCard event={event} isBookmarked={false} onBookmarkToggle={onBookmarkToggle} />,
    );
    expect(view.getByTestId(`bookmark-${event.id}`).props.accessibilityLabel)
      .toBe(`${event.title}, Zum Speichern anmelden`);

    alertSpy.mockClear();
    const bookmarkCallsBeforePending = onBookmarkToggle.mock.calls.length;
    setAuthPending();
    await view.rerender(
      <EventCard event={event} isBookmarked={false} onBookmarkToggle={onBookmarkToggle} />,
    );
    expect(view.getByTestId(`bookmark-${event.id}`).props.accessibilityLabel)
      .toBe(`${event.title}, Anmeldung wird geprüft`);
    expect(view.getByTestId(`bookmark-${event.id}`).props.accessibilityState).toMatchObject({
      disabled: true,
      busy: true,
    });
    await fireEvent.press(view.getByTestId(`bookmark-${event.id}`));
    expect(alertSpy).not.toHaveBeenCalled();
    expect(onBookmarkToggle).toHaveBeenCalledTimes(bookmarkCallsBeforePending);
  },
);

test.each([
  {
    name: 'älteres Reload',
    event: makeLegacyEvent('Reload'),
    expectedRuleset: 'Battle Royale',
  },
  {
    name: 'älteres Zero Build',
    event: makeLegacyEvent('Zero Build'),
    expectedRuleset: 'Zero Build',
  },
  {
    name: 'ausdrücklich gespeichertes Zero-Build-Regelwerk bei Reload',
    event: {
      ...makeLegacyEvent('Reload'),
      gameRuleset: 'Zero Build' as const,
      tournamentSeries: 'Reload' as const,
    },
    expectedRuleset: 'Zero Build',
  },
])('zeigt $name auf der Kalenderkarte als Regelwerk korrekt an', async ({ event: rulesEvent, expectedRuleset }) => {
  const view = await render(
    <EventCard event={rulesEvent} isBookmarked={false} onBookmarkToggle={() => undefined} />,
  );

  expect(view.getByText(expectedRuleset)).toBeTruthy();
  expect(view.getByText(expectedRuleset).props.accessibilityLabel).toBe(`Turnierregelwerk: ${expectedRuleset}`);
  if (rulesEvent.tournamentSeries) {
    expect(view.getByText(rulesEvent.tournamentSeries)).toBeTruthy();
    expect(view.getByText(rulesEvent.tournamentSeries).props.accessibilityLabel)
      .toBe(`Turnierserie: ${rulesEvent.tournamentSeries}`);
  }
  if (rulesEvent.gameMode === 'Reload' && !rulesEvent.gameRuleset) {
    expect(view.queryByText('Reload')).toBeNull();
  }
});

test.each(['android', 'ios'] as const)(
  'Kalenderfilter haben auf %s verständliche Screenreader-Bezeichnungen und Zustände',
  async (platform) => {
    setPlatformOS(platform);
    const makeFilterEvent = (
      id: string,
      title: string,
      category: TournamentEvent['category'],
      gameMode: TournamentEvent['gameMode'],
      gameRuleset: TournamentEvent['gameRuleset'],
      tournamentSeries: TournamentEvent['tournamentSeries'],
      region: TournamentEvent['region'],
    ): TournamentEvent => ({
      ...event,
      id,
      title,
      category,
      gameMode,
      gameRuleset,
      tournamentSeries,
      region,
      startTime: new Date().toISOString(),
      endTime: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    });
    mockContext.current.events = [
      makeFilterEvent(
        'league-reload-eu',
        'EU Reload Liga',
        'Liga',
        'Reload',
        'Battle Royale',
        'Reload',
        'EU',
      ),
      makeFilterEvent(
        'tournament-reload-eu',
        'EU Reload Turnier',
        'Turnier',
        'Reload',
        'Battle Royale',
        'Reload',
        'EU',
      ),
      makeFilterEvent(
        'tournament-zero-nae',
        'NAE Zero-Build-Turnier',
        'Turnier',
        'Zero Build',
        'Zero Build',
        null,
        'NAE',
      ),
      makeFilterEvent(
        'training-zero-global',
        'Globales Training',
        'Trainingsrunde',
        'Zero Build',
        'Zero Build',
        null,
        'GLOBAL',
      ),
    ];
    const view = await render(<CalendarScreen />);
    const filter = view.getByTestId('calendar-filter');

    expect(filter.props.accessibilityLabel).toBe(
      'Kalenderfilter. Terminart: Alle Termine; Spielmerkmal: Alle Spielmerkmale; Region: Alle Regionen',
    );
    expect(filter.props.accessibilityState).toEqual({ expanded: false });

    await fireEvent.press(filter);
    announceForAccessibilitySpy.mockClear();

    expect(view.getByText('TERMINART').props.accessibilityRole).toBe('header');
    expect(view.getByText('SPIELMERKMAL').props.accessibilityRole).toBe('header');
    expect(view.getByText('REGION').props.accessibilityRole).toBe('header');
    expect(view.getByTestId('calendar-filter-category-Alle Termine').props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: 'Terminart: Alle Termine',
      accessibilityState: { selected: true },
    });
    expect(view.getByTestId('calendar-filter-feature-Alle Spielmerkmale').props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: 'Spielmerkmal: Alle Spielmerkmale',
      accessibilityState: { selected: true },
    });
    expect(view.getByTestId('calendar-filter-region-Alle Regionen').props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: 'Region: Alle Regionen',
      accessibilityState: { selected: true },
    });
    expect(view.getByTestId('calendar-filter-reset').props).toMatchObject({
      accessibilityLabel: 'Alle Kalenderfilter zurücksetzen',
      accessibilityHint: 'Setzt Terminart, Spielmerkmal und Region zurück.',
      accessibilityState: { disabled: true },
    });

    await fireEvent.press(view.getByTestId('calendar-filter-category-Liga'));
    expect(announceForAccessibilitySpy).toHaveBeenCalledTimes(1);
    expect(announceForAccessibilitySpy).toHaveBeenLastCalledWith(
      'Filterstatus aktualisiert. Terminart: Liga; Spielmerkmal: Alle Spielmerkmale; Region: Alle Regionen. 1 passender Termin.',
    );
    expect(view.getByTestId('calendar-filter-category-Liga').props.accessibilityState.selected).toBe(true);
    expect(view.getByTestId('calendar-filter-category-Alle Termine').props.accessibilityState.selected).toBe(false);

    await fireEvent.press(view.getByTestId('calendar-filter-category-Turnier'));
    expect(announceForAccessibilitySpy).toHaveBeenCalledTimes(2);
    expect(announceForAccessibilitySpy).toHaveBeenLastCalledWith(
      'Filterstatus aktualisiert. Terminart: Turnier; Spielmerkmal: Alle Spielmerkmale; Region: Alle Regionen. 2 passende Termine.',
    );
    expect(view.getByTestId('calendar-filter-category-Turnier').props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: 'Terminart: Turnier',
      accessibilityState: { selected: true },
    });
    expect(view.getByTestId('calendar-filter-category-Turnier').props.accessibilityState.selected).toBe(true);
    expect(view.getByTestId('calendar-filter-category-Liga').props.accessibilityState.selected).toBe(false);

    await fireEvent.press(view.getByTestId('calendar-filter-feature-Reload'));
    expect(announceForAccessibilitySpy).toHaveBeenCalledTimes(3);
    expect(announceForAccessibilitySpy).toHaveBeenLastCalledWith(
      'Filterstatus aktualisiert. Terminart: Turnier; Spielmerkmal: Reload; Region: Alle Regionen. 1 passender Termin.',
    );
    expect(view.getByTestId('calendar-filter-feature-Reload').props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: 'Spielmerkmal: Reload',
      accessibilityState: { selected: true },
    });
    const resetButton = view.getByTestId('calendar-filter-reset');
    expect(resetButton.props.accessibilityState.disabled).toBe(false);
    expect(view.getByTestId('calendar-filter').props.accessibilityLabel).toBe(
      'Kalenderfilter. Terminart: Turnier; Spielmerkmal: Reload; Region: Alle Regionen',
    );

    await fireEvent.press(resetButton);

    expect(announceForAccessibilitySpy).toHaveBeenCalledTimes(4);
    expect(announceForAccessibilitySpy).toHaveBeenLastCalledWith(
      'Kalenderfilter zurückgesetzt. Terminart: Alle Termine; Spielmerkmal: Alle Spielmerkmale; Region: Alle Regionen. 4 passende Termine.',
    );
    expect(view.getByTestId('calendar-filter-category-Alle Termine').props.accessibilityState.selected).toBe(true);
    expect(view.getByTestId('calendar-filter-feature-Alle Spielmerkmale').props.accessibilityState.selected).toBe(true);
    expect(view.getByTestId('calendar-filter-reset').props.accessibilityState.disabled).toBe(true);
    expect(view.getByTestId('calendar-filter').props.accessibilityLabel).toBe(
      'Kalenderfilter. Terminart: Alle Termine; Spielmerkmal: Alle Spielmerkmale; Region: Alle Regionen',
    );
    expect(view.getByTestId('calendar-filter').props.accessibilityState.expanded).toBe(true);
    await fireEvent.press(view.getByTestId('calendar-filter-region-NAE'));
    expect(announceForAccessibilitySpy).toHaveBeenCalledTimes(5);
    expect(announceForAccessibilitySpy).toHaveBeenLastCalledWith(
      'Filterstatus aktualisiert. Terminart: Alle Termine; Spielmerkmal: Alle Spielmerkmale; Region: NAE. 2 passende Termine.',
    );

    await fireEvent.press(view.getByTestId('calendar-filter-category-Qualifikation'));
    expect(announceForAccessibilitySpy).toHaveBeenCalledTimes(6);
    expect(announceForAccessibilitySpy).toHaveBeenLastCalledWith(
      'Filterstatus aktualisiert. Terminart: Qualifikation; Spielmerkmal: Alle Spielmerkmale; Region: NAE. Keine passenden Termine.',
    );
  },
);

test('setzt die Gerätestandort-Region automatisch und lässt globale Turniere sichtbar', async () => {
  const makeRegionEvent = (
    base: TournamentEvent,
    id: string,
    title: string,
    region: TournamentEvent['region'],
  ): TournamentEvent => ({
    ...base,
    id,
    title,
    region,
    startTime: new Date().toISOString(),
    endTime: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
  });
  mockContext.current.events = [
    makeRegionEvent(event, 'event-eu', 'EU-Turnier', 'EU'),
    makeRegionEvent(event, 'event-nae', 'NAE-Turnier', 'NAE'),
    makeRegionEvent(event, 'event-global', 'Globales Turnier', 'GLOBAL'),
  ];
  mockDeviceRegion.resolveDeviceRegion.mockResolvedValue({
    status: 'ready',
    region: 'EU',
    permission: {
      granted: true,
      status: 'granted',
      canAskAgain: true,
      expires: 'never',
    },
  } as never);

  const view = await render(<CalendarScreen />);
  await waitFor(() => expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledWith('initial'));
  await fireEvent.press(view.getByTestId('month-calendar-toggle'));
  await fireEvent.press(view.getByTestId('calendar-filter'));

  expect(view.getByText('Automatisch ermittelt · EU')).toBeTruthy();
  expect(view.getByTestId('calendar-filter-region-EU').props.accessibilityState.selected).toBe(true);
  expect(view.getByTestId('month-calendar-events').props.accessibilityLabel).toBe(
    'EU-Turnier, Globales Turnier',
  );

  await fireEvent.press(view.getByTestId('calendar-filter-region-NAE'));
  expect(view.getByTestId('month-calendar-events').props.accessibilityLabel).toBe(
    'NAE-Turnier, Globales Turnier',
  );
  expect(mockRegionPreference.saveCalendarRegionPreference).toHaveBeenCalledWith({
    region: 'NAE',
    source: 'manual',
  });
});

test('aktualisiert eine automatische Region nach der Rückkehr genau einmal', async () => {
  mockRegionPreference.loadCalendarRegionPreference.mockResolvedValue({
    region: 'EU',
    source: 'automatic',
  } as never);
  const readyRegion = (region: 'EU' | 'NAE') => ({
    status: 'ready',
    region,
    permission: {
      granted: true,
      status: 'granted',
      canAskAgain: true,
      expires: 'never',
    },
  });
  mockDeviceRegion.resolveDeviceRegion
    .mockResolvedValueOnce(readyRegion('EU') as never)
    .mockResolvedValueOnce(readyRegion('NAE') as never);
  let notifyAppStateChange: ((state: AppStateStatus) => void) | undefined;
  const addAppStateListener = jest.spyOn(AppState, 'addEventListener').mockImplementation(
    (eventName, listener) => {
      if (eventName === 'change') notifyAppStateChange = listener;
      return { remove: jest.fn() };
    },
  );

  try {
    const view = await render(<CalendarScreen />);
    await waitFor(() => expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledTimes(1));
    await act(async () => {
      notifyAppStateChange?.('background');
      notifyAppStateChange?.('active');
    });

    await waitFor(() => expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledTimes(2));
    await act(async () => {
      notifyAppStateChange?.('active');
    });
    expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledTimes(2);

    await fireEvent.press(view.getByTestId('calendar-filter'));
    expect(view.getByText('Automatisch ermittelt · NAE')).toBeTruthy();
    expect(view.getByTestId('calendar-filter-region-NAE').props.accessibilityState.selected)
      .toBe(true);
  } finally {
    addAppStateListener.mockRestore();
  }
});

test('behält eine manuelle Region bei, wenn die Ortung nach der Rückkehr verspätet endet', async () => {
  let savedPreference: { region: string; source: 'automatic' | 'manual' } = {
    region: 'EU',
    source: 'automatic',
  };
  mockRegionPreference.loadCalendarRegionPreference.mockResolvedValue(savedPreference as never);
  mockRegionPreference.saveCalendarRegionPreference.mockImplementation(async (preference) => {
    savedPreference = preference as { region: string; source: 'automatic' | 'manual' };
  });

  const automaticRegion = {
    status: 'ready',
    region: 'EU',
    permission: {
      granted: true,
      status: 'granted',
      canAskAgain: true,
      expires: 'never',
    },
  };
  let resolveDelayedRegion: ((region: typeof automaticRegion) => void) | undefined;
  mockDeviceRegion.resolveDeviceRegion
    .mockResolvedValueOnce(automaticRegion as never)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDelayedRegion = resolve;
        }) as never,
    );

  let notifyAppStateChange: ((state: AppStateStatus) => void) | undefined;
  const addAppStateListener = jest.spyOn(AppState, 'addEventListener').mockImplementation(
    (eventName, listener) => {
      if (eventName === 'change') notifyAppStateChange = listener;
      return { remove: jest.fn() };
    },
  );

  try {
    const view = await render(<CalendarScreen />);
    await waitFor(() => expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(savedPreference).toEqual({ region: 'EU', source: 'automatic' }),
    );

    await act(async () => {
      notifyAppStateChange?.('background');
      notifyAppStateChange?.('active');
    });
    await waitFor(() => {
      expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledTimes(2);
      expect(resolveDelayedRegion).toBeDefined();
    });

    await fireEvent.press(view.getByTestId('calendar-filter'));
    await fireEvent.press(view.getByTestId('calendar-filter-region-NAE'));
    await waitFor(() => {
      expect(savedPreference).toEqual({ region: 'NAE', source: 'manual' });
      expect(view.getByTestId('calendar-filter-region-NAE').props.accessibilityState.selected)
        .toBe(true);
    });

    await act(async () => {
      resolveDelayedRegion?.(automaticRegion);
    });

    expect(view.getByText('Manuell ausgewählt · NAE')).toBeTruthy();
    expect(view.getByTestId('calendar-filter-region-NAE').props.accessibilityState.selected)
      .toBe(true);
    expect(savedPreference).toEqual({ region: 'NAE', source: 'manual' });
    expect(mockRegionPreference.saveCalendarRegionPreference).toHaveBeenCalledTimes(2);
  } finally {
    addAppStateListener.mockRestore();
  }
}, 15000);

test.each(['android', 'ios'] as const)(
  'führt nach der Freigabe in den Geräteeinstellungen den Standortcheck auf %s fort',
  async (platform) => {
    setPlatformOS(platform);
    const readyRegion = {
      status: 'ready',
      region: 'EU',
      permission: {
        granted: true,
        status: 'granted',
        canAskAgain: true,
        expires: 'never',
      },
    };
    mockDeviceRegion.resolveDeviceRegion
      .mockResolvedValueOnce({
        status: 'settings-required',
        permission: {
          granted: false,
          status: 'denied',
          canAskAgain: false,
          expires: 'never',
        },
      } as never)
      .mockResolvedValueOnce(readyRegion as never);
    const openSettings = jest
      .spyOn(Linking, 'openSettings')
      .mockResolvedValue(undefined);
    let notifyAppStateChange: ((state: AppStateStatus) => void) | undefined;
    const addAppStateListener = jest.spyOn(AppState, 'addEventListener').mockImplementation(
      (eventName, listener) => {
        if (eventName === 'change') notifyAppStateChange = listener;
        return { remove: jest.fn() };
      },
    );

    try {
      const view = await render(<CalendarScreen />);
      await fireEvent.press(view.getByTestId('calendar-filter'));
      await waitFor(() => expect(view.getByText(/Tippe auf „Einstellungen“/)).toBeTruthy());
      expect(view.getByTestId('calendar-region-detect').props.accessibilityLabel).toBe(
        'Standortzugriff in den Einstellungen öffnen',
      );

      await fireEvent.press(view.getByTestId('calendar-region-detect'));
      expect(openSettings).toHaveBeenCalledTimes(1);

      await act(async () => {
        notifyAppStateChange?.('background');
        notifyAppStateChange?.('active');
      });

      await waitFor(() =>
        expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledWith('initial'),
      );
      expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledTimes(2);
      expect(view.getByTestId('calendar-region-detect').props.accessibilityLabel).toBe(
        'Region automatisch ermitteln',
      );
    } finally {
      openSettings.mockRestore();
      addAppStateListener.mockRestore();
    }
  },
);

test.each(['android', 'ios'] as const)(
  'zeigt bei nicht erreichbaren Geräteeinstellungen auf %s den Fehler und speichert die manuelle Region',
  async (platform) => {
    setPlatformOS(platform);
    mockDeviceRegion.resolveDeviceRegion.mockResolvedValue({
      status: 'settings-required',
      permission: {
        granted: false,
        status: 'denied',
        canAskAgain: false,
        expires: 'never',
      },
    } as never);
    const openSettings = jest
      .spyOn(Linking, 'openSettings')
      .mockRejectedValue(new Error('Settings are unavailable'));

    try {
      const view = await render(<CalendarScreen />);
      await waitFor(() =>
        expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledWith('initial'),
      );
      await fireEvent.press(view.getByTestId('calendar-filter'));
      await waitFor(() =>
        expect(view.getByText(/Tippe auf „Einstellungen“/)).toBeTruthy(),
      );

      await fireEvent.press(view.getByTestId('calendar-region-detect'));

      expect(openSettings).toHaveBeenCalledTimes(1);
      await waitFor(() =>
        expect(
          view.getByText('Die Geräteeinstellungen konnten nicht geöffnet werden.'),
        ).toBeTruthy(),
      );

      await fireEvent.press(view.getByTestId('calendar-filter-region-NAE'));

      await waitFor(() => {
        expect(view.getByTestId('calendar-filter-region-NAE').props.accessibilityState.selected)
          .toBe(true);
        expect(mockRegionPreference.saveCalendarRegionPreference).toHaveBeenCalledWith({
          region: 'NAE',
          source: 'manual',
        });
      });
      expect(
        view.queryByText('Die Geräteeinstellungen konnten nicht geöffnet werden.'),
      ).toBeNull();
    } finally {
      openSettings.mockRestore();
    }
  },
);

test('zeigt einen fehlgeschlagenen Ladevorgang trotz Standortprüfung an', async () => {
  mockRegionPreference.loadCalendarRegionPreference.mockRejectedValue(
    new Error('Local storage unavailable') as never,
  );

  const view = await render(<CalendarScreen />);
  await waitFor(() =>
    expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledWith('initial'),
  );
  await fireEvent.press(view.getByTestId('calendar-filter'));

  expect(
    view.getByTestId('calendar-region-preference-message').props.children,
  ).toBe('Gespeicherte Region konnte nicht geladen werden.');
  expect(view.getByTestId('calendar-filter-region-NAE')).toBeTruthy();
});

test('behält eine manuell gewählte Region bei Speicherfehler sichtbar ausgewählt', async () => {
  mockRegionPreference.saveCalendarRegionPreference.mockRejectedValue(
    new Error('Local storage unavailable') as never,
  );

  const view = await render(<CalendarScreen />);
  await fireEvent.press(view.getByTestId('calendar-filter'));
  await fireEvent.press(view.getByTestId('calendar-filter-region-NAE'));

  await waitFor(() => {
    expect(view.getByTestId('calendar-filter-region-NAE').props.accessibilityState.selected)
      .toBe(true);
    expect(
      view.getByTestId('calendar-region-preference-message').props.children,
    ).toBe('Region ausgewählt, aber die Einstellung konnte nicht gespeichert werden.');
  });
});

test('stellt eine nicht gespeicherte manuelle Region beim nächsten Öffnen nicht wieder her', async () => {
  mockRegionPreference.loadCalendarRegionPreference.mockResolvedValue(null as never);

  const view = await render(<CalendarScreen />);
  await fireEvent.press(view.getByTestId('calendar-filter'));

  expect(view.getByTestId('calendar-filter-region-NAE').props.accessibilityState.selected)
    .toBe(false);
  expect(view.queryByText('Manuell ausgewählt · NAE')).toBeNull();
});

test('überschreibt eine manuelle Region nach der Rückkehr in die App nicht', async () => {
  mockRegionPreference.loadCalendarRegionPreference.mockResolvedValue({
    region: 'EU',
    source: 'manual',
  } as never);
  let notifyAppStateChange: ((state: AppStateStatus) => void) | undefined;
  const addAppStateListener = jest.spyOn(AppState, 'addEventListener').mockImplementation(
    (eventName, listener) => {
      if (eventName === 'change') notifyAppStateChange = listener;
      return { remove: jest.fn() };
    },
  );

  try {
    const view = await render(<CalendarScreen />);
    await waitFor(() => expect(notifyAppStateChange).toBeDefined());
    await act(async () => {
      notifyAppStateChange?.('background');
      notifyAppStateChange?.('active');
    });

    expect(mockDeviceRegion.resolveDeviceRegion).not.toHaveBeenCalled();
    await fireEvent.press(view.getByTestId('calendar-filter'));
    expect(view.getByText('Manuell ausgewählt · EU')).toBeTruthy();
    expect(view.getByTestId('calendar-filter-region-EU').props.accessibilityState.selected)
      .toBe(true);
  } finally {
    addAppStateListener.mockRestore();
  }
});

test.each(['android', 'ios'] as const)(
  'nimmt die automatische Regionssuche nach aktivierten Standortdiensten auf %s wieder auf',
  async (platform) => {
    setPlatformOS(platform);
    mockDeviceRegion.resolveDeviceRegion
      .mockResolvedValueOnce({
        status: 'services-disabled',
        permission: {
          granted: false,
          status: 'undetermined',
          canAskAgain: true,
          expires: 'never',
        },
      } as never)
      .mockResolvedValueOnce({
        status: 'ready',
        region: 'EU',
        permission: {
          granted: true,
          status: 'granted',
          canAskAgain: true,
          expires: 'never',
        },
      } as never);
    let notifyAppStateChange: ((state: AppStateStatus) => void) | undefined;
    const addAppStateListener = jest.spyOn(AppState, 'addEventListener').mockImplementation(
      (eventName, listener) => {
        if (eventName === 'change') notifyAppStateChange = listener;
        return { remove: jest.fn() };
      },
    );

    try {
      const view = await render(<CalendarScreen />);
      await waitFor(() => expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledTimes(1));

      await act(async () => {
        notifyAppStateChange?.('background');
        notifyAppStateChange?.('active');
      });

      await waitFor(() => expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledTimes(2));
      await fireEvent.press(view.getByTestId('calendar-filter'));

      expect(view.getByText('Automatisch ermittelt · EU')).toBeTruthy();
      expect(view.getByTestId('calendar-filter-region-EU').props.accessibilityState.selected)
        .toBe(true);
      expect(mockRegionPreference.saveCalendarRegionPreference).toHaveBeenCalledWith({
        region: 'EU',
        source: 'automatic',
      });
    } finally {
      addAppStateListener.mockRestore();
    }
  },
);

test('lässt die Regionsauswahl bei fehlender Standortfreigabe manuell nutzbar', async () => {
  mockContext.current.events = [
    { ...event, id: 'event-eu', title: 'EU-Turnier', region: 'EU' },
    { ...event, id: 'event-nae', title: 'NAE-Turnier', region: 'NAE' },
    { ...event, id: 'event-global', title: 'Globales Turnier', region: 'GLOBAL' },
  ];

  const view = await render(<CalendarScreen />);
  await fireEvent.press(view.getByTestId('month-calendar-toggle'));
  await fireEvent.press(view.getByTestId('calendar-filter'));
  await waitFor(() => expect(view.getByText(/Standortfreigabe wurde abgelehnt/)).toBeTruthy());
  await fireEvent.press(view.getByTestId('calendar-filter-region-NAE'));

  expect(view.getByTestId('month-calendar-events').props.accessibilityLabel).toBe(
    'NAE-Turnier, Globales Turnier',
  );
});

test.each(['ios', 'android'] as const)(
  'zeigt bei ausgeschalteten Standortdiensten auf %s den Hinweis und speichert die manuelle Region',
  async (platform) => {
    setPlatformOS(platform);
    const disabledLocationMessage =
      'Die Standortdienste dieses Geräts sind ausgeschaltet. Die Region kann nicht automatisch ermittelt werden. Wähle unten eine Region manuell aus.';
    let savedPreference: { region: string; source: 'automatic' | 'manual' } | null = null;
    mockRegionPreference.loadCalendarRegionPreference.mockImplementation(async () =>
      savedPreference as never,
    );
    mockRegionPreference.saveCalendarRegionPreference.mockImplementation(async (preference) => {
      savedPreference = preference as { region: string; source: 'automatic' | 'manual' };
    });
    mockDeviceRegion.resolveDeviceRegion.mockResolvedValue({
      status: 'services-disabled',
      permission: {
        granted: false,
        status: 'undetermined',
        canAskAgain: true,
        expires: 'never',
      },
    } as never);

    const firstOpen = await render(<CalendarScreen />);
    expect(firstOpen.getByTestId('calendar-filter').props.accessibilityHint).toBe(
      'Öffnet Terminart, Spielmerkmal und manuelle Regionsauswahl.',
    );
    await fireEvent.press(firstOpen.getByTestId('calendar-filter'));
    await waitFor(() => {
      expect(firstOpen.getByText(/Standortdienste dieses Geräts sind ausgeschaltet/)).toBeTruthy();
      expect(firstOpen.getByTestId('calendar-filter').props.accessibilityState.expanded).toBe(true);
      if (platform === 'ios') {
        expect(announceForAccessibilitySpy).toHaveBeenCalledWith(disabledLocationMessage);
      }
    });
    const locationMessage = firstOpen.getByTestId('calendar-region-message');
    expect(locationMessage.props.accessibilityLiveRegion).toBe(
      platform === 'android' ? 'polite' : undefined,
    );
    if (platform === 'android') {
      expect(announceForAccessibilitySpy).not.toHaveBeenCalledWith(disabledLocationMessage);
    }
    expect(firstOpen.getByText('REGION').props.accessibilityLabel).toBe(
      'Region manuell auswählen',
    );
    expect(firstOpen.getByTestId('calendar-filter-region-NAE').props.accessibilityHint).toBe(
      'Tippen, um Termine nach dieser Region zu filtern.',
    );
    await fireEvent.press(firstOpen.getByTestId('calendar-filter-region-NAE'));

    await waitFor(() => {
      expect(savedPreference).toEqual({ region: 'NAE', source: 'manual' });
      expect(firstOpen.getByTestId('calendar-filter-region-NAE').props.accessibilityState.selected)
        .toBe(true);
    });
    firstOpen.unmount();
  },
);

test.each(['android', 'ios'] as const)(
  'behält eine manuelle Region nach aktivierten Standortdiensten auf %s bei',
  async (platform) => {
    setPlatformOS(platform);
    mockDeviceRegion.resolveDeviceRegion.mockResolvedValue({
      status: 'services-disabled',
      permission: {
        granted: true,
        status: 'granted',
        canAskAgain: true,
        expires: 'never',
      },
    } as never);
    let notifyAppStateChange: ((state: AppStateStatus) => void) | undefined;
    const addAppStateListener = jest.spyOn(AppState, 'addEventListener').mockImplementation(
      (eventName, listener) => {
        if (eventName === 'change') notifyAppStateChange = listener;
        return { remove: jest.fn() };
      },
    );

    try {
      const view = await render(<CalendarScreen />);
      await waitFor(() => expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledTimes(1));
      await fireEvent.press(view.getByTestId('calendar-filter'));
      await waitFor(() =>
        expect(view.getByText(/Standortdienste dieses Geräts sind ausgeschaltet/)).toBeTruthy(),
      );
      await fireEvent.press(view.getByTestId('calendar-filter-region-NAE'));

      await act(async () => {
        notifyAppStateChange?.('background');
        notifyAppStateChange?.('active');
      });

      expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledTimes(1);
      expect(view.getByText('Manuell ausgewählt · NAE')).toBeTruthy();
      expect(view.getByTestId('calendar-filter-region-NAE').props.accessibilityState.selected)
        .toBe(true);
      expect(mockRegionPreference.saveCalendarRegionPreference).toHaveBeenLastCalledWith({
        region: 'NAE',
        source: 'manual',
      });
    } finally {
      addAppStateListener.mockRestore();
    }
  },
);

test('stellt manuelle Region nach erneutem Öffnen ohne Standortabfrage wieder her', async () => {
  let savedPreference: { region: string; source: 'automatic' | 'manual' } | null = null;
  mockRegionPreference.loadCalendarRegionPreference.mockImplementation(async () =>
    savedPreference as never,
  );
  mockRegionPreference.saveCalendarRegionPreference.mockImplementation(async (preference) => {
    savedPreference = preference as { region: string; source: 'automatic' | 'manual' };
  });
  mockDeviceRegion.resolveDeviceRegion.mockResolvedValue({
    status: 'services-disabled',
    permission: {
      granted: false,
      status: 'undetermined',
      canAskAgain: true,
      expires: 'never',
    },
  } as never);

  const firstOpen = await render(<CalendarScreen />);
  await fireEvent.press(firstOpen.getByTestId('calendar-filter'));
  await waitFor(() =>
    expect(firstOpen.getByText(/Standortdienste dieses Geräts sind ausgeschaltet/)).toBeTruthy(),
  );
  await waitFor(() =>
    expect(firstOpen.getByTestId('calendar-filter').props.accessibilityState.expanded).toBe(true),
  );
  await fireEvent.press(firstOpen.getByTestId('calendar-filter-region-NAE'));
  await waitFor(() =>
    expect(savedPreference).toEqual({ region: 'NAE', source: 'manual' }),
  );
  const detectionCallsBeforeRestart = mockDeviceRegion.resolveDeviceRegion.mock.calls.length;
  firstOpen.unmount();

  const reopened = await render(<CalendarScreen />);
  await fireEvent.press(reopened.getByTestId('calendar-filter'));
  await waitFor(() => {
    expect(reopened.getByTestId('calendar-filter').props.accessibilityState.expanded).toBe(true);
    expect(reopened.getByText('Manuell ausgewählt · NAE')).toBeTruthy();
    expect(reopened.getByTestId('calendar-filter-region-NAE').props.accessibilityState.selected)
      .toBe(true);
  });
  expect(mockDeviceRegion.resolveDeviceRegion).toHaveBeenCalledTimes(detectionCallsBeforeRestart);
  reopened.unmount();
});

test('zeigt globale Termine in regionalen Ansichten, filtert GLOBAL aber gezielt', () => {
  const euEvent = { ...event, region: 'EU' as const };
  const naeEvent = { ...event, region: 'NAE' as const };
  const globalEvent = { ...event, region: 'GLOBAL' as const };

  expect(matchesEventFilter(euEvent, 'Alle Termine', 'Alle Spielmerkmale', 'EU')).toBe(true);
  expect(matchesEventFilter(globalEvent, 'Alle Termine', 'Alle Spielmerkmale', 'EU')).toBe(true);
  expect(matchesEventFilter(naeEvent, 'Alle Termine', 'Alle Spielmerkmale', 'EU')).toBe(false);
  expect(matchesEventFilter(globalEvent, 'Alle Termine', 'Alle Spielmerkmale', 'GLOBAL')).toBe(true);
  expect(matchesEventFilter(euEvent, 'Alle Termine', 'Alle Spielmerkmale', 'GLOBAL')).toBe(false);
});

test.each([
  ['Reload', 'Reload Liga', 'Reload Turnier', 'Zero-Build-Liga'],
  ['Zero Build', 'Zero-Build-Liga', 'Reload Liga', 'Reload Turnier'],
] as const)(
  'kombiniert die Terminart Liga mit %s in Monat und Tagesliste und setzt Filter zurück',
  async (feature, expectedTitle, excludedTitle, otherFeatureTitle) => {
    const today = new Date();
    const makeEvent = (
      id: string,
      title: string,
      category: 'Turnier' | 'Liga',
      gameMode: 'Battle Royale' | 'Zero Build' | 'Reload',
      gameRuleset: 'Battle Royale' | 'Zero Build',
      tournamentSeries: 'Reload' | null,
    ) => ({
      ...event,
      id,
      title,
      category,
      gameMode,
      gameRuleset,
      tournamentSeries,
      startTime: new Date().toISOString(),
      endTime: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    });
    const matchingEvents = [
      makeEvent('reload-league', 'Reload Liga', 'Liga', 'Reload', 'Battle Royale', 'Reload'),
      makeEvent('reload-tournament', 'Reload Turnier', 'Turnier', 'Reload', 'Battle Royale', 'Reload'),
      makeEvent('zero-build-league', 'Zero-Build-Liga', 'Liga', 'Battle Royale', 'Zero Build', null),
      makeEvent('other-tournament', 'Battle-Royale-Turnier', 'Turnier', 'Battle Royale', 'Battle Royale', null),
    ];
    mockContext.current = {
      authReady: true,
      isAuthenticated: false,
      events: matchingEvents,
      bookmarkedIds: [],
      toggleBookmark: mockToggleBookmark,
      calendarCategoryFilter: 'Alle Termine',
      calendarGameFeatureFilter: 'Alle Spielmerkmale',
    };
    const view = await render(<CalendarScreen />);
    await fireEvent.press(view.getByTestId('month-calendar-toggle'));

    await fireEvent.press(view.getByTestId('calendar-filter'));
    await fireEvent.press(view.getByTestId('calendar-filter-category-Liga'));
    await fireEvent.press(view.getByTestId(`calendar-filter-feature-${feature}`));

    expect(view.getByText(expectedTitle)).toBeTruthy();
    expect(view.getByTestId('month-calendar-events').props.accessibilityLabel).toBe(expectedTitle);
    expect(view.queryByText(excludedTitle)).toBeNull();
    expect(view.queryByText(otherFeatureTitle)).toBeNull();
    expect(view.queryByText('Battle-Royale-Turnier')).toBeNull();
    expect(view.getByText(new RegExp(`· 1 Termin$`))).toBeTruthy();
    expect(view.getByTestId('calendar-filter').props.accessibilityLabel).toBe(
      `Kalenderfilter. Terminart: Liga; Spielmerkmal: ${feature}; Region: Alle Regionen`,
    );

    await fireEvent.press(view.getByTestId('calendar-filter-reset'));

    expect(view.getByTestId('month-calendar-events').props.accessibilityLabel).toBe(
      'Reload Liga, Reload Turnier, Zero-Build-Liga, Battle-Royale-Turnier',
    );
    expect(view.getByText('Reload Liga')).toBeTruthy();
    expect(view.getByText('Reload Turnier')).toBeTruthy();
    expect(view.getByText('Zero-Build-Liga')).toBeTruthy();
    expect(view.getByText('Battle-Royale-Turnier')).toBeTruthy();
    expect(view.getByText(new RegExp(`· 4 Termine$`))).toBeTruthy();
    expect(view.getByTestId('calendar-filter').props.accessibilityLabel).toBe(
      'Kalenderfilter. Terminart: Alle Termine; Spielmerkmal: Alle Spielmerkmale; Region: Alle Regionen',
    );
  },
);

test('zeigt ältere Reload- und Zero-Build-Termine mit den passenden Filtern', async () => {
  const makeTodayEvent = (
    base: TournamentEvent,
    id: string,
    title: string,
  ): TournamentEvent => ({
    ...base,
    id,
    title,
    category: 'Liga',
    startTime: new Date().toISOString(),
    endTime: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
  });
  const legacyReloadEvent = makeTodayEvent(
    makeLegacyEvent('Reload'),
    'legacy-reload',
    'Ältere Reload-Liga',
  );
  const legacyZeroBuildEvent = makeTodayEvent(
    makeLegacyEvent('Zero Build'),
    'legacy-zero-build',
    'Ältere Zero-Build-Liga',
  );
  const explicitBattleRoyaleRuleset = {
    ...makeTodayEvent(
      makeLegacyEvent('Zero Build'),
      'explicit-battle-royale',
      'Explizites Battle-Royale-Regelwerk',
    ),
    gameRuleset: 'Battle Royale' as const,
  };

  expect(matchesEventFilter(legacyReloadEvent, 'Alle Termine', 'Reload')).toBe(true);
  expect(matchesEventFilter(legacyReloadEvent, 'Alle Termine', 'Zero Build')).toBe(false);
  expect(matchesEventFilter(legacyZeroBuildEvent, 'Alle Termine', 'Zero Build')).toBe(true);
  expect(matchesEventFilter(explicitBattleRoyaleRuleset, 'Alle Termine', 'Zero Build')).toBe(false);

  mockContext.current = {
    authReady: true,
    isAuthenticated: false,
    events: [legacyReloadEvent, legacyZeroBuildEvent, explicitBattleRoyaleRuleset],
    bookmarkedIds: [],
    toggleBookmark: mockToggleBookmark,
    calendarCategoryFilter: 'Alle Termine',
    calendarGameFeatureFilter: 'Alle Spielmerkmale',
  };
  const view = await render(<CalendarScreen />);

  await fireEvent.press(view.getByTestId('calendar-filter'));
  await fireEvent.press(view.getByTestId('calendar-filter-category-Liga'));
  await fireEvent.press(view.getByTestId('calendar-filter-feature-Reload'));
  expect(view.getByText('Ältere Reload-Liga')).toBeTruthy();
  expect(view.queryByText('Ältere Zero-Build-Liga')).toBeNull();
  expect(view.queryByText('Explizites Battle-Royale-Regelwerk')).toBeNull();

  await fireEvent.press(view.getByTestId('calendar-filter-reset'));
  await fireEvent.press(view.getByTestId('calendar-filter-feature-Zero Build'));
  expect(view.getByText('Ältere Zero-Build-Liga')).toBeTruthy();
  expect(view.queryByText('Ältere Reload-Liga')).toBeNull();
  expect(view.queryByText('Explizites Battle-Royale-Regelwerk')).toBeNull();
});

test.each([
  {
    name: 'älteres Reload',
    event: makeLegacyEvent('Reload'),
    expectedRuleset: 'Battle Royale',
  },
  {
    name: 'älteres Zero Build',
    event: makeLegacyEvent('Zero Build'),
    expectedRuleset: 'Zero Build',
  },
  {
    name: 'ausdrücklich gespeichertes Zero-Build-Regelwerk bei Reload',
    event: {
      ...makeLegacyEvent('Reload'),
      gameRuleset: 'Zero Build' as const,
      tournamentSeries: 'Reload' as const,
    },
    expectedRuleset: 'Zero Build',
  },
])('zeigt $name in den Turnierdetails als Regelwerk korrekt an', async ({ event: rulesEvent, expectedRuleset }) => {
  mockContext.current = {
    authReady: true,
    isAuthenticated: false,
    events: [rulesEvent],
    bookmarkedIds: [],
    toggleBookmark: mockToggleBookmark,
  };

  const view = await render(<EventDetailsScreen />);

  expect(view.getByText('REGELWERK')).toBeTruthy();
  expect(view.getByText(expectedRuleset)).toBeTruthy();
  if (rulesEvent.tournamentSeries) {
    expect(view.getByText('SERIE')).toBeTruthy();
    expect(view.getByText(rulesEvent.tournamentSeries)).toBeTruthy();
  }
  if (rulesEvent.gameMode === 'Reload' && !rulesEvent.gameRuleset) {
    expect(view.queryByText('Reload')).toBeNull();
  }
  expect(view.getByText('Quelle: CupCals Turnierdatenbank. Zeiten und Angaben können sich kurzfristig ändern.')).toBeTruthy();
  expect(view.queryByText(/Beispieldaten/)).toBeNull();
});

test('öffnet abgelaufene Turniere aus dem Archiv weiterhin in den Details', async () => {
  const expiredEvent: TournamentEvent = {
    ...event,
    startTime: new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString(),
    endTime: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
  };
  mockContext.current.events = [expiredEvent];

  const view = await render(<EventDetailsScreen />);

  expect(view.getByText(expiredEvent.title)).toBeTruthy();
  expect(view.queryByText('Turnier nicht gefunden')).toBeNull();
});

test.each(['android', 'ios'] as const)(
  'hält Turnierdetails und Speichern bei großer Schrift auf kleinem %s-Bildschirm erreichbar',
  async (platform) => {
    setPlatformOS(platform);
    const compactDimensions = { width: 320, height: 480, scale: 1, fontScale: 2 };
    Dimensions.set({
      window: compactDimensions,
      screen: compactDimensions,
    });
    const largeTextEvent: TournamentEvent = {
      ...event,
      title: 'FNCS Challenger Cup – Europäische Meisterschaft in mehreren Runden',
      description:
        'Teilnahmeberechtigte Teams spielen über mehrere Runden um die Qualifikation. Alle Ergebnisse und Hinweise zu den Spielzeiten bleiben in dieser ausführlichen Beschreibung enthalten.',
      teamFormat: 'Duos',
      gameRuleset: 'Zero Build',
      tournamentSeries: 'Reload',
    };
    setAuthState(true);
    mockContext.current.events = [largeTextEvent];

    const view = await render(<EventDetailsScreen />);
    const scrollView = view.getByTestId('event-details-scroll-view');
    const contentStyle = StyleSheet.flatten(scrollView.props.contentContainerStyle);
    const title = view.getByText(largeTextEvent.title);
    const description = view.getByText(largeTextEvent.description);
    const format = view.getByText(largeTextEvent.teamFormat);
    const ruleset = view.getByText(largeTextEvent.gameRuleset!);
    const series = view.getByText(largeTextEvent.tournamentSeries!);
    const saveButton = view.getByTestId('event-save-button');
    const saveText = view.getByText('In Merkliste speichern');

    expect(scrollView.props.scrollEnabled).toBe(true);
    expect(StyleSheet.flatten(scrollView.props.style).flex).toBe(1);
    expect(contentStyle.paddingBottom).toBeGreaterThan(0);
    for (const text of [title, description, format, ruleset, series, saveText]) {
      expect(text.props.allowFontScaling).toBe(true);
      expect(text.props.numberOfLines).toBeUndefined();
    }
    expect(saveButton.props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: `${largeTextEvent.title}, In Merkliste speichern`,
      accessibilityState: { disabled: false },
    });
    expect(StyleSheet.flatten(saveText.props.style)).toMatchObject({
      flexShrink: 1,
      textAlign: 'center',
    });

    await fireEvent.press(saveButton);
    expect(mockToggleBookmark).toHaveBeenCalledWith(largeTextEvent.id);
  },
);

test.each(['android', 'ios'] as const)(
  'zeigt lange Turniernamen vollständig und hält die Merkliste bei großer Schrift auf kleinem %s-Bildschirm bedienbar',
  async (platform) => {
    setPlatformOS(platform);
    const compactDimensions = { width: 320, height: 480, scale: 1, fontScale: 2 };
    Dimensions.set({
      window: compactDimensions,
      screen: compactDimensions,
    });
    const longTitleEvent: TournamentEvent = {
      ...event,
      title: 'FNCS Challenger Cup – Europäische Meisterschaft in mehreren Runden',
    };
    setAuthState(true);
    mockContext.current.events = [longTitleEvent];

    const view = await render(
      <EventCard event={longTitleEvent} isBookmarked={false} onBookmarkToggle={mockToggleBookmark} />,
    );
    const title = view.getByText(longTitleEvent.title);
    const bookmarkButton = view.getByTestId(`bookmark-${longTitleEvent.id}`);

    expect(Dimensions.get('window')).toEqual(compactDimensions);
    expect(title.props.allowFontScaling).not.toBe(false);
    expect(title.props.numberOfLines).toBeUndefined();
    expect(bookmarkButton.props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: `${longTitleEvent.title}, In Merkliste speichern`,
      accessibilityState: { disabled: false },
    });
    expect(StyleSheet.flatten(bookmarkButton.props.style)).toMatchObject({ width: 48 });

    await fireEvent.press(bookmarkButton);
    expect(mockToggleBookmark).toHaveBeenCalledWith(longTitleEvent.id);
  },
);

test.each(['android', 'ios'] as const)(
  'Turnierdetails behalten Gäste auf der Ansicht und erlauben Speichern nach Anmeldung auf %s',
  async (platform) => {
    setPlatformOS(platform);
    const view = await render(<EventDetailsScreen />);
    expect(view.getByTestId('event-detail-bookmark')).toBeTruthy();
    expect(view.getByTestId('event-detail-bookmark').props.accessibilityLabel)
      .toBe(`${event.title}, Zum Speichern anmelden`);
    expect(view.getByTestId('event-save-button').props.accessibilityLabel)
      .toBe(`${event.title}, Zum Speichern anmelden`);

    await fireEvent.press(view.getByTestId('event-save-button'));
    getDialogButtons().find((button) => button.text === 'Später')?.onPress?.();
    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(view.getByText('FNCS Challenger Cup')).toBeTruthy();

    await fireEvent.press(view.getByTestId('event-save-button'));
    getDialogButtons().find((button) => button.text === 'Anmelden')?.onPress?.();
    expect(mockRouterPush).toHaveBeenCalledWith({
      pathname: '/(tabs)/settings',
      params: { focusAccount: 'true' },
    });
    expect(view.getByText('FNCS Challenger Cup')).toBeTruthy();

    setAuthState(true);
    await view.rerender(<EventDetailsScreen />);
    expect(view.getByTestId('event-save-button').props.accessibilityLabel)
      .toBe(`${event.title}, In Merkliste speichern`);
    expect(view.getByTestId('event-detail-bookmark').props.accessibilityLabel)
      .toBe(`${event.title}, In Merkliste speichern`);
    await fireEvent.press(view.getByTestId('event-save-button'));
    expect(mockToggleBookmark).toHaveBeenCalledWith(event.id);

    setAuthState(true, [event.id]);
    await view.rerender(<EventDetailsScreen />);
    expect(view.getByTestId('event-save-button').props.accessibilityLabel)
      .toBe(`${event.title}, Aus Merkliste entfernen`);
    expect(view.getByTestId('event-save-button').props.accessibilityState.selected).toBe(true);
    expect(view.getByText('In deiner Merkliste')).toBeTruthy();

    setAuthState(false, [event.id]);
    await view.rerender(<EventDetailsScreen />);
    expect(view.getByTestId('event-save-button').props.accessibilityLabel)
      .toBe(`${event.title}, Zum Speichern anmelden`);
    expect(view.getByTestId('event-detail-bookmark').props.accessibilityState.selected).toBe(false);
    expect(view.queryByText('In deiner Merkliste')).toBeNull();

    alertSpy.mockClear();
    const toggleCallsBeforePending = mockToggleBookmark.mock.calls.length;
    setAuthPending();
    await view.rerender(<EventDetailsScreen />);
    expect(view.getByTestId('event-detail-bookmark').props.accessibilityLabel)
      .toBe(`${event.title}, Anmeldung wird geprüft`);
    expect(view.getByTestId('event-save-button').props.accessibilityLabel)
      .toBe(`${event.title}, Anmeldung wird geprüft`);
    expect(view.getByTestId('event-save-button').props.accessibilityState).toMatchObject({
      disabled: true,
      busy: true,
    });
    expect(view.getByTestId('event-detail-bookmark').props.accessibilityState).toMatchObject({
      disabled: true,
      busy: true,
    });
    expect(view.getByText('Anmeldung wird geprüft')).toBeTruthy();
    await fireEvent.press(view.getByTestId('event-save-button'));
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockToggleBookmark).toHaveBeenCalledTimes(toggleCallsBeforePending);
  },
);

test.each(['android', 'ios'] as const)(
  'Anmeldedialog ordnet Später und Anmelden unter %s dem richtigen Verhalten zu',
  (platform) => {
    setPlatformOS(platform);
    const restoreFocus = jest.fn();
    jest.useFakeTimers();
    promptAccountSignIn(event.title, restoreFocus);
    expect(alertSpy).toHaveBeenCalledWith(
      'Anmeldung erforderlich',
      `Melde dich an, um „${event.title}“ in deiner persönlichen Merkliste zu speichern.`,
      expect.any(Array),
    );
    const buttons = getDialogButtons();

    expect(buttons.map((button) => button.text)).toEqual(['Später', 'Anmelden']);
    buttons[0]?.onPress?.();
    expect(restoreFocus).not.toHaveBeenCalled();
    jest.advanceTimersByTime(250);
    expect(restoreFocus).toHaveBeenCalledTimes(1);
    expect(mockRouterPush).not.toHaveBeenCalled();
    buttons[1]?.onPress?.();
    expect(mockRouterPush).toHaveBeenCalledWith({
      pathname: '/(tabs)/settings',
      params: { focusAccount: 'true' },
    });
    jest.useRealTimers();
  },
);

test.each(['android', 'ios'] as const)(
  '„Später“ gibt den Screenreader-Fokus zur Merkliste der Turnierkarte zurück auf %s',
  async (platform) => {
    setPlatformOS(platform);
    jest.useFakeTimers();
    const focusSpy = jest
      .spyOn(AccessibilityInfo, 'sendAccessibilityEvent')
      .mockImplementation(() => {});
    const view = await render(
      <EventCard event={event} isBookmarked={false} onBookmarkToggle={() => undefined} />,
    );

    await fireEvent.press(view.getByTestId(`bookmark-${event.id}`));
    getDialogButtons().find((button) => button.text === 'Später')?.onPress?.();
    await act(async () => {
      jest.advanceTimersByTime(250);
    });

    expect(focusSpy).toHaveBeenCalledWith(expect.anything(), 'focus');
    focusSpy.mockRestore();
    jest.useRealTimers();
  },
);

test.each(['android', 'ios'] as const)(
  '„Später“ gibt den Screenreader-Fokus zum Speichern-Element der Turnierdetails zurück auf %s',
  async (platform) => {
    setPlatformOS(platform);
    jest.useFakeTimers();
    const focusSpy = jest
      .spyOn(AccessibilityInfo, 'sendAccessibilityEvent')
      .mockImplementation(() => {});
    const view = await render(<EventDetailsScreen />);

    await fireEvent.press(view.getByTestId('event-save-button'));
    getDialogButtons().find((button) => button.text === 'Später')?.onPress?.();
    await act(async () => {
      jest.advanceTimersByTime(250);
    });

    expect(focusSpy).toHaveBeenCalledWith(expect.anything(), 'focus');
    focusSpy.mockRestore();
    jest.useRealTimers();
  },
);
