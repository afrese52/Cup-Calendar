import React from 'react';
import { beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';

const mockRouterReplace = jest.fn();
const mockRouteParams: { current: Record<string, string | string[]> } = { current: {} };
const mockInitialUrl: { current: string | null } = { current: null };
const mockInitialUrlPromise: { current: Promise<string | null> | null } = { current: null };
const mockUrlListener: {
  current: ((event: { url: string }) => void) | null;
} = { current: null };
const mockRemoveUrlListener = jest.fn();
const mockDeletionConfirm = jest.fn(async (_input: {
  data: { confirmationToken: string };
}): Promise<void> => undefined);
let mockPersistedSession: { user: { id: string } } | null = null;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function trackStateUpdatesAfterUnmount() {
  const updates: unknown[] = [];
  let isUnmounted = false;
  const originalUseState = React.useState;
  const stateSpy = jest.spyOn(React, 'useState').mockImplementation(((initialState: any) => {
    const [value, setValue] = originalUseState(initialState);
    return [
      value,
      (nextValue: any) => {
        if (isUnmounted) updates.push(nextValue);
        setValue(nextValue);
      },
    ];
  }) as typeof React.useState);

  return {
    updates,
    markUnmounted: () => {
      isUnmounted = true;
    },
    restore: () => stateSpy.mockRestore(),
  };
}

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
  },
}));
jest.mock('@workspace/api-client-react', () => ({
  useConfirmAccountDeletion: () => ({ mutateAsync: mockDeletionConfirm }),
}));
jest.mock('expo-linking', () => ({
  getInitialURL: jest.fn(
    () => mockInitialUrlPromise.current ?? Promise.resolve(mockInitialUrl.current),
  ),
  addEventListener: (_event: string, listener: (event: { url: string }) => void) => {
    mockUrlListener.current = listener;
    return { remove: mockRemoveUrlListener };
  },
}));
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockRouteParams.current,
  router: { replace: mockRouterReplace },
}));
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
    accent: '#def',
    destructive: '#c00',
  }),
}));
jest.mock('@/services/supabase', () => ({
  supabase: {
    auth: {
      exchangeCodeForSession: jest.fn(async () => ({
        data: { session: { user: { id: 'account-id' } } },
        error: null,
      })),
      setSession: jest.fn(async () => ({
        data: { session: { user: { id: 'account-id' } } },
        error: null,
      })),
      signOut: jest.fn(async () => ({ error: null })),
    },
  },
}));
jest.mock('@/services/localBookmarkStore', () => ({
  removeBookmarksForDeletedUser: jest.fn(async () => undefined),
}));

const { default: ConfirmEmailScreen } = require('../app/auth/confirm') as {
  default: React.ComponentType;
};
const { supabase } = jest.requireMock('@/services/supabase') as {
  supabase: any;
};
const { removeBookmarksForDeletedUser } = jest.requireMock('@/services/localBookmarkStore') as {
  removeBookmarksForDeletedUser: jest.Mock<(...args: any[]) => any>;
};

beforeEach(() => {
  mockRouteParams.current = {};
  mockInitialUrl.current = null;
  mockInitialUrlPromise.current = null;
  mockUrlListener.current = null;
  mockRemoveUrlListener.mockReset();
  mockRouterReplace.mockReset();
  mockDeletionConfirm.mockReset().mockResolvedValue(undefined);
  removeBookmarksForDeletedUser.mockReset().mockResolvedValue(undefined);
  mockPersistedSession = null;
  supabase.auth.exchangeCodeForSession.mockReset().mockResolvedValue({
    data: { session: { user: { id: 'account-id' } } },
    error: null,
  });
  supabase.auth.setSession.mockReset().mockResolvedValue({
    data: { session: { user: { id: 'account-id' } } },
    error: null,
  });
  supabase.auth.signOut.mockReset().mockResolvedValue({ error: null });
});

test('tauscht den E-Mail-Bestätigungscode samt Flow-ID ein und zeigt CupCal-Erfolg', async () => {
  mockInitialUrl.current =
    'https://cupcal.example/auth/confirm?code=email-confirmation-code&flow_id=confirmation-flow-id';
  const view = await render(<ConfirmEmailScreen />);

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledWith(
      'email-confirmation-code',
      { flowId: 'confirmation-flow-id' },
    );
    expect(view.getByText('Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.')).toBeTruthy();
  });
  expect(view.getByTestId('email-confirmation-return-button')).toBeTruthy();
});

test('verarbeitet denselben Bestätigungslink nach einem anderen Link nicht erneut', async () => {
  const firstLink =
    'cupcal-android://auth/confirm?code=repeat-confirmation-code&flow_id=repeat-confirmation-flow';
  mockInitialUrl.current = firstLink;
  const view = await render(<ConfirmEmailScreen />);

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
    expect(view.getByText('Bestätigt')).toBeTruthy();
    expect(view.getByText(
      'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
    )).toBeTruthy();
  });

  await act(async () => {
    mockUrlListener.current?.({
      url: 'cupcal-android://auth/confirm?error=access_denied&error_code=otp_expired',
    });
    await Promise.resolve();
  });
  await waitFor(() => {
    expect(view.getByText('Bestätigung fehlgeschlagen')).toBeTruthy();
  });

  await act(async () => {
    mockUrlListener.current?.({ url: firstLink });
    mockUrlListener.current?.({ url: firstLink });
    await Promise.resolve();
  });

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
    expect(view.getByText('Bestätigung fehlgeschlagen')).toBeTruthy();
    expect(view.queryByText('Bestätigt')).toBeNull();
    expect(view.queryByText(
      'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
    )).toBeNull();
  });
});

