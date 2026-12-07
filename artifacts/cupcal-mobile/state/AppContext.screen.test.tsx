import React from 'react';
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo, AppState, Pressable, Text } from 'react-native';
import { matchesEventFilter, type TournamentEvent } from '@/data/events';
import { AppProvider, useCupCal } from './AppContext';

type AuthListener = (event: string, session: { user: { id: string } } | null) => void;
type RemoteBookmark = {
  event_id: string;
  is_favorite: boolean;
  updated_at: string;
  revision: number;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

jest.mock('@workspace/api-client-react', () => {
  const eventsResponse = {
    data: [
      { id: 'turnier-neu', title: 'FNCS Challenger Cup', endTime: '2099-01-01T00:00:00.000Z' },
      { id: 'turnier-zweit', title: 'FNCS Zweiter Cup', endTime: '2099-01-01T00:00:00.000Z' },
      { id: 'turnier-dritt', title: 'FNCS Dritter Cup', endTime: '2099-01-01T00:00:00.000Z' },
      { id: 'turnier-viert', title: 'FNCS Vierter Cup', endTime: '2099-01-01T00:00:00.000Z' },
    ],
  };
  let serverUnavailable = false;
  let currentEventsResponse = eventsResponse;
  return {
    useGetEvents: () => ({
      data: serverUnavailable ? undefined : currentEventsResponse,
      isError: serverUnavailable,
    }),
    __setServerUnavailable: () => { serverUnavailable = true; },
    __setEventsData: (data: Array<{ id: string; title: string; endTime: string }>) => {
      currentEventsResponse = { data };
    },
    __resetServerAvailability: () => {
      serverUnavailable = false;
      currentEventsResponse = eventsResponse;
    },
  };
});

jest.mock('@/services/localEventStore', () => ({
  loadCachedEvents: jest.fn(async () => null),
  saveEventsToCache: jest.fn(async () => undefined),
}));

jest.mock('@/services/calendarFilterPreference', () => ({
  clearCalendarFilterPreference: jest.fn(async () => undefined),
  loadCalendarFilterPreference: jest.fn(async () => null),
  saveCalendarFilterPreference: jest.fn(async () => undefined),
}));

jest.mock('@/services/localBookmarkStore', () => ({
  getAnonymousBookmarksForImport: jest.fn(async () => []),
  importAnonymousBookmarksForUser: jest.fn(async () => []),
  keepAnonymousBookmarksLocal: jest.fn(async () => undefined),
  loadBookmarksForUser: jest.fn(async () => []),
  prepareBookmarksForSync: jest.fn(async () => ({})),
  reconcileBookmarks: jest.fn(async (_userId: string, remote: RemoteBookmark[]) => ({
    eventIds: remote.filter((bookmark) => bookmark.is_favorite).map((bookmark) => bookmark.event_id),
    pendingCount: 0,
  })),
  setBookmarksFavorite: jest.fn(async () => []),
  shouldUploadBookmarkChange: jest.fn(() => false),
}));

jest.mock('@/services/supabase', () => {
  let authListener: AuthListener | undefined;
  let currentAuthUserId: string | null = null;
  const channels: Array<{
    listener?: () => void;
    statusListener?: (status: string) => void;
  }> = [];
  return {
    supabase: {
      auth: {
        getSession: jest.fn(async () => ({ data: { session: null }, error: null })),
        getUser: jest.fn(async () => ({
          data: { user: currentAuthUserId ? { id: currentAuthUserId } : null },
          error: null,
        })),
        signOut: jest.fn(async () => {
          currentAuthUserId = null;
          authListener?.('SIGNED_OUT', null);
          return { error: null };
        }),
        onAuthStateChange: jest.fn((listener: AuthListener) => {
          authListener = listener;
          return { data: { subscription: { unsubscribe: jest.fn() } } };
        }),
      },
      channel: jest.fn(() => {
        const entry: {
          listener?: () => void;
          statusListener?: (status: string) => void;
        } = {};
        channels.push(entry);
        const channel = {
          on: jest.fn(function (this: typeof channel, _event: string, _filter: unknown, listener: () => void) {
            entry.listener = listener;
            return this;
          }),
          subscribe: jest.fn(function (this: typeof channel, listener?: (status: string) => void) {
            entry.statusListener = listener;
            return this;
          }),
        };
        return channel;
      }),
      removeChannel: jest.fn(async () => undefined),
    },
    fetchRemoteBookmarks: jest.fn(async () => []),
    saveRemoteBookmark: jest.fn(async () => undefined),
    __emitBookmarkRealtime: () => channels.at(-1)?.listener?.(),
    __emitRealtimeStatus: (status: string, channelIndex = channels.length - 1) =>
      channels[channelIndex]?.statusListener?.(status),
    __channelCount: () => channels.length,
    __setMockAuthUser: (userId: string | null) => { currentAuthUserId = userId; },
    __getMockAuthUser: () => ({
      data: { user: currentAuthUserId ? { id: currentAuthUserId } : null },
      error: null,
    }),
    __resetChannels: () => {
      channels.length = 0;
      currentAuthUserId = null;
      authListener = undefined;
    },
    __emitAuthStateChange: (event: string, session: { user: { id: string } } | null) => {
      currentAuthUserId = session?.user.id ?? null;
      authListener?.(event, session);
    },
  };
});

function BookmarkState() {
  const {
    bookmarkedIds,
    isAuthenticated,
    bookmarkSyncStatus,
    bookmarkSyncError,
    bookmarkRealtimeUnavailable,
      legacyBookmarkImportCount,
      importLegacyBookmarks,
    calendarStorageError,
    bookmarkStorageError,
    canRetryLocalBookmarkLoad,
    isRetryingLocalBookmarkLoad,
    toggleBookmark,
    clearBookmarks,
    retryLocalBookmarkLoad,
    retryBookmarkSync,
  } = useCupCal();
  return (
    <>
      <Text testID="bookmark-ids">{bookmarkedIds.join(',')}</Text>
      <Text testID="auth-state">{String(isAuthenticated)}</Text>
      <Text testID="bookmark-sync-status">{bookmarkSyncStatus}</Text>
      <Text testID="bookmark-sync-error">{bookmarkSyncError ?? ''}</Text>
      <Text testID="bookmark-realtime-unavailable">{String(bookmarkRealtimeUnavailable)}</Text>
      <Text testID="legacy-bookmark-import-count">{String(legacyBookmarkImportCount)}</Text>
      <Text testID="calendar-storage-error">{calendarStorageError ?? ''}</Text>
      <Text testID="storage-error">{bookmarkStorageError ?? ''}</Text>
      <Text testID="can-retry-local-bookmark-load">{String(canRetryLocalBookmarkLoad)}</Text>
      <Text testID="is-retrying-local-bookmark-load">{String(isRetryingLocalBookmarkLoad)}</Text>
      <Pressable testID="toggle-bookmark" onPress={() => toggleBookmark('turnier-neu')}>
        <Text>Favorit ändern</Text>
      </Pressable>
      <Pressable testID="toggle-second-bookmark" onPress={() => toggleBookmark('turnier-zweit')}>
        <Text>Zweiten Favoriten ändern</Text>
      </Pressable>
      <Pressable testID="clear-bookmarks" onPress={() => clearBookmarks()}>
        <Text>Favoriten löschen</Text>
      </Pressable>
      <Pressable testID="retry-bookmark-sync" onPress={() => retryBookmarkSync()}>
        <Text>Synchronisierung wiederholen</Text>
      </Pressable>
      <Pressable testID="import-legacy-bookmarks" onPress={() => importLegacyBookmarks()}>
        <Text>Gastfavoriten übernehmen</Text>
      </Pressable>
      <Pressable testID="retry-local-bookmark-load" onPress={() => retryLocalBookmarkLoad()}>
        <Text>Favoriten erneut laden</Text>
      </Pressable>
      <Pressable
        testID="retry-local-bookmark-load-twice"
        onPress={() => {
          void retryLocalBookmarkLoad();
          void retryLocalBookmarkLoad();
        }}
      >
        <Text>Favoriten schnell erneut laden</Text>
      </Pressable>
    </>
  );
}

function CalendarFilterState() {
  const {
    calendarCategoryFilter,
    calendarGameFeatureFilter,
    setCalendarCategoryFilter,
    setCalendarGameFeatureFilter,
    resetCalendarFilters,
  } = useCupCal();
  return (
    <>
      <Text testID="calendar-category-filter">{calendarCategoryFilter}</Text>
      <Text testID="calendar-game-feature-filter">{calendarGameFeatureFilter}</Text>
      <Pressable
        testID="select-calendar-category"
        onPress={() => setCalendarCategoryFilter('Liga')}
      >
        <Text>Terminart auswählen</Text>
      </Pressable>
      <Pressable
        testID="select-calendar-game-feature"
        onPress={() => setCalendarGameFeatureFilter('Zero Build')}
      >
        <Text>Spielmerkmal auswählen</Text>
      </Pressable>
      <Pressable
        testID="select-reload-game-feature"
        onPress={() => setCalendarGameFeatureFilter('Reload')}
      >
        <Text>Reload auswählen</Text>
      </Pressable>
      <Pressable testID="reset-calendar-filters" onPress={resetCalendarFilters}>
        <Text>Kalenderfilter zurücksetzen</Text>
      </Pressable>
    </>
  );
}

function CachedCalendarEvents() {
  const {
    events,
    calendarCategoryFilter,
    calendarGameFeatureFilter,
  } = useCupCal();
  const matchingEvents = (events as TournamentEvent[]).filter((event) =>
    matchesEventFilter(event, calendarCategoryFilter, calendarGameFeatureFilter),
  );

  return (
    <Text testID="cached-calendar-events">
      {matchingEvents.map(({ title }) => title).join(',')}
    </Text>
  );
}

const bookmarkStore = jest.requireMock('@/services/localBookmarkStore') as {
  getAnonymousBookmarksForImport: jest.Mock<(...args: any[]) => any>;
  importAnonymousBookmarksForUser: jest.Mock<(...args: any[]) => any>;
  loadBookmarksForUser: jest.Mock<(...args: any[]) => any>;
  prepareBookmarksForSync: jest.Mock<(...args: any[]) => any>;
  reconcileBookmarks: jest.Mock<(...args: any[]) => any>;
  setBookmarksFavorite: jest.Mock<(...args: any[]) => any>;
};
const localEventStore = jest.requireMock('@/services/localEventStore') as {
  loadCachedEvents: jest.Mock<(...args: any[]) => any>;
  saveEventsToCache: jest.Mock<(...args: any[]) => any>;
};
const mockedEventsApi = jest.requireMock('@workspace/api-client-react') as {
  __setEventsData: (data: Array<{ id: string; title: string; endTime: string }>) => void;
  __setServerUnavailable: () => void;
  __resetServerAvailability: () => void;
};
const calendarFilterPreference = jest.requireMock('@/services/calendarFilterPreference') as {
  clearCalendarFilterPreference: jest.Mock<(...args: any[]) => any>;
  loadCalendarFilterPreference: jest.Mock<(...args: any[]) => any>;
  saveCalendarFilterPreference: jest.Mock<(...args: any[]) => any>;
};
const mockedSupabase = jest.requireMock('@/services/supabase') as {
  __emitAuthStateChange: (event: string, session: { user: { id: string } } | null) => void;
  __emitBookmarkRealtime: () => void;
  __emitRealtimeStatus: (status: string, channelIndex?: number) => void;
  __channelCount: () => number;
  __setMockAuthUser: (userId: string | null) => void;
  __getMockAuthUser: () => { data: { user: { id: string } | null }; error: null };
  __resetChannels: () => void;
  supabase: {
    auth: {
      getSession: jest.Mock<(...args: any[]) => any>;
      getUser: jest.Mock<(...args: any[]) => any>;
      signOut: jest.Mock<(...args: any[]) => any>;
    };
  };
  fetchRemoteBookmarks: jest.Mock<(...args: any[]) => any>;
  saveRemoteBookmark: jest.Mock<(...args: any[]) => any>;
};

async function renderProvider() {
  const view = await render(
    <AppProvider>
      <BookmarkState />
    </AppProvider>,
  );
  await waitFor(() => expect(view.getByTestId('bookmark-ids')).toBeTruthy());
  return view;
}

async function emitUser(userId: string) {
  await act(async () => {
    mockedSupabase.__emitAuthStateChange('SIGNED_IN', { user: { id: userId } });
  });
}

test('stellt gespeicherte Kalenderfilter wieder her und löscht sie beim Zurücksetzen', async () => {
  calendarFilterPreference.loadCalendarFilterPreference.mockResolvedValue({
    category: 'Liga',
    gameFeature: 'Reload',
  });

  const view = await render(
    <AppProvider>
      <CalendarFilterState />
    </AppProvider>,
  );
  await waitFor(() => {
    expect(view.getByTestId('calendar-category-filter').props.children).toBe('Liga');
    expect(view.getByTestId('calendar-game-feature-filter').props.children).toBe('Reload');
  });

  await fireEvent.press(view.getByTestId('select-calendar-game-feature'));
  await waitFor(() => {
    expect(view.getByTestId('calendar-game-feature-filter').props.children).toBe('Zero Build');
    expect(calendarFilterPreference.saveCalendarFilterPreference)
      .toHaveBeenCalledWith({ category: 'Liga', gameFeature: 'Zero Build' });
  });

  await fireEvent.press(view.getByTestId('reset-calendar-filters'));
  await waitFor(() => {
    expect(view.getByTestId('calendar-category-filter').props.children).toBe('Alle Termine');
    expect(view.getByTestId('calendar-game-feature-filter').props.children)
      .toBe('Alle Spielmerkmale');
    expect(calendarFilterPreference.clearCalendarFilterPreference).toHaveBeenCalledTimes(1);
  });
});

test('lädt alte Termine ohne Turnierfelder und ordnet Reload und Zero Build den Filtern zu', async () => {
  const makeLegacyEvent = (
    id: string,
    title: string,
    gameMode: 'Reload' | 'Zero Build',
  ): TournamentEvent => ({
    id,
    title,
    description: 'Alter Offline-Termin ohne getrennte Turnierfelder',
    region: 'EU',
    gameMode,
    teamFormat: 'Duos',
    tournamentType: 'FNCS',
    category: 'Liga',
    startTime: new Date().toISOString(),
    endTime: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    featured: false,
  });
  localEventStore.loadCachedEvents.mockResolvedValue([
    makeLegacyEvent('legacy-reload', 'Gespeicherte Reload-Liga', 'Reload'),
    makeLegacyEvent('legacy-zero-build', 'Gespeicherte Zero-Build-Liga', 'Zero Build'),
  ]);
  mockedEventsApi.__setServerUnavailable();

  const view = await render(
    <AppProvider>
      <CalendarFilterState />
      <CachedCalendarEvents />
    </AppProvider>,
  );

  await waitFor(() => {
    expect(localEventStore.loadCachedEvents).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('cached-calendar-events').props.children)
      .toBe('Gespeicherte Reload-Liga,Gespeicherte Zero-Build-Liga');
  });

  await fireEvent.press(view.getByTestId('select-calendar-game-feature'));
  await waitFor(() => {
    expect(view.getByTestId('calendar-game-feature-filter').props.children).toBe('Zero Build');
    expect(view.getByTestId('cached-calendar-events').props.children)
      .toBe('Gespeicherte Zero-Build-Liga');
  });

  await fireEvent.press(view.getByTestId('reset-calendar-filters'));
  await fireEvent.press(view.getByTestId('select-reload-game-feature'));
  await waitFor(() => {
    expect(view.getByTestId('calendar-game-feature-filter').props.children).toBe('Reload');
    expect(view.getByTestId('cached-calendar-events').props.children)
      .toBe('Gespeicherte Reload-Liga');
  });
});

