import AsyncStorage from '@react-native-async-storage/async-storage';
import { useGetEvents } from '@workspace/api-client-react';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { AccessibilityInfo, AppState } from 'react-native';
import {
  type CalendarCategoryFilter,
  type CalendarGameFeatureFilter,
  type TournamentEvent,
} from '@/data/events';
import {
  clearCalendarFilterPreference,
  loadCalendarFilterPreference,
  saveCalendarFilterPreference,
} from '@/services/calendarFilterPreference';
import { loadCachedEvents, saveEventsToCache } from '@/services/localEventStore';
import {
  getAnonymousBookmarksForImport,
  importAnonymousBookmarksForUser,
  keepAnonymousBookmarksLocal,
  loadBookmarksForUser,
  prepareBookmarksForSync,
  reconcileBookmarks,
  setBookmarksFavorite,
  shouldUploadBookmarkChange,
} from '@/services/localBookmarkStore';
import { getBookmarkSyncErrorMessage } from '@/services/bookmarkSyncErrors';
import { fetchRemoteBookmarks, saveRemoteBookmark, supabase } from '@/services/supabase';

interface AppContextValue {
  events: TournamentEvent[];
  mergeCalendarEvents: (
    incomingEvents: TournamentEvent[],
    source?: 'cache' | 'server',
  ) => void;
  calendarCategoryFilter: CalendarCategoryFilter;
  calendarGameFeatureFilter: CalendarGameFeatureFilter;
  bookmarkedIds: string[];
  isReady: boolean;
  authReady: boolean;
  isAuthenticated: boolean;
  eventError: string | null;
  calendarStorageError: string | null;
  bookmarkStorageError: string | null;
  canRetryLocalBookmarkLoad: boolean;
  isRetryingLocalBookmarkLoad: boolean;
  bookmarkSyncStatus: 'local' | 'syncing' | 'synced' | 'pending';
  bookmarkSyncError: string | null;
  bookmarkRealtimeUnavailable: boolean;
  legacyBookmarkImportCount: number;
  importLegacyBookmarks: () => Promise<void>;
  keepLegacyBookmarksLocal: () => Promise<void>;
  toggleBookmark: (eventId: string) => Promise<void>;
  retryLocalBookmarkLoad: () => Promise<void>;
  retryBookmarkSync: () => Promise<void>;
  clearBookmarks: () => Promise<void>;
  setCalendarCategoryFilter: (category: CalendarCategoryFilter) => void;
  setCalendarGameFeatureFilter: (gameFeature: CalendarGameFeatureFilter) => void;
  resetCalendarFilters: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);
const BOOKMARK_CHANNEL_RECONNECT_BASE_MS = 1_000;
const BOOKMARK_CHANNEL_RECONNECT_MAX_MS = 30_000;
const SESSION_VALIDATION_INTERVAL_MS = 30_000;

function isInvalidAuthSessionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const status = (error as { status?: unknown }).status;
  return status === 401 || status === 404;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [events, setEvents] = useState<TournamentEvent[]>([]);
  const [calendarCategoryFilter, setCalendarCategoryFilterState] =
    useState<CalendarCategoryFilter>('Alle Termine');
  const [calendarGameFeatureFilter, setCalendarGameFeatureFilterState] =
    useState<CalendarGameFeatureFilter>('Alle Spielmerkmale');
  const [bookmarkedIds, setBookmarkedIds] = useState<string[]>([]);
  const [authReady, setAuthReady] = useState(!supabase);
  const [userId, setUserId] = useState<string | null>(null);
  const [bookmarkSyncStatus, setBookmarkSyncStatus] =
    useState<AppContextValue['bookmarkSyncStatus']>('local');
  const [bookmarkSyncError, setBookmarkSyncError] = useState<string | null>(null);
  const [bookmarkRealtimeUnavailable, setBookmarkRealtimeUnavailable] = useState(false);
  const [legacyBookmarkImport, setLegacyBookmarkImport] = useState<{
    userId: string;
    count: number;
  } | null>(null);
  const [eventsReady, setEventsReady] = useState(false);
  const [eventError, setEventError] = useState<string | null>(null);
  const [calendarStorageError, setCalendarStorageError] = useState<string | null>(null);
  const [bookmarkStorageError, setBookmarkStorageError] = useState<string | null>(null);
  const [canRetryLocalBookmarkLoad, setCanRetryLocalBookmarkLoad] = useState(false);
  const [isRetryingLocalBookmarkLoad, setIsRetryingLocalBookmarkLoad] = useState(false);
  const localBookmarkLoadRetryInFlight = useRef<string | null>(null);
  const eventsRef = useRef(events);
  const serverEventIdsRef = useRef(new Set<string>());
  eventsRef.current = events;
  const calendarFiltersRef = useRef({
    category: calendarCategoryFilter,
    gameFeature: calendarGameFeatureFilter,
  });
  const calendarFiltersChanged = useRef(false);
  const calendarFilterWriteQueue = useRef(Promise.resolve());
  const currentBookmarkIds = useRef<string[]>([]);
  const currentUserId = useRef<string | null>(null);
  const currentSessionVersion = useRef(0);
  const setActiveUserRef = useRef<(nextUserId: string | null) => void>(() => {});
  const syncingSessions = useRef(new Set<string>());
  const queuedSyncSessions = useRef(new Set<string>());
  const queuedAnnouncementSessions = useRef(new Set<string>());
  const realtimeRecoverySessions = useRef(new Set<string>());
  const eventsQuery = useGetEvents(undefined, {
    query: {
      staleTime: 5 * 60 * 1000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  });
  const isReady = authReady && eventsReady;
  const isAuthenticated = Boolean(userId);

  const mergeCalendarEvents = useCallback((
    incomingEvents: TournamentEvent[],
    source: 'cache' | 'server' = 'server',
  ) => {
    const mergedById = new Map(eventsRef.current.map((event) => [event.id, event]));
    for (const event of incomingEvents) {
      if (source === 'server') {
        serverEventIdsRef.current.add(event.id);
        mergedById.set(event.id, event);
      } else if (!serverEventIdsRef.current.has(event.id)) {
        mergedById.set(event.id, event);
      }
    }
    const mergedEvents = [...mergedById.values()]
      .sort((left, right) =>
        String(left.startTime ?? '').localeCompare(String(right.startTime ?? '')),
      );
    eventsRef.current = mergedEvents;
    setEvents(mergedEvents);
    void saveEventsToCache(mergedEvents)
      .then(() => setCalendarStorageError(null))
      .catch(() => setCalendarStorageError('Termine konnten nicht offline gespeichert werden.'));
  }, []);

  useEffect(() => {
    let isMounted = true;
    void loadCalendarFilterPreference()
      .then((preference) => {
        if (!isMounted || calendarFiltersChanged.current || !preference) return;
        calendarFiltersRef.current = preference;
        setCalendarCategoryFilterState(preference.category);
        setCalendarGameFeatureFilterState(preference.gameFeature);
      })
      .catch(() => undefined);
    return () => {
      isMounted = false;
    };
  }, []);

  const queueCalendarFilterWrite = useCallback(
    (operation: () => Promise<void>) => {
      calendarFilterWriteQueue.current = calendarFilterWriteQueue.current
        .catch(() => undefined)
        .then(operation)
        .catch(() => undefined);
    },
    [],
  );

  const setCalendarCategoryFilter = useCallback((category: CalendarCategoryFilter) => {
    calendarFiltersChanged.current = true;
    calendarFiltersRef.current = { ...calendarFiltersRef.current, category };
    setCalendarCategoryFilterState(category);
    queueCalendarFilterWrite(() => saveCalendarFilterPreference(calendarFiltersRef.current));
  }, [queueCalendarFilterWrite]);

  const setCalendarGameFeatureFilter = useCallback(
    (gameFeature: CalendarGameFeatureFilter) => {
      calendarFiltersChanged.current = true;
      calendarFiltersRef.current = { ...calendarFiltersRef.current, gameFeature };
      setCalendarGameFeatureFilterState(gameFeature);
      queueCalendarFilterWrite(() => saveCalendarFilterPreference(calendarFiltersRef.current));
    },
    [queueCalendarFilterWrite],
  );

  const resetCalendarFilters = useCallback(() => {
    calendarFiltersChanged.current = true;
    calendarFiltersRef.current = {
      category: 'Alle Termine',
      gameFeature: 'Alle Spielmerkmale',
    };
    setCalendarCategoryFilterState('Alle Termine');
    setCalendarGameFeatureFilterState('Alle Spielmerkmale');
    queueCalendarFilterWrite(() => clearCalendarFilterPreference());
  }, [queueCalendarFilterWrite]);

  useEffect(() => {
    if (!supabase) {
      currentUserId.current = null;
      setAuthReady(true);
      return;
    }

    let isMounted = true;
    let authEventCount = 0;
    const setActiveUser = (nextUserId: string | null) => {
      if (currentUserId.current !== nextUserId) {
        currentSessionVersion.current += 1;
        currentBookmarkIds.current = [];
        setBookmarkedIds([]);
        setBookmarkStorageError(null);
        setCanRetryLocalBookmarkLoad(false);
        setIsRetryingLocalBookmarkLoad(false);
        setBookmarkSyncStatus('local');
        setBookmarkSyncError(null);
        setBookmarkRealtimeUnavailable(false);
        realtimeRecoverySessions.current.clear();
      }
      currentUserId.current = nextUserId;
      setUserId(nextUserId);
    };
    setActiveUserRef.current = setActiveUser;
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (!isMounted || event === 'INITIAL_SESSION') return;
      authEventCount += 1;
      setActiveUser(session?.user.id ?? null);
      setAuthReady(true);
    });
    const initialAuthEventCount = authEventCount;

    void (async () => {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (!isMounted || authEventCount !== initialAuthEventCount) return;
        if (error || !data.session) {
          setActiveUser(null);
          return;
        }

        const expectedUserId = data.session.user.id;
        let invalidSession = false;
        try {
          const { data: userData, error: userError } = await supabase.auth.getUser();
          invalidSession = userError
            ? isInvalidAuthSessionError(userError)
            : userData.user?.id !== expectedUserId;
        } catch {
          // A temporary network failure must not force an offline user to sign out.
        }

        if (!isMounted || authEventCount !== initialAuthEventCount) return;
        if (invalidSession) {
          try {
            await supabase.auth.signOut({ scope: 'local' });
          } catch {
            // Clear local app state even if the SDK cannot complete its cleanup.
          }
          if (isMounted && authEventCount === initialAuthEventCount) setActiveUser(null);
          return;
        }
        setActiveUser(expectedUserId);
      } catch {
        if (isMounted && authEventCount === initialAuthEventCount) setActiveUser(null);
      } finally {
        if (isMounted) setAuthReady(true);
      }
    })();

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, []);

  const syncBookmarks = useCallback(async (targetUserId: string, announceRemoteChanges = false) => {
    if (
      !supabase ||
      currentUserId.current !== targetUserId
    ) return;
    const sessionVersion = currentSessionVersion.current;
    const sessionKey = `${targetUserId}:${sessionVersion}`;
    const isCurrentSession = () =>
      currentUserId.current === targetUserId &&
      currentSessionVersion.current === sessionVersion;
    if (announceRemoteChanges) queuedAnnouncementSessions.current.add(sessionKey);
    if (syncingSessions.current.has(sessionKey)) {
      queuedSyncSessions.current.add(sessionKey);
      return;
    }

    let unclaimedIds: string[];
    try {
      unclaimedIds = await getAnonymousBookmarksForImport(targetUserId);
    } catch (error) {
      queuedAnnouncementSessions.current.delete(sessionKey);
      if (isCurrentSession()) {
        setBookmarkSyncStatus('pending');
        setBookmarkSyncError(getBookmarkSyncErrorMessage(error));
      }
      return;
    }
    if (!isCurrentSession()) {
      queuedAnnouncementSessions.current.delete(sessionKey);
      return;
    }
    if (unclaimedIds.length) {
      queuedAnnouncementSessions.current.delete(sessionKey);
      setLegacyBookmarkImport({ userId: targetUserId, count: unclaimedIds.length });
      return;
    }
    setLegacyBookmarkImport((current) => current?.userId === targetUserId ? null : current);
    if (syncingSessions.current.has(sessionKey)) {
      queuedSyncSessions.current.add(sessionKey);
      return;
    }

    syncingSessions.current.add(sessionKey);

    try {
      do {
        queuedSyncSessions.current.delete(sessionKey);
        if (!isCurrentSession()) break;
        const isRealtimeRecoveryPass = realtimeRecoverySessions.current.has(sessionKey);

        setBookmarkSyncStatus('syncing');
        setBookmarkSyncError(null);

        try {
          const pending = await prepareBookmarksForSync(targetUserId);
          if (!isCurrentSession()) break;
          let remoteBookmarks = await fetchRemoteBookmarks(targetUserId);
          if (!isCurrentSession()) break;
          let writeError: unknown = null;

          for (const [eventId, change] of Object.entries(pending)) {
            if (!isCurrentSession()) break;
            const remote = remoteBookmarks.find((bookmark) => bookmark.event_id === eventId);
            if (shouldUploadBookmarkChange(change, remote)) {
              try {
                await saveRemoteBookmark(eventId, change);
                if (!isCurrentSession()) break;
              } catch (error) {
                writeError = error;
                break;
              }
            }
          }
          if (!isCurrentSession()) break;

          remoteBookmarks = await fetchRemoteBookmarks(targetUserId);
          if (!isCurrentSession()) break;
          const reconciled = await reconcileBookmarks(targetUserId, remoteBookmarks);
          if (isCurrentSession()) {
            const previousIds = currentBookmarkIds.current;
            const nextIds = reconciled.eventIds;
            const hasBookmarkChanges = previousIds.some((id) => !nextIds.includes(id)) ||
              nextIds.some((id) => !previousIds.includes(id));
            if (hasBookmarkChanges && queuedAnnouncementSessions.current.has(sessionKey)) {
              const getEventTitle = (eventId: string) =>
                eventsRef.current.find((event) => event.id === eventId)?.title ?? 'Ein Turnier';
              const added = nextIds
                .filter((id) => !previousIds.includes(id))
                .map(getEventTitle);
              const removed = previousIds
                .filter((id) => !nextIds.includes(id))
                .map(getEventTitle);
              const changes = [
                added.length ? `Hinzugefügt: ${added.join(', ')}` : null,
                removed.length ? `Entfernt: ${removed.join(', ')}` : null,
              ].filter((change): change is string => change !== null);
              AccessibilityInfo.announceForAccessibility(
                `Merkliste aktualisiert: ${changes.join('. ')}.`,
              );
              queuedAnnouncementSessions.current.delete(sessionKey);
            } else if (!queuedSyncSessions.current.has(sessionKey)) {
              queuedAnnouncementSessions.current.delete(sessionKey);
            }
            currentBookmarkIds.current = nextIds;
            setBookmarkedIds(nextIds);
            const hasPendingChanges = reconciled.pendingCount > 0 || writeError !== null;
            setBookmarkSyncStatus(hasPendingChanges ? 'pending' : 'synced');
            setBookmarkSyncError(
              !hasPendingChanges
                ? null
                : writeError
                  ? getBookmarkSyncErrorMessage(writeError)
                  : 'Änderungen bleiben auf diesem Gerät gespeichert und werden später erneut synchronisiert.',
            );
            if (
              !hasPendingChanges &&
              isRealtimeRecoveryPass &&
              realtimeRecoverySessions.current.has(sessionKey)
            ) {
              realtimeRecoverySessions.current.delete(sessionKey);
              setBookmarkRealtimeUnavailable(false);
            }
          }
        } catch (error) {
          if (isCurrentSession()) {
            setBookmarkSyncStatus('pending');
            setBookmarkSyncError(getBookmarkSyncErrorMessage(error));
          }
        }
      } while (
        queuedSyncSessions.current.has(sessionKey) &&
        isCurrentSession()
      );
    } finally {
      syncingSessions.current.delete(sessionKey);
      queuedSyncSessions.current.delete(sessionKey);
      queuedAnnouncementSessions.current.delete(sessionKey);
    }
  }, []);

  useEffect(() => {
    const client = supabase;
    if (!authReady) return;
    let isMounted = true;

    void (async () => {
      try {
        const localIds = await loadBookmarksForUser(userId);
        if (!isMounted || currentUserId.current !== userId) return;
        currentBookmarkIds.current = localIds;
        setBookmarkedIds(localIds);
        if (!userId) {
          setLegacyBookmarkImport(null);
          setBookmarkSyncStatus('local');
          setBookmarkSyncError(null);
          return;
        }
        await syncBookmarks(userId);
      } catch {
        if (isMounted && currentUserId.current === userId) {
          setBookmarkStorageError('Favoriten konnten nicht geladen werden.');
          setCanRetryLocalBookmarkLoad(true);
        }
      }
    })();

    if (!userId || !client) {
      return () => {
        isMounted = false;
      };
    }

    let lastSessionValidationAt = 0;
    let sessionValidationInFlight: Promise<boolean> | null = null;
    const validateActiveSession = async (): Promise<boolean> => {
      if (currentUserId.current !== userId) return false;
      if (sessionValidationInFlight) return sessionValidationInFlight;
      if (
        lastSessionValidationAt > 0 &&
        Date.now() - lastSessionValidationAt < SESSION_VALIDATION_INTERVAL_MS
      ) {
        return true;
      }

      const sessionVersion = currentSessionVersion.current;
      lastSessionValidationAt = Date.now();
      const check = (async () => {
        let invalidSession = false;
        try {
          const { data, error } = await client.auth.getUser();
          invalidSession = error
            ? isInvalidAuthSessionError(error)
            : data.user?.id !== userId;
        } catch {
          // Leave the local session available while the device is offline.
        }

        if (
          !isMounted ||
          currentUserId.current !== userId ||
          currentSessionVersion.current !== sessionVersion
        ) return false;

        if (invalidSession) {
          try {
            await client.auth.signOut({ scope: 'local' });
          } catch {
            // Clear local app state even if the SDK cannot complete its cleanup.
          }
          if (
            isMounted &&
            currentUserId.current === userId &&
            currentSessionVersion.current === sessionVersion
          ) {
            setActiveUserRef.current(null);
          }
          return false;
        }
        return true;
      })();
      sessionValidationInFlight = check;
      try {
        return await check;
      } finally {
        if (sessionValidationInFlight === check) sessionValidationInFlight = null;
      }
    };
    const retrySync = () => {
      if (AppState.currentState !== 'active') return;
      void validateActiveSession().then((isValid) => {
        if (isValid && currentUserId.current === userId) {
          void syncBookmarks(userId, true);
        }
      });
    };
    const appStateSubscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') retrySync();
    });
    const retryTimer = setInterval(retrySync, 30_000);
    let activeChannel: ReturnType<typeof client.channel> | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let reconnectAttempt = 0;

    const openRealtimeChannel = () => {
      if (!isMounted) return;
      const channel = client
        .channel(`cupcal-bookmarks-${userId}`, {
          config: { postgres_changes_options: { wait: true } },
        })
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'user_event_bookmarks',
            filter: `user_id=eq.${userId}`,
          },
          retrySync,
        );
      activeChannel = channel;
      channel.subscribe((status) => {
        if (!isMounted || activeChannel !== channel) return;
        if (status === 'SUBSCRIBED') {
          reconnectAttempt = 0;
          if (reconnectTimer) clearTimeout(reconnectTimer);
          reconnectTimer = undefined;
          realtimeRecoverySessions.current.add(
            `${userId}:${currentSessionVersion.current}`,
          );
          retrySync();
          return;
        }
        if (status !== 'CHANNEL_ERROR' && status !== 'TIMED_OUT' && status !== 'CLOSED') return;
        setBookmarkRealtimeUnavailable(true);
        if (reconnectTimer) return;

        const delay = Math.min(
          BOOKMARK_CHANNEL_RECONNECT_BASE_MS * 2 ** reconnectAttempt,
          BOOKMARK_CHANNEL_RECONNECT_MAX_MS,
        );
        reconnectAttempt += 1;
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined;
          if (!isMounted || activeChannel !== channel) return;
          activeChannel = null;
          void client.removeChannel(channel).finally(() => {
            if (isMounted && activeChannel === null) openRealtimeChannel();
          });
        }, delay);
      });
    };

    openRealtimeChannel();

    return () => {
      isMounted = false;
      appStateSubscription.remove();
      clearInterval(retryTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (activeChannel) void client.removeChannel(activeChannel);
    };
  }, [authReady, userId, syncBookmarks]);

  useEffect(() => {
    let isMounted = true;

    async function loadEvents() {
      try {
        const cachedEvents = await loadCachedEvents();
        if (isMounted && cachedEvents !== null) mergeCalendarEvents(cachedEvents, 'cache');
      } catch {
        if (isMounted) {
          setCalendarStorageError('Offline-Termine konnten nicht geladen werden.');
        }
      } finally {
        if (isMounted) setEventsReady(true);
      }
    }

    void loadEvents();
    return () => {
      isMounted = false;
    };
  }, [mergeCalendarEvents]);

  useEffect(() => {
    if (eventsQuery.data) {
      mergeCalendarEvents(eventsQuery.data.data, 'server');
      setEventError(null);
    } else if (eventsQuery.isError) {
      setEventError(
        eventsRef.current.length > 0
          ? 'Die Termin-Datenbank ist nicht erreichbar · gespeicherte Termine werden angezeigt.'
          : 'Der Kalender konnte nicht geladen werden. Bitte prüfe die Verbindung.',
      );
    }
  }, [eventsQuery.data, eventsQuery.isError, mergeCalendarEvents]);

  const toggleBookmark = useCallback(
    async (eventId: string) => {
      const activeUserId = currentUserId.current;
      if (!activeUserId) return;
      const sessionVersion = currentSessionVersion.current;
      const isCurrentSession = () =>
        currentUserId.current === activeUserId &&
        currentSessionVersion.current === sessionVersion;
      const isFavorite = !currentBookmarkIds.current.includes(eventId);
      setBookmarkStorageError(null);
      try {
        const savedIds = await setBookmarksFavorite(activeUserId, [eventId], isFavorite);
        if (!isCurrentSession()) return;
        currentBookmarkIds.current = savedIds;
        setBookmarkedIds(savedIds);
        void syncBookmarks(activeUserId);
      } catch {
        if (isCurrentSession()) {
          setBookmarkStorageError('Favorit konnte nicht gespeichert werden. Bitte versuche es erneut.');
        }
      }
    },
    [syncBookmarks],
  );

  const retryBookmarkSync = useCallback(async () => {
    const activeUserId = currentUserId.current;
    if (activeUserId) await syncBookmarks(activeUserId, true);
  }, [syncBookmarks]);

  const retryLocalBookmarkLoad = useCallback(async () => {
    const activeUserId = currentUserId.current;
    const sessionVersion = currentSessionVersion.current;
    const retryKey = `${activeUserId ?? 'guest'}:${sessionVersion}`;
    if (localBookmarkLoadRetryInFlight.current === retryKey) return;
    localBookmarkLoadRetryInFlight.current = retryKey;
    setIsRetryingLocalBookmarkLoad(true);
    const isCurrentSession = () =>
      currentUserId.current === activeUserId &&
      currentSessionVersion.current === sessionVersion;
    try {
      const localIds = await loadBookmarksForUser(activeUserId);
      if (!isCurrentSession()) return;
      currentBookmarkIds.current = localIds;
      setBookmarkedIds(localIds);
      setBookmarkStorageError(null);
      setCanRetryLocalBookmarkLoad(false);
      if (activeUserId) await syncBookmarks(activeUserId);
    } catch {
      if (isCurrentSession()) {
        setBookmarkStorageError('Favoriten konnten nicht geladen werden.');
        setCanRetryLocalBookmarkLoad(true);
      }
    } finally {
      if (localBookmarkLoadRetryInFlight.current === retryKey) {
        localBookmarkLoadRetryInFlight.current = null;
      }
      if (isCurrentSession()) setIsRetryingLocalBookmarkLoad(false);
    }
  }, [syncBookmarks]);

  const importLegacyBookmarks = useCallback(async () => {
    const activeUserId = currentUserId.current;
    const sessionVersion = currentSessionVersion.current;
    if (!activeUserId || legacyBookmarkImport?.userId !== activeUserId) return;
    const isCurrentSession = () =>
      currentUserId.current === activeUserId &&
      currentSessionVersion.current === sessionVersion;
    setBookmarkStorageError(null);
    try {
      const importedIds = await importAnonymousBookmarksForUser(activeUserId);
      if (!isCurrentSession()) return;
      currentBookmarkIds.current = importedIds;
      setBookmarkedIds(importedIds);
      setLegacyBookmarkImport(null);
      await syncBookmarks(activeUserId);
    } catch {
      if (isCurrentSession()) {
        setBookmarkStorageError('Alte Favoriten konnten nicht übernommen werden.');
      }
    }
  }, [legacyBookmarkImport, syncBookmarks]);

  const keepLegacyBookmarks = useCallback(async () => {
    const activeUserId = currentUserId.current;
    if (!activeUserId || legacyBookmarkImport?.userId !== activeUserId) return;
    setBookmarkStorageError(null);
    try {
      await keepAnonymousBookmarksLocal(activeUserId);
      if (currentUserId.current !== activeUserId) return;
      setLegacyBookmarkImport(null);
      await syncBookmarks(activeUserId);
    } catch {
      setBookmarkStorageError('Die lokale Merkliste konnte nicht gespeichert werden.');
    }
  }, [legacyBookmarkImport, syncBookmarks]);

  const clearBookmarks = useCallback(async () => {
    const activeUserId = currentUserId.current;
    if (!activeUserId) return;
    const sessionVersion = currentSessionVersion.current;
    const isCurrentSession = () =>
      currentUserId.current === activeUserId &&
      currentSessionVersion.current === sessionVersion;
    const idsToClear = [...currentBookmarkIds.current];
    setBookmarkStorageError(null);
    try {
      const savedIds = await setBookmarksFavorite(activeUserId, idsToClear, false);
      if (!isCurrentSession()) return;
      currentBookmarkIds.current = savedIds;
      setBookmarkedIds(savedIds);
      void syncBookmarks(activeUserId);
    } catch {
      if (isCurrentSession()) {
        setBookmarkStorageError('Favoriten konnten nicht gelöscht werden. Bitte versuche es erneut.');
      }
    }
  }, [syncBookmarks]);

  const value = useMemo(
    () => ({
      events,
      mergeCalendarEvents,
      calendarCategoryFilter,
      calendarGameFeatureFilter,
      bookmarkedIds,
      isReady,
      authReady,
      isAuthenticated,
      eventError,
      calendarStorageError,
      bookmarkStorageError,
      canRetryLocalBookmarkLoad,
      isRetryingLocalBookmarkLoad,
      bookmarkSyncStatus,
      bookmarkSyncError,
      bookmarkRealtimeUnavailable,
      legacyBookmarkImportCount: legacyBookmarkImport?.count ?? 0,
      importLegacyBookmarks,
      keepLegacyBookmarksLocal: keepLegacyBookmarks,
      toggleBookmark,
      retryLocalBookmarkLoad,
      retryBookmarkSync,
      clearBookmarks,
      setCalendarCategoryFilter,
      setCalendarGameFeatureFilter,
      resetCalendarFilters,
    }),
    [
      events,
      mergeCalendarEvents,
      calendarCategoryFilter,
      calendarGameFeatureFilter,
      bookmarkedIds,
      isReady,
      authReady,
      isAuthenticated,
      eventError,
      calendarStorageError,
      bookmarkStorageError,
      canRetryLocalBookmarkLoad,
      isRetryingLocalBookmarkLoad,
      bookmarkSyncStatus,
      bookmarkSyncError,
      bookmarkRealtimeUnavailable,
      legacyBookmarkImport,
      importLegacyBookmarks,
      keepLegacyBookmarks,
      toggleBookmark,
      retryLocalBookmarkLoad,
      retryBookmarkSync,
      clearBookmarks,
      setCalendarCategoryFilter,
      setCalendarGameFeatureFilter,
      resetCalendarFilters,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useCupCal() {
  const context = useContext(AppContext);
  if (!context) throw new Error('useCupCal muss innerhalb von AppProvider verwendet werden.');
  return context;
}