test('tauscht einen erneut zugestellten Link nach einem anderen gültigen Link nicht erneut aus', async () => {
  const firstLink =
    'cupcal-android://auth/confirm?code=account-a-repeat-code&flow_id=account-a-repeat-flow';
  mockInitialUrl.current = firstLink;
  supabase.auth.exchangeCodeForSession.mockImplementation(async (code: string) => {
    const session = {
      user: { id: code === 'account-a-repeat-code' ? 'account-a' : 'account-b' },
    };
    mockPersistedSession = session;
    return { data: { session }, error: null };
  });
  const view = await render(<ConfirmEmailScreen />);

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
    expect(mockPersistedSession?.user.id).toBe('account-a');
  });

  await act(async () => {
    mockUrlListener.current?.({
      url: 'cupcal-android://auth/confirm?code=account-b-code&flow_id=account-b-flow',
    });
    await Promise.resolve();
  });
  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(2);
    expect(mockPersistedSession?.user.id).toBe('account-b');
  });

  await act(async () => {
    mockUrlListener.current?.({ url: firstLink });
    mockUrlListener.current?.({ url: firstLink });
    await Promise.resolve();
  });

  expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(2);
  expect(supabase.auth.exchangeCodeForSession).toHaveBeenNthCalledWith(
    1,
    'account-a-repeat-code',
    { flowId: 'account-a-repeat-flow' },
  );
  expect(supabase.auth.exchangeCodeForSession).toHaveBeenNthCalledWith(
    2,
    'account-b-code',
    { flowId: 'account-b-flow' },
  );
  expect(mockPersistedSession?.user.id).toBe('account-b');
  expect(view.getByText(
    'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
  )).toBeTruthy();
  expect(view.queryByText('Bestätigung fehlgeschlagen')).toBeNull();
});

test('meldet nach erfolgreichem Codeaustausch einen fehlgeschlagenen Sitzungsspeicher ohne Login-Erfolg', async () => {
  mockInitialUrl.current =
    'https://cupcal.example/auth/confirm?code=email-confirmation-code&flow_id=confirmation-flow-id';
  const persistenceError = Object.assign(
    new Error('Die Sitzung konnte auf diesem Gerät nicht dauerhaft gespeichert werden.'),
    { code: 'cupcal_session_persistence_failed' },
  );
  supabase.auth.exchangeCodeForSession.mockRejectedValue(persistenceError);
  const view = await render(<ConfirmEmailScreen />);

  const message = await view.findByText(
    'Deine E-Mail-Adresse ist bestätigt, aber die Sitzung konnte auf diesem Gerät nicht dauerhaft gespeichert werden. Du bist nicht angemeldet. Bitte melde dich erneut an.',
  );
  expect(message).toBeTruthy();
  expect(message.props.accessibilityRole).toBe('alert');
  expect(view.getByText('Bestätigung fehlgeschlagen')).toBeTruthy();
  expect(view.getByText('Zur Anmeldung')).toBeTruthy();
  expect(view.queryByText(
    'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
  )).toBeNull();
  expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledWith(
    'email-confirmation-code',
    { flowId: 'confirmation-flow-id' },
  );

  await fireEvent.press(view.getByTestId('email-confirmation-return-button'));
  expect(mockRouterReplace).toHaveBeenCalledWith('/(tabs)/settings');
});

test('meldet nach tokenbasiertem Rückruf einen Speicherfehler ohne Login-Erfolg', async () => {
  mockInitialUrl.current =
    'cupcal-android://auth/confirm#access_token=access-token-value&refresh_token=refresh-token-value&type=signup';
  const persistenceError = Object.assign(
    new Error('Die Sitzung konnte auf diesem Gerät nicht dauerhaft gespeichert werden.'),
    { code: 'cupcal_session_persistence_failed' },
  );
  supabase.auth.setSession.mockRejectedValue(persistenceError);
  const view = await render(<ConfirmEmailScreen />);

  const message = await view.findByText(
    'Deine E-Mail-Adresse ist bestätigt, aber die Sitzung konnte auf diesem Gerät nicht dauerhaft gespeichert werden. Du bist nicht angemeldet. Bitte melde dich erneut an.',
  );
  expect(message).toBeTruthy();
  expect(message.props.accessibilityRole).toBe('alert');
  expect(view.getByText('Bestätigung fehlgeschlagen')).toBeTruthy();
  expect(view.getByText('Zur Anmeldung')).toBeTruthy();
  expect(view.queryByText(
    'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
  )).toBeNull();
  expect(supabase.auth.setSession).toHaveBeenCalledTimes(1);
  expect(supabase.auth.setSession).toHaveBeenCalledWith({
    access_token: 'access-token-value',
    refresh_token: 'refresh-token-value',
  });
  expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
});

test('zeigt bei fehlendem PKCE-Verifier auf einem anderen Gerät den richtigen nächsten Schritt', async () => {
  mockInitialUrl.current =
    'cupcal-android://auth/confirm?code=other-device-code&sb_flow_id=other-device-flow';
  supabase.auth.exchangeCodeForSession.mockResolvedValue({
    data: { session: null },
    error: Object.assign(
      new Error('PKCE code verifier not found in storage'),
      { code: 'pkce_code_verifier_not_found' },
    ),
  });
  const view = await render(<ConfirmEmailScreen />);

  expect(await view.findByText(
    'Öffne den Bestätigungslink auf dem Gerät, auf dem du CupCal registriert hast. Fordere sonst einen neuen Link an.',
  )).toBeTruthy();
  expect(view.getByText('Bestätigung fehlgeschlagen')).toBeTruthy();
  expect(view.queryByText(
    'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
  )).toBeNull();
});

test('verarbeitet nacheinander Bestätigungslinks verschiedener Konten mit ihren Flow-IDs', async () => {
  mockInitialUrl.current =
    'cupcal-android://auth/confirm?code=account-a-code&flow_id=account-a-flow';
  const view = await render(<ConfirmEmailScreen />);

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenNthCalledWith(
      1,
      'account-a-code',
      { flowId: 'account-a-flow' },
    );
    expect(view.getByText(
      'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
    )).toBeTruthy();
  });

  await act(async () => {
    mockUrlListener.current?.({
      url: 'cupcal-android://auth/confirm?code=account-b-code&sb_flow_id=account-b-flow',
    });
    await Promise.resolve();
  });

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenNthCalledWith(
      2,
      'account-b-code',
      { flowId: 'account-b-flow' },
    );
    expect(view.getByText(
      'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
    )).toBeTruthy();
  });
});