test('zeigt bei API-Ausfall auch beendete Cache-Termine für das Archiv', async () => {
  const now = Date.now();
  const makeCachedEvent = (id: string, title: string, endTime: string): TournamentEvent => ({
    id,
    title,
    description: 'Gespeicherter Offline-Termin',
    region: 'EU',
    gameMode: 'Battle Royale',
    gameRuleset: null,
    tournamentSeries: null,
    teamFormat: 'Duos',
    tournamentType: 'FNCS',
    category: 'Liga',
    startTime: new Date(Date.parse(endTime) - 60 * 60 * 1000).toISOString(),
    endTime,
    featured: false,
  });
  localEventStore.loadCachedEvents.mockResolvedValue([
    makeCachedEvent('turnier-beendet', 'Beendetes Turnier', new Date(now - 1).toISOString()),
    makeCachedEvent('turnier-aktiv', 'Noch gültiges Turnier', new Date(now + 60_000).toISOString()),
  ]);
  mockedEventsApi.__setServerUnavailable();

  const view = await render(
    <AppProvider>
      <CachedCalendarEvents />
    </AppProvider>,
  );

  await waitFor(() => {
    expect(localEventStore.loadCachedEvents).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('cached-calendar-events').props.children)
      .toBe('Beendetes Turnier,Noch gültiges Turnier');
  });
});

test('behält bei konkurrierendem Laden die aktuellere Serverversion vor dem Cache', async () => {
  localEventStore.loadCachedEvents.mockResolvedValue([
    {
      id: 'shared-event',
      title: 'Veralteter Cache-Termin',
      endTime: '2099-01-01T00:00:00.000Z',
    },
  ]);
  mockedEventsApi.__setEventsData([
    {
      id: 'shared-event',
      title: 'Aktueller Server-Termin',
      endTime: '2099-01-02T00:00:00.000Z',
    },
  ]);

  const view = await render(
    <AppProvider>
      <CachedCalendarEvents />
    </AppProvider>,
  );

  await waitFor(() => {
    expect(view.getByTestId('cached-calendar-events').props.children)
      .toBe('Aktueller Server-Termin');
  });
});

test('hält Kalender-Cache- und Favoritenspeicherfehler getrennt', async () => {
  localEventStore.saveEventsToCache.mockRejectedValue(new Error('calendar cache unavailable'));
  bookmarkStore.loadBookmarksForUser.mockRejectedValueOnce(new Error('bookmark storage unavailable'));

  const view = await renderProvider();
  await waitFor(() => {
    expect(view.getByTestId('calendar-storage-error').props.children)
      .toBe('Termine konnten nicht offline gespeichert werden.');
    expect(view.getByTestId('storage-error').props.children)
      .toBe('Favoriten konnten nicht geladen werden.');
  });

  await fireEvent.press(view.getByTestId('retry-local-bookmark-load'));
  await waitFor(() => {
    expect(view.getByTestId('storage-error').props.children).toBe('');
  });
  expect(view.getByTestId('calendar-storage-error').props.children)
    .toBe('Termine konnten nicht offline gespeichert werden.');
});

test('zeigt einen aktuellen Cache-Fehler und entfernt ihn erst nach erfolgreichem Speichern', async () => {
  const cacheWrite = deferred<void>();
  localEventStore.saveEventsToCache
    .mockImplementationOnce(() => cacheWrite.promise)
    .mockResolvedValue(undefined);

  const view = await render(
    <AppProvider>
      <CalendarFilterState />
      <BookmarkState />
    </AppProvider>,
  );
  await waitFor(() => {
    expect(localEventStore.saveEventsToCache).toHaveBeenCalledTimes(1);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(localEventStore.saveEventsToCache).toHaveBeenCalledTimes(1);

  await act(async () => {
    cacheWrite.reject(new Error('calendar cache unavailable'));
    await cacheWrite.promise.catch(() => undefined);
  });
  await waitFor(() => {
    expect(view.getByTestId('calendar-storage-error').props.children)
      .toBe('Termine konnten nicht offline gespeichert werden.');
  });
  expect(localEventStore.saveEventsToCache).toHaveBeenCalledTimes(1);

  mockedEventsApi.__setEventsData([{
    id: 'aktualisierter-termin',
    title: 'Aktualisierter Termin',
    endTime: '2099-01-01T00:00:00.000Z',
  }]);
  await fireEvent.press(view.getByTestId('select-calendar-category'));
  await waitFor(() => {
    expect(view.getByTestId('calendar-storage-error').props.children).toBe('');
  });
  expect(localEventStore.saveEventsToCache).toHaveBeenCalledTimes(2);
});

beforeEach(() => {
  localEventStore.loadCachedEvents.mockReset().mockResolvedValue(null);
  localEventStore.saveEventsToCache.mockReset().mockResolvedValue(undefined);
  mockedEventsApi.__resetServerAvailability();
  calendarFilterPreference.clearCalendarFilterPreference.mockReset().mockResolvedValue(undefined);
  calendarFilterPreference.loadCalendarFilterPreference.mockReset().mockResolvedValue(null);
  calendarFilterPreference.saveCalendarFilterPreference.mockReset().mockResolvedValue(undefined);
  bookmarkStore.loadBookmarksForUser.mockReset().mockResolvedValue([]);
  bookmarkStore.getAnonymousBookmarksForImport.mockReset().mockResolvedValue([]);
  bookmarkStore.importAnonymousBookmarksForUser.mockReset().mockResolvedValue([]);
  bookmarkStore.reconcileBookmarks.mockReset().mockImplementation(
    async (_userId: string, remote: RemoteBookmark[]) => ({
      eventIds: remote.filter((bookmark) => bookmark.is_favorite).map((bookmark) => bookmark.event_id),
      pendingCount: 0,
    }),
  );
  bookmarkStore.setBookmarksFavorite.mockReset().mockResolvedValue([]);
  mockedSupabase.supabase.auth.getSession.mockReset().mockResolvedValue({
    data: { session: null },
    error: null,
  });
  mockedSupabase.__setMockAuthUser(null);
  mockedSupabase.supabase.auth.getUser.mockReset().mockImplementation(async () =>
    mockedSupabase.__getMockAuthUser(),
  );
  mockedSupabase.supabase.auth.signOut.mockClear();
  mockedSupabase.fetchRemoteBookmarks.mockReset().mockResolvedValue([]);
  mockedSupabase.saveRemoteBookmark.mockReset().mockResolvedValue(undefined);
  bookmarkStore.prepareBookmarksForSync.mockReset().mockResolvedValue({});
  const shouldUpload = (jest.requireMock('@/services/localBookmarkStore') as {
    shouldUploadBookmarkChange: jest.Mock<
      (change: { isFavorite: boolean }, remote?: RemoteBookmark) => boolean
    >;
  }).shouldUploadBookmarkChange;
  shouldUpload.mockReset().mockImplementation(
    (change: { isFavorite: boolean }, remote?: RemoteBookmark) =>
      !remote || remote.is_favorite !== change.isFavorite,
  );
});

afterEach(() => {
  AppState.currentState = 'unknown';
  jest.restoreAllMocks();
  jest.clearAllMocks();
  jest.useRealTimers();
  mockedSupabase.__resetChannels();
});

test('zeigt beim Kaltstart erst nach der Sitzungsprüfung die Favoriten des angemeldeten Kontos', async () => {
  const sessionLoad = deferred<{
    data: { session: { user: { id: string } } };
    error: null;
  }>();
  mockedSupabase.supabase.auth.getSession.mockReturnValue(sessionLoad.promise);
  mockedSupabase.__setMockAuthUser('konto-a');
  bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string | null) =>
    Promise.resolve(userId === 'konto-a' ? ['konto-favorit'] : ['gast-favorit']),
  );
  mockedSupabase.fetchRemoteBookmarks.mockResolvedValue([{
    event_id: 'konto-favorit',
    is_favorite: true,
    updated_at: '2026-01-01T00:00:00.000Z',
    revision: 1,
  }]);

  const view = await renderProvider();

  expect(view.getByTestId('bookmark-ids').props.children).toBe('');
  expect(bookmarkStore.loadBookmarksForUser).not.toHaveBeenCalled();

  await act(async () => {
    sessionLoad.resolve({
      data: { session: { user: { id: 'konto-a' } } },
      error: null,
    });
    await sessionLoad.promise;
  });

  await waitFor(() => {
    expect(view.getByTestId('bookmark-ids').props.children).toBe('konto-favorit');
  });
  expect(bookmarkStore.loadBookmarksForUser).toHaveBeenCalledWith('konto-a');
  expect(bookmarkStore.loadBookmarksForUser).not.toHaveBeenCalledWith(null);
});

test('meldet ein auf einem anderen Gerät gelöschtes Konto ab und erhält andere lokale Favoriten', async () => {
  AppState.currentState = 'active';
  let accountDeletedOnFirstDevice = false;
  mockedSupabase.__setMockAuthUser('konto-a');
  mockedSupabase.supabase.auth.getSession.mockResolvedValue({
    data: { session: { user: { id: 'konto-a' } } },
    error: null,
  });
  mockedSupabase.supabase.auth.getUser.mockImplementation(async () => accountDeletedOnFirstDevice
    ? { data: { user: null }, error: { status: 404 } }
    : { data: { user: { id: 'konto-a' } }, error: null });
  bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string | null) =>
    Promise.resolve(
      userId === 'konto-a'
        ? ['favorit-geloeschtes-konto']
        : userId === 'konto-b'
          ? ['favorit-anderes-konto']
          : ['gast-favorit'],
    ),
  );
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async (userId: string) => userId === 'konto-a'
    ? [{
        event_id: 'favorit-geloeschtes-konto',
        is_favorite: true,
        updated_at: '2026-01-01T00:00:00.000Z',
        revision: 1,
      }]
    : userId === 'konto-b'
      ? [{
          event_id: 'favorit-anderes-konto',
          is_favorite: true,
          updated_at: '2026-01-01T00:00:00.000Z',
          revision: 2,
        }]
      : []);
  const appStateSpy = jest.spyOn(AppState, 'addEventListener');
  const view = await renderProvider();

  await waitFor(() => {
    expect(bookmarkStore.loadBookmarksForUser).toHaveBeenCalledWith('konto-a');
  });
  await waitFor(() => {
    expect(view.getByTestId('auth-state').props.children).toBe('true');
    expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-geloeschtes-konto');
  });
  const appStateChangeListener = appStateSpy.mock.calls
    .find(([eventName]) => eventName === 'change')?.[1];
  expect(appStateChangeListener).toBeDefined();

  // The first device deletes the account; the second checks its session after resuming.
  accountDeletedOnFirstDevice = true;
  await act(async () => {
    appStateChangeListener?.('active');
  });

  await waitFor(() => {
    expect(mockedSupabase.supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(view.getByTestId('auth-state').props.children).toBe('false');
    expect(view.getByTestId('bookmark-ids').props.children).toBe('gast-favorit');
  });
  expect(bookmarkStore.loadBookmarksForUser).toHaveBeenCalledWith(null);
  expect(view.getByTestId('bookmark-ids').props.children).not.toContain(
    'favorit-geloeschtes-konto',
  );

  await emitUser('konto-b');
  await waitFor(() => {
    expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-anderes-konto');
  });
  expect(bookmarkStore.loadBookmarksForUser).toHaveBeenCalledWith('konto-b');
  expect(bookmarkStore.loadBookmarksForUser).toHaveBeenCalledWith('konto-a');
});

test('blendet verbliebene Kontofavoriten beim Neustart ohne Sitzung aus', async () => {
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string | null) =>
    Promise.resolve(userId === null ? ['gast-favorit'] : ['konto-favorit']),
  );

  const view = await renderProvider();

  await waitFor(() => {
    expect(view.getByTestId('bookmark-ids').props.children).toBe('gast-favorit');
  });
  expect(bookmarkStore.loadBookmarksForUser).toHaveBeenCalledWith(null);
  expect(bookmarkStore.loadBookmarksForUser).not.toHaveBeenCalledWith('konto-a');
  expect(mockedSupabase.fetchRemoteBookmarks).not.toHaveBeenCalled();
  expect(announce).not.toHaveBeenCalled();
});

test.each(['Erfolg', 'Fehler'] as const)(
  'verwirft eine verspätete Gastfavoriten-Übernahme (%s) nach erneutem Login desselben Kontos',
  async (settlement) => {
    const oldSessionImport = deferred<string[]>();
    let accountALoadCount = 0;
    bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string | null) => {
      if (userId !== 'konto-a') return Promise.resolve([]);
      accountALoadCount += 1;
      return Promise.resolve(accountALoadCount === 1 ? ['favorit-vorher'] : ['favorit-neu']);
    });
    bookmarkStore.getAnonymousBookmarksForImport.mockResolvedValue(['gast-favorit']);
    bookmarkStore.importAnonymousBookmarksForUser.mockReturnValue(oldSessionImport.promise);
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    const view = await renderProvider();

    await emitUser('konto-a');
    await waitFor(() => {
      expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-vorher');
      expect(view.getByTestId('legacy-bookmark-import-count').props.children).toBe('1');
    });

    await act(async () => {
      void fireEvent.press(view.getByTestId('import-legacy-bookmarks'));
    });
    expect(bookmarkStore.importAnonymousBookmarksForUser).toHaveBeenCalledTimes(1);

    await act(async () => {
      mockedSupabase.__emitAuthStateChange('SIGNED_OUT', null);
    });
    await waitFor(() => {
      expect(view.getByTestId('auth-state').props.children).toBe('false');
      expect(view.getByTestId('legacy-bookmark-import-count').props.children).toBe('0');
    });

    await emitUser('konto-a');
    await waitFor(() => {
      expect(accountALoadCount).toBe(2);
      expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-neu');
      expect(view.getByTestId('legacy-bookmark-import-count').props.children).toBe('1');
    });
    expect(view.getByTestId('bookmark-sync-status').props.children).toBe('local');
    const anonymousCheckCount = bookmarkStore.getAnonymousBookmarksForImport.mock.calls.length;
    const prepareCount = bookmarkStore.prepareBookmarksForSync.mock.calls.length;
    const remoteFetchCount = mockedSupabase.fetchRemoteBookmarks.mock.calls.length;
    const reconciliationCount = bookmarkStore.reconcileBookmarks.mock.calls.length;
    announce.mockClear();

    await act(async () => {
      if (settlement === 'Erfolg') {
        oldSessionImport.resolve(['favorit-alt', 'gast-favorit']);
        await oldSessionImport.promise;
      } else {
        oldSessionImport.reject(new Error('late old-session import failure'));
        await oldSessionImport.promise.catch(() => undefined);
      }
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.getByTestId('auth-state').props.children).toBe('true');
    expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-neu');
    expect(view.getByTestId('legacy-bookmark-import-count').props.children).toBe('1');
    expect(view.getByTestId('storage-error').props.children).toBe('');
    expect(view.getByTestId('bookmark-sync-status').props.children).toBe('local');
    expect(view.getByTestId('bookmark-sync-error').props.children).toBe('');
    expect(bookmarkStore.getAnonymousBookmarksForImport).toHaveBeenCalledTimes(anonymousCheckCount);
    expect(bookmarkStore.prepareBookmarksForSync).toHaveBeenCalledTimes(prepareCount);
    expect(mockedSupabase.fetchRemoteBookmarks).toHaveBeenCalledTimes(remoteFetchCount);
    expect(bookmarkStore.reconcileBookmarks).toHaveBeenCalledTimes(reconciliationCount);
    expect(announce).not.toHaveBeenCalled();
  },
);

