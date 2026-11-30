import React from 'react';
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Platform, Pressable, Text } from 'react-native';
import { AppProvider, useCupCal } from './AppContext';

jest.mock('@react-native-async-storage/async-storage', () => {
  const values = new Map<string, string>();
  const storage = {
    __values: values,
    getItem: jest.fn(async (key: string) => values.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      values.set(key, value);
    }),
    removeItem: jest.fn(async (key: string) => {
      values.delete(key);
    }),
  };
  return { __esModule: true, default: storage, ...storage };
});

jest.mock('@workspace/api-client-react', () => {
  const eventsResponse = { data: [] };
  return {
    useGetEvents: () => ({ data: eventsResponse, isError: false }),
  };
});

jest.mock('@/services/localEventStore', () => ({
  loadCachedEvents: jest.fn(async () => null),
  saveEventsToCache: jest.fn(async () => undefined),
}));

jest.mock('@/services/supabase', () => {
  let authListener: ((event: string, session: { user: { id: string } } | null) => void) | undefined;
  const channel = {
    on: jest.fn(function (this: typeof channel) {
      return this;
    }),
    subscribe: jest.fn(function (this: typeof channel) {
      return this;
    }),
  };
  return {
    supabase: {
      auth: {
        getSession: jest.fn(async () => ({
          data: { session: { user: { id: 'konto-test' } } },
          error: null,
        })),
        onAuthStateChange: jest.fn((listener: typeof authListener) => {
          authListener = listener;
          return { data: { subscription: { unsubscribe: jest.fn() } } };
        }),
      },
      channel: jest.fn(() => channel),
      removeChannel: jest.fn(async () => undefined),
    },
    fetchRemoteBookmarks: jest.fn(async () => []),
    saveRemoteBookmark: jest.fn(async () => undefined),
  };
});

function NativeStorageState() {
  const {
    bookmarkedIds,
    bookmarkStorageError,
    toggleBookmark,
    bookmarkSyncStatus,
  } = useCupCal();
  return (
    <>
      <Text testID="bookmark-ids">{bookmarkedIds.join(',')}</Text>
      <Text testID="storage-error">{bookmarkStorageError ?? ''}</Text>
      <Text testID="bookmark-sync-status">{bookmarkSyncStatus}</Text>
      <Pressable testID="toggle-bookmark" onPress={() => toggleBookmark('turnier-test')}>
        <Text>Favorit ändern</Text>
      </Pressable>
    </>
  );
}

const nativeStorage = jest.requireMock('@react-native-async-storage/async-storage') as {
  __values: Map<string, string>;
  getItem: jest.Mock<(...args: any[]) => any>;
  setItem: jest.Mock<(...args: any[]) => any>;
  removeItem: jest.Mock<(...args: any[]) => any>;
};
const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(Platform, 'OS');

function setPlatformOS(platform: 'android' | 'ios') {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
}

beforeEach(() => {
  nativeStorage.__values.clear();
  nativeStorage.getItem.mockReset().mockImplementation(
    async (key: string) => nativeStorage.__values.get(key) ?? null,
  );
  nativeStorage.setItem.mockReset().mockImplementation(async (key: string, value: string) => {
    nativeStorage.__values.set(key, value);
  });
  nativeStorage.removeItem.mockReset().mockImplementation(async (key: string) => {
    nativeStorage.__values.delete(key);
  });
});

afterEach(() => {
  if (originalPlatformDescriptor) {
    Object.defineProperty(Platform, 'OS', originalPlatformDescriptor);
  }
});

test.each(['ios', 'android'] as const)(
  'zeigt nach einem nativen AsyncStorage-Lesefehler auf %s den verständlichen Ladefehler',
  async (platform) => {
    setPlatformOS(platform);
    nativeStorage.getItem.mockRejectedValue(new Error('native storage read failed'));

    const view = await render(
      <AppProvider>
        <NativeStorageState />
      </AppProvider>,
    );

    await waitFor(() => {
      expect(view.getByTestId('storage-error').props.children).toBe(
        'Favoriten konnten nicht geladen werden.',
      );
    });
    expect(view.getByTestId('bookmark-ids').props.children).toBe('');
  },
);

test.each(['ios', 'android'] as const)(
  'hält auf %s die sichtbaren Favoriten bei einem nativen AsyncStorage-Schreibfehler unverändert',
  async (platform) => {
    setPlatformOS(platform);
    nativeStorage.__values.set(
      'cupcal.bookmarks.v2',
      JSON.stringify({
        anonymousIds: [],
        anonymousImportDeclinedUserIds: [],
        accounts: {
          'konto-test': {
            eventIds: ['bereits-gespeichert'],
            pending: {
              'bereits-gespeichert': {
                isFavorite: true,
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
            },
            initialized: true,
          },
        },
      }),
    );

    const view = await render(
      <AppProvider>
        <NativeStorageState />
      </AppProvider>,
    );
    await waitFor(() => {
      expect(view.getByTestId('bookmark-ids').props.children).toBe('bereits-gespeichert');
      expect(view.getByTestId('bookmark-sync-status').props.children).toBe('pending');
    });
    const persistedBeforeFailure = nativeStorage.__values.get('cupcal.bookmarks.v2');
    expect(persistedBeforeFailure).toBeDefined();
    nativeStorage.setItem.mockImplementationOnce(async () => {
      throw new Error('native storage write failed');
    });

    await act(async () => {
      await fireEvent.press(view.getByTestId('toggle-bookmark'));
    });

    expect(view.getByTestId('bookmark-ids').props.children).toBe('bereits-gespeichert');
    expect(view.getByTestId('storage-error').props.children).toBe(
      'Favorit konnte nicht gespeichert werden. Bitte versuche es erneut.',
    );
    expect(nativeStorage.setItem).toHaveBeenCalled();
    expect(nativeStorage.__values.get('cupcal.bookmarks.v2')).toBe(persistedBeforeFailure);
  },
);