test('verarbeitet mehrere wartende Links nach der verspäteten Kaltstart-URL in Empfangsreihenfolge', async () => {
  const initialUrl = deferred<string | null>();
  mockInitialUrlPromise.current = initialUrl.promise;
  supabase.auth.exchangeCodeForSession.mockImplementation(async (code: string) => {
    const userId = code === 'account-a-code'
      ? 'account-a'
      : code === 'account-b-code'
        ? 'account-b'
        : 'account-c';
    const session = { user: { id: userId } };
    mockPersistedSession = session;
    return { data: { session }, error: null };
  });
  const view = await render(<ConfirmEmailScreen />);

  await act(async () => {
    mockUrlListener.current?.({
      url: 'cupcal-android://auth/confirm?code=account-b-code&sb_flow_id=account-b-flow',
    });
    mockUrlListener.current?.({
      url: 'cupcal-android://auth/confirm?code=account-c-code&flow_id=account-c-flow',
    });
    await Promise.resolve();
  });
  expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();

  await act(async () => {
    initialUrl.resolve(
      'cupcal-android://auth/confirm?code=account-a-code&flow_id=account-a-flow',
    );
    await initialUrl.promise;
  });

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenNthCalledWith(
      1,
      'account-a-code',
      { flowId: 'account-a-flow' },
    );
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenNthCalledWith(
      2,
      'account-b-code',
      { flowId: 'account-b-flow' },
    );
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenNthCalledWith(
      3,
      'account-c-code',
      { flowId: 'account-c-flow' },
    );
    expect(mockPersistedSession?.user.id).toBe('account-c');
    expect(view.getByText(
      'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
    )).toBeTruthy();
  });
});

test('lässt eine verspätete Antwort des ersten Links das zuletzt geöffnete Konto nicht ersetzen', async () => {
  const firstExchange = deferred<any>();
  const secondExchange = deferred<any>();
  mockInitialUrl.current =
    'cupcal-android://auth/confirm?code=account-a-code&flow_id=account-a-flow';
  supabase.auth.exchangeCodeForSession.mockImplementation((code: string) => {
    const response = code === 'account-a-code' ? firstExchange.promise : secondExchange.promise;
    return response.then((result: any) => {
      mockPersistedSession = result.data.session;
      return result;
    });
  });
  const view = await render(<ConfirmEmailScreen />);

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
  });
  await act(async () => {
    mockUrlListener.current?.({
      url: 'cupcal-android://auth/confirm?code=account-b-code&sb_flow_id=account-b-flow',
    });
    await Promise.resolve();
  });
  expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);

  await act(async () => {
    secondExchange.resolve({
      data: { session: { user: { id: 'account-b' } } },
      error: null,
    });
    await Promise.resolve();
  });
  expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);

  await act(async () => {
    firstExchange.resolve({
      data: { session: { user: { id: 'account-a' } } },
      error: null,
    });
    await firstExchange.promise;
  });

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenNthCalledWith(
      2,
      'account-b-code',
      { flowId: 'account-b-flow' },
    );
    expect(mockPersistedSession?.user.id).toBe('account-b');
    expect(view.getByText(
      'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
    )).toBeTruthy();
  });
});

test('ändert nach dem Schließen bei verspätetem Erfolg keinen Seitenzustand', async () => {
  const exchange = deferred<any>();
  const stateUpdates = trackStateUpdatesAfterUnmount();
  mockInitialUrl.current =
    'cupcal-android://auth/confirm?code=late-success-code&flow_id=late-success-flow';
  supabase.auth.exchangeCodeForSession.mockReturnValue(exchange.promise);

  try {
    const view = await render(<ConfirmEmailScreen />);
    await waitFor(() => {
      expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledWith(
        'late-success-code',
        { flowId: 'late-success-flow' },
      );
    });

    await act(async () => view.unmount());
    stateUpdates.markUnmounted();
    await act(async () => {
      exchange.resolve({
        data: { session: { user: { id: 'account-id' } } },
        error: null,
      });
      await exchange.promise;
    });

    expect(stateUpdates.updates).toEqual([]);
  } finally {
    stateUpdates.restore();
  }
});