test('sagt externe Merkliste-Änderungen einmal an, ohne den Accessibility-Fokus zu verschieben', async () => {
  AppState.currentState = 'active';
  let remoteFavorite = false;
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () => remoteFavorite ? [{
    event_id: 'turnier-neu',
    is_favorite: true,
    updated_at: '2026-01-01T00:00:00.000Z',
    revision: 1,
  }] : []);
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  const sendAccessibilityEvent = jest
    .spyOn(AccessibilityInfo, 'sendAccessibilityEvent')
    .mockImplementation(() => {});
  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => expect(mockedSupabase.fetchRemoteBookmarks).toHaveBeenCalledWith('konto-a'));
  announce.mockClear();

  remoteFavorite = true;
  await act(async () => {
    mockedSupabase.__emitBookmarkRealtime();
  });

  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('turnier-neu'));
  await waitFor(() => expect(announce).toHaveBeenCalledTimes(1));
  expect(announce).toHaveBeenLastCalledWith(
    'Merkliste aktualisiert: Hinzugefügt: FNCS Challenger Cup.',
  );

  remoteFavorite = false;
  await act(async () => {
    mockedSupabase.__emitBookmarkRealtime();
  });

  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe(''));
  await waitFor(() => expect(announce).toHaveBeenCalledTimes(2));
  expect(announce).toHaveBeenLastCalledWith(
    'Merkliste aktualisiert: Entfernt: FNCS Challenger Cup.',
  );
  expect(sendAccessibilityEvent).not.toHaveBeenCalled();
});

test('fasst mehrere externe Merkliste-Änderungen einmalig und ohne Fokuswechsel zusammen', async () => {
  AppState.currentState = 'active';
  let remoteFavoriteIds = ['turnier-neu', 'turnier-zweit'];
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () =>
    remoteFavoriteIds.map((event_id, revision) => ({
      event_id,
      is_favorite: true,
      updated_at: '2026-01-01T00:00:00.000Z',
      revision,
    })),
  );
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  const sendAccessibilityEvent = jest
    .spyOn(AccessibilityInfo, 'sendAccessibilityEvent')
    .mockImplementation(() => {});
  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => {
    expect(view.getByTestId('bookmark-ids').props.children).toBe('turnier-neu,turnier-zweit');
  });
  announce.mockClear();

  remoteFavoriteIds = ['turnier-dritt', 'turnier-viert'];
  await act(async () => {
    mockedSupabase.__emitBookmarkRealtime();
  });

  await waitFor(() => {
    expect(view.getByTestId('bookmark-ids').props.children).toBe('turnier-dritt,turnier-viert');
  });
  await waitFor(() => expect(announce).toHaveBeenCalledTimes(1));
  expect(announce).toHaveBeenLastCalledWith(
    'Merkliste aktualisiert: Hinzugefügt: FNCS Dritter Cup, FNCS Vierter Cup. Entfernt: FNCS Challenger Cup, FNCS Zweiter Cup.',
  );
  expect(sendAccessibilityEvent).not.toHaveBeenCalled();
});

test('verwirft verspätete externe Merkliste-Änderungen nach einem Kontowechsel', async () => {
  AppState.currentState = 'active';
  const accountAExternalChange = deferred<RemoteBookmark[]>();
  let accountAFetches = 0;
  let accountBExternalFavorite = false;
  bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string | null) =>
    Promise.resolve(userId === 'konto-b' ? ['favorit-b'] : []),
  );
  mockedSupabase.fetchRemoteBookmarks.mockImplementation((userId: string) => {
    if (userId === 'konto-a') {
      accountAFetches += 1;
      return accountAFetches === 3
        ? accountAExternalChange.promise
        : Promise.resolve(accountAFetches > 3 ? [{
          event_id: 'favorit-a',
          is_favorite: true,
          updated_at: '2026-01-01T00:00:00.000Z',
          revision: 1,
        }] : []);
    }
    return Promise.resolve([
      {
        event_id: 'favorit-b',
        is_favorite: true,
        updated_at: '2026-01-01T00:00:00.000Z',
        revision: 1,
      },
      ...(accountBExternalFavorite ? [{
        event_id: 'turnier-zweit',
        is_favorite: true,
        updated_at: '2026-01-01T00:00:00.000Z',
        revision: 2,
      }] : []),
    ]);
  });
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  const view = await renderProvider();

  await emitUser('konto-a');
  await waitFor(() => expect(accountAFetches).toBe(2));
  await act(async () => {
    mockedSupabase.__emitBookmarkRealtime();
  });
  await waitFor(() => expect(accountAFetches).toBe(3));

  await emitUser('konto-b');
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-b'));
  announce.mockClear();

  await act(async () => {
    accountAExternalChange.resolve([{
      event_id: 'favorit-a',
      is_favorite: true,
      updated_at: '2026-01-01T00:00:00.000Z',
      revision: 2,
    }]);
    await accountAExternalChange.promise;
  });

  expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-b');
  expect(announce).not.toHaveBeenCalled();
  expect(
    (bookmarkStore.reconcileBookmarks.mock.calls as [string, RemoteBookmark[]][])
      .some(([userId, remote]) =>
        userId === 'konto-a' && remote.some((bookmark) => bookmark.event_id === 'favorit-a'),
      ),
  ).toBe(false);

  accountBExternalFavorite = true;
  await act(async () => {
    mockedSupabase.__emitBookmarkRealtime();
  });

  await waitFor(() =>
    expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-b,turnier-zweit'),
  );
  await waitFor(() => expect(announce).toHaveBeenCalledTimes(1));
  expect(announce).toHaveBeenLastCalledWith(
    'Merkliste aktualisiert: Hinzugefügt: FNCS Zweiter Cup.',
  );
});

test('nimmt den Realtime-Kanal nach einem Verbindungsausfall wieder auf und gleicht Favoriten ab', async () => {
  AppState.currentState = 'active';
  let remoteFavorite = false;
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () => remoteFavorite ? [{
    event_id: 'turnier-neu',
    is_favorite: true,
    updated_at: '2026-01-01T00:00:00.000Z',
    revision: 1,
  }] : []);
  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => expect(mockedSupabase.fetchRemoteBookmarks).toHaveBeenCalledWith('konto-a'));
  expect(mockedSupabase.__channelCount()).toBe(1);

  jest.useFakeTimers();
  await act(async () => {
    mockedSupabase.__emitRealtimeStatus('CHANNEL_ERROR');
    await jest.advanceTimersByTimeAsync(1_000);
  });

  expect(mockedSupabase.__channelCount()).toBe(2);
  remoteFavorite = true;
  await act(async () => {
    mockedSupabase.__emitRealtimeStatus('SUBSCRIBED');
  });
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('turnier-neu'));
  expect(view.getByTestId('bookmark-realtime-unavailable').props.children).toBe('false');

  remoteFavorite = false;
  await act(async () => {
    mockedSupabase.__emitBookmarkRealtime();
  });
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe(''));
  expect(mockedSupabase.saveRemoteBookmark).not.toHaveBeenCalled();
});

test('sagt Änderungen nach einer Offlinephase einmalig an und verschiebt dabei nicht den Fokus', async () => {
  AppState.currentState = 'active';
  let remoteFavoriteIds = ['turnier-neu'];
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () =>
    remoteFavoriteIds.map((event_id, revision) => ({
      event_id,
      is_favorite: true,
      updated_at: '2026-01-01T00:00:00.000Z',
      revision,
    })),
  );
  bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string | null) =>
    Promise.resolve(userId === 'konto-a' ? ['turnier-neu'] : []),
  );
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  const sendAccessibilityEvent = jest
    .spyOn(AccessibilityInfo, 'sendAccessibilityEvent')
    .mockImplementation(() => {});
  const appStateSpy = jest.spyOn(AppState, 'addEventListener');
  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => {
    expect(view.getByTestId('bookmark-ids').props.children).toBe('turnier-neu');
    expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced');
  });
  const appStateChangeListener = appStateSpy.mock.calls
    .find(([eventName]) => eventName === 'change')?.[1];
  expect(appStateChangeListener).toBeDefined();
  announce.mockClear();

  jest.useFakeTimers();
  await act(async () => {
    mockedSupabase.__emitRealtimeStatus('CHANNEL_ERROR');
    await jest.advanceTimersByTimeAsync(1_000);
  });
  expect(mockedSupabase.__channelCount()).toBe(2);

  remoteFavoriteIds = ['turnier-zweit'];
  mockedSupabase.fetchRemoteBookmarks.mockRejectedValueOnce(new Error('offline'));
  await act(async () => {
    appStateChangeListener?.('active');
  });
  await waitFor(() => {
    expect(view.getByTestId('bookmark-sync-status').props.children).toBe('pending');
  });
  expect(announce).not.toHaveBeenCalled();

  await act(async () => {
    mockedSupabase.__emitRealtimeStatus('SUBSCRIBED', 1);
  });
  await waitFor(() => {
    expect(view.getByTestId('bookmark-ids').props.children).toBe('turnier-zweit');
    expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced');
  });
  expect(announce).toHaveBeenCalledTimes(1);
  expect(announce).toHaveBeenLastCalledWith(
    'Merkliste aktualisiert: Hinzugefügt: FNCS Zweiter Cup. Entfernt: FNCS Challenger Cup.',
  );

  const fetchesAfterReconnect = mockedSupabase.fetchRemoteBookmarks.mock.calls.length;
  await act(async () => {
    mockedSupabase.__emitBookmarkRealtime();
    appStateChangeListener?.('active');
    mockedSupabase.__emitBookmarkRealtime();
    appStateChangeListener?.('active');
  });
  await waitFor(() =>
    expect(mockedSupabase.fetchRemoteBookmarks.mock.calls.length).toBeGreaterThan(fetchesAfterReconnect),
  );
  expect(announce).toHaveBeenCalledTimes(1);
  expect(sendAccessibilityEvent).not.toHaveBeenCalled();
});

test('zeigt einen Realtime-Ausfall sofort und beendet den Hinweis erst nach erfolgreichem Abgleich', async () => {
  AppState.currentState = 'active';
  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));
  expect(view.getByTestId('bookmark-realtime-unavailable').props.children).toBe('false');

  jest.useFakeTimers();
  await act(async () => {
    mockedSupabase.__emitRealtimeStatus('CHANNEL_ERROR', 0);
  });
  expect(view.getByTestId('bookmark-realtime-unavailable').props.children).toBe('true');

  await act(async () => {
    await jest.advanceTimersByTimeAsync(1_000);
  });
  expect(mockedSupabase.__channelCount()).toBe(2);
  mockedSupabase.fetchRemoteBookmarks.mockRejectedValueOnce(new Error('temporary read failure'));
  await act(async () => {
    mockedSupabase.__emitRealtimeStatus('SUBSCRIBED', 1);
  });
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('pending'));
  expect(view.getByTestId('bookmark-realtime-unavailable').props.children).toBe('true');

  mockedSupabase.fetchRemoteBookmarks.mockResolvedValue([]);
  await act(async () => {
    await fireEvent.press(view.getByTestId('retry-bookmark-sync'));
  });
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));
  expect(view.getByTestId('bookmark-realtime-unavailable').props.children).toBe('false');
});

test('übersteht gestaffelte Kanalfehler ohne veraltete Favoriten oder doppelte erfolgreiche Änderungen', async () => {
  AppState.currentState = 'active';
  const pending = new Map([[
    'turnier-neu',
    { isFavorite: true, updatedAt: '2026-01-01T00:00:00.000Z' },
  ]]);
  const remote = new Map<string, boolean>();
  let successfulWrites = 0;

  bookmarkStore.prepareBookmarksForSync.mockImplementation(async () =>
    Object.fromEntries([...pending.entries()].map(([eventId, change]) => [eventId, { ...change }])),
  );
  bookmarkStore.reconcileBookmarks.mockImplementation(async (
    _userId: string,
    remoteBookmarks: RemoteBookmark[],
  ) => {
    const remoteById = new Map(remoteBookmarks.map((bookmark) => [bookmark.event_id, bookmark]));
    for (const [eventId, change] of pending) {
      if (remoteById.get(eventId)?.is_favorite === change.isFavorite) pending.delete(eventId);
    }
    const eventIds = new Set(
      remoteBookmarks.filter((bookmark) => bookmark.is_favorite).map((bookmark) => bookmark.event_id),
    );
    for (const [eventId, change] of pending) {
      if (change.isFavorite) eventIds.add(eventId);
      else eventIds.delete(eventId);
    }
    return { eventIds: [...eventIds], pendingCount: pending.size };
  });
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () =>
    [...remote.entries()].map(([event_id, is_favorite], revision) => ({
      event_id,
      is_favorite,
      updated_at: '2026-01-01T00:00:00.000Z',
      revision,
    })),
  );
  mockedSupabase.saveRemoteBookmark.mockImplementationOnce(async () => {
    throw new Error('temporary write failure');
  }).mockImplementation(async (eventId: string, change: { isFavorite: boolean }) => {
    successfulWrites += 1;
    remote.set(eventId, change.isFavorite);
  });

  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('pending'));
  expect(mockedSupabase.saveRemoteBookmark).toHaveBeenCalledTimes(1);

  // Ein anderes Gerät speichert während der Wiederverbindung einen weiteren Favoriten.
  remote.set('turnier-zweit', true);
  jest.useFakeTimers();

  await act(async () => {
    mockedSupabase.__emitRealtimeStatus('CHANNEL_ERROR', 0);
    await jest.advanceTimersByTimeAsync(1_000);
  });
  expect(mockedSupabase.__channelCount()).toBe(2);

  await act(async () => {
    mockedSupabase.__emitRealtimeStatus('TIMED_OUT', 1);
    await jest.advanceTimersByTimeAsync(1_999);
  });
  expect(mockedSupabase.__channelCount()).toBe(2);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1);
  });
  expect(mockedSupabase.__channelCount()).toBe(3);

  await act(async () => {
    mockedSupabase.__emitRealtimeStatus('CLOSED', 2);
    await jest.advanceTimersByTimeAsync(3_999);
  });
  expect(mockedSupabase.__channelCount()).toBe(3);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1);
  });
  expect(mockedSupabase.__channelCount()).toBe(4);

  await act(async () => {
    mockedSupabase.__emitRealtimeStatus('SUBSCRIBED', 3);
  });
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));
  expect(view.getByTestId('bookmark-ids').props.children).toBe('turnier-zweit,turnier-neu');
  expect([...remote.entries()]).toEqual([
    ['turnier-zweit', true],
    ['turnier-neu', true],
  ]);
  expect(successfulWrites).toBe(1);
  expect(mockedSupabase.saveRemoteBookmark).toHaveBeenCalledTimes(2);
  expect(pending.size).toBe(0);
});

