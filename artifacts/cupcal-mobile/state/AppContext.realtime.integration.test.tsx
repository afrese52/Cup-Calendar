import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import { expect, jest, test } from '@jest/globals';
import { AppState, Text } from 'react-native';
import { AppProvider, useCupCal } from './AppContext';
import { supabase } from '@/services/supabase';

type RemoteBookmark = {
  event_id: string;
  is_favorite: boolean;
  updated_at: string;
  revision: number;
};

jest.mock('@workspace/api-client-react', () => {
  const eventsResponse = {
    data: [
      {
        id: process.env.CUPCAL_REALTIME_TEST_EVENT_ID ?? 'realtime-ui-event',
        title: 'Lokales Realtime-Turnier',
        endTime: '2099-01-01T00:00:00.000Z',
      },
    ],
  };
  return {
    useGetEvents: () => ({
      data: eventsResponse,
      isError: false,
    }),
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
    eventIds: remote
      .filter((bookmark) => bookmark.is_favorite)
      .map((bookmark) => bookmark.event_id),
    pendingCount: 0,
  })),
  setBookmarksFavorite: jest.fn(async () => []),
  shouldUploadBookmarkChange: jest.fn(() => false),
}));

jest.mock('@/services/supabase', () => {
  const { createClient } = jest.requireActual(
    '@supabase/supabase-js',
  ) as typeof import('@supabase/supabase-js');
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) {
    throw new Error('Der lokale Supabase-Stack muss für den Realtime-Test konfiguriert sein.');
  }

  const client = createClient(url, publishableKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  return {
    supabase: client,
    fetchRemoteBookmarks: jest.fn(async (userId: string) => {
      const { data, error } = await client
        .from('user_event_bookmarks')
        .select('event_id, is_favorite, updated_at, revision')
        .eq('user_id', userId);
      if (error) throw error;
      return (data ?? []) as RemoteBookmark[];
    }),
    saveRemoteBookmark: jest.fn(async (
      eventId: string,
      change: { isFavorite: boolean; updatedAt: string },
    ) => {
      const { error } = await client.rpc('sync_user_event_bookmark', {
        p_event_id: eventId,
        p_is_favorite: change.isFavorite,
        p_updated_at: change.updatedAt,
      });
      if (error) throw error;
    }),
  };
});

function RealtimeFavoriteStatus() {
  const { bookmarkedIds, isAuthenticated, bookmarkSyncStatus } = useCupCal();
  const eventId = process.env.CUPCAL_REALTIME_TEST_EVENT_ID ?? 'realtime-ui-event';
  return (
    <>
      <Text testID="auth-state">{String(isAuthenticated)}</Text>
      <Text testID="bookmark-sync-status">{bookmarkSyncStatus}</Text>
      <Text testID="favorite-status">
        {bookmarkedIds.includes(eventId) ? 'Favorit' : 'Kein Favorit'}
      </Text>
    </>
  );
}

test('zeigt eine echte lokale Supabase-Realtime-Favoritenänderung im AppContext an', async () => {
  const email = process.env.CUPCAL_REALTIME_TEST_EMAIL;
  const password = process.env.CUPCAL_REALTIME_TEST_PASSWORD;
  const eventId = process.env.CUPCAL_REALTIME_TEST_EVENT_ID;
  if (!email || !password || !eventId) {
    throw new Error('Der lokale CLI-Test muss E-Mail, Passwort und Turnier-ID bereitstellen.');
  }
  if (!supabase) throw new Error('Der lokale Supabase-Client ist nicht verfügbar.');

  const client = supabase;
  const signIn = await client.auth.signInWithPassword({ email, password });
  expect(signIn.error).toBeNull();
  expect(signIn.data.session?.access_token).toBeTruthy();
  expect(signIn.data.user?.id).toBeTruthy();
  await client.realtime.setAuth(signIn.data.session!.access_token);

  const seededBookmark = await client.rpc('sync_user_event_bookmark', {
    p_event_id: eventId,
    p_is_favorite: false,
    p_updated_at: '1900-01-01T00:00:00.000Z',
  });
  expect(seededBookmark.error).toBeNull();

  let realtimeStatus: string | null = null;
  let realtimeError: string | null = null;
  let appChannel: ReturnType<typeof client.channel> | null = null;
  let channelRemoval: Promise<unknown> | null = null;
  const originalChannel = client.channel.bind(client);
  const originalRemoveChannel = client.removeChannel.bind(client);
  const channelSpy = jest.spyOn(client, 'channel');
  const removeChannelSpy = jest.spyOn(client, 'removeChannel');
  channelSpy.mockImplementation((...args: Parameters<typeof client.channel>) => {
    const channel = originalChannel(...args);
    if (args[0] === `cupcal-bookmarks-${signIn.data.user!.id}`) {
      appChannel = channel;
      const originalSubscribe = channel.subscribe.bind(channel);
      const wrappedSubscribe: typeof channel.subscribe = (callback, timeout) =>
        originalSubscribe((status, error) => {
          realtimeStatus = status;
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            realtimeError = error?.message ?? status;
          }
          callback?.(status, error);
        }, timeout);
      channel.subscribe = wrappedSubscribe;
    }
    return channel;
  });
  removeChannelSpy.mockImplementation((channel) => {
    const removal = originalRemoveChannel(channel);
    if (channel === appChannel) channelRemoval = removal;
    return removal;
  });

  AppState.currentState = 'active';
  let view: Awaited<ReturnType<typeof render>> | null = null;
  try {
    view = await render(
      <AppProvider>
        <RealtimeFavoriteStatus />
      </AppProvider>,
    );

    await waitFor(() => {
      expect(view?.getByTestId('auth-state').props.children).toBe('true');
      expect(view?.getByTestId('favorite-status').props.children).toBe('Kein Favorit');
      expect(view?.getByTestId('bookmark-sync-status').props.children).toBe('synced');
    }, { timeout: 15_000 });
    await waitFor(() => {
      expect(realtimeError).toBeNull();
      expect(realtimeStatus).toBe('SUBSCRIBED');
    }, { timeout: 20_000 });
    expect(appChannel).not.toBeNull();

    const service = jest.requireMock('@/services/supabase') as {
      fetchRemoteBookmarks: jest.Mock<(...args: any[]) => any>;
    };
    const fetchCountBeforeUpdate = service.fetchRemoteBookmarks.mock.calls.length;
    await act(async () => {
      const update = await client.rpc('sync_user_event_bookmark', {
        p_event_id: eventId,
        p_is_favorite: true,
        p_updated_at: '2000-01-01T00:00:00.000Z',
      });
      expect(update.error).toBeNull();
    });

    await waitFor(() => {
      expect(view?.getByTestId('favorite-status').props.children).toBe('Favorit');
      expect(service.fetchRemoteBookmarks.mock.calls.length).toBeGreaterThan(
        fetchCountBeforeUpdate,
      );
    }, { timeout: 20_000 });
  } finally {
    view?.unmount();
    if (appChannel && channelRemoval) {
      await channelRemoval;
    } else if (appChannel) {
      await originalRemoveChannel(appChannel);
    }
    const signOut = await client.auth.signOut({ scope: 'local' });
    expect(signOut.error).toBeNull();
    client.realtime.disconnect();
    removeChannelSpy.mockRestore();
    channelSpy.mockRestore();
  }
});