test('ignoriert die Start-URL, wenn der Bestätigungsbildschirm vorher geschlossen wurde', async () => {
  const initialUrl = deferred<string | null>();
  const stateUpdates = trackStateUpdatesAfterUnmount();
  mockInitialUrlPromise.current = initialUrl.promise;

  try {
    const view = await render(<ConfirmEmailScreen />);

    expect(view.getByText('Bestätigung prüfen')).toBeTruthy();
    expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(supabase.auth.setSession).not.toHaveBeenCalled();

    await act(async () => view.unmount());
    stateUpdates.markUnmounted();
    await act(async () => {
      initialUrl.resolve(
        'cupcal-android://auth/confirm?code=late-confirmation-code&flow_id=late-confirmation-flow',
      );
      await initialUrl.promise;
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(supabase.auth.setSession).not.toHaveBeenCalled();
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
    expect(mockPersistedSession).toBeNull();
    expect(stateUpdates.updates).toEqual([]);
  } finally {
    stateUpdates.restore();
  }
});

test('verwirft wartende App-Link-Ereignisse, wenn der Bildschirm vor der Start-URL schließt', async () => {
  const initialUrl = deferred<string | null>();
  const stateUpdates = trackStateUpdatesAfterUnmount();
  mockInitialUrlPromise.current = initialUrl.promise;
  supabase.auth.exchangeCodeForSession.mockImplementation(async () => {
    mockPersistedSession = { user: { id: 'late-event-account' } };
    return {
      data: { session: mockPersistedSession },
      error: null,
    };
  });
  supabase.auth.setSession.mockImplementation(async () => {
    mockPersistedSession = { user: { id: 'late-event-account' } };
    return {
      data: { session: mockPersistedSession },
      error: null,
    };
  });

  try {
    const view = await render(<ConfirmEmailScreen />);

    expect(mockUrlListener.current).not.toBeNull();
    await act(async () => {
      mockUrlListener.current?.({
        url: 'cupcal-android://auth/confirm?code=late-event-code&flow_id=late-event-flow',
      });
      await Promise.resolve();
    });
    expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(supabase.auth.setSession).not.toHaveBeenCalled();

    await act(async () => view.unmount());
    stateUpdates.markUnmounted();
    await act(async () => {
      initialUrl.resolve(null);
      await initialUrl.promise;
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(supabase.auth.setSession).not.toHaveBeenCalled();
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
    expect(mockPersistedSession).toBeNull();
    expect(stateUpdates.updates).toEqual([]);
  } finally {
    stateUpdates.restore();
  }
});

test('führt einen gepufferten Kontolöschlink nach dem Schließen nicht mehr aus', async () => {
  const initialUrl = deferred<string | null>();
  const stateUpdates = trackStateUpdatesAfterUnmount();
  mockInitialUrlPromise.current = initialUrl.promise;

  try {
    const view = await render(<ConfirmEmailScreen />);

    expect(mockUrlListener.current).not.toBeNull();
    await act(async () => {
      mockUrlListener.current?.({
        url: 'cupcal-android://auth/confirm?flow=cupcal-account-deletion&deletion_token=signed-proof&code=one-time-code',
      });
      await Promise.resolve();
    });
    expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(mockDeletionConfirm).not.toHaveBeenCalled();
    expect(removeBookmarksForDeletedUser).not.toHaveBeenCalled();
    expect(supabase.auth.signOut).not.toHaveBeenCalled();

    await act(async () => view.unmount());
    stateUpdates.markUnmounted();
    await act(async () => {
      initialUrl.resolve(null);
      await initialUrl.promise;
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(supabase.auth.setSession).not.toHaveBeenCalled();
    expect(mockDeletionConfirm).not.toHaveBeenCalled();
    expect(removeBookmarksForDeletedUser).not.toHaveBeenCalled();
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
    expect(mockPersistedSession).toBeNull();
    expect(stateUpdates.updates).toEqual([]);
  } finally {
    stateUpdates.restore();
  }
});

test('ignoriert einen verspäteten Link nach dem Schließen trotz bereits registriertem Listener', async () => {
  const stateUpdates = trackStateUpdatesAfterUnmount();
  mockInitialUrl.current =
    'cupcal-android://auth/confirm?code=initial-confirmation-code&flow_id=initial-confirmation-flow';

  try {
    const view = await render(<ConfirmEmailScreen />);
    const registeredListener = mockUrlListener.current;

    await waitFor(() => {
      expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
      expect(view.getByText('Bestätigt')).toBeTruthy();
    });
    expect(registeredListener).not.toBeNull();

    await act(async () => view.unmount());
    stateUpdates.markUnmounted();
    expect(mockRemoveUrlListener).toHaveBeenCalledTimes(1);

    await act(async () => {
      registeredListener?.({
        url: 'cupcal-android://auth/confirm?code=late-confirmation-code&flow_id=late-confirmation-flow',
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
    expect(supabase.auth.setSession).not.toHaveBeenCalled();
    expect(stateUpdates.updates).toEqual([]);
  } finally {
    stateUpdates.restore();
  }
});

test('ignoriert Routen-Fallback und gepufferten Link, wenn die Start-URL nach dem Schließen fehlschlägt', async () => {
  const initialUrl = deferred<string | null>();
  const stateUpdates = trackStateUpdatesAfterUnmount();
  mockInitialUrlPromise.current = initialUrl.promise;
  mockRouteParams.current = {
    code: 'route-confirmation-code',
    flow_id: 'route-confirmation-flow',
  };

  try {
    const view = await render(<ConfirmEmailScreen />);

    expect(view.getByText('Bestätigung prüfen')).toBeTruthy();
    expect(mockUrlListener.current).not.toBeNull();
    await act(async () => {
      mockUrlListener.current?.({
        url: 'cupcal-android://auth/confirm?code=queued-confirmation-code&flow_id=queued-confirmation-flow',
      });
      await Promise.resolve();
    });
    expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(supabase.auth.setSession).not.toHaveBeenCalled();

    await act(async () => view.unmount());
    stateUpdates.markUnmounted();
    await act(async () => {
      initialUrl.reject(new Error('Start-URL konnte nicht gelesen werden.'));
      await initialUrl.promise.catch(() => undefined);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(supabase.auth.setSession).not.toHaveBeenCalled();
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
    expect(mockPersistedSession).toBeNull();
    expect(stateUpdates.updates).toEqual([]);
  } finally {
    stateUpdates.restore();
  }
});

test('mischt keinen Routencode in eine unvollständige Start-URL', async () => {
  mockInitialUrl.current =
    'cupcal-android://auth/confirm?flow_id=initial-confirmation-flow';
  mockRouteParams.current = {
    code: 'foreign-route-code',
    flow_id: 'foreign-route-flow',
  };
  const view = await render(<ConfirmEmailScreen />);

  expect(await view.findByText(
    'Der Bestätigungslink ist unvollständig oder enthält keinen gültigen Code. Bitte fordere einen neuen an.',
  )).toBeTruthy();
  expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
  expect(supabase.auth.setSession).not.toHaveBeenCalled();
});

test('bestätigt Routenparameter, wenn die Start-URL bei offenem Bildschirm fehlschlägt', async () => {
  const initialUrl = deferred<string | null>();
  mockInitialUrlPromise.current = initialUrl.promise;
  mockRouteParams.current = {
    code: 'route-confirmation-code',
    flow_id: 'route-confirmation-flow',
  };
  const view = await render(<ConfirmEmailScreen />);

  expect(view.getByText('Bestätigung prüfen')).toBeTruthy();
  expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();

  await act(async () => {
    initialUrl.reject(new Error('Start-URL konnte nicht gelesen werden.'));
    await initialUrl.promise.catch(() => undefined);
  });

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledWith(
      'route-confirmation-code',
      { flowId: 'route-confirmation-flow' },
    );
    expect(view.getByText('Bestätigt')).toBeTruthy();
    expect(view.getByText(
      'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
    )).toBeTruthy();
  });
});

test('tauscht denselben Code nach fehlgeschlagener Start-URL und wartendem App-Link nur einmal aus', async () => {
  const initialUrl = deferred<string | null>();
  mockInitialUrlPromise.current = initialUrl.promise;
  mockRouteParams.current = {
    code: 'shared-confirmation-code',
    flow_id: 'shared-confirmation-flow',
  };
  const view = await render(<ConfirmEmailScreen />);

  expect(view.getByText('Bestätigung prüfen')).toBeTruthy();
  expect(mockUrlListener.current).not.toBeNull();
  await act(async () => {
    mockUrlListener.current?.({
      url: 'cupcal-android://auth/confirm?code=shared-confirmation-code&sb_flow_id=shared-confirmation-flow',
    });
    await Promise.resolve();
  });
  expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();

  await act(async () => {
    initialUrl.reject(new Error('Start-URL konnte nicht gelesen werden.'));
    await initialUrl.promise.catch(() => undefined);
  });

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledWith(
      'shared-confirmation-code',
      { flowId: 'shared-confirmation-flow' },
    );
    expect(view.getByText('Bestätigt')).toBeTruthy();
    expect(view.getByText(
      'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
    )).toBeTruthy();
    expect(view.getAllByTestId('email-confirmation-return-button')).toHaveLength(1);
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
  expect(view.queryByText('Bestätigung fehlgeschlagen')).toBeNull();

  await fireEvent.press(view.getByTestId('email-confirmation-return-button'));
  expect(mockRouterReplace).toHaveBeenCalledTimes(1);
  expect(mockRouterReplace).toHaveBeenCalledWith('/(tabs)/settings');
});

test('übergibt sb_flow_id aus Routenparametern nach fehlgeschlagener Start-URL', async () => {
  const initialUrl = deferred<string | null>();
  mockInitialUrlPromise.current = initialUrl.promise;
  mockRouteParams.current = {
    code: 'route-alias-confirmation-code',
    sb_flow_id: 'route-alias-confirmation-flow',
  };
  const view = await render(<ConfirmEmailScreen />);

  expect(view.getByText('Bestätigung prüfen')).toBeTruthy();
  expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();

  await act(async () => {
    initialUrl.reject(new Error('Start-URL konnte nicht gelesen werden.'));
    await initialUrl.promise.catch(() => undefined);
  });

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledWith(
      'route-alias-confirmation-code',
      { flowId: 'route-alias-confirmation-flow' },
    );
    expect(view.getByText('Bestätigt')).toBeTruthy();
    expect(view.getByText(
      'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
    )).toBeTruthy();
  });
});

test('bestätigt Routenparameter, wenn die Start-URL erfolgreich leer ist', async () => {
  mockInitialUrlPromise.current = Promise.resolve(null);
  mockRouteParams.current = {
    code: 'route-confirmation-code',
    flow_id: 'route-confirmation-flow',
  };
  const view = await render(<ConfirmEmailScreen />);

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledWith(
      'route-confirmation-code',
      { flowId: 'route-confirmation-flow' },
    );
    expect(view.getByText('Bestätigt')).toBeTruthy();
    expect(view.getByText(
      'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
    )).toBeTruthy();
  });
});

test('verarbeitet nach URL-Lesefehler Routenparameter und zwei wartende Links in Empfangsreihenfolge', async () => {
  const initialUrl = deferred<string | null>();
  mockInitialUrlPromise.current = initialUrl.promise;
  mockRouteParams.current = {
    code: 'route-confirmation-code',
    flow_id: 'route-confirmation-flow',
  };
  supabase.auth.exchangeCodeForSession.mockImplementation(async (code: string) => {
    const userId = code === 'route-confirmation-code'
      ? 'route-account'
      : code === 'first-pending-code'
        ? 'first-pending-account'
        : 'second-pending-account';
    const session = { user: { id: userId } };
    mockPersistedSession = session;
    return { data: { session }, error: null };
  });
  const view = await render(<ConfirmEmailScreen />);

  await act(async () => {
    mockUrlListener.current?.({
      url: 'cupcal-android://auth/confirm?code=first-pending-code&sb_flow_id=first-pending-flow',
    });
    mockUrlListener.current?.({
      url: 'cupcal-android://auth/confirm?code=second-pending-code&flow_id=second-pending-flow',
    });
    await Promise.resolve();
  });
  expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();

  await act(async () => {
    initialUrl.reject(new Error('Start-URL konnte nicht gelesen werden.'));
    await initialUrl.promise.catch(() => undefined);
  });

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(3);
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenNthCalledWith(
      1,
      'route-confirmation-code',
      { flowId: 'route-confirmation-flow' },
    );
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenNthCalledWith(
      2,
      'first-pending-code',
      { flowId: 'first-pending-flow' },
    );
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenNthCalledWith(
      3,
      'second-pending-code',
      { flowId: 'second-pending-flow' },
    );
    expect(mockPersistedSession?.user.id).toBe('second-pending-account');
    expect(view.getByText(
      'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
    )).toBeTruthy();
  });
});

test('verarbeitet zwei wartende gültige Links nach ungültigem Routen-Code weiter', async () => {
  const initialUrl = deferred<string | null>();
  mockInitialUrlPromise.current = initialUrl.promise;
  mockRouteParams.current = {
    code: 'expired-route-code',
    flow_id: 'expired-route-flow',
  };
  supabase.auth.exchangeCodeForSession.mockImplementation(async (code: string) => {
    if (code === 'expired-route-code') {
      return {
        data: { session: null },
        error: Object.assign(new Error('Email link is invalid or has expired.'), {
          code: 'otp_expired',
        }),
      };
    }
    const userId = code === 'first-valid-pending-code'
      ? 'first-valid-pending-account'
      : 'last-valid-pending-account';
    const session = { user: { id: userId } };
    mockPersistedSession = session;
    return { data: { session }, error: null };
  });
  const view = await render(<ConfirmEmailScreen />);

  expect(view.getByText('Bestätigung prüfen')).toBeTruthy();
  await act(async () => {
    mockUrlListener.current?.({
      url: 'cupcal-android://auth/confirm?code=first-valid-pending-code&sb_flow_id=first-valid-pending-flow',
    });
    mockUrlListener.current?.({
      url: 'cupcal-android://auth/confirm?code=last-valid-pending-code&flow_id=last-valid-pending-flow',
    });
    await Promise.resolve();
  });
  expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();

  await act(async () => {
    initialUrl.reject(new Error('Start-URL konnte nicht gelesen werden.'));
    await initialUrl.promise.catch(() => undefined);
  });

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(3);
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenNthCalledWith(
      1,
      'expired-route-code',
      { flowId: 'expired-route-flow' },
    );
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenNthCalledWith(
      2,
      'first-valid-pending-code',
      { flowId: 'first-valid-pending-flow' },
    );
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenNthCalledWith(
      3,
      'last-valid-pending-code',
      { flowId: 'last-valid-pending-flow' },
    );
    expect(mockPersistedSession?.user.id).toBe('last-valid-pending-account');
    expect(view.getByText('Bestätigt')).toBeTruthy();
    expect(view.getByText(
      'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
    )).toBeTruthy();
    expect(view.queryByText('Bestätigung fehlgeschlagen')).toBeNull();
    expect(view.getAllByTestId('email-confirmation-return-button')).toHaveLength(1);
  });
});

test('ändert nach dem Schließen bei verspätetem Fehler keinen Seitenzustand', async () => {
  const exchange = deferred<any>();
  const stateUpdates = trackStateUpdatesAfterUnmount();
  mockInitialUrl.current =
    'cupcal-android://auth/confirm?code=late-error-code&flow_id=late-error-flow';
  supabase.auth.exchangeCodeForSession.mockReturnValue(exchange.promise);

  try {
    const view = await render(<ConfirmEmailScreen />);
    await waitFor(() => {
      expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledWith(
        'late-error-code',
        { flowId: 'late-error-flow' },
      );
    });

    await act(async () => view.unmount());
    stateUpdates.markUnmounted();
    await act(async () => {
      exchange.reject(new Error('Der Bestätigungscode ist nicht mehr gültig.'));
      await exchange.promise.catch(() => undefined);
    });

    expect(stateUpdates.updates).toEqual([]);
  } finally {
    stateUpdates.restore();
  }
});

test('verarbeitet den zweiten Link nach einem fehlgeschlagenen ersten Austausch', async () => {
  const firstExchange = deferred<any>();
  const secondExchange = deferred<any>();
  mockInitialUrl.current =
    'cupcal-android://auth/confirm?code=account-a-code&flow_id=account-a-flow';
  supabase.auth.exchangeCodeForSession.mockImplementation((code: string) => {
    const response = code === 'account-a-code' ? firstExchange.promise : secondExchange.promise;
    return response.then((result: any) => {
      mockPersistedSession = result.data.session;
      return result;
    });
  });
  const view = await render(<ConfirmEmailScreen />);

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
  });
  await act(async () => {
    mockUrlListener.current?.({
      url: 'cupcal-android://auth/confirm?code=account-b-code&sb_flow_id=account-b-flow',
    });
    await Promise.resolve();
  });
  expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);

  await act(async () => {
    firstExchange.reject(new Error('Der erste Bestätigungscode wurde abgelehnt.'));
    await firstExchange.promise.catch(() => undefined);
  });

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenNthCalledWith(
      2,
      'account-b-code',
      { flowId: 'account-b-flow' },
    );
  });
  expect(mockPersistedSession).toBeNull();

  await act(async () => {
    secondExchange.resolve({
      data: { session: { user: { id: 'account-b' } } },
      error: null,
    });
    await secondExchange.promise;
  });

  await waitFor(() => {
    expect(mockPersistedSession?.user.id).toBe('account-b');
    expect(view.getByText(
      'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
    )).toBeTruthy();
  });
});

