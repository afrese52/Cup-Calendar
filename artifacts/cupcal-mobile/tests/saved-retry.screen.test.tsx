import React from 'react';
import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react-native';
import SavedScreen from '../app/(tabs)/saved';

const mockContext: { current: Record<string, any> } = { current: {} };

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn() }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});
jest.mock('@/hooks/useColors', () => ({
  useColors: () => ({
    background: '#fff',
    foreground: '#111',
    mutedForeground: '#666',
    primary: '#06c',
    primaryForeground: '#fff',
    secondary: '#eee',
    card: '#fff',
    border: '#ddd',
    destructive: '#c00',
    warning: '#a60',
    accent: '#def',
    accentForeground: '#123',
  }),
}));
jest.mock('@/state/AppContext', () => ({
  useCupCal: () => {
    const React = require('react');
    const [isRetryingLocalBookmarkLoad, setIsRetryingLocalBookmarkLoad] =
      React.useState(false);
    return {
      ...mockContext.current,
      isRetryingLocalBookmarkLoad,
      retryLocalBookmarkLoad: async () => {
        setIsRetryingLocalBookmarkLoad(true);
        try {
          await mockContext.current.retryLocalBookmarkLoad();
        } finally {
          setIsRetryingLocalBookmarkLoad(false);
        }
      },
    };
  },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

test('zeigt die Offline-Speicherwarnung in der Agenda nur bei gemeldetem Fehler', async () => {
  const context = {
    events: [],
    bookmarkedIds: [],
    toggleBookmark: jest.fn(async () => undefined),
    isReady: true,
    authReady: true,
    isAuthenticated: false,
    bookmarkSyncError: null,
    bookmarkSyncStatus: 'local',
    bookmarkRealtimeUnavailable: false,
    clearBookmarks: jest.fn(async () => undefined),
    retryBookmarkSync: jest.fn(async () => undefined),
    retryLocalBookmarkLoad: jest.fn(async () => undefined),
    canRetryLocalBookmarkLoad: false,
    bookmarkStorageError: null,
    calendarStorageError: 'Termine konnten nicht offline gespeichert werden.',
  };
  mockContext.current = context;
  const view = await render(<SavedScreen />);

  expect(view.getByTestId('agenda-calendar-storage-error').props.children)
    .toBe('Termine konnten nicht offline gespeichert werden.');
  expect(view.getByTestId('agenda-calendar-storage-error').props.accessibilityRole).toBe('alert');

  mockContext.current = { ...context, calendarStorageError: null };
  await act(async () => {
    view.unmount();
  });
  const clearedView = await render(<SavedScreen />);
  expect(clearedView.queryByTestId('agenda-calendar-storage-error')).toBeNull();
});

test('zeigt beim langsamen Favoriten-Neuversuch den Ladehinweis und deaktiviert die Aktion', async () => {
  const slowRetry = deferred<void>();
  const retryLocalBookmarkLoad = jest.fn(() => slowRetry.promise);
  mockContext.current = {
    events: [],
    bookmarkedIds: [],
    toggleBookmark: jest.fn(async () => undefined),
    isReady: true,
    authReady: true,
    isAuthenticated: false,
    bookmarkSyncError: null,
    bookmarkSyncStatus: 'local',
    bookmarkRealtimeUnavailable: false,
    clearBookmarks: jest.fn(async () => undefined),
    retryBookmarkSync: jest.fn(async () => undefined),
    retryLocalBookmarkLoad,
    canRetryLocalBookmarkLoad: true,
    bookmarkStorageError: 'Favoriten konnten nicht geladen werden.',
  };

  const view = await render(<SavedScreen />);
  try {
    await fireEvent.press(view.getByTestId('agenda-retry-local-bookmarks'));

    expect(view.getByText('Favoriten werden geladen …')).toBeTruthy();
    expect(view.getByTestId('agenda-retry-local-bookmarks').props.accessibilityState)
      .toMatchObject({ disabled: true });
    expect(retryLocalBookmarkLoad).toHaveBeenCalledTimes(1);

    await fireEvent.press(view.getByTestId('agenda-retry-local-bookmarks'));
    expect(retryLocalBookmarkLoad).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => {
      slowRetry.resolve();
      await slowRetry.promise;
    });
  }

  expect(view.getByText('Favoriten erneut laden')).toBeTruthy();
  expect(view.getByTestId('agenda-retry-local-bookmarks').props.accessibilityState)
    .toMatchObject({ disabled: false });
});