test('sendet nach Teilbestätigung nur das noch offene Turnier erneut', async () => {
  AppState.currentState = 'active';
  const pending = new Map([
    ['turnier-bestaetigt', { isFavorite: true, updatedAt: '2026-01-01T00:00:00.000Z' }],
    ['turnier-offen', { isFavorite: false, updatedAt: '2026-01-01T00:00:00.000Z' }],
  ]);
  const remote = new Map<string, boolean>([['turnier-offen', true]]);
  let failOpenTurnierOnce = true;

  bookmarkStore.loadBookmarksForUser.mockImplementation(async (userId: string | null) =>
    userId === 'konto-a' ? ['turnier-bestaetigt'] : [],
  );
  bookmarkStore.prepareBookmarksForSync.mockImplementation(async () =>
    Object.fromEntries([...pending.entries()].map(([eventId, change]) => [eventId, { ...change }])),
  );
  bookmarkStore.reconcileBookmarks.mockImplementation(async (
    _userId: string,
    remoteBookmarks: RemoteBookmark[],
  ) => {
    const remoteById = new Map(remoteBookmarks.map((bookmark) => [bookmark.event_id, bookmark]));
    for (const [eventId, change] of pending) {
      if (remoteById.get(eventId)?.is_favorite === change.isFavorite) pending.delete(eventId);
    }
    const eventIds = new Set(
      remoteBookmarks.filter((bookmark) => bookmark.is_favorite).map((bookmark) => bookmark.event_id),
    );
    for (const [eventId, change] of pending) {
      if (change.isFavorite) eventIds.add(eventId);
      else eventIds.delete(eventId);
    }
    return { eventIds: [...eventIds], pendingCount: pending.size };
  });
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () =>
    [...remote.entries()].map(([event_id, is_favorite], revision) => ({
      event_id,
      is_favorite,
      updated_at: '2026-01-01T00:00:00.000Z',
      revision,
    })),
  );
  mockedSupabase.saveRemoteBookmark.mockImplementation(async (
    eventId: string,
    change: { isFavorite: boolean },
  ) => {
    if (eventId === 'turnier-offen' && failOpenTurnierOnce) {
      failOpenTurnierOnce = false;
      throw new Error('temporary write failure');
    }
    remote.set(eventId, change.isFavorite);
  });

  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('pending'));
  expect([...pending.keys()]).toEqual(['turnier-offen']);
  expect(pending.get('turnier-offen')?.isFavorite).toBe(false);
  expect(mockedSupabase.saveRemoteBookmark.mock.calls.map(([eventId]) => eventId))
    .toEqual(['turnier-bestaetigt', 'turnier-offen']);
  expect(remote.get('turnier-bestaetigt')).toBe(true);
  expect(remote.get('turnier-offen')).toBe(true);
  expect(view.getByTestId('bookmark-ids').props.children).toBe('turnier-bestaetigt');

  await act(async () => {
    await fireEvent.press(view.getByTestId('retry-bookmark-sync'));
  });
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));

  expect(mockedSupabase.saveRemoteBookmark.mock.calls.map(([eventId]) => eventId))
    .toEqual(['turnier-bestaetigt', 'turnier-offen', 'turnier-offen']);
  expect([...remote.entries()]).toEqual([
    ['turnier-offen', false],
    ['turnier-bestaetigt', true],
  ]);
  expect(pending.size).toBe(0);
});

test('sagt lokale Speichern-Aktionen nicht zusätzlich an', async () => {
  let remoteFavorite = false;
  let pendingFavorite: boolean | null = null;
  bookmarkStore.setBookmarksFavorite.mockImplementation(async (
    _userId: string,
    _eventIds: string[],
    isFavorite: boolean,
  ) => {
    pendingFavorite = isFavorite;
    return isFavorite ? ['turnier-neu'] : [];
  });
  bookmarkStore.prepareBookmarksForSync.mockImplementation(async () => pendingFavorite === null
    ? {}
    : {
        'turnier-neu': {
          isFavorite: pendingFavorite,
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      });
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () => remoteFavorite ? [{
    event_id: 'turnier-neu',
    is_favorite: true,
    updated_at: '2026-01-01T00:00:00.000Z',
    revision: 1,
  }] : []);
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));
  announce.mockClear();

  remoteFavorite = true;
  await act(async () => {
    await fireEvent.press(view.getByTestId('toggle-bookmark'));
  });
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('turnier-neu'));
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));

  remoteFavorite = false;
  await act(async () => {
    await fireEvent.press(view.getByTestId('toggle-bookmark'));
  });
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe(''));

  expect(announce).not.toHaveBeenCalled();
});

test('meldet einen Fehler beim Laden lokaler Favoriten verständlich', async () => {
  bookmarkStore.loadBookmarksForUser.mockRejectedValue(new Error('device storage unavailable'));

  const view = await renderProvider();

  await waitFor(() => {
    expect(view.getByTestId('storage-error').props.children).toBe(
      'Favoriten konnten nicht geladen werden.',
    );
  });
  expect(view.getByTestId('bookmark-ids').props.children).toBe('');
  expect(view.getByTestId('can-retry-local-bookmark-load').props.children).toBe('true');
});

test('lädt lokale Favoriten nach einem Ladefehler erneut und entfernt den Fehler bei Erfolg', async () => {
  bookmarkStore.loadBookmarksForUser
    .mockRejectedValueOnce(new Error('device storage unavailable'))
    .mockResolvedValueOnce(['erneut-geladen']);
  const view = await renderProvider();

  await waitFor(() => expect(view.getByTestId('can-retry-local-bookmark-load').props.children).toBe('true'));
  await act(async () => {
    await fireEvent.press(view.getByTestId('retry-local-bookmark-load'));
  });

  expect(bookmarkStore.loadBookmarksForUser).toHaveBeenCalledTimes(2);
  expect(bookmarkStore.loadBookmarksForUser).toHaveBeenLastCalledWith(null);
  expect(view.getByTestId('bookmark-ids').props.children).toBe('erneut-geladen');
  expect(view.getByTestId('storage-error').props.children).toBe('');
  expect(view.getByTestId('can-retry-local-bookmark-load').props.children).toBe('false');
});

test('blockiert schnelle parallele lokale Favoriten-Neuversuche bis die Antwort eintrifft', async () => {
  const slowRetry = deferred<string[]>();
  let loadCount = 0;
  bookmarkStore.loadBookmarksForUser.mockImplementation(() => {
    loadCount += 1;
    if (loadCount === 1) return Promise.reject(new Error('device storage unavailable'));
    return slowRetry.promise;
  });
  const view = await renderProvider();

  await waitFor(() =>
    expect(view.getByTestId('can-retry-local-bookmark-load').props.children).toBe('true'),
  );
  await act(async () => {
    await fireEvent.press(view.getByTestId('retry-local-bookmark-load-twice'));
  });

  expect(loadCount).toBe(2);
  expect(view.getByTestId('is-retrying-local-bookmark-load').props.children).toBe('true');

  await act(async () => {
    await fireEvent.press(view.getByTestId('retry-local-bookmark-load-twice'));
  });
  expect(loadCount).toBe(2);

  await act(async () => {
    slowRetry.resolve(['erneut-geladen']);
    await slowRetry.promise;
  });

  expect(view.getByTestId('bookmark-ids').props.children).toBe('erneut-geladen');
  expect(view.getByTestId('is-retrying-local-bookmark-load').props.children).toBe('false');
});

test('behält den verständlichen Ladefehler, wenn das erneute Laden erneut scheitert', async () => {
  bookmarkStore.loadBookmarksForUser.mockRejectedValue(new Error('device storage unavailable'));
  const view = await renderProvider();

  await waitFor(() => expect(view.getByTestId('can-retry-local-bookmark-load').props.children).toBe('true'));
  await act(async () => {
    await fireEvent.press(view.getByTestId('retry-local-bookmark-load'));
  });

  expect(view.getByTestId('storage-error').props.children).toBe(
    'Favoriten konnten nicht geladen werden.',
  );
  expect(view.getByTestId('can-retry-local-bookmark-load').props.children).toBe('true');
});

test('verwirft verspätete lokale Favoriten eines Neuladeversuchs nach dem Kontowechsel', async () => {
  const accountARetry = deferred<string[]>();
  let accountALoadCount = 0;
  bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string | null) => {
    if (userId === 'konto-a') {
      accountALoadCount += 1;
      return accountALoadCount === 1
        ? Promise.reject(new Error('device storage unavailable'))
        : accountARetry.promise;
    }
    return Promise.resolve(userId === 'konto-b' ? ['favorit-b'] : []);
  });
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async (userId: string) =>
    userId === 'konto-b' ? [{
      event_id: 'favorit-b',
      is_favorite: true,
      updated_at: '2026-01-01T00:00:00.000Z',
      revision: 1,
    }] : [],
  );
  const view = await renderProvider();

  await emitUser('konto-a');
  await waitFor(() => expect(view.getByTestId('can-retry-local-bookmark-load').props.children).toBe('true'));
  await act(async () => {
    void fireEvent.press(view.getByTestId('retry-local-bookmark-load'));
  });
  await waitFor(() => expect(accountALoadCount).toBe(2));

  await emitUser('konto-b');
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-b'));
  await act(async () => {
    accountARetry.resolve(['favorit-a']);
    await accountARetry.promise;
  });

  expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-b');
  expect(view.getByTestId('storage-error').props.children).toBe('');
  expect(view.getByTestId('can-retry-local-bookmark-load').props.children).toBe('false');
});

test('zeigt einen verspäteten Ladefehler des Neuladeversuchs nicht für das neue Konto', async () => {
  const accountARetry = deferred<string[]>();
  let accountALoadCount = 0;
  bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string | null) => {
    if (userId === 'konto-a') {
      accountALoadCount += 1;
      return accountALoadCount === 1
        ? Promise.reject(new Error('device storage unavailable'))
        : accountARetry.promise;
    }
    return Promise.resolve(userId === 'konto-b' ? ['favorit-b'] : []);
  });
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async (userId: string) =>
    userId === 'konto-b' ? [{
      event_id: 'favorit-b',
      is_favorite: true,
      updated_at: '2026-01-01T00:00:00.000Z',
      revision: 1,
    }] : [],
  );
  const view = await renderProvider();

  await emitUser('konto-a');
  await waitFor(() => expect(view.getByTestId('can-retry-local-bookmark-load').props.children).toBe('true'));
  await act(async () => {
    void fireEvent.press(view.getByTestId('retry-local-bookmark-load'));
  });
  await waitFor(() => expect(accountALoadCount).toBe(2));

  await emitUser('konto-b');
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-b'));
  await act(async () => {
    accountARetry.reject(new Error('late account A storage failure'));
    await accountARetry.promise.catch(() => undefined);
  });

  expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-b');
  expect(view.getByTestId('storage-error').props.children).toBe('');
  expect(view.getByTestId('can-retry-local-bookmark-load').props.children).toBe('false');
});

test.each(['Erfolg', 'Fehler'] as const)(
  'verwirft ein verspätetes manuelles Ladeergebnis (%s) nach Ab- und erneutem Login desselben Kontos',
  async (settlement) => {
    const oldSessionRetry = deferred<string[]>();
    let accountALoadCount = 0;
    bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string | null) => {
      if (userId !== 'konto-a') return Promise.resolve([]);
      accountALoadCount += 1;
      if (accountALoadCount === 1) {
        return Promise.reject(new Error('device storage unavailable'));
      }
      if (accountALoadCount === 2) return oldSessionRetry.promise;
      return Promise.resolve(['favorit-neu']);
    });
    mockedSupabase.fetchRemoteBookmarks.mockImplementation(async (userId: string) =>
      userId === 'konto-a' ? [{
        event_id: 'favorit-neu',
        is_favorite: true,
        updated_at: '2026-01-01T00:00:00.000Z',
        revision: 1,
      }] : [],
    );
    const view = await renderProvider();

    await emitUser('konto-a');
    await waitFor(() => {
      expect(accountALoadCount).toBe(1);
      expect(view.getByTestId('can-retry-local-bookmark-load').props.children).toBe('true');
    });
    await act(async () => {
      void fireEvent.press(view.getByTestId('retry-local-bookmark-load'));
    });
    await waitFor(() => expect(accountALoadCount).toBe(2));
    expect(view.getByTestId('is-retrying-local-bookmark-load').props.children).toBe('true');

    await act(async () => {
      mockedSupabase.__emitAuthStateChange('SIGNED_OUT', null);
    });
    await waitFor(() => {
      expect(view.getByTestId('auth-state').props.children).toBe('false');
      expect(view.getByTestId('bookmark-ids').props.children).toBe('');
      expect(view.getByTestId('storage-error').props.children).toBe('');
      expect(view.getByTestId('can-retry-local-bookmark-load').props.children).toBe('false');
    });

    await emitUser('konto-a');
    await waitFor(() => {
      expect(accountALoadCount).toBe(3);
      expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-neu');
    });
    await waitFor(() => {
      expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced');
    });
    expect(view.getByTestId('storage-error').props.children).toBe('');
    expect(view.getByTestId('can-retry-local-bookmark-load').props.children).toBe('false');
    const reconciliationCount = bookmarkStore.reconcileBookmarks.mock.calls.length;

    await act(async () => {
      if (settlement === 'Erfolg') {
        oldSessionRetry.resolve(['favorit-alt']);
        await oldSessionRetry.promise;
      } else {
        oldSessionRetry.reject(new Error('late old-session storage failure'));
        await oldSessionRetry.promise.catch(() => undefined);
      }
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-neu');
    expect(view.getByTestId('storage-error').props.children).toBe('');
    expect(view.getByTestId('can-retry-local-bookmark-load').props.children).toBe('false');
    expect(view.getByTestId('is-retrying-local-bookmark-load').props.children).toBe('false');
    expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced');
    expect(view.getByTestId('bookmark-sync-error').props.children).toBe('');
    expect(bookmarkStore.reconcileBookmarks).toHaveBeenCalledTimes(reconciliationCount);
  },
);