test('zeigt abgelaufene und bereits verwendete Links verständlich auf Deutsch', async () => {
  mockInitialUrl.current =
    'https://cupcal.example/auth/confirm?error=access_denied&error_code=otp_expired&error_description=Email%20link%20is%20invalid%20or%20has%20expired';
  const view = await render(<ConfirmEmailScreen />);

  expect(await view.findByText(
    'Der Bestätigungslink ist ungültig, abgelaufen oder wurde bereits verwendet. Bitte fordere einen neuen an.',
  )).toBeTruthy();
  expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
});

test('zeigt ohne Bestätigungscode eine klare Fehlermeldung', async () => {
  const view = await render(<ConfirmEmailScreen />);

  expect(await view.findByText(
    'Der Bestätigungslink ist unvollständig oder enthält keinen gültigen Code. Bitte fordere einen neuen an.',
  )).toBeTruthy();
  expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
  expect(supabase.auth.setSession).not.toHaveBeenCalled();
});

test('setzt eine Sitzung aus Zugriffstoken und Refresh-Token genau einmal', async () => {
  const confirmationUrl =
    'cupcal-android://auth/confirm#access_token=access-token-value&refresh_token=refresh-token-value&type=signup';
  mockInitialUrl.current = confirmationUrl;
  const view = await render(<ConfirmEmailScreen />);

  await waitFor(() => {
    expect(supabase.auth.setSession).toHaveBeenCalledTimes(1);
    expect(supabase.auth.setSession).toHaveBeenCalledWith({
      access_token: 'access-token-value',
      refresh_token: 'refresh-token-value',
    });
    expect(view.getByText('Bestätigt')).toBeTruthy();
    expect(view.getByText(
      'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
    )).toBeTruthy();
  });
  expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();

  await act(async () => {
    mockUrlListener.current?.({ url: confirmationUrl });
    await Promise.resolve();
  });

  expect(supabase.auth.setSession).toHaveBeenCalledTimes(1);
  expect(view.getByText('Bestätigt')).toBeTruthy();
});

