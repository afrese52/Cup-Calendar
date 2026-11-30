globalThis.IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { afterEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Pressable, Text } from 'react-native';
import {
  loadBookmarksForUser,
  prepareBookmarksForSync,
  reconcileBookmarks,
} from '@/services/localBookmarkStore';
import { AppProvider, useCupCal } from './AppContext';

afterEach(() => {
  jest.restoreAllMocks();
});

jest.mock('@react-native-async-storage/async-storage', () => {
  const devices = new Map<string, Map<string, string>>();
  let activeDevice = 'device-a';
  const valuesForActiveDevice = () => {
    let values = devices.get(activeDevice);
    if (!values) {
      values = new Map();
      devices.set(activeDevice, values);
    }
    return values;
  };
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (key: string) => valuesForActiveDevice().get(key) ?? null),
      setItem: jest.fn(async (key: string, value: string) => {
        valuesForActiveDevice().set(key, value);
      }),
      removeItem: jest.fn(async (key: string) => {
        valuesForActiveDevice().delete(key);
      }),
    },
    __setDevice: (deviceId: string) => { activeDevice = deviceId; },
    __setItem: (deviceId: string, key: string, value: string) => {
      let values = devices.get(deviceId);
      if (!values) {
        values = new Map();
        devices.set(deviceId, values);
      }
      values.set(key, value);
    },
  };
});

jest.mock('@workspace/api-client-react', () => {
  const response = { data: [] };
  return { useGetEvents: () => ({ data: response, isError: false }) };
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

jest.mock('@/services/supabase', () => {
  const userId = 'konto-a';
  const serverBookmarks = new Map<string, boolean>([['ausstehende-entfernung', true]]);
  let revision = 0;
  let authListener:
    | ((event: string, session: { user: { id: string } } | null) => void)
    | undefined;
  return {
    supabase: {
      auth: {
        getSession: jest.fn(async () => ({
          data: { session: null },
          error: null,
        })),
        getUser: jest.fn(async () => ({ data: { user: { id: userId } }, error: null })),
        onAuthStateChange: jest.fn((listener: typeof authListener) => {
          authListener = listener;
          return { data: { subscription: { unsubscribe: jest.fn() } } };
        }),
      },
      channel: jest.fn(() => {
        const channel = {
          on: jest.fn(function (this: typeof channel) { return this; }),
          subscribe: jest.fn(function (this: typeof channel) { return this; }),
        };
        return channel;
      }),
      removeChannel: jest.fn(async () => undefined),
    },
    fetchRemoteBookmarks: jest.fn(async () => [...serverBookmarks].map(([event_id, is_favorite]) => ({
      event_id,
      is_favorite,
      updated_at: '2026-01-01T00:00:00.000Z',
      revision: ++revision,
    }))),
    saveRemoteBookmark: jest.fn(async (eventId: string, change: { isFavorite: boolean }) => {
      serverBookmarks.set(eventId, change.isFavorite);
    }),
    __serverBookmarks: serverBookmarks,
    __emitUser: () => authListener?.('SIGNED_IN', { user: { id: userId } }),
  };
});

function BookmarkImportHarness() {
  const {
    bookmarkedIds,
    bookmarkSyncStatus,
    legacyBookmarkImportCount,
    importLegacyBookmarks,
  } = useCupCal();
  return (
    <>
      <Text testID="bookmark-ids">{bookmarkedIds.join(',')}</Text>
      <Text testID="sync-status">{bookmarkSyncStatus}</Text>
      <Text testID="import-count">{String(legacyBookmarkImportCount)}</Text>
      <Pressable testID="import-legacy-bookmarks" onPress={() => importLegacyBookmarks()}>
        <Text>Favoriten übernehmen</Text>
      </Pressable>
    </>
  );
}

const deviceStorage = jest.requireMock('@react-native-async-storage/async-storage') as {
  __setDevice: (deviceId: string) => void;
  __setItem: (deviceId: string, key: string, value: string) => void;
};
const mockedSupabase = jest.requireMock('@/services/supabase') as {
  saveRemoteBookmark: jest.Mock<(...args: any[]) => any>;
  __serverBookmarks: Map<string, boolean>;
  __emitUser: () => void;
};

async function renderClient() {
  const view = await render(
    <AppProvider>
      <BookmarkImportHarness />
    </AppProvider>,
  );
  await waitFor(() => expect(view.getByTestId('bookmark-ids')).toBeTruthy());
  return view;
}

test('synchronisiert übernommene Gastfavoriten, ohne ausstehende Entfernungen auf einem zweiten Gerät zurückzuholen', async () => {
  jest.spyOn(globalThis, 'setInterval').mockImplementation(
    () => 0 as unknown as ReturnType<typeof setInterval>,
  );
  deviceStorage.__setItem('device-a', 'cupcal.bookmarks.v2', JSON.stringify({
    anonymousIds: [],
    anonymousImportDeclinedUserIds: [],
    accounts: {
      'konto-a': {
        eventIds: [],
        pending: {
          'ausstehende-entfernung': {
            isFavorite: false,
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        },
        initialized: true,
      },
    },
  }));
  deviceStorage.__setItem(
    'device-a',
    'cupcal.bookmarks.v1',
    JSON.stringify(['gast-favorit', 'ausstehende-entfernung']),
  );
  deviceStorage.__setDevice('device-a');

  const firstDevice = await renderClient();
  await act(async () => mockedSupabase.__emitUser());
  await waitFor(() => expect(firstDevice.getByTestId('import-count').props.children).toBe('2'));
  await act(async () => {
    await fireEvent.press(firstDevice.getByTestId('import-legacy-bookmarks'));
  });

  await waitFor(() => expect(firstDevice.getByTestId('bookmark-ids').props.children).toBe('gast-favorit'));
  await waitFor(() => expect(firstDevice.getByTestId('sync-status').props.children).toBe('synced'));
  await waitFor(() => expect(mockedSupabase.__serverBookmarks.get('gast-favorit')).toBe(true));
  expect(mockedSupabase.__serverBookmarks.get('ausstehende-entfernung')).toBe(false);
  expect(mockedSupabase.saveRemoteBookmark.mock.calls.map(([eventId, change]) => [
    eventId,
    change.isFavorite,
  ]).sort(([leftEvent], [rightEvent]) => leftEvent.localeCompare(rightEvent))).toEqual([
    ['ausstehende-entfernung', false],
    ['gast-favorit', true],
  ]);
  firstDevice.unmount();

  deviceStorage.__setDevice('device-b');
  const remoteSnapshot = [...mockedSupabase.__serverBookmarks].map(([event_id, is_favorite], index) => ({
    event_id,
    is_favorite,
    updated_at: '2026-01-01T00:00:00.000Z',
    revision: index + 1,
  }));
  const secondDeviceState = await reconcileBookmarks('konto-a', remoteSnapshot);
  expect(secondDeviceState.eventIds).toEqual(['gast-favorit']);
  expect(await loadBookmarksForUser('konto-a')).toEqual(['gast-favorit']);
  expect(await prepareBookmarksForSync('konto-a')).toEqual({});
});