test('zeigt einen Favoriten erst nach erfolgreichem lokalem Speichern an', async () => {
  bookmarkStore.setBookmarksFavorite.mockRejectedValue(new Error('device storage unavailable'));
  const view = await renderProvider();
  await emitUser('konto-a');

  await waitFor(() => expect(bookmarkStore.loadBookmarksForUser).toHaveBeenCalledWith('konto-a'));
  await act(async () => {
    await fireEvent.press(view.getByTestId('toggle-bookmark'));
  });

  expect(view.getByTestId('bookmark-ids').props.children).toBe('');
  expect(view.getByTestId('storage-error').props.children).toBe(
    'Favorit konnte nicht gespeichert werden. Bitte versuche es erneut.',
  );
});

test('behält Favoriten bei einem fehlgeschlagenen lokalen Löschen bei', async () => {
  mockedSupabase.fetchRemoteBookmarks.mockResolvedValue([{
    event_id: 'bereits-gespeichert',
    is_favorite: true,
    updated_at: '2026-01-01T00:00:00.000Z',
    revision: 1,
  }]);
  bookmarkStore.setBookmarksFavorite.mockRejectedValue(new Error('device storage unavailable'));
  const view = await renderProvider();
  await emitUser('konto-a');

  await waitFor(() => {
    expect(view.getByTestId('bookmark-ids').props.children).toBe('bereits-gespeichert');
  });
  await act(async () => {
    await fireEvent.press(view.getByTestId('clear-bookmarks'));
  });

  expect(view.getByTestId('bookmark-ids').props.children).toBe('bereits-gespeichert');
  expect(view.getByTestId('storage-error').props.children).toBe(
    'Favoriten konnten nicht gelöscht werden. Bitte versuche es erneut.',
  );
});

test('zeigt nach einem Kontowechsel während des lokalen Ladens nur die Favoriten des neuen Kontos', async () => {
  const accountALoad = deferred<string[]>();
  bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string) =>
    userId === 'konto-a' ? accountALoad.promise : Promise.resolve(['favorit-b']),
  );
  mockedSupabase.fetchRemoteBookmarks.mockResolvedValue([{
    event_id: 'favorit-b',
    is_favorite: true,
    updated_at: '2026-01-01T00:00:00.000Z',
    revision: 1,
  }]);
  const view = await renderProvider();

  await emitUser('konto-a');
  await waitFor(() => expect(bookmarkStore.loadBookmarksForUser).toHaveBeenCalledWith('konto-a'));

  await emitUser('konto-b');
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-b'));

  await act(async () => {
    accountALoad.resolve(['favorit-a']);
    await accountALoad.promise;
  });

  expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-b');
});

test('zeigt nach Abmeldung während Kontoladen und Sync nur Gastfavoriten', async () => {
  AppState.currentState = 'active';
  const accountALoad = deferred<string[]>();
  const accountARemote = deferred<RemoteBookmark[]>();
  bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string | null) => {
    if (userId === 'konto-a') return accountALoad.promise;
    return Promise.resolve(['gast-favorit']);
  });
  mockedSupabase.fetchRemoteBookmarks.mockImplementation((userId: string) =>
    userId === 'konto-a' ? accountARemote.promise : Promise.resolve([]),
  );
  const view = await renderProvider();
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('gast-favorit'));

  await emitUser('konto-a');
  await waitFor(() => expect(bookmarkStore.loadBookmarksForUser).toHaveBeenCalledWith('konto-a'));
  await act(async () => {
    mockedSupabase.__emitRealtimeStatus('SUBSCRIBED');
  });
  await waitFor(() => expect(mockedSupabase.fetchRemoteBookmarks).toHaveBeenCalledWith('konto-a'));

  await act(async () => {
    mockedSupabase.__emitAuthStateChange('SIGNED_OUT', null);
  });
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('gast-favorit'));

  await act(async () => {
    accountALoad.resolve(['konto-favorit']);
    accountARemote.resolve([{
      event_id: 'konto-favorit',
      is_favorite: true,
      updated_at: '2026-01-01T00:00:00.000Z',
      revision: 1,
    }]);
    await Promise.all([accountALoad.promise, accountARemote.promise]);
  });
  expect(view.getByTestId('bookmark-ids').props.children).toBe('gast-favorit');
  expect(
    (bookmarkStore.reconcileBookmarks.mock.calls as [string, RemoteBookmark[]][])
      .some(([userId, remote]) =>
        userId === 'konto-a' && remote.some((bookmark) => bookmark.event_id === 'konto-favorit'),
      ),
  ).toBe(false);
  expect(bookmarkStore.loadBookmarksForUser).toHaveBeenCalledWith(null);
});

test('verwirft einen verspäteten Speicherfehler des Kontos nach Abmeldung', async () => {
  const accountALoad = deferred<string[]>();
  bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string | null) => {
    if (userId === 'konto-a') return accountALoad.promise;
    return Promise.resolve(['gast-favorit']);
  });
  const view = await renderProvider();
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('gast-favorit'));

  await emitUser('konto-a');
  await waitFor(() => expect(bookmarkStore.loadBookmarksForUser).toHaveBeenCalledWith('konto-a'));

  await act(async () => {
    mockedSupabase.__emitAuthStateChange('SIGNED_OUT', null);
  });
  await waitFor(() => {
    expect(view.getByTestId('auth-state').props.children).toBe('false');
    expect(view.getByTestId('bookmark-ids').props.children).toBe('gast-favorit');
    expect(bookmarkStore.loadBookmarksForUser).toHaveBeenCalledWith(null);
  });

  await act(async () => {
    accountALoad.reject(new Error('device storage unavailable'));
    await accountALoad.promise.catch(() => undefined);
  });

  expect(view.getByTestId('bookmark-ids').props.children).toBe('gast-favorit');
  expect(view.getByTestId('storage-error').props.children).toBe('');
  expect(view.getByTestId('can-retry-local-bookmark-load').props.children).toBe('false');
});

test('verwirft ein verspätetes Kontospeichern nach Abmeldung und erhält die Gastfavoriten', async () => {
  const accountASave = deferred<string[]>();
  bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string | null) =>
    Promise.resolve(userId === null ? ['gast-favorit'] : []),
  );
  bookmarkStore.setBookmarksFavorite.mockImplementationOnce(() => accountASave.promise);
  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));

  await act(async () => {
    void fireEvent.press(view.getByTestId('toggle-bookmark'));
  });
  await waitFor(() => expect(bookmarkStore.setBookmarksFavorite).toHaveBeenCalledTimes(1));

  await act(async () => {
    mockedSupabase.__emitAuthStateChange('SIGNED_OUT', null);
  });
  await waitFor(() => {
    expect(view.getByTestId('auth-state').props.children).toBe('false');
    expect(view.getByTestId('bookmark-ids').props.children).toBe('gast-favorit');
    expect(bookmarkStore.loadBookmarksForUser).toHaveBeenCalledWith(null);
  });
  const remoteFetchesAfterLogout = mockedSupabase.fetchRemoteBookmarks.mock.calls.length;

  await act(async () => {
    accountASave.resolve(['konto-favorit']);
    await accountASave.promise;
  });

  expect(view.getByTestId('bookmark-ids').props.children).toBe('gast-favorit');
  expect(view.getByTestId('storage-error').props.children).toBe('');
  expect(mockedSupabase.fetchRemoteBookmarks).toHaveBeenCalledTimes(remoteFetchesAfterLogout);
});

test('überschreibt neue Favoriten nicht mit einer verspäteten Sync-Antwort des vorherigen Kontos', async () => {
  const accountARemote = deferred<RemoteBookmark[]>();
  let accountAFetches = 0;
  mockedSupabase.fetchRemoteBookmarks.mockImplementation((userId: string) => {
    if (userId === 'konto-a' && accountAFetches++ === 0) return accountARemote.promise;
    return Promise.resolve([{
      event_id: `favorit-${userId.slice(-1)}`,
      is_favorite: true,
      updated_at: '2026-01-01T00:00:00.000Z',
      revision: 1,
    }]);
  });
  const view = await renderProvider();

  await emitUser('konto-a');
  await waitFor(() =>
    expect(mockedSupabase.fetchRemoteBookmarks).toHaveBeenCalledWith('konto-a'),
  );

  await emitUser('konto-b');
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-b'));

  await act(async () => {
    accountARemote.resolve([{
      event_id: 'favorit-a',
      is_favorite: true,
      updated_at: '2026-01-01T00:00:00.000Z',
      revision: 1,
    }]);
    await accountARemote.promise;
  });
  expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-b');
  expect(
    (bookmarkStore.reconcileBookmarks.mock.calls as [string, RemoteBookmark[]][])
      .some(([userId, remote]) =>
        userId === 'konto-a' && remote.some((bookmark) => bookmark.event_id === 'favorit-a'),
      ),
  ).toBe(false);
});

test.each(['Erfolg', 'Fehler'] as const)(
  'verwirft eine alte Sync-%s-Antwort nach Ab- und erneuter Anmeldung desselben Kontos',
  async (settlement) => {
    AppState.currentState = 'active';
    const firstSessionExternalChange = deferred<RemoteBookmark[]>();
    let accountAFetches = 0;
    mockedSupabase.fetchRemoteBookmarks.mockImplementation((userId: string) => {
      if (userId !== 'konto-a') return Promise.resolve([]);
      accountAFetches += 1;
      if (accountAFetches === 3) return firstSessionExternalChange.promise;
      if (accountAFetches > 3) {
        return Promise.resolve([{
          event_id: 'favorit-neu',
          is_favorite: true,
          updated_at: '2026-01-01T00:00:00.000Z',
          revision: 2,
        }]);
      }
      return Promise.resolve([]);
    });
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    const view = await renderProvider();

    await emitUser('konto-a');
    await waitFor(() => expect(accountAFetches).toBe(2));
    await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));

    await act(async () => {
      mockedSupabase.__emitBookmarkRealtime();
    });
    await waitFor(() => expect(accountAFetches).toBe(3));

    await act(async () => {
      mockedSupabase.__emitAuthStateChange('SIGNED_OUT', null);
    });
    await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe(''));

    await emitUser('konto-a');
    await waitFor(() => expect(accountAFetches).toBe(5));
    await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-neu'));
    await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));
    announce.mockClear();

    await act(async () => {
      if (settlement === 'Erfolg') {
        firstSessionExternalChange.resolve([{
          event_id: 'favorit-alt',
          is_favorite: true,
          updated_at: '2026-01-01T00:00:00.000Z',
          revision: 3,
        }]);
        await firstSessionExternalChange.promise;
      } else {
        firstSessionExternalChange.reject(new Error('Die alte Synchronisierung ist fehlgeschlagen.'));
        await firstSessionExternalChange.promise.catch(() => undefined);
      }
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-neu');
    expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced');
    expect(view.getByTestId('bookmark-sync-error').props.children).toBe('');
    expect(announce).not.toHaveBeenCalled();
    expect(
      (bookmarkStore.reconcileBookmarks.mock.calls as [string, RemoteBookmark[]][])
        .some(([userId, remote]) =>
          userId === 'konto-a' && remote.some((bookmark) => bookmark.event_id === 'favorit-alt'),
        ),
    ).toBe(false);
  },
);

test('verwirft alte vorbereitete Favoritenänderungen nach Ab- und erneuter Anmeldung desselben Kontos', async () => {
  const firstSessionPreparation = deferred<Record<string, { isFavorite: boolean; updatedAt: string }>>();
  let firstPreparationResolved = false;
  void firstSessionPreparation.promise.then(() => {
    firstPreparationResolved = true;
  });
  let preparationCount = 0;
  bookmarkStore.prepareBookmarksForSync.mockImplementation(() => {
    preparationCount += 1;
    return preparationCount === 1
      ? firstSessionPreparation.promise
      : Promise.resolve({
          'favorit-neu': {
            isFavorite: true,
            updatedAt: '2026-01-02T00:00:00.000Z',
          },
        });
  });

  let remoteBookmark: RemoteBookmark | null = null;
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () =>
    remoteBookmark ? [remoteBookmark] : [],
  );
  mockedSupabase.saveRemoteBookmark.mockImplementation(async (
    eventId: string,
    change: { isFavorite: boolean },
  ) => {
    remoteBookmark = {
      event_id: eventId,
      is_favorite: change.isFavorite,
      updated_at: '2026-01-02T00:00:00.000Z',
      revision: 1,
    };
  });

  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => expect(preparationCount).toBe(1));

  await act(async () => {
    mockedSupabase.__emitAuthStateChange('SIGNED_OUT', null);
  });
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe(''));
  await emitUser('konto-a');

  await waitFor(() => expect(preparationCount).toBe(2));
  await waitFor(() => expect(mockedSupabase.saveRemoteBookmark).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-neu'));
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));

  expect(firstPreparationResolved).toBe(false);
  expect(mockedSupabase.saveRemoteBookmark).toHaveBeenCalledWith('favorit-neu', {
    isFavorite: true,
    updatedAt: '2026-01-02T00:00:00.000Z',
  });

  await act(async () => {
    firstSessionPreparation.resolve({
      'favorit-alt': {
        isFavorite: true,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    });
    await firstSessionPreparation.promise;
  });

  expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-neu');
  expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced');
  expect(mockedSupabase.saveRemoteBookmark).toHaveBeenCalledTimes(1);
  expect(
    (bookmarkStore.reconcileBookmarks.mock.calls as [string, RemoteBookmark[]][])
      .some(([, remote]) => remote.some((bookmark) => bookmark.event_id === 'favorit-alt')),
  ).toBe(false);
});