test('verarbeitet Browser-Fragmenttokens genau einmal und speichert die Sitzung', async () => {
  const originalPlatformOS = Platform.OS;
  const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: {
        href: 'https://cupcal.example/auth/confirm#access_token=browser-access-token&refresh_token=browser-refresh-token&type=signup',
      },
    },
  });
  mockInitialUrlPromise.current = Promise.resolve(null);
  supabase.auth.setSession.mockImplementation(async ({ access_token, refresh_token }: {
    access_token: string;
    refresh_token: string;
  }) => {
    const session = { user: { id: 'browser-confirmed-account' } };
    mockPersistedSession = session;
    return { data: { session }, error: null };
  });

  try {
    const view = await render(<ConfirmEmailScreen />);

    await waitFor(() => {
      expect(supabase.auth.setSession).toHaveBeenCalledTimes(1);
      expect(supabase.auth.setSession).toHaveBeenCalledWith({
        access_token: 'browser-access-token',
        refresh_token: 'browser-refresh-token',
      });
      expect(mockPersistedSession?.user.id).toBe('browser-confirmed-account');
      expect(view.getByText('Bestätigt')).toBeTruthy();
      expect(view.getByText(
        'Deine E-Mail-Adresse ist bestätigt. Du kannst CupCal jetzt verwenden.',
      )).toBeTruthy();
    });
    expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    if (originalWindowDescriptor) {
      Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
    } else {
      delete (globalThis as { window?: Window }).window;
    }
  }
});

test('löst Kontolöschung nach fehlgeschlagener Sitzungsablage nicht aus', async () => {
  mockInitialUrl.current =
    'https://cupcal.example/auth/confirm?flow=cupcal-account-deletion&deletion_token=signed-proof&code=one-time-code';
  const persistenceError = Object.assign(
    new Error('Die Sitzung konnte auf diesem Gerät nicht dauerhaft gespeichert werden.'),
    { code: 'cupcal_session_persistence_failed' },
  );
  supabase.auth.exchangeCodeForSession.mockRejectedValue(persistenceError);
  const view = await render(<ConfirmEmailScreen />);

  const message = await view.findByText(
    'Die Bestätigungssitzung konnte auf diesem Gerät nicht gespeichert werden. Dein CupCal-Konto wurde nicht gelöscht. Melde dich erneut an und fordere danach einen neuen Löschlink an.',
  );
  expect(message).toBeTruthy();
  expect(message.props.accessibilityRole).toBe('alert');
  expect(view.getByText('Bestätigung fehlgeschlagen')).toBeTruthy();
  expect(view.getByText('Zur Anmeldung')).toBeTruthy();
  expect(view.queryByText('Konto gelöscht')).toBeNull();
  expect(view.queryByText(
    'Dein CupCal-Konto und die dazugehörigen Favoriten wurden endgültig gelöscht.',
  )).toBeNull();
  expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledWith('one-time-code', undefined);
  expect(mockDeletionConfirm).not.toHaveBeenCalled();
  expect(removeBookmarksForDeletedUser).not.toHaveBeenCalled();
  expect(supabase.auth.signOut).not.toHaveBeenCalled();
});

test('lehnt einen Token-Link ohne Refresh-Token verständlich ab', async () => {
  mockInitialUrl.current =
    'cupcal-android://auth/confirm#access_token=access-token-value';
  const view = await render(<ConfirmEmailScreen />);

  expect(await view.findByText(
    'Der Bestätigungslink ist unvollständig oder enthält keinen gültigen Code. Bitte fordere einen neuen an.',
  )).toBeTruthy();
  expect(view.getByText('Bestätigung fehlgeschlagen')).toBeTruthy();
  expect(supabase.auth.setSession).not.toHaveBeenCalled();
});

test('lehnt einen Token-Link ohne Zugriffstoken verständlich ab', async () => {
  mockInitialUrl.current =
    'cupcal-android://auth/confirm#refresh_token=refresh-token-value';
  const view = await render(<ConfirmEmailScreen />);

  expect(await view.findByText(
    'Der Bestätigungslink ist unvollständig oder enthält keinen gültigen Code. Bitte fordere einen neuen an.',
  )).toBeTruthy();
  expect(view.getByText('Bestätigung fehlgeschlagen')).toBeTruthy();
  expect(supabase.auth.setSession).not.toHaveBeenCalled();
});

test('lehnt eine E-Mail-Bestätigung mit Sitzungstoken aus Query und Fragment ab', async () => {
  mockInitialUrl.current =
    'cupcal-android://auth/confirm?type=signup&access_token=query-access-token#refresh_token=fragment-refresh-token';
  const view = await render(<ConfirmEmailScreen />);

  expect(await view.findByText(
    'Der Bestätigungslink ist unvollständig oder enthält keinen gültigen Code. Bitte fordere einen neuen an.',
  )).toBeTruthy();
  expect(view.getByText('Bestätigung fehlgeschlagen')).toBeTruthy();
  expect(supabase.auth.setSession).not.toHaveBeenCalled();
  expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
  expect(mockPersistedSession).toBeNull();
});

test('lehnt einen Kontolöschlink mit über Query und Fragment verteilten Sitzungstoken ab', async () => {
  mockInitialUrl.current =
    'cupcal-android://auth/confirm?flow=cupcal-account-deletion&deletion_token=signed-proof&access_token=query-access-token#refresh_token=fragment-refresh-token';
  const view = await render(<ConfirmEmailScreen />);

  const message = await view.findByText(
    'Der Bestätigungslink für die Kontolöschung ist unvollständig oder ungültig. Bitte fordere einen neuen Löschlink an.',
  );
  expect(message).toBeTruthy();
  expect(message.props.accessibilityRole).toBe('alert');
  expect(view.getByText('Bestätigung fehlgeschlagen')).toBeTruthy();
  expect(view.queryByText('Konto gelöscht')).toBeNull();
  expect(supabase.auth.setSession).not.toHaveBeenCalled();
  expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
  expect(mockDeletionConfirm).not.toHaveBeenCalled();
  expect(removeBookmarksForDeletedUser).not.toHaveBeenCalled();
  expect(supabase.auth.signOut).not.toHaveBeenCalled();
  expect(mockPersistedSession).toBeNull();
});

test('löscht das Konto erst nach dem E-Mail-Link und meldet danach ab', async () => {
  mockInitialUrl.current =
    'https://cupcal.example/auth/confirm?flow=cupcal-account-deletion&deletion_token=signed-proof&code=one-time-code';
  const view = await render(<ConfirmEmailScreen />);

  await waitFor(() => expect(view.getByText('Konto gelöscht')).toBeTruthy());
  expect(view.getByText(
    'Dein CupCal-Konto und die dazugehörigen Favoriten wurden endgültig gelöscht.',
  )).toBeTruthy();
  expect(mockDeletionConfirm).toHaveBeenCalledWith({
    data: { confirmationToken: 'signed-proof' },
  });
  expect(supabase.auth.exchangeCodeForSession.mock.calls[0]?.[0]).toBe('one-time-code');
  expect(removeBookmarksForDeletedUser).toHaveBeenCalledWith('account-id');
  expect(mockDeletionConfirm.mock.invocationCallOrder[0]).toBeLessThan(
    removeBookmarksForDeletedUser.mock.invocationCallOrder[0],
  );
  expect(removeBookmarksForDeletedUser.mock.invocationCallOrder[0]).toBeLessThan(
    supabase.auth.signOut.mock.invocationCallOrder[0],
  );
  expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
});

test('bereinigt lokale Daten nach erfolgreicher Serverlöschung auch bei geschlossenem Bildschirm', async () => {
  const deletion = deferred<void>();
  const stateUpdates = trackStateUpdatesAfterUnmount();
  mockInitialUrl.current =
    'https://cupcal.example/auth/confirm?flow=cupcal-account-deletion&deletion_token=signed-proof&code=one-time-code';
  mockDeletionConfirm.mockReturnValue(deletion.promise);

  try {
    const view = await render(<ConfirmEmailScreen />);
    await waitFor(() => {
      expect(mockDeletionConfirm).toHaveBeenCalledWith({
        data: { confirmationToken: 'signed-proof' },
      });
    });

    await act(async () => view.unmount());
    stateUpdates.markUnmounted();
    await act(async () => {
      deletion.resolve(undefined);
      await deletion.promise;
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(removeBookmarksForDeletedUser).toHaveBeenCalledWith('account-id');
      expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    });
    expect(removeBookmarksForDeletedUser.mock.invocationCallOrder[0]).toBeLessThan(
      supabase.auth.signOut.mock.invocationCallOrder[0],
    );
    expect(stateUpdates.updates).toEqual([]);
  } finally {
    stateUpdates.restore();
  }
});