test.each(['Erfolg', 'Fehler'] as const)(
  'ignoriert eine verspätete Sync-Vorbereitungs-%s von Konto A nach dem Wechsel zu Konto B',
  async (settlement) => {
    const accountAPreparation = deferred<Record<string, { isFavorite: boolean; updatedAt: string }>>();
    let accountAPreparationSettled = false;
    void accountAPreparation.promise.then(
      () => {
        accountAPreparationSettled = true;
      },
      () => {
        accountAPreparationSettled = true;
      },
    );
    bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string | null) =>
      Promise.resolve(userId === 'konto-b' ? ['favorit-b'] : []),
    );
    bookmarkStore.prepareBookmarksForSync.mockImplementation((userId: string) =>
      userId === 'konto-a'
        ? accountAPreparation.promise
        : Promise.resolve({
            'favorit-b': {
              isFavorite: true,
              updatedAt: '2026-01-02T00:00:00.000Z',
            },
          }),
    );

    let accountBRemoteBookmark: RemoteBookmark | null = null;
    mockedSupabase.fetchRemoteBookmarks.mockImplementation((userId: string) =>
      Promise.resolve(userId === 'konto-b' && accountBRemoteBookmark
        ? [accountBRemoteBookmark]
        : []),
    );
    mockedSupabase.saveRemoteBookmark.mockImplementation(async (
      eventId: string,
      change: { isFavorite: boolean; updatedAt: string },
    ) => {
      accountBRemoteBookmark = {
        event_id: eventId,
        is_favorite: change.isFavorite,
        updated_at: change.updatedAt,
        revision: 1,
      };
    });
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});

    const view = await renderProvider();
    await emitUser('konto-a');
    await waitFor(() =>
      expect(bookmarkStore.prepareBookmarksForSync).toHaveBeenCalledWith('konto-a'),
    );

    await emitUser('konto-b');
    await waitFor(() => expect(mockedSupabase.saveRemoteBookmark).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-b'));
    await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));

    expect(accountAPreparationSettled).toBe(false);
    expect(bookmarkStore.prepareBookmarksForSync).toHaveBeenCalledWith('konto-b');
    expect(mockedSupabase.saveRemoteBookmark).toHaveBeenCalledWith('favorit-b', {
      isFavorite: true,
      updatedAt: '2026-01-02T00:00:00.000Z',
    });
    const accountBBookmarkIds = view.getByTestId('bookmark-ids').props.children;
    const accountBSyncStatus = view.getByTestId('bookmark-sync-status').props.children;
    const accountBSyncError = view.getByTestId('bookmark-sync-error').props.children;
    const saveCallsBeforeOldPreparationSettles = mockedSupabase.saveRemoteBookmark.mock.calls.length;
    const reconcileCallsBeforeOldPreparationSettles = bookmarkStore.reconcileBookmarks.mock.calls.length;
    announce.mockClear();

    await act(async () => {
      if (settlement === 'Erfolg') {
        accountAPreparation.resolve({
          'favorit-a': {
            isFavorite: true,
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        });
        await accountAPreparation.promise;
      } else {
        accountAPreparation.reject(new Error('Die alte Synchronisierungsvorbereitung ist fehlgeschlagen.'));
        await accountAPreparation.promise.catch(() => undefined);
      }
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(accountAPreparationSettled).toBe(true);
    expect(view.getByTestId('bookmark-ids').props.children).toBe(accountBBookmarkIds);
    expect(view.getByTestId('bookmark-sync-status').props.children).toBe(accountBSyncStatus);
    expect(view.getByTestId('bookmark-sync-error').props.children).toBe(accountBSyncError);
    expect(mockedSupabase.saveRemoteBookmark).toHaveBeenCalledTimes(saveCallsBeforeOldPreparationSettles);
    expect(bookmarkStore.reconcileBookmarks).toHaveBeenCalledTimes(reconcileCallsBeforeOldPreparationSettles);
    expect(announce).not.toHaveBeenCalled();
    expect(
      (bookmarkStore.reconcileBookmarks.mock.calls as [string, RemoteBookmark[]][])
        .every(([userId, remote]) =>
          userId === 'konto-b' && remote.every((bookmark) => bookmark.event_id === 'favorit-b'),
        ),
    ).toBe(true);
    expect(
      mockedSupabase.saveRemoteBookmark.mock.calls.every(([eventId]) => eventId === 'favorit-b'),
    ).toBe(true);
  },
);

test('synchronisiert nach mehreren schnellen Kontowechseln nur das zuletzt aktive Konto', async () => {
  const accountAPreparation = deferred<Record<string, { isFavorite: boolean; updatedAt: string }>>();
  const accountBPreparation = deferred<Record<string, { isFavorite: boolean; updatedAt: string }>>();
  let accountAPreparationSettled = false;
  let accountBPreparationSettled = false;
  void accountAPreparation.promise.then(
    () => { accountAPreparationSettled = true; },
    () => { accountAPreparationSettled = true; },
  );
  void accountBPreparation.promise.then(
    () => { accountBPreparationSettled = true; },
    () => { accountBPreparationSettled = true; },
  );

  bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string | null) =>
    Promise.resolve(userId === 'konto-c' ? ['favorit-c'] : []),
  );
  bookmarkStore.prepareBookmarksForSync.mockImplementation((userId: string) => {
    if (userId === 'konto-a') return accountAPreparation.promise;
    if (userId === 'konto-b') return accountBPreparation.promise;
    return Promise.resolve({
      'favorit-c': {
        isFavorite: true,
        updatedAt: '2026-01-03T00:00:00.000Z',
      },
    });
  });

  let accountCRemoteBookmark: RemoteBookmark | null = null;
  mockedSupabase.fetchRemoteBookmarks.mockImplementation((userId: string) =>
    Promise.resolve(userId === 'konto-c' && accountCRemoteBookmark ? [accountCRemoteBookmark] : []),
  );
  mockedSupabase.saveRemoteBookmark.mockImplementation(async (
    eventId: string,
    change: { isFavorite: boolean; updatedAt: string },
  ) => {
    accountCRemoteBookmark = {
      event_id: eventId,
      is_favorite: change.isFavorite,
      updated_at: change.updatedAt,
      revision: 1,
    };
  });

  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => expect(bookmarkStore.prepareBookmarksForSync).toHaveBeenCalledWith('konto-a'));

  await emitUser('konto-b');
  await waitFor(() => expect(bookmarkStore.prepareBookmarksForSync).toHaveBeenCalledWith('konto-b'));

  await emitUser('konto-c');
  await waitFor(() => expect(mockedSupabase.saveRemoteBookmark).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-c'));
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));

  expect(accountAPreparationSettled).toBe(false);
  expect(accountBPreparationSettled).toBe(false);
  expect(mockedSupabase.fetchRemoteBookmarks).toHaveBeenCalledWith('konto-c');
  expect(mockedSupabase.saveRemoteBookmark).toHaveBeenCalledWith('favorit-c', {
    isFavorite: true,
    updatedAt: '2026-01-03T00:00:00.000Z',
  });

  const fetchCountAfterAccountC = mockedSupabase.fetchRemoteBookmarks.mock.calls.length;
  const reconcileCallsAfterAccountC = bookmarkStore.reconcileBookmarks.mock.calls.length;
  await act(async () => {
    accountBPreparation.resolve({
      'favorit-b': {
        isFavorite: true,
        updatedAt: '2026-01-02T00:00:00.000Z',
      },
    });
    await accountBPreparation.promise;
    accountAPreparation.resolve({
      'favorit-a': {
        isFavorite: true,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    });
    await accountAPreparation.promise;
  });

  expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-c');
  expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced');
  expect(view.getByTestId('bookmark-sync-error').props.children).toBe('');
  expect(accountAPreparationSettled).toBe(true);
  expect(accountBPreparationSettled).toBe(true);
  expect(mockedSupabase.fetchRemoteBookmarks).toHaveBeenCalledTimes(fetchCountAfterAccountC);
  expect(bookmarkStore.reconcileBookmarks).toHaveBeenCalledTimes(reconcileCallsAfterAccountC);
  expect(mockedSupabase.saveRemoteBookmark.mock.calls).toEqual([[
    'favorit-c',
    { isFavorite: true, updatedAt: '2026-01-03T00:00:00.000Z' },
  ]]);
  expect(
    (bookmarkStore.reconcileBookmarks.mock.calls as [string, RemoteBookmark[]][])
      .every(([userId, remote]) =>
        userId === 'konto-c' && remote.every((bookmark) => bookmark.event_id === 'favorit-c'),
      ),
  ).toBe(true);
});

test('verwirft verspätetes Favoritenspeichern nach Ab- und erneuter Anmeldung desselben Kontos', async () => {
  const firstSessionSave = deferred<string[]>();
  let accountLoads = 0;
  let remoteFetches = 0;
  bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string | null) => {
    if (userId !== 'konto-a') return Promise.resolve([]);
    accountLoads += 1;
    return Promise.resolve(accountLoads === 1 ? [] : ['favorit-neu']);
  });
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () => {
    remoteFetches += 1;
    return remoteFetches > 2 ? [{
      event_id: 'favorit-neu',
      is_favorite: true,
      updated_at: '2026-01-01T00:00:00.000Z',
      revision: 2,
    }] : [];
  });
  bookmarkStore.setBookmarksFavorite.mockImplementationOnce(() => firstSessionSave.promise);
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  const view = await renderProvider();

  await emitUser('konto-a');
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));
  await act(async () => {
    void fireEvent.press(view.getByTestId('toggle-bookmark'));
  });
  await waitFor(() => expect(bookmarkStore.setBookmarksFavorite).toHaveBeenCalledTimes(1));

  await act(async () => {
    mockedSupabase.__emitAuthStateChange('SIGNED_OUT', null);
  });
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe(''));
  await emitUser('konto-a');
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-neu'));
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));
  const sessionFetchCount = remoteFetches;
  const sessionReconcileCount = bookmarkStore.reconcileBookmarks.mock.calls.length;
  announce.mockClear();

  await act(async () => {
    firstSessionSave.resolve(['favorit-alt']);
    await firstSessionSave.promise;
  });

  expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-neu');
  expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced');
  expect(view.getByTestId('bookmark-sync-error').props.children).toBe('');
  expect(view.getByTestId('storage-error').props.children).toBe('');
  expect(remoteFetches).toBe(sessionFetchCount);
  expect(bookmarkStore.reconcileBookmarks).toHaveBeenCalledTimes(sessionReconcileCount);
  expect(announce).not.toHaveBeenCalled();
});

test('verwirft verspätete Sync-Fehler des vorherigen Kontos samt Screenreader-Ansage', async () => {
  const accountAFetch = deferred<RemoteBookmark[]>();
  bookmarkStore.loadBookmarksForUser.mockImplementation((userId: string | null) =>
    Promise.resolve(userId === 'konto-b' ? ['favorit-b'] : []),
  );
  mockedSupabase.fetchRemoteBookmarks.mockImplementation((userId: string) =>
    userId === 'konto-a'
      ? accountAFetch.promise
      : Promise.reject(new Error('network failed')),
  );
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  const view = await renderProvider();

  await emitUser('konto-a');
  await waitFor(() =>
    expect(mockedSupabase.fetchRemoteBookmarks).toHaveBeenCalledWith('konto-a'),
  );
  await act(async () => {
    mockedSupabase.__emitBookmarkRealtime();
  });

  await emitUser('konto-b');
  await waitFor(() => expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-b'));
  await waitFor(() =>
    expect(view.getByTestId('bookmark-sync-status').props.children).toBe('pending'),
  );
  const accountBStatus = view.getByTestId('bookmark-sync-status').props.children;
  const accountBError = view.getByTestId('bookmark-sync-error').props.children;
  expect(accountBError).toBe(
    'Die Synchronisierung ist gerade nicht möglich. Deine Favoriten bleiben auf diesem Gerät gespeichert.',
  );
  announce.mockClear();

  await act(async () => {
    accountAFetch.reject(new Error('late account A failure'));
    await accountAFetch.promise.catch(() => undefined);
  });

  expect(view.getByTestId('bookmark-ids').props.children).toBe('favorit-b');
  expect(view.getByTestId('bookmark-sync-status').props.children).toBe(accountBStatus);
  expect(view.getByTestId('bookmark-sync-error').props.children).toBe(accountBError);
  expect(announce).not.toHaveBeenCalled();
});

test('führt parallele Wiederholungen und Realtime-Auslöser für denselben Favoriten nur einmal aus', async () => {
  const firstWrite = deferred<void>();
  let remoteFavorite = false;
  bookmarkStore.prepareBookmarksForSync.mockResolvedValue({
    'turnier-neu': { isFavorite: true, updatedAt: '2026-01-01T00:00:00.000Z' },
  });
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () => remoteFavorite ? [{
    event_id: 'turnier-neu',
    is_favorite: true,
    updated_at: '2026-01-01T00:00:00.000Z',
    revision: 1,
  }] : []);
  const saveRemoteBookmark = mockedSupabase.saveRemoteBookmark;
  saveRemoteBookmark.mockImplementation(async () => {
    await firstWrite.promise;
    remoteFavorite = true;
  });

  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => expect(saveRemoteBookmark).toHaveBeenCalledTimes(1));

  await act(async () => {
    await fireEvent.press(view.getByTestId('retry-bookmark-sync'));
    mockedSupabase.__emitBookmarkRealtime();
    await fireEvent.press(view.getByTestId('retry-bookmark-sync'));
  });
  await act(async () => {
    firstWrite.resolve();
    await firstWrite.promise;
  });

  await waitFor(() => expect(mockedSupabase.fetchRemoteBookmarks).toHaveBeenCalledTimes(4));
  expect(saveRemoteBookmark).toHaveBeenCalledTimes(1);
});

test('merkt App-Wechsel und 30-Sekunden-Timer während eines Syncs vor', async () => {
  AppState.currentState = 'active';
  const firstWrite = deferred<void>();
  let remoteFavorite = false;
  let pendingFavorite: boolean | null = true;
  bookmarkStore.loadBookmarksForUser.mockImplementation(async (userId: string | null) =>
    userId === 'konto-a' ? ['turnier-neu'] : [],
  );
  bookmarkStore.setBookmarksFavorite.mockImplementation(async (
    _userId: string,
    _eventIds: string[],
    isFavorite: boolean,
  ) => {
    pendingFavorite = isFavorite;
    return isFavorite ? ['turnier-neu'] : [];
  });
  bookmarkStore.prepareBookmarksForSync.mockImplementation(async () => pendingFavorite === null
    ? {}
    : {
        'turnier-neu': {
          isFavorite: pendingFavorite,
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      });
  bookmarkStore.reconcileBookmarks.mockImplementation(async (_userId: string, remote: RemoteBookmark[]) => {
    if (pendingFavorite !== null && remote.some((bookmark) =>
      bookmark.event_id === 'turnier-neu' && bookmark.is_favorite === pendingFavorite
    )) {
      pendingFavorite = null;
    }
    const eventIds = new Set(remote.filter((bookmark) => bookmark.is_favorite).map((bookmark) => bookmark.event_id));
    if (pendingFavorite === true) eventIds.add('turnier-neu');
    if (pendingFavorite === false) eventIds.delete('turnier-neu');
    return { eventIds: [...eventIds], pendingCount: pendingFavorite === null ? 0 : 1 };
  });
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () => [{
    event_id: 'turnier-neu',
    is_favorite: remoteFavorite,
    updated_at: '2026-01-01T00:00:00.000Z',
    revision: remoteFavorite ? 1 : 2,
  }]);
  const saveRemoteBookmark = mockedSupabase.saveRemoteBookmark;
  saveRemoteBookmark.mockImplementation(async (_eventId: string, change: { isFavorite: boolean }) => {
    if (saveRemoteBookmark.mock.calls.length === 1) await firstWrite.promise;
    remoteFavorite = change.isFavorite;
  });

  const view = await renderProvider();
  const appStateSpy = jest.spyOn(AppState, 'addEventListener');
  jest.useFakeTimers();
  await emitUser('konto-a');
  await waitFor(() => expect(saveRemoteBookmark).toHaveBeenCalledTimes(1));
  const appStateChangeListener = appStateSpy.mock.calls
    .find(([eventName]) => eventName === 'change')?.[1];
  expect(appStateChangeListener).toBeDefined();

  await act(async () => {
    await fireEvent.press(view.getByTestId('toggle-bookmark'));
  });
  await act(async () => {
    appStateChangeListener?.('active');
    await jest.advanceTimersByTimeAsync(30_000);
  });
  expect(saveRemoteBookmark).toHaveBeenCalledTimes(1);

  await act(async () => {
    firstWrite.resolve();
    await firstWrite.promise;
  });

  await waitFor(() => expect(saveRemoteBookmark).toHaveBeenCalledTimes(2));
  expect(saveRemoteBookmark.mock.calls.map((call: unknown[]) =>
    (call[1] as { isFavorite: boolean }).isFavorite,
  )).toEqual([true, false]);
  expect(remoteFavorite).toBe(false);
});

test('pausiert den Favoritenabgleich im Hintergrund und setzt ihn bei Rückkehr fort', async () => {
  AppState.currentState = 'active';
  const view = await renderProvider();
  const appStateSpy = jest.spyOn(AppState, 'addEventListener');
  jest.useFakeTimers();
  await emitUser('konto-a');
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));

  const appStateChangeListener = appStateSpy.mock.calls
    .find(([eventName]) => eventName === 'change')?.[1];
  expect(appStateChangeListener).toBeDefined();
  const fetchesBeforeBackground = mockedSupabase.fetchRemoteBookmarks.mock.calls.length;
  const writesBeforeBackground = mockedSupabase.saveRemoteBookmark.mock.calls.length;

  AppState.currentState = 'background';
  await act(async () => {
    appStateChangeListener?.('background');
    await jest.advanceTimersByTimeAsync(30_000);
  });
  expect(mockedSupabase.fetchRemoteBookmarks).toHaveBeenCalledTimes(fetchesBeforeBackground);
  expect(mockedSupabase.saveRemoteBookmark).toHaveBeenCalledTimes(writesBeforeBackground);

  AppState.currentState = 'active';
  await act(async () => {
    appStateChangeListener?.('active');
  });
  await waitFor(() => {
    expect(mockedSupabase.fetchRemoteBookmarks.mock.calls.length).toBeGreaterThan(
      fetchesBeforeBackground,
    );
  });
});

test('räumt Favoriten-Listener und Intervall nach Abmeldung auf', async () => {
  AppState.currentState = 'active';
  const view = await renderProvider();
  const removeAppStateListener = jest.fn();
  let appStateChangeListener: ((state: string) => void) | undefined;
  const appStateSpy = jest.spyOn(AppState, 'addEventListener').mockImplementation(
    (_eventName, listener) => {
      appStateChangeListener = listener as (state: string) => void;
      return { remove: removeAppStateListener } as never;
    },
  );
  jest.useFakeTimers();
  const setIntervalSpy = jest.spyOn(globalThis, 'setInterval');
  const clearIntervalSpy = jest.spyOn(globalThis, 'clearInterval');

  await emitUser('konto-a');
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));

  const retryIntervalIndex = (setIntervalSpy.mock.calls as unknown[][]).findIndex(
    (call) => call[1] === 30_000,
  );
  expect(retryIntervalIndex).toBeGreaterThanOrEqual(0);
  const retryInterval = setIntervalSpy.mock.results[retryIntervalIndex]?.value as
    ReturnType<typeof setInterval> | undefined;
  const retryTick = setIntervalSpy.mock.calls[retryIntervalIndex]?.[0] as (() => void) | undefined;
  expect(retryInterval).toBeDefined();
  expect(retryTick).toBeDefined();
  expect(appStateChangeListener).toBeDefined();

  const fetchesBeforeSignOut = mockedSupabase.fetchRemoteBookmarks.mock.calls.length;
  const writesBeforeSignOut = mockedSupabase.saveRemoteBookmark.mock.calls.length;
  const sessionChecksBeforeSignOut = mockedSupabase.supabase.auth.getUser.mock.calls.length;

  await act(async () => {
    mockedSupabase.__emitAuthStateChange('SIGNED_OUT', null);
  });
  await waitFor(() => expect(view.getByTestId('auth-state').props.children).toBe('false'));

  expect(removeAppStateListener).toHaveBeenCalledTimes(1);
  expect(clearIntervalSpy).toHaveBeenCalledWith(retryInterval);

  await act(async () => {
    retryTick?.();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(mockedSupabase.supabase.auth.getUser).toHaveBeenCalledTimes(sessionChecksBeforeSignOut);
  expect(mockedSupabase.fetchRemoteBookmarks).toHaveBeenCalledTimes(fetchesBeforeSignOut);
  expect(mockedSupabase.saveRemoteBookmark).toHaveBeenCalledTimes(writesBeforeSignOut);
  expect(appStateSpy).toHaveBeenCalledWith('change', expect.any(Function));
});

test('sendet gespeicherte neueste Favoritenänderungen direkt nach einem Neustart', async () => {
  AppState.currentState = 'active';
  const pending = new Map([
    ['turnier-neu', { isFavorite: true, updatedAt: '2026-01-02T00:00:00.000Z' }],
    ['turnier-entfernt', { isFavorite: false, updatedAt: '2026-01-03T00:00:00.000Z' }],
    ['turnier-weiterhin', { isFavorite: true, updatedAt: '2026-01-04T00:00:00.000Z' }],
  ]);
  const remote = new Map<string, boolean>([
    ['turnier-neu', false],
    ['turnier-entfernt', true],
    ['turnier-weiterhin', false],
  ]);

  bookmarkStore.loadBookmarksForUser.mockImplementation(async (userId: string | null) =>
    userId === 'konto-a' ? ['turnier-neu', 'turnier-weiterhin'] : [],
  );
  bookmarkStore.prepareBookmarksForSync.mockImplementation(async () =>
    Object.fromEntries([...pending.entries()].map(([eventId, change]) => [eventId, { ...change }])),
  );
  bookmarkStore.reconcileBookmarks.mockImplementation(async (
    _userId: string,
    remoteBookmarks: RemoteBookmark[],
  ) => {
    const remoteById = new Map(remoteBookmarks.map((bookmark) => [bookmark.event_id, bookmark]));
    for (const [eventId, change] of pending) {
      if (remoteById.get(eventId)?.is_favorite === change.isFavorite) pending.delete(eventId);
    }
    const eventIds = new Set(
      remoteBookmarks.filter((bookmark) => bookmark.is_favorite).map((bookmark) => bookmark.event_id),
    );
    for (const [eventId, change] of pending) {
      if (change.isFavorite) eventIds.add(eventId);
      else eventIds.delete(eventId);
    }
    return { eventIds: [...eventIds], pendingCount: pending.size };
  });
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () =>
    [...remote.entries()].map(([event_id, is_favorite], revision) => ({
      event_id,
      is_favorite,
      updated_at: '2026-01-04T00:00:00.000Z',
      revision,
    })),
  );
  mockedSupabase.saveRemoteBookmark.mockImplementation(async (
    eventId: string,
    change: { isFavorite: boolean },
  ) => {
    remote.set(eventId, change.isFavorite);
  });

  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));

  expect(mockedSupabase.saveRemoteBookmark.mock.calls.map(([eventId, change]) => [
    eventId,
    change.isFavorite,
  ])).toEqual([
    ['turnier-neu', true],
    ['turnier-entfernt', false],
    ['turnier-weiterhin', true],
  ]);
  expect([...remote.entries()]).toEqual([
    ['turnier-neu', true],
    ['turnier-entfernt', false],
    ['turnier-weiterhin', true],
  ]);
  expect(view.getByTestId('bookmark-ids').props.children).toBe('turnier-neu,turnier-weiterhin');
  expect(pending.size).toBe(0);
});

test('synchronisiert die neueste lokale Änderung nach Abschluss eines laufenden Schreibens', async () => {
  const firstWrite = deferred<void>();
  let remoteFavorite = false;
  let pendingFavorite: boolean | null = true;
  bookmarkStore.loadBookmarksForUser.mockImplementation(async (userId: string | null) =>
    userId === 'konto-a' ? ['turnier-neu'] : [],
  );
  bookmarkStore.setBookmarksFavorite.mockImplementation(async (
    _userId: string,
    _eventIds: string[],
    isFavorite: boolean,
  ) => {
    pendingFavorite = isFavorite;
    return isFavorite ? ['turnier-neu'] : [];
  });
  bookmarkStore.prepareBookmarksForSync.mockImplementation(async () => pendingFavorite === null
    ? {}
    : {
        'turnier-neu': {
          isFavorite: pendingFavorite,
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      });
  bookmarkStore.reconcileBookmarks.mockImplementation(async (_userId: string, remote: RemoteBookmark[]) => {
    if (pendingFavorite !== null && remote.some((bookmark) =>
      bookmark.event_id === 'turnier-neu' && bookmark.is_favorite === pendingFavorite
    )) {
      pendingFavorite = null;
    }
    const eventIds = new Set(remote.filter((bookmark) => bookmark.is_favorite).map((bookmark) => bookmark.event_id));
    if (pendingFavorite === true) eventIds.add('turnier-neu');
    if (pendingFavorite === false) eventIds.delete('turnier-neu');
    return { eventIds: [...eventIds], pendingCount: pendingFavorite === null ? 0 : 1 };
  });
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () => [{
    event_id: 'turnier-neu',
    is_favorite: remoteFavorite,
    updated_at: '2026-01-01T00:00:00.000Z',
    revision: remoteFavorite ? 1 : 2,
  }]);
  const saveRemoteBookmark = mockedSupabase.saveRemoteBookmark;
  saveRemoteBookmark.mockImplementation(async (_eventId: string, change: { isFavorite: boolean }) => {
    if (saveRemoteBookmark.mock.calls.length === 1) await firstWrite.promise;
    remoteFavorite = change.isFavorite;
  });

  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => expect(saveRemoteBookmark).toHaveBeenCalledTimes(1));

  await act(async () => {
    await fireEvent.press(view.getByTestId('toggle-bookmark'));
  });
  await act(async () => {
    firstWrite.resolve();
    await firstWrite.promise;
  });

  await waitFor(() => expect(saveRemoteBookmark).toHaveBeenCalledTimes(2));
  expect(saveRemoteBookmark.mock.calls.map((call: unknown[]) =>
    (call[1] as { isFavorite: boolean }).isFavorite,
  )).toEqual([true, false]);
  expect(remoteFavorite).toBe(false);
});

test('synchronisiert eine neue lokale Änderung nach verzögerter Sync-Vorbereitung', async () => {
  const firstPreparation = deferred<Record<string, { isFavorite: boolean; updatedAt: string }>>();
  let firstPreparationResolved = false;
  void firstPreparation.promise.then(() => {
    firstPreparationResolved = true;
  });
  const pending = new Map<string, { isFavorite: boolean; updatedAt: string }>();
  const localIds = new Set<string>();
  const remote = new Map<string, boolean>();

  bookmarkStore.loadBookmarksForUser.mockImplementation(async (userId: string | null) =>
    userId === 'konto-a' ? [...localIds] : [],
  );
  bookmarkStore.setBookmarksFavorite.mockImplementation(async (
    _userId: string,
    eventIds: string[],
    isFavorite: boolean,
  ) => {
    for (const eventId of eventIds) {
      if (isFavorite) localIds.add(eventId);
      else localIds.delete(eventId);
      pending.set(eventId, { isFavorite, updatedAt: '2026-01-02T00:00:00.000Z' });
    }
    return [...localIds];
  });
  let preparationCount = 0;
  bookmarkStore.prepareBookmarksForSync.mockImplementation(async () => {
    preparationCount += 1;
    if (preparationCount === 1) return firstPreparation.promise;
    return Object.fromEntries([...pending.entries()].map(([eventId, change]) => [
      eventId,
      { ...change },
    ]));
  });
  bookmarkStore.reconcileBookmarks.mockImplementation(async (
    _userId: string,
    remoteBookmarks: RemoteBookmark[],
  ) => {
    const remoteById = new Map(remoteBookmarks.map((bookmark) => [bookmark.event_id, bookmark]));
    for (const [eventId, change] of pending) {
      if (remoteById.get(eventId)?.is_favorite === change.isFavorite) pending.delete(eventId);
    }
    const ids = new Set(
      remoteBookmarks.filter((bookmark) => bookmark.is_favorite).map((bookmark) => bookmark.event_id),
    );
    for (const [eventId, change] of pending) {
      if (change.isFavorite) ids.add(eventId);
      else ids.delete(eventId);
    }
    return { eventIds: [...ids], pendingCount: pending.size };
  });
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () =>
    [...remote.entries()].map(([event_id, is_favorite], revision) => ({
      event_id,
      is_favorite,
      updated_at: '2026-01-02T00:00:00.000Z',
      revision,
    })),
  );
  mockedSupabase.saveRemoteBookmark.mockImplementation(async (
    eventId: string,
    change: { isFavorite: boolean },
  ) => {
    remote.set(eventId, change.isFavorite);
  });

  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => expect(preparationCount).toBe(1));

  await act(async () => {
    await fireEvent.press(view.getByTestId('toggle-bookmark'));
  });

  expect(view.getByTestId('bookmark-ids').props.children).toBe('turnier-neu');
  expect(firstPreparationResolved).toBe(false);
  expect(mockedSupabase.saveRemoteBookmark).not.toHaveBeenCalled();

  await act(async () => {
    firstPreparation.resolve({});
    await firstPreparation.promise;
  });

  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));
  expect(preparationCount).toBe(2);
  expect(mockedSupabase.saveRemoteBookmark).toHaveBeenCalledWith('turnier-neu', {
    isFavorite: true,
    updatedAt: '2026-01-02T00:00:00.000Z',
  });
  expect([...localIds]).toEqual(['turnier-neu']);
  expect([...remote.entries()]).toEqual([['turnier-neu', true]]);
  expect(pending.size).toBe(0);
});