test('startet nach dem Schließen während des Codeaustauschs keine Kontolöschung', async () => {
  const exchange = deferred<any>();
  mockInitialUrl.current =
    'https://cupcal.example/auth/confirm?flow=cupcal-account-deletion&deletion_token=signed-proof&code=one-time-code';
  supabase.auth.exchangeCodeForSession.mockReturnValue(exchange.promise);
  const view = await render(<ConfirmEmailScreen />);

  await waitFor(() => {
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledWith('one-time-code', undefined);
  });

  await act(async () => view.unmount());
  await act(async () => {
    exchange.resolve({
      data: { session: { user: { id: 'account-id' } } },
      error: null,
    });
    await exchange.promise;
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(mockDeletionConfirm).not.toHaveBeenCalled();
  expect(removeBookmarksForDeletedUser).not.toHaveBeenCalled();
  expect(supabase.auth.signOut).not.toHaveBeenCalled();
});

test('startet nach dem Schließen während setSession keine Kontolöschung', async () => {
  const sessionSetup = deferred<any>();
  mockInitialUrl.current =
    'https://cupcal.example/auth/confirm?flow=cupcal-account-deletion&deletion_token=signed-proof#access_token=access-token-value&refresh_token=refresh-token-value';
  supabase.auth.setSession.mockReturnValue(sessionSetup.promise);
  const view = await render(<ConfirmEmailScreen />);

  await waitFor(() => {
    expect(supabase.auth.setSession).toHaveBeenCalledWith({
      access_token: 'access-token-value',
      refresh_token: 'refresh-token-value',
    });
  });

  await act(async () => view.unmount());
  await act(async () => {
    sessionSetup.resolve({
      data: { session: { user: { id: 'account-id' } } },
      error: null,
    });
    await sessionSetup.promise;
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(mockDeletionConfirm).not.toHaveBeenCalled();
  expect(removeBookmarksForDeletedUser).not.toHaveBeenCalled();
  expect(supabase.auth.signOut).not.toHaveBeenCalled();
});

test('meldet sich auch ab, wenn lokale Favoriten nach erfolgreicher Löschung nicht bereinigt werden können', async () => {
  mockInitialUrl.current =
    'https://cupcal.example/auth/confirm?flow=cupcal-account-deletion&deletion_token=signed-proof&code=one-time-code';
  removeBookmarksForDeletedUser.mockRejectedValue(new Error('Gerätespeicher nicht verfügbar.'));
  const view = await render(<ConfirmEmailScreen />);

  expect(await view.findByText('Konto gelöscht')).toBeTruthy();
  expect(view.getByText(/lokalen Favoriten konnten nicht vollständig entfernt werden/)).toBeTruthy();
  expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  expect(removeBookmarksForDeletedUser.mock.invocationCallOrder[0]).toBeLessThan(
    supabase.auth.signOut.mock.invocationCallOrder[0],
  );
});

test('übernimmt die aktuelle Flow-ID eines nativen Löschlinks in den Codeaustausch', async () => {
  mockInitialUrl.current =
    'cupcal-android://auth/confirm?flow=cupcal-account-deletion&deletion_token=signed-proof&code=one-time-code&sb_flow_id=deletion-flow-id';
  const view = await render(<ConfirmEmailScreen />);

  expect(await view.findByText('Konto gelöscht')).toBeTruthy();
  expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledWith(
    'one-time-code',
    { flowId: 'deletion-flow-id' },
  );
});

test('löst bei einem abgelaufenen Löschlink keine Löschanfrage aus', async () => {
  mockInitialUrl.current =
    'https://cupcal.example/auth/confirm?flow=cupcal-account-deletion&deletion_token=signed-proof&error_code=otp_expired';
  const view = await render(<ConfirmEmailScreen />);

  expect(await view.findByText('Bestätigung fehlgeschlagen')).toBeTruthy();
  expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
  expect(mockDeletionConfirm).not.toHaveBeenCalled();
});

test('löst nach einem bereits verwendeten Auth-Code keine Löschanfrage aus', async () => {
  mockInitialUrl.current =
    'https://cupcal.example/auth/confirm?flow=cupcal-account-deletion&deletion_token=signed-proof&code=used-code';
  supabase.auth.exchangeCodeForSession.mockResolvedValue({
    data: { session: null },
    error: { code: 'flow_state_not_found', message: 'The auth code has already been used.' },
  });
  const view = await render(<ConfirmEmailScreen />);

  expect(await view.findByText('Bestätigung fehlgeschlagen')).toBeTruthy();
  expect(mockDeletionConfirm).not.toHaveBeenCalled();
  expect(supabase.auth.signOut).not.toHaveBeenCalled();
});

test('löscht nicht, wenn der Link keine E-Mail-Sitzung nachweist', async () => {
  mockInitialUrl.current =
    'https://cupcal.example/auth/confirm?flow=cupcal-account-deletion&deletion_token=signed-proof';
  const view = await render(<ConfirmEmailScreen />);

  expect(await view.findByText('Bestätigung fehlgeschlagen')).toBeTruthy();
  expect(mockDeletionConfirm).not.toHaveBeenCalled();
});

test('prüft vor dem Codeaustausch, ob der signierte Löschcode vorhanden ist', async () => {
  mockInitialUrl.current =
    'https://cupcal.example/auth/confirm?flow=cupcal-account-deletion&code=one-time-code';
  const view = await render(<ConfirmEmailScreen />);

  expect(await view.findByText('Bestätigung fehlgeschlagen')).toBeTruthy();
  expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
  expect(mockDeletionConfirm).not.toHaveBeenCalled();
});

test('meldet eine kontofremde Löschbestätigung ohne Erfolg oder Abmeldung', async () => {
  mockInitialUrl.current =
    'https://cupcal.example/auth/confirm?flow=cupcal-account-deletion&deletion_token=foreign-proof&code=one-time-code';
  mockDeletionConfirm.mockRejectedValue(new Error('Der Bestätigungslink gehört zu einem anderen Konto.'));
  const view = await render(<ConfirmEmailScreen />);

  expect(await view.findByText('Bestätigung fehlgeschlagen')).toBeTruthy();
  expect(view.queryByText('Konto gelöscht')).toBeNull();
  expect(supabase.auth.signOut).not.toHaveBeenCalled();
  expect(removeBookmarksForDeletedUser).not.toHaveBeenCalled();
});