test('überträgt eine Favoritenentfernung während verzögerter Sync-Vorbereitung', async () => {
  const firstPreparation = deferred<Record<string, { isFavorite: boolean; updatedAt: string }>>();
  let firstPreparationResolved = false;
  void firstPreparation.promise.then(() => {
    firstPreparationResolved = true;
  });
  const localIds = new Set(['turnier-neu']);
  const pending = new Map<string, { isFavorite: boolean; updatedAt: string }>([
    ['turnier-neu', { isFavorite: true, updatedAt: '2026-01-01T00:00:00.000Z' }],
  ]);
  const remote = new Map<string, boolean>([['turnier-neu', true]]);
  let preparationCount = 0;

  bookmarkStore.loadBookmarksForUser.mockImplementation(async (userId: string | null) =>
    userId === 'konto-a' ? [...localIds] : [],
  );
  bookmarkStore.setBookmarksFavorite.mockImplementation(async (
    _userId: string,
    eventIds: string[],
    isFavorite: boolean,
  ) => {
    for (const eventId of eventIds) {
      if (isFavorite) localIds.add(eventId);
      else localIds.delete(eventId);
      pending.set(eventId, { isFavorite, updatedAt: '2026-01-02T00:00:00.000Z' });
    }
    return [...localIds];
  });
  bookmarkStore.prepareBookmarksForSync.mockImplementation(async () => {
    preparationCount += 1;
    if (preparationCount === 1) return firstPreparation.promise;
    return Object.fromEntries([...pending.entries()].map(([eventId, change]) => [
      eventId,
      { ...change },
    ]));
  });
  bookmarkStore.reconcileBookmarks.mockImplementation(async (
    _userId: string,
    remoteBookmarks: RemoteBookmark[],
  ) => {
    const remoteById = new Map(remoteBookmarks.map((bookmark) => [bookmark.event_id, bookmark]));
    for (const [eventId, change] of pending) {
      if (remoteById.get(eventId)?.is_favorite === change.isFavorite) pending.delete(eventId);
    }
    const ids = new Set(
      remoteBookmarks.filter((bookmark) => bookmark.is_favorite).map((bookmark) => bookmark.event_id),
    );
    for (const [eventId, change] of pending) {
      if (change.isFavorite) ids.add(eventId);
      else ids.delete(eventId);
    }
    return { eventIds: [...ids], pendingCount: pending.size };
  });
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () =>
    [...remote.entries()].map(([event_id, is_favorite], revision) => ({
      event_id,
      is_favorite,
      updated_at: '2026-01-02T00:00:00.000Z',
      revision,
    })),
  );
  mockedSupabase.saveRemoteBookmark.mockImplementation(async (
    eventId: string,
    change: { isFavorite: boolean },
  ) => {
    remote.set(eventId, change.isFavorite);
  });

  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => expect(preparationCount).toBe(1));

  await act(async () => {
    await fireEvent.press(view.getByTestId('toggle-bookmark'));
  });

  expect(view.getByTestId('bookmark-ids').props.children).toBe('');
  expect(firstPreparationResolved).toBe(false);
  expect([...localIds]).toEqual([]);
  expect(pending.get('turnier-neu')).toEqual({
    isFavorite: false,
    updatedAt: '2026-01-02T00:00:00.000Z',
  });
  expect(mockedSupabase.saveRemoteBookmark).not.toHaveBeenCalled();

  await act(async () => {
    firstPreparation.resolve({
      'turnier-neu': {
        isFavorite: true,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    });
    await firstPreparation.promise;
  });

  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));
  expect(firstPreparationResolved).toBe(true);
  expect(preparationCount).toBe(2);
  expect(mockedSupabase.saveRemoteBookmark.mock.calls.map(([eventId, change]) => [
    eventId,
    change.isFavorite,
  ])).toEqual([['turnier-neu', false]]);
  expect([...localIds]).toEqual([]);
  expect([...remote.entries()]).toEqual([['turnier-neu', false]]);
  expect(pending.size).toBe(0);
  expect(view.getByTestId('bookmark-ids').props.children).toBe('');
  expect(view.getByTestId('bookmark-sync-error').props.children).toBe('');
});

test('synchronisiert eine lokale Änderung nach fehlgeschlagener verzögerter Vorbereitung', async () => {
  const firstPreparation = deferred<Record<string, { isFavorite: boolean; updatedAt: string }>>();
  const pending = new Map<string, { isFavorite: boolean; updatedAt: string }>();
  const localIds = new Set<string>();
  const remote = new Map<string, boolean>();
  let preparationCount = 0;

  bookmarkStore.loadBookmarksForUser.mockImplementation(async (userId: string | null) =>
    userId === 'konto-a' ? [...localIds] : [],
  );
  bookmarkStore.setBookmarksFavorite.mockImplementation(async (
    _userId: string,
    eventIds: string[],
    isFavorite: boolean,
  ) => {
    for (const eventId of eventIds) {
      if (isFavorite) localIds.add(eventId);
      else localIds.delete(eventId);
      pending.set(eventId, { isFavorite, updatedAt: '2026-01-02T00:00:00.000Z' });
    }
    return [...localIds];
  });
  bookmarkStore.prepareBookmarksForSync.mockImplementation(async () => {
    preparationCount += 1;
    if (preparationCount === 1) return firstPreparation.promise;
    return Object.fromEntries([...pending.entries()].map(([eventId, change]) => [
      eventId,
      { ...change },
    ]));
  });
  bookmarkStore.reconcileBookmarks.mockImplementation(async (
    _userId: string,
    remoteBookmarks: RemoteBookmark[],
  ) => {
    const remoteById = new Map(remoteBookmarks.map((bookmark) => [bookmark.event_id, bookmark]));
    for (const [eventId, change] of pending) {
      if (remoteById.get(eventId)?.is_favorite === change.isFavorite) pending.delete(eventId);
    }
    const ids = new Set(
      remoteBookmarks.filter((bookmark) => bookmark.is_favorite).map((bookmark) => bookmark.event_id),
    );
    for (const [eventId, change] of pending) {
      if (change.isFavorite) ids.add(eventId);
      else ids.delete(eventId);
    }
    return { eventIds: [...ids], pendingCount: pending.size };
  });
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () =>
    [...remote.entries()].map(([event_id, is_favorite], revision) => ({
      event_id,
      is_favorite,
      updated_at: '2026-01-02T00:00:00.000Z',
      revision,
    })),
  );
  mockedSupabase.saveRemoteBookmark.mockImplementation(async (
    eventId: string,
    change: { isFavorite: boolean },
  ) => {
    remote.set(eventId, change.isFavorite);
  });

  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => expect(preparationCount).toBe(1));

  await act(async () => {
    await fireEvent.press(view.getByTestId('toggle-bookmark'));
  });

  expect(view.getByTestId('bookmark-ids').props.children).toBe('turnier-neu');
  expect([...localIds]).toEqual(['turnier-neu']);
  expect(pending.get('turnier-neu')).toEqual({
    isFavorite: true,
    updatedAt: '2026-01-02T00:00:00.000Z',
  });
  expect(mockedSupabase.saveRemoteBookmark).not.toHaveBeenCalled();

  await act(async () => {
    firstPreparation.reject(new Error('Die erste Vorbereitung ist fehlgeschlagen.'));
    await firstPreparation.promise.catch(() => undefined);
  });

  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));
  expect(preparationCount).toBe(2);
  expect(mockedSupabase.saveRemoteBookmark).toHaveBeenCalledWith('turnier-neu', {
    isFavorite: true,
    updatedAt: '2026-01-02T00:00:00.000Z',
  });
  expect([...localIds]).toEqual(['turnier-neu']);
  expect([...remote.entries()]).toEqual([['turnier-neu', true]]);
  expect(pending.size).toBe(0);
  expect(view.getByTestId('bookmark-ids').props.children).toBe('turnier-neu');
  expect(view.getByTestId('bookmark-sync-error').props.children).toBe('');
});

test('synchronisiert Favoriten nach einem Fehler der Vorbereitung über Wiederholen erneut', async () => {
  const pending = new Map([
    ['turnier-neu', { isFavorite: true, updatedAt: '2026-01-02T00:00:00.000Z' }],
  ]);
  const localIds = new Set(['turnier-neu']);
  const remote = new Map<string, boolean>();
  let preparationCount = 0;

  bookmarkStore.loadBookmarksForUser.mockImplementation(async (userId: string | null) =>
    userId === 'konto-a' ? [...localIds] : [],
  );
  bookmarkStore.prepareBookmarksForSync.mockImplementation(async () => {
    preparationCount += 1;
    if (preparationCount === 1) {
      throw new Error('Die lokale Vorbereitung ist vorübergehend fehlgeschlagen.');
    }
    return Object.fromEntries([...pending.entries()].map(([eventId, change]) => [
      eventId,
      { ...change },
    ]));
  });
  bookmarkStore.reconcileBookmarks.mockImplementation(async (
    _userId: string,
    remoteBookmarks: RemoteBookmark[],
  ) => {
    const remoteById = new Map(remoteBookmarks.map((bookmark) => [bookmark.event_id, bookmark]));
    for (const [eventId, change] of pending) {
      if (remoteById.get(eventId)?.is_favorite === change.isFavorite) pending.delete(eventId);
    }
    const eventIds = new Set(
      remoteBookmarks.filter((bookmark) => bookmark.is_favorite).map((bookmark) => bookmark.event_id),
    );
    for (const [eventId, change] of pending) {
      if (change.isFavorite) eventIds.add(eventId);
      else eventIds.delete(eventId);
    }
    return { eventIds: [...eventIds], pendingCount: pending.size };
  });
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () =>
    [...remote.entries()].map(([event_id, is_favorite], revision) => ({
      event_id,
      is_favorite,
      updated_at: '2026-01-02T00:00:00.000Z',
      revision,
    })),
  );
  mockedSupabase.saveRemoteBookmark.mockImplementation(async (
    eventId: string,
    change: { isFavorite: boolean },
  ) => {
    remote.set(eventId, change.isFavorite);
  });

  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => {
    expect(view.getByTestId('bookmark-sync-status').props.children).toBe('pending');
    expect(preparationCount).toBe(1);
  });

  const preparationError = view.getByTestId('bookmark-sync-error').props.children;
  expect(preparationError).toBeTruthy();
  expect(view.getByTestId('bookmark-ids').props.children).toBe('turnier-neu');
  expect([...localIds]).toEqual(['turnier-neu']);
  expect(mockedSupabase.fetchRemoteBookmarks).not.toHaveBeenCalled();
  expect(mockedSupabase.saveRemoteBookmark).not.toHaveBeenCalled();

  await act(async () => {
    await fireEvent.press(view.getByTestId('retry-bookmark-sync'));
  });

  await waitFor(() => {
    expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced');
    expect(view.getByTestId('bookmark-sync-error').props.children).toBe('');
  });
  expect(preparationCount).toBe(2);
  expect(mockedSupabase.fetchRemoteBookmarks).toHaveBeenCalledTimes(2);
  expect(mockedSupabase.saveRemoteBookmark).toHaveBeenCalledTimes(1);
  expect(mockedSupabase.saveRemoteBookmark).toHaveBeenCalledWith('turnier-neu', {
    isFavorite: true,
    updatedAt: '2026-01-02T00:00:00.000Z',
  });
  expect([...localIds]).toEqual(['turnier-neu']);
  expect([...remote.entries()]).toEqual([['turnier-neu', true]]);
  expect(pending.size).toBe(0);
  expect(view.getByTestId('bookmark-ids').props.children).toBe('turnier-neu');
  expect(view.getByTestId('bookmark-sync-error').props.children).toBe('');
});

test('synchronisiert während eines Schreibens die neuesten Änderungen für mehrere Turniere', async () => {
  const firstWrite = deferred<void>();
  const pending = new Map<string, { isFavorite: boolean; updatedAt: string }>([
    ['turnier-neu', { isFavorite: true, updatedAt: '2026-01-01T00:00:00.000Z' }],
    ['turnier-zweit', { isFavorite: false, updatedAt: '2026-01-01T00:00:00.000Z' }],
  ]);
  const localIds = new Set(['turnier-neu']);
  const remote = new Map<string, boolean>();
  bookmarkStore.loadBookmarksForUser.mockImplementation(async (userId: string | null) =>
    userId === 'konto-a' ? [...localIds] : [],
  );
  bookmarkStore.setBookmarksFavorite.mockImplementation(async (
    _userId: string,
    eventIds: string[],
    isFavorite: boolean,
  ) => {
    for (const eventId of eventIds) {
      if (isFavorite) localIds.add(eventId);
      else localIds.delete(eventId);
      pending.set(eventId, { isFavorite, updatedAt: '2026-01-02T00:00:00.000Z' });
    }
    return [...localIds];
  });
  bookmarkStore.prepareBookmarksForSync.mockImplementation(async () =>
    Object.fromEntries([...pending.entries()].map(([eventId, change]) => [eventId, { ...change }])),
  );
  bookmarkStore.reconcileBookmarks.mockImplementation(async (_userId: string, remoteBookmarks: RemoteBookmark[]) => {
    const remoteById = new Map(remoteBookmarks.map((bookmark) => [bookmark.event_id, bookmark]));
    for (const [eventId, change] of pending) {
      if (remoteById.get(eventId)?.is_favorite === change.isFavorite) pending.delete(eventId);
    }
    const ids = new Set(
      remoteBookmarks.filter((bookmark) => bookmark.is_favorite).map((bookmark) => bookmark.event_id),
    );
    for (const [eventId, change] of pending) {
      if (change.isFavorite) ids.add(eventId);
      else ids.delete(eventId);
    }
    return { eventIds: [...ids], pendingCount: pending.size };
  });
  mockedSupabase.fetchRemoteBookmarks.mockImplementation(async () =>
    [...remote.entries()].map(([event_id, is_favorite], revision) => ({
      event_id,
      is_favorite,
      updated_at: '2026-01-02T00:00:00.000Z',
      revision,
    })),
  );
  const saveRemoteBookmark = mockedSupabase.saveRemoteBookmark;
  saveRemoteBookmark.mockImplementation(async (
    eventId: string,
    change: { isFavorite: boolean },
  ) => {
    if (saveRemoteBookmark.mock.calls.length === 1) await firstWrite.promise;
    remote.set(eventId, change.isFavorite);
  });

  const view = await renderProvider();
  await emitUser('konto-a');
  await waitFor(() => expect(saveRemoteBookmark).toHaveBeenCalledTimes(1));

  await act(async () => {
    await fireEvent.press(view.getByTestId('toggle-bookmark'));
    await fireEvent.press(view.getByTestId('toggle-second-bookmark'));
  });
  expect(view.getByTestId('bookmark-ids').props.children).toBe('turnier-zweit');
  expect([...pending.entries()].map(([eventId, change]) => [eventId, change.isFavorite])).toEqual([
    ['turnier-neu', false],
    ['turnier-zweit', true],
  ]);

  await act(async () => {
    firstWrite.resolve();
    await firstWrite.promise;
  });

  await waitFor(() => expect(view.getByTestId('bookmark-sync-status').props.children).toBe('synced'));
  expect(saveRemoteBookmark.mock.calls.map((call: unknown[]) => [
    call[0],
    (call[1] as { isFavorite: boolean }).isFavorite,
  ])).toEqual([
    ['turnier-neu', true],
    ['turnier-zweit', false],
    ['turnier-neu', false],
    ['turnier-zweit', true],
  ]);
  expect([...remote.entries()]).toEqual([
    ['turnier-neu', false],
    ['turnier-zweit', true],
  ]);
  expect(pending.size).toBe(0);
});
