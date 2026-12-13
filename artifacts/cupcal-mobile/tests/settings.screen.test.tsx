import React from 'react';
import { beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import {
  AccessibilityInfo,
  AppState,
  Dimensions,
  Platform,
  StyleSheet,
  TextInput,
} from 'react-native';
import type { AppStateStatus } from 'react-native';
import SettingsScreen from '../app/(tabs)/settings';
import { supabase } from '@/services/supabase';
import {
  ACCOUNT_CONFIRMATION_RESEND_AVAILABLE_AT_KEY,
  ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS,
  PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY,
} from '../services/accountAuth';

type AuthListener = (event: string, session: unknown) => void;
type MockAuth = Record<string, any>;
type RenderedSettings = Awaited<ReturnType<typeof render>>;
const mockRouteParams: { focusAccount?: string; authMode?: string } = {};
let mockAdminImportAuthorized = false;
let mockIsSettingsFocused = true;

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('@react-native-async-storage/async-storage', () => {
  const values = new Map<string, string>();
  return {
    __values: values,
    default: {
      getItem: jest.fn(async (key: string) => values.get(key) ?? null),
      setItem: jest.fn(async (key: string, value: string) => {
        values.set(key, value);
      }),
      removeItem: jest.fn(async (key: string) => {
        values.delete(key);
      }),
    },
  };
});
jest.mock('@workspace/api-client-react', () => {
  const request = jest.fn(async () => ({
    confirmationToken: 'signed.confirmation.token',
    expiresAt: '2026-11-12T12:30:00.000Z',
  }));
  return {
    getGetAdminImportAccessQueryKey: () => ['/api/v1/admin/import-access'],
    useGetAdminImportAccess: () => ({
      data: mockAdminImportAuthorized
        ? { authorized: true, reason: null }
        : { authorized: false, reason: 'not_admin' },
    }),
    useRequestAccountDeletion: () => ({ mutateAsync: request }),
    __requestAccountDeletion: request,
  };
});
jest.mock('expo-haptics', () => ({ impactAsync: jest.fn(), notificationAsync: jest.fn() }));
jest.mock('expo-router', () => {
  const React = require('react');
  return {
    useRouter: () => ({ push: jest.fn() }),
    useLocalSearchParams: () => mockRouteParams,
    useFocusEffect: (callback: () => void | (() => void)) => {
      React.useEffect(() => {
        if (!mockIsSettingsFocused) return undefined;
        return callback();
      }, [callback, mockIsSettingsFocused]);
    },
  };
});
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});
jest.mock('@/components/KeyboardAwareScrollViewCompat', () => {
  const { ScrollView } = require('react-native');
  return { KeyboardAwareScrollViewCompat: ScrollView };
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
    card: '#fff',
    border: '#ddd',
    input: '#fff',
  }),
}));
jest.mock('@/state/AppContext', () => ({ useCupCal: () => ({ bookmarkStorageError: null }) }));
jest.mock('@/services/supabase', () => {
  let listener: AuthListener | undefined;
  const auth = {
    signInWithPassword: jest.fn(async () => ({ error: null })),
    signUp: jest.fn(async () => ({ data: { session: null }, error: null })),
    resetPasswordForEmail: jest.fn(
      async (_email: string, _options: { redirectTo: string }) => ({ error: null as Error | null }),
    ),
    signInWithOtp: jest.fn(async () => ({ error: null })),
    resend: jest.fn(async () => ({ error: null })),
    signOut: jest.fn(async () => {
      listener?.('SIGNED_OUT', null);
      return { error: null };
    }),
    getSession: jest.fn(async () => ({ data: { session: null }, error: null })),
    onAuthStateChange: jest.fn((callback: AuthListener) => {
      listener = callback;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    }),
  };

  return {
    supabase: { auth },
    isSupabaseConfigured: true,
    supabaseConfigurationMessage: null,
    getEmailConfirmationRedirectUrl: () => 'cupcal-test://auth/confirm',
    getAccountDeletionRedirectUrl: (token: string) =>
      `cupcal-test://auth/confirm?flow=cupcal-account-deletion&deletion_token=${token}`,
    requestEmailConfirmation: jest.fn(async () => {}),
    requestPasswordReset: jest.fn(async (email: string) => {
      const { error } = await auth.resetPasswordForEmail(email, {
        redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
      });
      if (error) throw error;
    }),
    __emitAuthStateChange: (event: string, nextSession: unknown) => listener?.(event, nextSession),
  };
});

const auth = supabase!.auth as unknown as MockAuth;
const mockSupabase = jest.requireMock('@/services/supabase') as {
  __emitAuthStateChange: (event: string, session: unknown) => void;
};
const testSession = {
  access_token: 'fake-token',
  refresh_token: 'fake-refresh',
  token_type: 'bearer',
  expires_in: 3600,
  user: { id: 'fake-user', email: 'test@example.invalid' },
};
const defaultWindowDimensions = Dimensions.get('window');
const defaultScreenDimensions = Dimensions.get('screen');
const sendAccessibilityFocus = jest
  .spyOn(AccessibilityInfo, 'sendAccessibilityEvent')
  .mockImplementation(() => {});
const announceForAccessibility = jest
  .spyOn(AccessibilityInfo, 'announceForAccessibility')
  .mockImplementation(() => {});

function restoreAuthMocks() {
  auth.signInWithPassword.mockReset().mockImplementation(async () => {
    mockSupabase.__emitAuthStateChange('SIGNED_IN', testSession);
    return { error: null };
  });
  auth.signUp.mockReset().mockImplementation(async () => ({ data: { session: null }, error: null }));
  auth.resetPasswordForEmail.mockReset().mockImplementation(async () => ({ error: null }));
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
    requestPasswordReset: jest.Mock;
  };
  mockedSupabase.requestEmailConfirmation.mockReset().mockImplementation(async () => {});
  mockedSupabase.requestPasswordReset.mockReset().mockImplementation(async (...args: unknown[]) => {
    const email = String(args[0] ?? '');
    const { error } = await auth.resetPasswordForEmail(email, {
      redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
    });
    if (error) throw error;
  });
  auth.signOut.mockReset().mockImplementation(async () => {
    mockSupabase.__emitAuthStateChange('SIGNED_OUT', null);
    return { error: null };
  });
  auth.signInWithOtp.mockReset().mockImplementation(async () => ({ error: null }));
  auth.getSession.mockReset().mockImplementation(async () => ({ data: { session: null }, error: null }));
  auth.onAuthStateChange.mockClear();
  const mockedApi = jest.requireMock('@workspace/api-client-react') as {
    __requestAccountDeletion: jest.Mock;
  };
  mockedApi.__requestAccountDeletion.mockReset().mockImplementation(async () => ({
    confirmationToken: 'signed.confirmation.token',
    expiresAt: '2026-11-12T12:30:00.000Z',
  }));
}

async function openSettings() {
  const view = await render(<SettingsScreen />);
  const expectedHeading = mockRouteParams.authMode === 'forgot-password'
    ? 'Passwort zurücksetzen'
    : 'Bei CupCal anmelden';
  await waitFor(() => expect(view.getByText(expectedHeading)).toBeTruthy());
  if (mockRouteParams.authMode !== 'forgot-password') {
    await waitFor(() => {
      expect(view.getByTestId('resend-confirmation-button').props.accessibilityLabel)
        .not.toBe('Bestätigungswartezeit wird geladen');
    });
  }
  return view;
}

async function enterCredentials(view: RenderedSettings) {
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
  await fireEvent.changeText(view.getByTestId('auth-password-input'), 'test-password');
}

beforeEach(() => {
  restoreAuthMocks();
  mockRouteParams.focusAccount = undefined;
  mockRouteParams.authMode = undefined;
  mockIsSettingsFocused = true;
  mockAdminImportAuthorized = false;
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
  };
  storageMock.__values.clear();
  sendAccessibilityFocus.mockClear();
  announceForAccessibility.mockClear();
  Dimensions.set({
    window: defaultWindowDimensions,
    screen: defaultScreenDimensions,
  });
});

test('öffnet die Kontoeinstellungen mit Fokus auf der Anmeldeüberschrift', async () => {
  mockRouteParams.focusAccount = 'true';
  const view = await openSettings();

  expect(view.getByText('Bei CupCal anmelden').props.accessibilityRole).toBe('header');
  await waitFor(() => expect(sendAccessibilityFocus).toHaveBeenCalledWith(expect.anything(), 'focus'));
});

test('öffnet nach der Passwortänderung ausdrücklich das Anmeldeformular', async () => {
  mockRouteParams.authMode = 'sign-in';
  mockRouteParams.focusAccount = 'true';
  const view = await openSettings();

  expect(view.getByTestId('auth-email-input')).toBeTruthy();
  expect(view.getByTestId('auth-password-input')).toBeTruthy();
  expect(view.getByTestId('auth-submit-button').props.accessibilityLabel).toBe('Anmelden');
  await waitFor(() => expect(sendAccessibilityFocus).toHaveBeenCalledWith(expect.anything(), 'focus'));
});

test('fokussiert nach der Passwortänderung auf Android erst die Überschrift und dann das E-Mail-Feld', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  mockRouteParams.authMode = 'sign-in';
  mockRouteParams.focusAccount = 'true';
  sendAccessibilityFocus.mockClear();
  const focusTextInput = jest.spyOn(TextInput.State, 'focusTextInput').mockImplementation(() => {});

  try {
    const view = await openSettings();
    const heading = view.getByTestId('account-session-status');
    const emailInput = view.getByTestId('auth-email-input');

    expect(heading.props).toMatchObject({
      accessible: true,
      accessibilityRole: 'header',
      accessibilityLiveRegion: 'polite',
      children: 'Bei CupCal anmelden',
    });
    expect(emailInput.props.accessibilityLabel).toBe('E-Mail-Adresse');
    await waitFor(
      () => expect(sendAccessibilityFocus).toHaveBeenCalledTimes(1),
      { timeout: 2_000 },
    );
    const [focusTarget, focusEvent] = sendAccessibilityFocus.mock.calls[0]!;
    expect(focusEvent).toBe('focus');
    expect((focusTarget as { props?: { testID?: string; children?: string } }).props)
      .toMatchObject({
        testID: 'account-session-status',
        children: 'Bei CupCal anmelden',
      });

    await waitFor(
      () => expect(focusTextInput).toHaveBeenCalledTimes(1),
      { timeout: 3_000 },
    );
    expect(focusTextInput.mock.invocationCallOrder[0])
      .toBeGreaterThan(sendAccessibilityFocus.mock.invocationCallOrder[0]);
  } finally {
    focusTextInput.mockRestore();
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: originalPlatformOS,
    });
  }
});

test('zeigt die Datenschutzerklärung und den öffentlichen Löschweg in den Einstellungen', async () => {
  const view = await render(<SettingsScreen />);

  expect(view.getByText('Datenschutzerklärung')).toBeTruthy();
  expect(view.getByText('Verarbeitung, Speicherfristen und deine Rechte.')).toBeTruthy();
  expect(view.getByText('Konto löschen')).toBeTruthy();
  expect(view.getByText('Öffnet den Web-Löschweg und die Bestätigung per E-Mail.')).toBeTruthy();
});

test.each(['ios', 'android'] as const)(
  'macht jeden Kontomoduswechsel auf %s ohne doppelte Ansage verständlich',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    try {
      const view = await openSettings();
      const transitions = [
        {
          press: () => fireEvent.press(view.getByTestId('auth-mode-toggle')),
          heading: 'Konto erstellen',
        },
        {
          press: () => fireEvent.press(view.getByTestId('auth-mode-toggle')),
          heading: 'Bei CupCal anmelden',
        },
        {
          press: () => fireEvent.press(view.getByTestId('forgot-password-button')),
          heading: 'Passwort zurücksetzen',
        },
        {
          press: () => fireEvent.press(view.getByTestId('auth-mode-toggle')),
          heading: 'Bei CupCal anmelden',
        },
      ];

      for (const transition of transitions) {
        sendAccessibilityFocus.mockClear();
        announceForAccessibility.mockClear();
        await transition.press();

        const heading = view.getByTestId('account-session-status');
        expect(heading.props).toMatchObject({
          testID: 'account-session-status',
          children: transition.heading,
          accessibilityRole: 'header',
          accessibilityLiveRegion: platform === 'android' ? 'polite' : 'none',
        });
        expect(announceForAccessibility).not.toHaveBeenCalled();
        if (platform === 'ios') {
          await waitFor(() => expect(sendAccessibilityFocus).toHaveBeenCalledTimes(1));
          const [focusTarget, focusEvent] = sendAccessibilityFocus.mock.calls[0]!;
          expect(focusEvent).toBe('focus');
          expect((focusTarget as { props?: { testID?: string; children?: string; accessibilityRole?: string } })
            .props).toMatchObject({
            testID: 'account-session-status',
            children: transition.heading,
            accessibilityRole: 'header',
          });
        } else {
          expect(sendAccessibilityFocus).not.toHaveBeenCalled();
        }
      }
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each(['ios', 'android'] as const)(
  'fokussiert nach schnellen Moduswechseln auf %s nur die aktuelle Überschrift',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    const view = await openSettings();
    jest.useFakeTimers();

    try {
      sendAccessibilityFocus.mockClear();
      announceForAccessibility.mockClear();

      await fireEvent.press(view.getByTestId('auth-mode-toggle'));
      await fireEvent.press(view.getByTestId('auth-mode-toggle'));
      await fireEvent.press(view.getByTestId('forgot-password-button'));
      await fireEvent.press(view.getByTestId('auth-mode-toggle'));

      const currentHeading = view.getByTestId('account-session-status');
      expect(currentHeading.props.children).toBe('Bei CupCal anmelden');
      expect(currentHeading.props.accessibilityLiveRegion).toBe(
        platform === 'android' ? 'polite' : 'none',
      );
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();
      expect(announceForAccessibility).not.toHaveBeenCalled();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(100);
      });

      if (platform === 'ios') {
        expect(sendAccessibilityFocus).toHaveBeenCalledTimes(1);
        const [focusTarget, focusEvent] = sendAccessibilityFocus.mock.calls[0]!;
        expect(focusEvent).toBe('focus');
        expect((focusTarget as { props?: { testID?: string; children?: string } }).props)
          .toMatchObject({
            testID: 'account-session-status',
            children: 'Bei CupCal anmelden',
          });
      } else {
        expect(sendAccessibilityFocus).not.toHaveBeenCalled();
      }
    } finally {
      await act(async () => {
        view.unmount();
      });
      jest.useRealTimers();
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each([
  ['iOS', 'Anmeldung', 'ios', 'sign-in'],
  ['Android', 'Anmeldung', 'android', 'sign-in'],
  ['iOS', 'Registrierung', 'ios', 'sign-up'],
  ['Android', 'Registrierung', 'android', 'sign-up'],
  ['iOS', 'Passwortlink', 'ios', 'forgot-password'],
  ['Android', 'Passwortlink', 'android', 'forgot-password'],
] as const)(
  'hält die Fehlermeldung nach fehlenden Eingaben bei %s für %s erreichbar',
  async (_platformName, _modeName, platform, mode) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    try {
      const view = await openSettings();
      if (mode === 'sign-up') {
        await fireEvent.press(view.getByTestId('auth-mode-toggle'));
      } else if (mode === 'forgot-password') {
        await fireEvent.press(view.getByTestId('forgot-password-button'));
      }
      sendAccessibilityFocus.mockClear();

      await fireEvent.press(view.getByTestId('auth-submit-button'));

      const errorMessage = await view.findByTestId('auth-error-message');
      expect(errorMessage.props).toMatchObject({
        accessible: true,
        accessibilityRole: 'alert',
        accessibilityLiveRegion: 'assertive',
      });
      expect(view.getByText(errorMessage.props.children)).toBeTruthy();
      if (platform === 'ios') {
        await waitFor(() => expect(sendAccessibilityFocus).toHaveBeenCalledTimes(1));
        expect(sendAccessibilityFocus).toHaveBeenCalledWith(expect.anything(), 'focus');
      } else {
        expect(sendAccessibilityFocus).not.toHaveBeenCalled();
      }
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each(['ios', 'android'] as const)(
  'meldet eine erfolgreiche Anmeldung auf %s nur über den Kontostatus an',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    try {
      const view = await openSettings();
      await enterCredentials(view);
      announceForAccessibility.mockClear();

      await fireEvent.press(view.getByTestId('auth-submit-button'));

      const successMessage = await view.findByTestId('auth-success-message');
      expect(successMessage.props.accessibilityRole).toBe('text');
      expect(successMessage.props.accessibilityLiveRegion).toBe('none');
      expect(successMessage.props.children).toBe('Du bist angemeldet.');
      expect(view.getByText('Angemeldet')).toBeTruthy();
      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenCalledTimes(1);
        expect(announceForAccessibility).toHaveBeenCalledWith(
          'Angemeldet. test@example.invalid',
        );
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
        expect(view.getByTestId('account-session-status').props.accessibilityLiveRegion)
          .toBe('polite');
      }
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('verbirgt den Terminimport für angemeldete Konten ohne Adminfreigabe', async () => {
  auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
  mockAdminImportAuthorized = false;

  const view = await render(<SettingsScreen />);

  expect(await view.findByText('Angemeldet')).toBeTruthy();
  await waitFor(() => {
    expect(view.queryByText('Turniertermine importieren')).toBeNull();
  });
});

test('zeigt den Terminimport für freigegebene Admin-Konten', async () => {
  auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
  mockAdminImportAuthorized = true;

  const view = await render(<SettingsScreen />);

  expect(await view.findByText('Angemeldet')).toBeTruthy();
  expect(await view.findByText('Turniertermine importieren')).toBeTruthy();
  expect(await view.findByText('Google-Suchdaten')).toBeTruthy();
});

test('beschriftet E-Mail- und Passwortfelder passend zu Anmeldung und Registrierung', async () => {
  const view = await openSettings();
  expect(view.getByTestId('auth-email-input').props.accessibilityLabel).toBe('E-Mail-Adresse');
  expect(view.getByTestId('auth-email-input').props.accessibilityHint).toBe(
    'Gib die E-Mail-Adresse für dein CupCal-Konto ein.',
  );
  expect(view.getByTestId('auth-password-input').props.accessibilityLabel).toBe('Passwort');

  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  expect(view.getByTestId('auth-password-input').props.accessibilityLabel).toBe(
    'Passwort für das neue Konto',
  );
  expect(view.getByTestId('auth-password-input').props.accessibilityHint).toBe(
    'Wähle das Passwort für dein CupCal-Konto.',
  );
  expect(view.getByText(
    'Mindestens 6 Zeichen. CupCal zählt einzelne Unicode-Zeichen. Ein zusammengesetztes Emoji kann aus mehreren Unicode-Zeichen bestehen. Ein Akzentbuchstabe kann je nach Schreibweise aus einem oder zwei Unicode-Zeichen bestehen.',
  )).toBeTruthy();
});

test.each(['ios', 'android'] as const)(
  'stellt die vollständige Passwortregel bei der Registrierung auf %s einmalig bereit',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    try {
      const view = await openSettings();
      await fireEvent.press(view.getByTestId('auth-mode-toggle'));
      announceForAccessibility.mockClear();

      const policy = view.getByTestId('auth-password-requirement');
      const fullPolicy =
        'Mindestens 6 Zeichen. CupCal zählt einzelne Unicode-Zeichen. Ein zusammengesetztes Emoji kann aus mehreren Unicode-Zeichen bestehen. Ein Akzentbuchstabe kann je nach Schreibweise aus einem oder zwei Unicode-Zeichen bestehen.';
      expect(view.queryAllByTestId('auth-password-requirement')).toHaveLength(1);
      expect(policy.props.children).toBe(fullPolicy);
      expect(policy.props.accessible).toBe(true);
      expect(policy.props.accessibilityRole).toBe('text');
      expect(policy.props.accessibilityLabel).toBe(fullPolicy);
      expect(policy.props.accessibilityLiveRegion).toBeUndefined();
      expect(announceForAccessibility).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('hält Passwortregel, Felder und Hauptaktion bei 200 Prozent Schrift erreichbar', async () => {
  const compactDimensions = { width: 320, height: 480, scale: 1, fontScale: 2 };
  Dimensions.set({
    window: compactDimensions,
    screen: compactDimensions,
  });

  try {
    const view = await openSettings();
    await fireEvent.press(view.getByTestId('auth-mode-toggle'));

    const scrollView = view.getByTestId('settings-scroll-view');
    const policy = view.getByTestId('auth-password-requirement');
    const fullPolicy =
      'Mindestens 6 Zeichen. CupCal zählt einzelne Unicode-Zeichen. Ein zusammengesetztes Emoji kann aus mehreren Unicode-Zeichen bestehen. Ein Akzentbuchstabe kann je nach Schreibweise aus einem oder zwei Unicode-Zeichen bestehen.';
    expect(Dimensions.get('window').fontScale).toBe(2);
    expect(scrollView.props.scrollEnabled).toBe(true);
    expect(policy.props.children).toBe(fullPolicy);
    expect(policy.props.accessibilityLabel).toBe(fullPolicy);
    expect(policy.props.allowFontScaling).not.toBe(false);
    expect(policy.props.numberOfLines).toBeUndefined();
    expect(policy.props.ellipsizeMode).toBeUndefined();
    expect(StyleSheet.flatten(policy.props.style).lineHeight).toBe(34);

    await fireEvent.scroll(scrollView, {
      nativeEvent: {
        contentOffset: { x: 0, y: 600 },
        contentSize: { width: 320, height: 1200 },
        layoutMeasurement: { width: 320, height: 320 },
      },
    });
    const emailInput = view.getByTestId('auth-email-input');
    const passwordInput = view.getByTestId('auth-password-input');
    const submitButton = view.getByTestId('auth-submit-button');
    expect(emailInput.props.allowFontScaling).not.toBe(false);
    expect(passwordInput.props.allowFontScaling).not.toBe(false);
    expect(StyleSheet.flatten(emailInput.props.style).height).toBeUndefined();
    expect(StyleSheet.flatten(passwordInput.props.style).height).toBeUndefined();
    expect(submitButton.props.accessibilityLabel).toBe('Konto erstellen');
  } finally {
    await act(async () => {
      Dimensions.set({
        window: defaultWindowDimensions,
        screen: defaultScreenDimensions,
      });
    });
  }
});

test('weist bei der Registrierung fünf Emojis sichtbar ab und akzeptiert sechs', async () => {
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
  await fireEvent.changeText(view.getByTestId('auth-password-input'), '😀'.repeat(5));

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  expect(await view.findByText(
    'Das Passwort muss mindestens 6 Zeichen lang sein. CupCal zählt einzelne Unicode-Zeichen. Ein zusammengesetztes Emoji kann aus mehreren Unicode-Zeichen bestehen. Ein Akzentbuchstabe kann je nach Schreibweise aus einem oder zwei Unicode-Zeichen bestehen.',
  )).toBeTruthy();
  expect(auth.signUp).not.toHaveBeenCalled();

  await fireEvent.changeText(view.getByTestId('auth-password-input'), '😀'.repeat(6));
  await fireEvent.press(view.getByTestId('auth-submit-button'));

  expect(await view.findByText(
    'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
  )).toBeTruthy();
  expect(auth.signUp).toHaveBeenCalledWith({
    email: 'test@example.invalid',
    password: '😀'.repeat(6),
    options: { emailRedirectTo: 'cupcal-test://auth/confirm' },
  });
});

test.each(['ios', 'android'] as const)(
  'gibt einen Anmeldefehler auf %s über einen erreichbaren Screenreader-Pfad aus',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    try {
      auth.signInWithPassword.mockResolvedValue({
        error: new Error('Invalid login credentials'),
      });
      const view = await openSettings();
      await enterCredentials(view);
      sendAccessibilityFocus.mockClear();
      announceForAccessibility.mockClear();

      await fireEvent.press(view.getByTestId('auth-submit-button'));

      const errorMessage = await view.findByTestId('auth-error-message');
      expect(errorMessage.props).toMatchObject({
        accessible: true,
        accessibilityRole: 'alert',
        accessibilityLiveRegion: 'assertive',
      });
      expect(errorMessage.props.children).toBe(
        'E-Mail-Adresse oder Passwort stimmen nicht. Prüfe deine Eingaben oder fordere einen neuen Passwort-Link an.',
      );
      expect(view.getByText(errorMessage.props.children)).toBeTruthy();
      if (platform === 'ios') {
        await waitFor(() => expect(sendAccessibilityFocus).toHaveBeenCalledTimes(1));
        expect(sendAccessibilityFocus).toHaveBeenCalledWith(expect.anything(), 'focus');
      } else {
        expect(sendAccessibilityFocus).not.toHaveBeenCalled();
        expect(announceForAccessibility).not.toHaveBeenCalled();
      }
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each([
  [
    'falsches Passwort',
    Object.assign(new Error('Invalid login credentials'), {
      code: 'invalid_credentials',
      status: 400,
    }),
  ],
  [
    'unbekannte Adresse',
    Object.assign(new Error('User not found for private-probe@example.invalid'), {
      code: 'user_not_found',
      status: 400,
    }),
  ],
  [
    'nicht bestätigte Adresse',
    Object.assign(new Error('Email not confirmed for private-probe@example.invalid'), {
      code: 'email_not_confirmed',
      status: 400,
    }),
  ],
])('hält nach %s den Kontostatus abgemeldet und zeigt keine Serverdetails', async (_reason, authError) => {
  auth.signInWithPassword.mockResolvedValue({ error: authError });
  const view = await openSettings();
  await enterCredentials(view);
  const emitAuthStateChange = jest.spyOn(mockSupabase, '__emitAuthStateChange');
  expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');

  try {
    await fireEvent.press(view.getByTestId('auth-submit-button'));

    const expectedMessage =
      'E-Mail-Adresse oder Passwort stimmen nicht. Prüfe deine Eingaben oder fordere einen neuen Passwort-Link an.';
    const errorMessage = await view.findByTestId('auth-error-message');
    expect(errorMessage.props.children).toBe(expectedMessage);
    expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');
    expect(view.queryByTestId('auth-success-message')).toBeNull();
    expect(view.queryByText('Angemeldet')).toBeNull();
    expect(view.queryByTestId('sign-out-button')).toBeNull();
    expect(emitAuthStateChange).not.toHaveBeenCalled();

    const renderedScreen = JSON.stringify(view.toJSON());
    for (const privateDetail of [
      authError.message,
      authError.code,
      'HTTP 400',
      '400',
      'private-probe@example.invalid',
    ]) {
      expect(renderedScreen).not.toContain(privateDetail);
    }
  } finally {
    emitAuthStateChange.mockRestore();
  }
});

test('ermöglicht nach abgelehnter Anmeldung einen korrigierten zweiten Versuch', async () => {
  auth.signInWithPassword.mockResolvedValueOnce({
    error: new Error('Invalid login credentials'),
  });
  const view = await openSettings();
  await enterCredentials(view);
  const submitButton = view.getByTestId('auth-submit-button');

  await fireEvent.press(submitButton);

  expect(await view.findByTestId('auth-error-message')).toBeTruthy();
  await waitFor(() => {
    expect(submitButton.props.accessibilityState).toEqual({
      disabled: false,
      busy: false,
    });
  });
  expect(view.getByTestId('auth-email-input').props.value).toBe('test@example.invalid');
  expect(view.getByTestId('auth-password-input').props.value).toBe('test-password');

  await fireEvent.changeText(view.getByTestId('auth-password-input'), 'corrected-password');
  await fireEvent.press(submitButton);

  expect(auth.signInWithPassword).toHaveBeenCalledTimes(2);
  expect(auth.signInWithPassword).toHaveBeenNthCalledWith(2, {
    email: 'test@example.invalid',
    password: 'corrected-password',
  });
  expect(await view.findByText('Du bist angemeldet.')).toBeTruthy();
});

test('bleibt nach verzögertem Anmeldefehler im Loginmodus und erlaubt einen neuen Versuch', async () => {
  type SignInResult = { error: Error | null };
  const originalPlatformOS = Platform.OS;
  const pendingSignIns: Array<(result: SignInResult) => void> = [];
  const settledSignIns = new Set<number>();
  const finishSignIn = (index: number, result: SignInResult) => {
    if (settledSignIns.has(index)) return;
    const resolve = pendingSignIns[index];
    if (!resolve) return;
    settledSignIns.add(index);
    resolve(result);
  };
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  auth.signInWithPassword.mockImplementation(
    () => new Promise((resolve) => { pendingSignIns.push(resolve); }),
  );

  try {
    const view = await openSettings();
    await enterCredentials(view);
    const submitButton = view.getByTestId('auth-submit-button');
    await fireEvent.press(submitButton);

    expect(pendingSignIns).toHaveLength(1);
    await waitFor(() => {
      expect(submitButton.props.accessibilityState).toEqual({ disabled: true, busy: true });
    });
    expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');

    await act(async () => finishSignIn(0, { error: new Error('Invalid login credentials') }));
    const errorMessage = await view.findByTestId('auth-error-message');
    expect(errorMessage.props.children).toBe(
      'E-Mail-Adresse oder Passwort stimmen nicht. Prüfe deine Eingaben oder fordere einen neuen Passwort-Link an.',
    );
    expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');
    expect(view.getByTestId('auth-mode-toggle').props.accessibilityState.disabled).toBe(false);

    await enterCredentials(view);

    await fireEvent.press(submitButton);
    expect(pendingSignIns).toHaveLength(2);
    await waitFor(() => {
      expect(submitButton.props.accessibilityState).toEqual({ disabled: true, busy: true });
    });
    await act(async () => finishSignIn(1, { error: null }));
    expect(await view.findByText('Du bist angemeldet.')).toBeTruthy();
  } finally {
    await act(async () => {
      pendingSignIns.forEach((_, index) => {
        finishSignIn(index, { error: new Error('Invalid login credentials') });
      });
    });
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test.each(['ios', 'android'] as const)(
  'ermöglicht nach einem Netzwerkabbruch auf %s einen erneuten Anmeldeversuch',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    try {
      auth.signInWithPassword.mockRejectedValueOnce(new TypeError('Network request failed'));
      const view = await openSettings();
      await enterCredentials(view);
      const submitButton = view.getByTestId('auth-submit-button');

      await fireEvent.press(submitButton);

      const errorMessage = await view.findByTestId('auth-error-message');
      expect(errorMessage.props.children).toBe(
        'Keine Verbindung möglich. Prüfe deine Internetverbindung und versuche es erneut.',
      );
      await waitFor(() => {
        expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
          disabled: false,
          busy: false,
        });
      });
      expect(view.getByTestId('auth-email-input').props.value).toBe('test@example.invalid');
      expect(view.getByTestId('auth-password-input').props.value).toBe('test-password');

      await fireEvent.press(submitButton);

      expect(auth.signInWithPassword).toHaveBeenCalledTimes(2);
      expect(auth.signInWithPassword).toHaveBeenNthCalledWith(2, {
        email: 'test@example.invalid',
        password: 'test-password',
      });
      expect(await view.findByTestId('account-session-status')).toBeTruthy();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('sendet ein kurzes Bestandskennwort und zeigt nur den verständlichen Anmeldefehler', async () => {
  const rawSupabaseMessage = 'Password should be at least 6 characters';
  auth.signInWithPassword.mockResolvedValue({
    error: Object.assign(new Error(rawSupabaseMessage), {
      code: 'weak_password',
      status: 400,
    }),
  });

  const view = await openSettings();
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
  await fireEvent.changeText(view.getByTestId('auth-password-input'), 'abc');
  await fireEvent.press(view.getByTestId('auth-submit-button'));

  expect(auth.signInWithPassword).toHaveBeenCalledWith({
    email: 'test@example.invalid',
    password: 'abc',
  });
  const errorMessage = await view.findByTestId('auth-error-message');
  expect(errorMessage.props.children).toBe(
    'E-Mail-Adresse oder Passwort stimmen nicht. Prüfe deine Eingaben oder fordere einen neuen Passwort-Link an.',
  );
  expect(errorMessage.props.children).not.toContain('mindestens 6 Zeichen');
  expect(errorMessage.props.children).not.toContain('weak_password');
  expect(errorMessage.props.children).not.toContain(rawSupabaseMessage);
  expect(errorMessage.props.children).not.toContain('400');
});

test.each([
  ['Anmeldung', 'sign-in'],
  ['Registrierung', 'sign-up'],
] as const)('zeigt bei unbekanntem Fehler der %s keine Supabase-Details und bewahrt Eingaben', async (_name, mode) => {
  const technicalMessage = 'private@example.invalid: unexpected_auth_error at https://auth.example.invalid (HTTP 400)';
  const unknownError = Object.assign(new Error(technicalMessage), {
    code: 'unexpected_auth_error',
    status: 400,
  });
  if (mode === 'sign-in') {
    auth.signInWithPassword.mockResolvedValue({ error: unknownError });
  } else {
    auth.signUp.mockResolvedValue({ data: { session: null }, error: unknownError });
  }

  const view = await openSettings();
  if (mode === 'sign-up') await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await enterCredentials(view);

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  const errorMessage = await view.findByTestId('auth-error-message');
  expect(errorMessage.props.children).toBe(
    mode === 'sign-up'
      ? 'Die Registrierung ist fehlgeschlagen. Bitte versuche es erneut.'
      : 'Die Anmeldung ist fehlgeschlagen. Bitte versuche es erneut.',
  );
  expect(errorMessage.props.children).not.toContain('unexpected_auth_error');
  expect(errorMessage.props.children).not.toContain('HTTP 400');
  expect(view.getByTestId('auth-email-input').props.value).toBe('test@example.invalid');
  expect(view.getByTestId('auth-password-input').props.value).toBe('test-password');
});

test('zeigt bei Supabase-429 während der Registrierung den Wartehinweis statt Erfolg', async () => {
  const rateLimitError = Object.assign(new Error('Too many requests'), {
    code: 'over_email_send_rate_limit',
    status: 429,
  });
  auth.signUp.mockResolvedValue({
    data: { session: null },
    error: rateLimitError,
  });

  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await enterCredentials(view);
  announceForAccessibility.mockClear();

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  const errorMessage = await view.findByTestId('auth-error-message');
  expect(errorMessage.props.children).toBe(
    'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.',
  );
  expect(errorMessage.props.accessibilityRole).toBe('alert');
  expect(view.queryByTestId('auth-success-message')).toBeNull();
  expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
  expect(announceForAccessibility.mock.calls.some(([message]) =>
    String(message).includes('Dein Konto ist erstellt'),
  )).toBe(false);
  expect(auth.signUp).toHaveBeenCalledWith({
    email: 'test@example.invalid',
    password: 'test-password',
    options: { emailRedirectTo: 'cupcal-test://auth/confirm' },
  });
});

test('zeigt Ladezustand und sperrt die Anmeldeschaltfläche während der Anfrage', async () => {
  let finishSignIn!: (result: { error: null }) => void;
  auth.signInWithPassword.mockImplementation(
    () => new Promise((resolve) => { finishSignIn = resolve; }),
  );
  const view = await openSettings();
  await enterCredentials(view);

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  await waitFor(() => {
    expect(view.getByText('Einen Moment …')).toBeTruthy();
    expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
      disabled: true,
      busy: true,
    });
    expect(view.getByTestId('auth-submit-button').props.accessibilityLabel).toBe('Anmeldung läuft');
  });
  expect(sendAccessibilityFocus).not.toHaveBeenCalled();
  await act(async () => finishSignIn({ error: null }));
  expect(await view.findByText('Du bist angemeldet.')).toBeTruthy();
});

test('verhindert doppelte Anmeldungen bei schnellen Enter- und Klickereignissen', async () => {
  const pendingSignIns: Array<(result: { error: Error | null }) => void> = [];
  auth.signInWithPassword.mockImplementation(
    () => new Promise((resolve) => { pendingSignIns.push(resolve); }),
  );
  const view = await openSettings();
  await enterCredentials(view);

  const submitButton = view.getByTestId('auth-submit-button');
  const passwordInput = view.getByTestId('auth-password-input');
  const submitEditing = passwordInput.props.onSubmitEditing as () => void;
  const pressableClick = submitButton.props.onClick as (event: {
    currentTarget: unknown;
    target: unknown;
    nativeEvent: object;
    stopPropagation: () => void;
  }) => void;
  const clickEvent = {
    currentTarget: submitButton,
    target: submitButton,
    nativeEvent: {},
    stopPropagation: jest.fn(),
  };
  await act(async () => {
    submitEditing();
    pressableClick(clickEvent);
    submitEditing();
    pressableClick(clickEvent);
  });

  expect(auth.signInWithPassword).toHaveBeenCalledTimes(1);
  expect(pendingSignIns).toHaveLength(1);
  await waitFor(() => {
    expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
      disabled: true,
      busy: true,
    });
    expect(view.getByTestId('auth-submit-button').props.accessibilityLabel).toBe('Anmeldung läuft');
  });

  await act(async () => pendingSignIns[0]!({ error: new Error('Invalid login credentials') }));
  expect(await view.findByTestId('auth-error-message')).toBeTruthy();
  await waitFor(() => {
    expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
      disabled: false,
      busy: false,
    });
    expect(view.getByTestId('auth-submit-button').props.accessibilityLabel).toBe('Anmelden');
  });

  await fireEvent.press(view.getByTestId('auth-submit-button'));
  expect(auth.signInWithPassword).toHaveBeenCalledTimes(2);
  expect(pendingSignIns).toHaveLength(2);
  await waitFor(() => {
    expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
      disabled: true,
      busy: true,
    });
  });

  await act(async () => {
    mockSupabase.__emitAuthStateChange('SIGNED_IN', testSession);
    pendingSignIns[1]!({ error: null });
  });
  expect(await view.findByTestId('account-session-status')).toBeTruthy();
  expect(view.getByText('test@example.invalid')).toBeTruthy();
  expect(view.queryByText('Einen Moment …')).toBeNull();
  expect(view.queryByTestId('auth-submit-button')).toBeNull();
  expect(auth.signInWithPassword).toHaveBeenCalledTimes(2);
});

test('registriert ein Konto und zeigt die Bestätigungsmeldung', async () => {
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await enterCredentials(view);

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  const successMessage = await view.findByTestId('auth-success-message');
  expect(successMessage.props.accessibilityRole).toBe('text');
  expect(successMessage.props.accessibilityLiveRegion)
    .toBe(Platform.OS === 'ios' ? 'none' : 'polite');
  expect(successMessage.props.children).toBe(
    'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
  );
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'changed@example.invalid');
  expect(view.getByTestId('auth-success-message').props.children).toBe(
    'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
  );
  expect(view.getByTestId('registration-resend-confirmation-button')).toBeTruthy();
  expect(view.getByTestId('auth-password-input').props.value).toBe('');
});

test('erklärt einen Speicherfehler nach erfolgreicher Registrierung und erlaubt erneutes Senden', async () => {
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
    default: {
      setItem: jest.MockedFunction<
        (key: string, value: string) => Promise<void>
      >;
    };
  };
  const olderRegisteredEmail = 'older.registration@example.invalid';
  storageMock.__values.set(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY, olderRegisteredEmail);
  storageMock.default.setItem.mockRejectedValueOnce(new Error('Lokaler Speicher ist nicht verfügbar.'));

  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const view = await render(<SettingsScreen />);
  await waitFor(() => expect(view.getByText('Bei CupCal anmelden')).toBeTruthy());
  await waitFor(() => {
    expect(view.getByTestId('confirmation-resend-recipient').props.children).toEqual([
      'Der Bestätigungslink wird an ',
      olderRegisteredEmail,
      ' gesendet.',
    ]);
  });
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await enterCredentials(view);
  await fireEvent.press(view.getByTestId('auth-submit-button'));

  const errorMessage = await view.findByTestId('auth-error-message');
  expect(errorMessage.props.children).toBe(
    'Die Registrierung war erfolgreich, aber die Bestätigungsadresse konnte auf diesem Gerät nicht für einen Neustart gespeichert werden. Du kannst den Bestätigungslink auf diesem Bildschirm weiterhin erneut anfordern.',
  );
  expect(view.getByTestId('auth-success-message').props.children).toBe(
    'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
  );
  expect(view.getByTestId('confirmation-resend-recipient').props.children).toEqual([
    'Der Bestätigungslink wird an ',
    'test@example.invalid',
    ' gesendet.',
  ]);
  expect(storageMock.__values.has(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY)).toBe(false);

  await fireEvent.press(view.getByTestId('registration-resend-confirmation-button'));
  expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledWith(
    'test@example.invalid',
    'cupcal-test://auth/confirm',
  );

  await act(async () => {
    view.unmount();
  });
  const restartedView = await render(<SettingsScreen />);
  await waitFor(() => expect(restartedView.getByText('Bei CupCal anmelden')).toBeTruthy());
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(restartedView.queryByTestId('auth-success-message')).toBeNull();
  expect(restartedView.queryByTestId('confirmation-resend-recipient')).toBeNull();
  expect(restartedView.queryByTestId('registration-resend-confirmation-button')).toBeNull();
  expect(storageMock.__values.has(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY)).toBe(false);
  await act(async () => {
    restartedView.unmount();
  });
});

test('erklärt einen Fehler beim Laden der Bestätigungsadresse und erlaubt sicheren Versand an eine eingegebene Adresse', async () => {
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    default: {
      getItem: jest.MockedFunction<(key: string) => Promise<string | null>>;
    };
  };
  const originalGetItem = storageMock.default.getItem.getMockImplementation();
  storageMock.default.getItem.mockImplementation(async (key) => {
    if (key === PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY) {
      throw new Error('PRIVATE_STORAGE_DIAGNOSTIC');
    }
    return null;
  });
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const email = 'entered.after.load-error@example.invalid';

  try {
    const view = await render(<SettingsScreen />);
    await waitFor(() => expect(view.getByText('Bei CupCal anmelden')).toBeTruthy());

    const errorMessage = await view.findByTestId('auth-error-message');
    expect(errorMessage.props.children).toBe(
      'Die ausstehende Bestätigungsadresse konnte nicht geladen werden.',
    );
    expect(view.queryByText('PRIVATE_STORAGE_DIAGNOSTIC')).toBeNull();
    expect(view.getByTestId('auth-submit-button')).toBeTruthy();
    expect(view.queryByTestId('auth-success-message')).toBeNull();
    expect(view.queryByTestId('confirmation-resend-recipient')).toBeNull();
    expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
    expect(view.getByTestId('resend-confirmation-button').props.accessibilityState)
      .toMatchObject({ disabled: true });

    await fireEvent.changeText(view.getByTestId('auth-email-input'), email);
    expect(view.getByTestId('confirmation-resend-recipient').props.children).toEqual([
      'Der Bestätigungslink wird an ',
      email,
      ' gesendet.',
    ]);
    await waitFor(() => {
      expect(view.getByTestId('resend-confirmation-button').props.accessibilityState)
        .toMatchObject({ disabled: false });
    });
    await fireEvent.press(view.getByTestId('resend-confirmation-button'));
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledWith(
      email,
      'cupcal-test://auth/confirm',
    );
  } finally {
    storageMock.default.getItem.mockImplementation(
      originalGetItem ?? (async () => null),
    );
  }
});

test('behält die offene Registrierung über Anmelde- und Passwortlinkwechsel und sendet an die gespeicherte Adresse', async () => {
  const registeredEmail = 'first.registration@example.invalid';
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), registeredEmail);
  await fireEvent.changeText(view.getByTestId('auth-password-input'), 'test-password');
  await fireEvent.press(view.getByTestId('auth-submit-button'));
  await view.findByTestId('registration-resend-confirmation-button');

  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  expect(view.getByTestId('confirmation-resend-recipient').props.children).toEqual([
    'Der Bestätigungslink wird an ',
    registeredEmail,
    ' gesendet.',
  ]);
  expect(view.getByTestId('resend-confirmation-button')).toBeTruthy();

  await fireEvent.press(view.getByTestId('forgot-password-button'));
  expect(view.queryByTestId('confirmation-resend-recipient')).toBeNull();
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'different@example.invalid');
  await fireEvent.press(view.getByTestId('auth-submit-button'));

  expect(await view.findByTestId('auth-success-message')).toBeTruthy();
  expect(view.getByTestId('auth-success-message').props.children).toBe(
    'Wenn zu dieser E-Mail ein CupCal-Konto besteht, erhältst du in Kürze einen Wiederherstellungslink. Der Versand kann etwas dauern. Prüfe auch deinen Spam-Ordner.',
  );
  expect(view.queryByText(
    'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
  )).toBeNull();
  expect(view.queryByTestId('confirmation-resend-recipient')).toBeNull();
  expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
  expect(auth.resetPasswordForEmail).toHaveBeenCalledWith(
    'different@example.invalid',
    { redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset' },
  );

  await fireEvent.press(view.getByTestId('auth-mode-toggle'));

  expect(view.getByTestId('confirmation-resend-recipient').props.children).toEqual([
    'Der Bestätigungslink wird an ',
    registeredEmail,
    ' gesendet.',
  ]);
  await fireEvent.press(view.getByTestId('resend-confirmation-button'));

  expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledWith(
    registeredEmail,
    'cupcal-test://auth/confirm',
  );
});

test('behält nach fehlgeschlagener Anmeldung den Bestätigungshinweis und sendet an die Registrierungsadresse', async () => {
  const registeredEmail = 'first.registration@example.invalid';
  const changedEmail = 'different.account@example.invalid';
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  auth.signInWithPassword.mockResolvedValueOnce({
    error: new Error('Invalid login credentials'),
  });

  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), registeredEmail);
  await fireEvent.changeText(view.getByTestId('auth-password-input'), 'registration-password');
  await fireEvent.press(view.getByTestId('auth-submit-button'));
  await view.findByTestId('registration-resend-confirmation-button');

  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), changedEmail);
  await fireEvent.changeText(view.getByTestId('auth-password-input'), 'wrong-password');
  await fireEvent.press(view.getByTestId('auth-submit-button'));

  const errorMessage = await view.findByTestId('auth-error-message');
  expect(errorMessage.props.children).toBe(
    'E-Mail-Adresse oder Passwort stimmen nicht. Prüfe deine Eingaben oder fordere einen neuen Passwort-Link an.',
  );
  expect(view.getByTestId('auth-success-message').props.children).toBe(
    'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
  );
  expect(view.getByTestId('confirmation-resend-recipient').props.children).toEqual([
    'Der Bestätigungslink wird an ',
    registeredEmail,
    ' gesendet.',
  ]);

  await fireEvent.press(view.getByTestId('registration-resend-confirmation-button'));
  expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledWith(
    registeredEmail,
    'cupcal-test://auth/confirm',
  );
});

test('hält Registrierungsadresse und erneutes Senden bei 200 Prozent Schrift auf kleinem Display lesbar', async () => {
  const compactDimensions = { width: 320, height: 480, scale: 1, fontScale: 2 };
  Dimensions.set({
    window: compactDimensions,
    screen: compactDimensions,
  });
  const registeredEmail = 'tournament.registration+cupcal@example.invalid';
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), registeredEmail);
  await fireEvent.changeText(view.getByTestId('auth-password-input'), 'test-password');
  await fireEvent.press(view.getByTestId('auth-submit-button'));

  const scrollView = view.getByTestId('settings-scroll-view');
  const compactScreen = within(scrollView);
  const recipient = await compactScreen.findByTestId('confirmation-resend-recipient');
  expect(Dimensions.get('window').fontScale).toBe(2);
  expect(scrollView.props.scrollEnabled).toBe(true);
  expect(recipient.props.allowFontScaling).not.toBe(false);
  expect(recipient.props.children).toEqual([
    'Der Bestätigungslink wird an ',
    registeredEmail,
    ' gesendet.',
  ]);
  expect(recipient.props.numberOfLines).toBeUndefined();
  expect(recipient.props.ellipsizeMode).toBeUndefined();
  expect(StyleSheet.flatten(recipient.props.style).lineHeight).toBe(34);

  await fireEvent.scroll(scrollView, {
    nativeEvent: {
      contentOffset: { x: 0, y: 800 },
      contentSize: { width: compactDimensions.width, height: 1400 },
      layoutMeasurement: { width: compactDimensions.width, height: compactDimensions.height },
    },
  });

  const resendButton = compactScreen.getByTestId('registration-resend-confirmation-button');
  const resendLabel = compactScreen.getByText('Bestätigungslink erneut senden');
  expect(resendButton.props.accessibilityState?.disabled).not.toBe(true);
  expect(resendButton.props.style).toBeDefined();
  expect(StyleSheet.flatten(resendLabel.props.style)).toMatchObject({
    width: '100%',
    flexShrink: 1,
    textAlign: 'center',
  });
  expect(resendLabel.props.allowFontScaling).not.toBe(false);
  expect(resendLabel.props.numberOfLines).toBeUndefined();
  expect(resendLabel.props.ellipsizeMode).toBeUndefined();

  await fireEvent.press(resendButton);
  expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledWith(
    registeredEmail,
    'cupcal-test://auth/confirm',
  );
});

test('sperrt den Moduswechsel bis die verzögerte Registrierungsantwort eintrifft', async () => {
  type SignUpResult = { data: { session: null }; error: null };
  let finishSignUp!: (result: SignUpResult) => void;
  auth.signUp.mockImplementation(
    () => new Promise((resolve) => { finishSignUp = resolve; }),
  );
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await enterCredentials(view);

  const submitButton = view.getByTestId('auth-submit-button');
  const modeToggle = view.getByTestId('auth-mode-toggle');
  const submitClick = submitButton.props.onClick as (event: {
    currentTarget: unknown;
    target: unknown;
    nativeEvent: object;
    stopPropagation: () => void;
  }) => void;
  const toggleClick = modeToggle.props.onClick as (event: {
    currentTarget: unknown;
    target: unknown;
    nativeEvent: object;
    stopPropagation: () => void;
  }) => void;
  const clickEvent = (target: unknown) => ({
    currentTarget: target,
    target,
    nativeEvent: {},
    stopPropagation: jest.fn(),
  });
  await act(async () => {
    submitClick(clickEvent(submitButton));
    toggleClick(clickEvent(modeToggle));
  });

  expect(auth.signUp).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('auth-mode-toggle').props.accessibilityState).toMatchObject({
    disabled: true,
  });
  expect(view.getByTestId('account-session-status').props.children).toBe('Konto erstellen');

  await act(async () => finishSignUp({ data: { session: null }, error: null }));

  expect(view.getByTestId('account-session-status').props.children).toBe('Konto erstellen');
  expect(view.getByTestId('auth-mode-toggle').props.accessibilityLabel)
    .toBe('Schon ein Konto? Anmelden');
  expect(view.getByTestId('auth-success-message').props.children).toBe(
    'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
  );
  expect(view.getByTestId('auth-submit-button').props.accessibilityLabel).toBe('Konto erstellen');
});

test('hält auf Android die Zurück-Schaltfläche während einer offenen Registrierung deaktiviert', async () => {
  type SignUpResult = { data: { session: null }; error: null };
  const originalPlatformOS = Platform.OS;
  let finishSignUp: ((result: SignUpResult) => void) | undefined;
  let signUpFinished = false;
  const completeSignUp = (result: SignUpResult) => {
    if (signUpFinished || !finishSignUp) return;
    signUpFinished = true;
    finishSignUp(result);
  };
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  auth.signUp.mockImplementation(
    () => new Promise((resolve) => { finishSignUp = resolve; }),
  );

  try {
    const view = await openSettings();
    await fireEvent.press(view.getByTestId('auth-mode-toggle'));
    expect(view.getByTestId('account-session-status').props.children).toBe('Konto erstellen');
    await enterCredentials(view);
    await fireEvent.press(view.getByTestId('auth-submit-button'));

    const backButton = view.getByTestId('auth-mode-toggle');
    expect(auth.signUp).toHaveBeenCalledTimes(1);
    expect(backButton.props.accessibilityLabel).toBe('Schon ein Konto? Anmelden');
    expect(backButton.props.accessibilityRole).toBe('button');
    expect(backButton.props.accessibilityState).toMatchObject({ disabled: true });
    expect(view.getByTestId('account-session-status').props.children).toBe('Konto erstellen');

    await fireEvent.press(backButton);
    expect(auth.signUp).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('account-session-status').props.children).toBe('Konto erstellen');

    await act(async () => completeSignUp({ data: { session: null }, error: null }));
    expect(await view.findByTestId('auth-success-message')).toBeTruthy();
    expect(view.getByTestId('account-session-status').props.children).toBe('Konto erstellen');
    expect(view.getByTestId('auth-success-message').props.children).toBe(
      'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
    );
    expect(view.getByTestId('auth-mode-toggle').props.accessibilityLabel)
      .toBe('Schon ein Konto? Anmelden');
    expect(view.getByTestId('auth-mode-toggle').props.accessibilityState.disabled).toBe(false);
  } finally {
    if (finishSignUp && !signUpFinished) {
      await act(async () => completeSignUp({ data: { session: null }, error: null }));
    }
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test.each(['ios', 'android'] as const)(
  'hält den Anmeldemodus während eines Loginversuchs auf %s stabil',
  async (platform) => {
    type SignInResult = { error: Error | null };
    const originalPlatformOS = Platform.OS;
    let finishSignIn!: (result: SignInResult) => void;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    auth.signInWithPassword.mockImplementation(
      () => new Promise((resolve) => { finishSignIn = resolve; }),
    );

    try {
      const view = await openSettings();
      await enterCredentials(view);

      const submitButton = view.getByTestId('auth-submit-button');
      const modeToggle = view.getByTestId('auth-mode-toggle');
      const submitClick = submitButton.props.onClick as (event: {
        currentTarget: unknown;
        target: unknown;
        nativeEvent: object;
        stopPropagation: () => void;
      }) => void;
      const toggleClick = modeToggle.props.onClick as (event: {
        currentTarget: unknown;
        target: unknown;
        nativeEvent: object;
        stopPropagation: () => void;
      }) => void;
      const clickEvent = (target: unknown) => ({
        currentTarget: target,
        target,
        nativeEvent: {},
        stopPropagation: jest.fn(),
      });

      await act(async () => {
        submitClick(clickEvent(submitButton));
        toggleClick(clickEvent(modeToggle));
      });

      expect(auth.signInWithPassword).toHaveBeenCalledTimes(1);
      expect(auth.signInWithPassword).toHaveBeenCalledWith({
        email: 'test@example.invalid',
        password: 'test-password',
      });
      expect(auth.signUp).not.toHaveBeenCalled();
      expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');
      expect(view.getByTestId('auth-mode-toggle').props).toMatchObject({
        accessibilityLabel: 'Noch kein Konto? Registrieren',
        accessibilityState: { disabled: true },
      });
      if (platform === 'android') {
        expect(finishSignIn).toBeDefined();
        expect(view.getByTestId('auth-mode-toggle').props.accessibilityState)
          .toMatchObject({ disabled: true });
      }
      expect(view.getByTestId('auth-submit-button').props).toMatchObject({
        accessibilityLabel: 'Anmeldung läuft',
        accessibilityState: { disabled: true, busy: true },
      });

      await act(async () => finishSignIn({ error: new Error('Invalid login credentials') }));

      const errorMessage = await view.findByTestId('auth-error-message');
      if (platform === 'android') {
        expect(errorMessage.props.children).toBe(
          'E-Mail-Adresse oder Passwort stimmen nicht. Prüfe deine Eingaben oder fordere einen neuen Passwort-Link an.',
        );
      }
      await waitFor(() => {
        expect(view.getByTestId('auth-mode-toggle').props.accessibilityState.disabled).toBe(false);
        expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
          disabled: false,
          busy: false,
        });
      });
      expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');

      await fireEvent.press(view.getByTestId('auth-mode-toggle'));

      expect(view.getByTestId('account-session-status').props.children).toBe('Konto erstellen');
      expect(view.getByTestId('auth-submit-button').props.accessibilityLabel).toBe('Konto erstellen');
      expect(view.getByTestId('auth-mode-toggle').props.accessibilityLabel).toBe('Schon ein Konto? Anmelden');
      expect(auth.signInWithPassword).toHaveBeenCalledTimes(1);
      expect(auth.signUp).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('bleibt nach verzögertem Registrierungsfehler im Registrierungsmodus und erlaubt einen neuen Versuch', async () => {
  type SignUpResult = { data: { session: null }; error: Error | null };
  const originalPlatformOS = Platform.OS;
  const pendingSignUps: Array<(result: SignUpResult) => void> = [];
  const settledSignUps = new Set<number>();
  const finishSignUp = (index: number, result: SignUpResult) => {
    if (settledSignUps.has(index)) return;
    const resolve = pendingSignUps[index];
    if (!resolve) return;
    settledSignUps.add(index);
    resolve(result);
  };
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  auth.signUp.mockImplementation(
    () => new Promise((resolve) => { pendingSignUps.push(resolve); }),
  );

  try {
    const view = await openSettings();
    await fireEvent.press(view.getByTestId('auth-mode-toggle'));
    await enterCredentials(view);
    const submitButton = view.getByTestId('auth-submit-button');
    await fireEvent.press(submitButton);

    expect(pendingSignUps).toHaveLength(1);
    await waitFor(() => {
      expect(submitButton.props.accessibilityState).toEqual({ disabled: true, busy: true });
    });
    expect(view.getByTestId('account-session-status').props.children).toBe('Konto erstellen');

    await act(async () => finishSignUp(0, {
      data: { session: null },
      error: new Error('unexpected_registration_failure'),
    }));
    const errorMessage = await view.findByTestId('auth-error-message');
    expect(errorMessage.props.children).toBe(
      'Die Registrierung ist fehlgeschlagen. Bitte versuche es erneut.',
    );
    expect(view.getByTestId('account-session-status').props.children).toBe('Konto erstellen');
    expect(view.getByTestId('auth-mode-toggle').props.accessibilityLabel)
      .toBe('Schon ein Konto? Anmelden');
    expect(view.getByTestId('auth-mode-toggle').props.accessibilityState.disabled).toBe(false);
    expect(view.queryByTestId('auth-success-message')).toBeNull();

    await enterCredentials(view);
    await fireEvent.press(submitButton);
    expect(pendingSignUps).toHaveLength(2);
    expect(auth.signUp).toHaveBeenCalledTimes(2);
    expect(auth.signUp).toHaveBeenCalledTimes(2);
    await waitFor(() => {
      expect(submitButton.props.accessibilityState).toEqual({ disabled: true, busy: true });
    });

    await act(async () => finishSignUp(1, { data: { session: null }, error: null }));
    expect(await view.findByTestId('auth-success-message')).toBeTruthy();
    expect(view.getByTestId('auth-success-message').props.children).toBe(
      'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
    );
    expect(view.getByTestId('account-session-status').props.children).toBe('Konto erstellen');
  } finally {
    await act(async () => {
      pendingSignUps.forEach((_, index) => {
        finishSignUp(index, {
          data: { session: null },
          error: new Error('unexpected_registration_failure'),
        });
      });
    });
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test('behält die Registrierungsadresse sichtbar, wenn das E-Mail-Feld während der Anfrage geändert wird', async () => {
  let finishSignUp!: (result: { data: { session: null }; error: null }) => void;
  auth.signUp.mockImplementation(
    () => new Promise((resolve) => { finishSignUp = resolve; }),
  );
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await enterCredentials(view);

  await fireEvent.press(view.getByTestId('auth-submit-button'));
  await waitFor(() => expect(finishSignUp).toBeDefined());
  expect(view.getByText('Die Registrierung wird für test@example.invalid angefordert.')).toBeTruthy();

  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'changed@example.invalid');
  expect(view.getByTestId('auth-email-input').props.value).toBe('changed@example.invalid');
  expect(view.getByText('Die Registrierung wird für test@example.invalid angefordert.')).toBeTruthy();

  await act(async () => finishSignUp({ data: { session: null }, error: null }));
  expect(await view.findByTestId('auth-success-message')).toBeTruthy();
  expect(view.queryByTestId('registration-request-recipient')).toBeNull();
  expect(view.getByText('Der Bestätigungslink wird an test@example.invalid gesendet.')).toBeTruthy();
  expect(view.queryByText('Der Bestätigungslink wird an changed@example.invalid gesendet.')).toBeNull();

  await fireEvent.press(view.getByTestId('registration-resend-confirmation-button'));
  expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledWith(
    'test@example.invalid',
    'cupcal-test://auth/confirm',
  );
});

test.each(['ios', 'android'] as const)(
  'kündigt bei %s die abgeschickte und bestätigte Registrierungsadresse an',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    let finishSignUp!: (result: { data: { session: null }; error: null }) => void;
    auth.signUp.mockImplementation(
      () => new Promise((resolve) => { finishSignUp = resolve; }),
    );

    try {
      const view = await openSettings();
      await fireEvent.press(view.getByTestId('auth-mode-toggle'));
      await enterCredentials(view);
      announceForAccessibility.mockClear();

      await fireEvent.press(view.getByTestId('auth-submit-button'));
      await waitFor(() => expect(finishSignUp).toBeDefined());

      const pendingNotice = view.getByTestId('registration-request-recipient');
      expect(pendingNotice.props).toMatchObject({
        accessible: true,
        accessibilityRole: 'text',
        accessibilityLiveRegion: platform === 'android' ? 'polite' : 'none',
      });
      expect(pendingNotice.props.children).toEqual([
        'Die Registrierung wird für ',
        'test@example.invalid',
        ' angefordert.',
      ]);
      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenCalledWith(
          'Die Registrierung wird für test@example.invalid angefordert.',
        );
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
      }

      await fireEvent.changeText(view.getByTestId('auth-email-input'), 'changed@example.invalid');
      expect(view.getByTestId('registration-request-recipient').props.children).toEqual([
        'Die Registrierung wird für ',
        'test@example.invalid',
        ' angefordert.',
      ]);

      await act(async () => finishSignUp({ data: { session: null }, error: null }));

      const successMessage = await view.findByTestId('auth-success-message');
      const finalAnnouncement =
        'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach. '
        + 'Der Bestätigungslink wird an test@example.invalid gesendet.';
      expect(successMessage.props.accessibilityLabel).toBe(finalAnnouncement);
      expect(successMessage.props.accessibilityLiveRegion)
        .toBe(platform === 'ios' ? 'none' : 'polite');
      expect(view.getByTestId('confirmation-resend-recipient').props.children).toEqual([
        'Der Bestätigungslink wird an ',
        'test@example.invalid',
        ' gesendet.',
      ]);
      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenNthCalledWith(2, finalAnnouncement);
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
      }
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each(['ios', 'android'] as const)(
  'kündigt die wiederhergestellte Registrierungsbestätigung auf %s einmal mit gespeicherter Adresse an',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
      __values: Map<string, string>;
      default: { getItem: jest.Mock };
    };
    let finishPendingEmailLoad!: (value: string | null) => void;
    storageMock.default.getItem.mockImplementation((...args: unknown[]) => {
      const key = String(args[0] ?? '');
      if (key === PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY) {
        return new Promise((resolve) => {
          finishPendingEmailLoad = resolve;
        });
      }
      return Promise.resolve(storageMock.__values.get(key) ?? null);
    });

    try {
      const view = await render(<SettingsScreen />);
      await waitFor(() => expect(finishPendingEmailLoad).toBeDefined());
      announceForAccessibility.mockClear();

      await act(async () => finishPendingEmailLoad('saved@example.invalid'));

      const successMessage = await view.findByTestId('auth-success-message');
      const expectedAnnouncement =
        'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach. '
        + 'Der Bestätigungslink wird an saved@example.invalid gesendet.';
      expect(successMessage.props).toMatchObject({
        accessible: true,
        accessibilityRole: 'text',
        accessibilityLabel: expectedAnnouncement,
        accessibilityLiveRegion: platform === 'ios' ? 'none' : 'polite',
      });
      expect(view.getAllByTestId('auth-success-message')).toHaveLength(1);
      expect(view.getByTestId('confirmation-resend-recipient').props.children).toEqual([
        'Der Bestätigungslink wird an ',
        'saved@example.invalid',
        ' gesendet.',
      ]);

      await fireEvent.changeText(
        view.getByTestId('auth-email-input'),
        'currently-entered@example.invalid',
      );
      expect(view.getByTestId('auth-success-message').props.accessibilityLabel)
        .toBe(expectedAnnouncement);
      expect(view.queryByText(
        'Der Bestätigungslink wird an currently-entered@example.invalid gesendet.',
      )).toBeNull();

      if (platform === 'ios') {
        await waitFor(() => {
          expect(announceForAccessibility).toHaveBeenCalledTimes(1);
          expect(announceForAccessibility).toHaveBeenCalledWith(expectedAnnouncement);
        });
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
      }
    } finally {
      storageMock.default.getItem.mockImplementation(async (...args: unknown[]) => {
        const key = String(args[0] ?? '');
        return storageMock.__values.get(key) ?? null;
      });
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('liest unter Android die lange Bestätigungsadresse einmal und erreicht den erneuten Versand', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const compactDimensions = { width: 320, height: 480, scale: 1, fontScale: 2 };
  Dimensions.set({ window: compactDimensions, screen: compactDimensions });
  const registeredEmail =
    'cupcal.tournament.registration+restored.address.verification@example.invalid';
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
  };
  storageMock.__values.set(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY, registeredEmail);

  try {
    const view = await render(<SettingsScreen />);
    const scrollView = view.getByTestId('settings-scroll-view');
    const screen = within(scrollView);
    const successMessage = await screen.findByTestId('auth-success-message');
    const recipient = screen.getByTestId('confirmation-resend-recipient');
    const resendButton = screen.getByTestId('registration-resend-confirmation-button');
    const expectedAnnouncement =
      'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach. '
      + `Der Bestätigungslink wird an ${registeredEmail} gesendet.`;

    expect(Dimensions.get('window')).toMatchObject({ width: 320, height: 480, fontScale: 2 });
    expect(successMessage.props).toMatchObject({
      accessible: true,
      accessibilityRole: 'text',
      accessibilityLabel: expectedAnnouncement,
      accessibilityLiveRegion: 'polite',
    });
    expect(successMessage.props.accessibilityLabel.split(registeredEmail)).toHaveLength(2);
    expect(recipient.props.children).toEqual([
      'Der Bestätigungslink wird an ',
      registeredEmail,
      ' gesendet.',
    ]);
    expect(recipient.props.numberOfLines).toBeUndefined();
    expect(recipient.props.ellipsizeMode).toBeUndefined();
    expect(recipient.props.accessible).toBe(false);

    await waitFor(() => {
      expect(resendButton.props.accessibilityLabel).toBe('Bestätigungslink erneut senden');
      expect(resendButton.props.accessibilityState?.disabled).not.toBe(true);
    });
    expect(resendButton.props.accessibilityRole).toBe('button');
    expect(resendButton.props.accessibilityLiveRegion).toBe('none');
    const focusOrderParent = successMessage.parent;
    if (!focusOrderParent) throw new Error('Die Bestätigungsmeldung hat keinen gemeinsamen Fokusbereich.');
    expect(focusOrderParent.children.indexOf(resendButton))
      .toBeGreaterThan(focusOrderParent.children.indexOf(successMessage));
    expect(announceForAccessibility).not.toHaveBeenCalled();
    expect(sendAccessibilityFocus).not.toHaveBeenCalled();

    await fireEvent.scroll(scrollView, {
      nativeEvent: {
        contentOffset: { x: 0, y: 800 },
        contentSize: { width: compactDimensions.width, height: 1400 },
        layoutMeasurement: { width: compactDimensions.width, height: compactDimensions.height },
      },
    });
    await fireEvent.press(resendButton);

    const mockedSupabase = jest.requireMock('@/services/supabase') as {
      requestEmailConfirmation: jest.Mock;
    };
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledWith(
      registeredEmail,
      'cupcal-test://auth/confirm',
    );
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test.each(['ios', 'android'] as const)(
  'verwirft eine ältere gespeicherte Registrierungsadresse nach einer neueren Registrierung auf %s',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
      __values: Map<string, string>;
      default: { getItem: jest.Mock };
    };
    let finishPendingEmailLoad!: (value: string | null) => void;
    storageMock.default.getItem.mockImplementation((...args: unknown[]) => {
      const key = String(args[0] ?? '');
      if (key === PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY) {
        return new Promise((resolve) => {
          finishPendingEmailLoad = resolve;
        });
      }
      return Promise.resolve(storageMock.__values.get(key) ?? null);
    });

    try {
      const view = await openSettings();
      await waitFor(() => expect(finishPendingEmailLoad).toBeDefined());
      await fireEvent.press(view.getByTestId('auth-mode-toggle'));
      await fireEvent.changeText(view.getByTestId('auth-email-input'), 'new@example.invalid');
      await fireEvent.changeText(view.getByTestId('auth-password-input'), 'test-password');
      await fireEvent.press(view.getByTestId('auth-submit-button'));

      const currentSuccessMessage = await view.findByTestId('auth-success-message');
      const expectedAnnouncement =
        'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach. '
        + 'Der Bestätigungslink wird an new@example.invalid gesendet.';
      expect(currentSuccessMessage.props.accessibilityLabel).toBe(expectedAnnouncement);
      announceForAccessibility.mockClear();

      await act(async () => finishPendingEmailLoad('old@example.invalid'));

      expect(view.getByTestId('auth-success-message').props.accessibilityLabel)
        .toBe(expectedAnnouncement);
      expect(view.getByTestId('confirmation-resend-recipient').props.children).toEqual([
        'Der Bestätigungslink wird an ',
        'new@example.invalid',
        ' gesendet.',
      ]);
      expect(view.getAllByTestId('auth-success-message')).toHaveLength(1);
      expect(view.queryByText('Der Bestätigungslink wird an old@example.invalid gesendet.'))
        .toBeNull();
      expect(announceForAccessibility).not.toHaveBeenCalledWith(
        expect.stringContaining('old@example.invalid'),
      );
      expect(announceForAccessibility).not.toHaveBeenCalled();
    } finally {
      storageMock.default.getItem.mockImplementation(async (...args: unknown[]) => {
        const key = String(args[0] ?? '');
        return storageMock.__values.get(key) ?? null;
      });
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('verschiebt den Screenreader-Fokus während einer laufenden Registrierung nicht', async () => {
  let finishSignUp!: (result: { data: { session: null }; error: null }) => void;
  auth.signUp.mockImplementation(
    () => new Promise((resolve) => { finishSignUp = resolve; }),
  );
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  sendAccessibilityFocus.mockClear();
  await enterCredentials(view);

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  await waitFor(() => {
    expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
      disabled: true,
      busy: true,
    });
  });
  expect(sendAccessibilityFocus).not.toHaveBeenCalled();
  await act(async () => finishSignUp({ data: { session: null }, error: null }));
  expect(await view.findByTestId('auth-success-message')).toBeTruthy();
});

test('verhindert doppelte Registrierungen bei schnellen Mehrfachklicks und gibt die Schaltfläche danach frei', async () => {
  type SignUpResult = { data: { session: null }; error: null };
  const pendingSignUps: Array<(result: SignUpResult) => void> = [];
  auth.signUp.mockImplementation(
    () => new Promise((resolve) => { pendingSignUps.push(resolve); }),
  );
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await enterCredentials(view);

  const submitButton = view.getByTestId('auth-submit-button');
  const pressableClick = submitButton.props.onClick as (event: {
    currentTarget: unknown;
    target: unknown;
    nativeEvent: object;
    stopPropagation: () => void;
  }) => void;
  const clickEvent = {
    currentTarget: submitButton,
    target: submitButton,
    nativeEvent: {},
    stopPropagation: jest.fn(),
  };
  await act(async () => {
    pressableClick(clickEvent);
    pressableClick(clickEvent);
    pressableClick(clickEvent);
  });

  expect(auth.signUp).toHaveBeenCalledTimes(1);
  expect(pendingSignUps).toHaveLength(1);
  await waitFor(() => {
    expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
      disabled: true,
      busy: true,
    });
    expect(view.getByTestId('auth-submit-button').props.accessibilityLabel).toBe('Registrierung läuft');
  });

  await act(async () => pendingSignUps[0]!({ data: { session: null }, error: null }));
  expect(await view.findByTestId('auth-success-message')).toBeTruthy();
  await waitFor(() => {
    expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
      disabled: false,
      busy: false,
    });
    expect(view.getByTestId('auth-submit-button').props.accessibilityLabel).toBe('Konto erstellen');
  });

  await fireEvent.changeText(view.getByTestId('auth-password-input'), 'test-password');
  await fireEvent.press(view.getByTestId('auth-submit-button'));
  expect(auth.signUp).toHaveBeenCalledTimes(2);
  await waitFor(() => {
    expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
      disabled: true,
      busy: true,
    });
  });

  await act(async () => pendingSignUps[1]!({ data: { session: null }, error: null }));
  await waitFor(() => {
    expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
      disabled: false,
      busy: false,
    });
  });
});

test('zeigt nach bestätigter Registrierung auch nach Abmeldung keine alte Versandaktion', async () => {
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
  };
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await enterCredentials(view);

  await fireEvent.press(view.getByTestId('auth-submit-button'));
  expect(await view.findByTestId('registration-resend-confirmation-button')).toBeTruthy();
  expect(auth.signUp).toHaveBeenCalledWith({
    email: 'test@example.invalid',
    password: 'test-password',
    options: { emailRedirectTo: 'cupcal-test://auth/confirm' },
  });
  expect(storageMock.__values.get(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY))
    .toBe('test@example.invalid');

  const confirmedSession = {
    ...testSession,
    user: {
      ...testSession.user,
      email_confirmed_at: '2026-11-14T12:00:00.000Z',
    },
  };
  await act(async () => {
    mockSupabase.__emitAuthStateChange('SIGNED_IN', confirmedSession);
  });

  expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
  expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
  expect(view.getByText('test@example.invalid')).toBeTruthy();
  expect(view.getByTestId('sign-out-button')).toBeTruthy();
  await waitFor(() => {
    expect(storageMock.__values.has(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY)).toBe(false);
  });

  await fireEvent.press(view.getByTestId('sign-out-button'));

  expect(await view.findByText('Du bist abgemeldet.')).toBeTruthy();
  expect(view.getByText('Bei CupCal anmelden')).toBeTruthy();
  expect(view.getByTestId('auth-email-input').props.value).toBe('');
  expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
  expect(view.queryByTestId('confirmation-resend-recipient')).toBeNull();
  expect(storageMock.__values.has(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY)).toBe(false);
});

test('löscht eine verspätet gespeicherte Registrierungsadresse nach bestätigter Sitzung erneut', async () => {
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
    default: {
      setItem: {
        getMockImplementation: () =>
          ((key: string, value: string) => Promise<void>) | undefined;
        mockImplementation: (
          implementation: (key: string, value: string) => Promise<void>,
        ) => unknown;
      };
    };
  };
  const originalSetItem = storageMock.default.setItem.getMockImplementation();
  let finishPendingSave: (() => void) | undefined;
  let pendingSaveCompleted = false;
  storageMock.default.setItem.mockImplementation((key, value) => {
    if (key === PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY) {
      return new Promise<void>((resolve) => {
        finishPendingSave = () => {
          if (pendingSaveCompleted) return;
          pendingSaveCompleted = true;
          storageMock.__values.set(key, value);
          resolve();
        };
      });
    }
    storageMock.__values.set(key, value);
    return Promise.resolve();
  });
  const view = await openSettings();

  try {
    await fireEvent.press(view.getByTestId('auth-mode-toggle'));
    await enterCredentials(view);
    await fireEvent.press(view.getByTestId('auth-submit-button'));
    await waitFor(() => expect(finishPendingSave).toBeDefined());
    expect(await view.findByTestId('registration-resend-confirmation-button')).toBeTruthy();

    const confirmedSession = {
      ...testSession,
      user: {
        ...testSession.user,
        email_confirmed_at: '2026-11-14T12:00:00.000Z',
      },
    };
    await act(async () => mockSupabase.__emitAuthStateChange('SIGNED_IN', confirmedSession));
    expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
    expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
    await waitFor(() => {
      expect(storageMock.__values.has(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY)).toBe(false);
    });

    await act(async () => finishPendingSave?.());

    expect(storageMock.__values.has(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY)).toBe(false);
    expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
  } finally {
    await act(async () => {
      finishPendingSave?.();
      view.unmount();
    });
    storageMock.default.setItem.mockImplementation(originalSetItem ?? (async (key, value) => {
      storageMock.__values.set(key, value);
    }));
  }
});

test('bewahrt eine neue Registrierungsadresse vor verspäteter Sitzungsbereinigung', async () => {
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
    default: {
      removeItem: {
        getMockImplementation: () => ((key: string) => Promise<void>) | undefined;
        mockImplementation: (implementation: (key: string) => Promise<void>) => unknown;
      };
    };
  };
  const originalRemoveItem = storageMock.default.removeItem.getMockImplementation();
  const finishPendingRemovals: Array<() => void> = [];
  storageMock.default.removeItem.mockImplementation((key) => {
    if (key === PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY) {
      return new Promise<void>((resolve) => {
        finishPendingRemovals.push(() => {
          storageMock.__values.delete(key);
          resolve();
        });
      });
    }
    storageMock.__values.delete(key);
    return Promise.resolve();
  });
  const view = await openSettings();
  const newEmail = 'new.registration@example.invalid';

  try {
    const previousSession = {
      ...testSession,
      user: {
        ...testSession.user,
        id: 'previous-confirmed-user',
        email: 'previous@example.invalid',
      },
    };
    await act(async () => mockSupabase.__emitAuthStateChange('SIGNED_IN', previousSession));
    await waitFor(() => expect(finishPendingRemovals.length).toBeGreaterThan(0));

    await act(async () => mockSupabase.__emitAuthStateChange('SIGNED_OUT', null));
    await waitFor(() => expect(view.getByText('Bei CupCal anmelden')).toBeTruthy());
    await fireEvent.press(view.getByTestId('auth-mode-toggle'));
    await fireEvent.changeText(view.getByTestId('auth-email-input'), newEmail);
    await fireEvent.changeText(view.getByTestId('auth-password-input'), 'test-password');
    await fireEvent.press(view.getByTestId('auth-submit-button'));

    const resendButton = await view.findByTestId('registration-resend-confirmation-button');
    expect(storageMock.__values.get(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY)).toBe(newEmail);
    expect(view.getByTestId('confirmation-resend-recipient').props.children).toEqual([
      'Der Bestätigungslink wird an ',
      newEmail,
      ' gesendet.',
    ]);

    await act(async () => {
      finishPendingRemovals.forEach((finishRemoval) => finishRemoval());
    });
    await waitFor(() => {
      expect(storageMock.__values.get(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY)).toBe(newEmail);
    });
    expect(view.getByTestId('registration-resend-confirmation-button')).toBe(resendButton);
  } finally {
    await act(async () => {
      finishPendingRemovals.forEach((finishRemoval) => finishRemoval());
      view.unmount();
    });
    storageMock.default.removeItem.mockImplementation(originalRemoveItem ?? (async (key) => {
      storageMock.__values.delete(key);
    }));
  }
});

test('behält nach bestätigter Sitzung trotz verspäteter Registrierungsantwort den Anmeldestatus', async () => {
  let finishSignUp!: (result: { data: { session: null }; error: null }) => void;
  auth.signUp.mockImplementation(
    () => new Promise((resolve) => { finishSignUp = resolve; }),
  );
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await enterCredentials(view);

  await fireEvent.press(view.getByTestId('auth-submit-button'));
  await waitFor(() => expect(finishSignUp).toBeDefined());

  const confirmedSession = {
    ...testSession,
    user: {
      ...testSession.user,
      email_confirmed_at: '2026-11-14T12:00:00.000Z',
    },
  };
  await act(async () => {
    mockSupabase.__emitAuthStateChange('SIGNED_IN', confirmedSession);
  });
  expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');

  await act(async () => finishSignUp({ data: { session: null }, error: null }));

  expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
  expect(view.getByText('test@example.invalid')).toBeTruthy();
  expect(view.getByText('Du bist angemeldet.')).toBeTruthy();
  expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
  expect(view.getByTestId('sign-out-button')).toBeTruthy();
});

test('unterdrückt einen verspäteten Registrierungsfehler nach bestätigter Sitzung', async () => {
  let rejectSignUp!: (error: Error) => void;
  auth.signUp.mockImplementation(
    () => new Promise((_resolve, reject) => { rejectSignUp = reject; }),
  );
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await enterCredentials(view);

  await fireEvent.press(view.getByTestId('auth-submit-button'));
  await waitFor(() => expect(rejectSignUp).toBeDefined());

  const confirmedSession = {
    ...testSession,
    user: {
      ...testSession.user,
      email_confirmed_at: '2026-11-14T12:00:00.000Z',
    },
  };
  await act(async () => {
    mockSupabase.__emitAuthStateChange('SIGNED_IN', confirmedSession);
  });
  expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');

  await act(async () => rejectSignUp(new Error('registration rejected after confirmation')));

  expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
  expect(view.getByText('test@example.invalid')).toBeTruthy();
  expect(view.getByText('Du bist angemeldet.')).toBeTruthy();
  expect(view.queryByTestId('auth-error-message')).toBeNull();
  expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
  expect(view.queryByTestId('confirmation-resend-recipient')).toBeNull();
  expect(view.getByTestId('sign-out-button')).toBeTruthy();
});

test.each(['ios', 'android'] as const)(
  'zeigt auf %s den verspäteten Registrierungsfehler für ein anderes angemeldetes Konto',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    let rejectSignUp!: (error: Error) => void;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    auth.signUp.mockImplementation(
      () => new Promise((_resolve, reject) => { rejectSignUp = reject; }),
    );

    try {
      const view = await openSettings();
      await fireEvent.press(view.getByTestId('auth-mode-toggle'));
      await enterCredentials(view);
      await fireEvent.press(view.getByTestId('auth-submit-button'));
      await waitFor(() => expect(rejectSignUp).toBeDefined());

      const otherAccountSession = {
        ...testSession,
        user: {
          ...testSession.user,
          id: 'other-confirmed-user',
          email: 'other@example.invalid',
          email_confirmed_at: '2026-11-14T12:00:00.000Z',
        },
      };
      await act(async () => {
        mockSupabase.__emitAuthStateChange('SIGNED_IN', otherAccountSession);
      });

      await act(async () => {
        rejectSignUp(new Error('registration rejected for a different account'));
      });

      expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
      expect(view.getByText('other@example.invalid')).toBeTruthy();
      expect(view.getByTestId('auth-error-message').props.children).toBe(
        'Die Registrierung ist fehlgeschlagen. Bitte versuche es erneut.',
      );
      expect(view.queryByTestId('auth-success-message')).toBeNull();
      expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
      expect(view.queryByTestId('confirmation-resend-recipient')).toBeNull();
      expect(view.getByTestId('sign-out-button')).toBeTruthy();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each(['ios', 'android'] as const)(
  'behält die bestätigte Anmeldung auf %s trotz verspätetem Netzwerkfehler',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    let rejectSignIn!: (error: Error) => void;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    auth.signInWithPassword.mockImplementation(
      () => new Promise((_resolve, reject) => { rejectSignIn = reject; }),
    );

    try {
      const view = await openSettings();
      await enterCredentials(view);
      await fireEvent.press(view.getByTestId('auth-submit-button'));
      await waitFor(() => expect(rejectSignIn).toBeDefined());

      await act(async () => {
        mockSupabase.__emitAuthStateChange('SIGNED_IN', testSession);
      });
      expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
      expect(view.getByTestId('sign-out-button').props.accessibilityState).toMatchObject({
        disabled: true,
        busy: false,
      });

      await act(async () => {
        rejectSignIn(new TypeError('Network request failed'));
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(view.getByTestId('sign-out-button').props.accessibilityState).toMatchObject({
          disabled: false,
          busy: false,
        });
      });

      expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
      expect(view.getByText('test@example.invalid')).toBeTruthy();
      expect(await view.findByText('Du bist angemeldet.')).toBeTruthy();
      expect(view.queryByTestId('auth-error-message')).toBeNull();
      expect(view.queryByText(
        'Keine Verbindung möglich. Prüfe deine Internetverbindung und versuche es erneut.',
      )).toBeNull();
      expect(view.getByTestId('sign-out-button')).toBeTruthy();
      expect(auth.signInWithPassword).toHaveBeenCalledTimes(1);
      expect(auth.signUp).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each([
  ['iOS', 'Anmeldung', 'ios', 'sign-in'],
  ['Android', 'Anmeldung', 'android', 'sign-in'],
  ['iOS', 'Registrierung', 'ios', 'sign-up'],
  ['Android', 'Registrierung', 'android', 'sign-up'],
  ['iOS', 'Passwortlink', 'ios', 'forgot-password'],
  ['Android', 'Passwortlink', 'android', 'forgot-password'],
] as const)(
  'verwirft verspätete Fehler nach Verlassen und Rückkehr auf %s für %s',
  async (_platformName, _modeName, platform, mode) => {
    const originalPlatformOS = Platform.OS;
    const originalRouteMode = mockRouteParams.authMode;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    let requestStarted = false;
    let finishRequest!: () => void;
    const lateError = new Error('request failed after leaving account');

    if (mode === 'sign-in') {
      let resolveRequest!: (result: { error: Error | null }) => void;
      auth.signInWithPassword.mockImplementation(
        () => new Promise((resolve) => {
          requestStarted = true;
          resolveRequest = resolve;
        }),
      );
      finishRequest = () => resolveRequest({ error: lateError });
    } else if (mode === 'sign-up') {
      let resolveRequest!: (result: { data: { session: null }; error: Error | null }) => void;
      auth.signUp.mockImplementation(
        () => new Promise((resolve) => {
          requestStarted = true;
          resolveRequest = resolve;
        }),
      );
      finishRequest = () => resolveRequest({ data: { session: null }, error: lateError });
    } else {
      let resolveRequest!: (result: { error: Error | null }) => void;
      auth.resetPasswordForEmail.mockImplementation(
        () => new Promise((resolve) => {
          requestStarted = true;
          resolveRequest = resolve;
        }),
      );
      finishRequest = () => resolveRequest({ error: lateError });
      mockRouteParams.authMode = 'forgot-password';
    }

    try {
      const view = await openSettings();
      if (mode === 'sign-up') {
        await fireEvent.press(view.getByTestId('auth-mode-toggle'));
      }
      if (mode === 'forgot-password') {
        await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
      } else {
        await enterCredentials(view);
      }

      await fireEvent.press(view.getByTestId('auth-submit-button'));
      await waitFor(() => expect(requestStarted).toBe(true));
      sendAccessibilityFocus.mockClear();
      announceForAccessibility.mockClear();

      mockIsSettingsFocused = false;
      await view.rerender(<SettingsScreen />);
      expect(view.getByTestId('account-session-status').props.accessibilityLiveRegion).toBe('none');

      sendAccessibilityFocus.mockClear();
      announceForAccessibility.mockClear();
      await act(async () => {
        finishRequest();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(view.getByTestId('auth-submit-button').props.accessibilityState).toMatchObject({
          disabled: false,
          busy: false,
        });
      });

      expect(view.queryByTestId('auth-error-message')).toBeNull();
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();
      expect(announceForAccessibility).not.toHaveBeenCalled();

      mockIsSettingsFocused = true;
      await view.rerender(<SettingsScreen />);
      expect(view.queryByTestId('auth-error-message')).toBeNull();
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();
      expect(announceForAccessibility).not.toHaveBeenCalled();
    } finally {
      mockIsSettingsFocused = true;
      mockRouteParams.authMode = originalRouteMode;
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('zeigt nach einer Registrierung ohne Bestätigungsbedarf keine erneute Versandaktion', async () => {
  auth.signUp.mockResolvedValue({
    data: { session: testSession },
    error: null,
  });
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  sendAccessibilityFocus.mockClear();
  await enterCredentials(view);

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  expect(await view.findByText('Dein Konto ist erstellt und du bist angemeldet.')).toBeTruthy();
  expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
});

test('stellt nach direkter Registrierung den angemeldeten Kontostatus für TalkBack bereit', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const signedInSession = {
    ...testSession,
    user: {
      ...testSession.user,
      email_confirmed_at: '2026-11-14T12:00:00.000Z',
    },
  };
  auth.signUp.mockImplementation(async () => {
    mockSupabase.__emitAuthStateChange('SIGNED_IN', signedInSession);
    return { data: { session: signedInSession }, error: null };
  });

  try {
    const view = await openSettings();
    await fireEvent.press(view.getByTestId('auth-mode-toggle'));
    await enterCredentials(view);
    announceForAccessibility.mockClear();
    sendAccessibilityFocus.mockClear();

    await fireEvent.press(view.getByTestId('auth-submit-button'));

    expect(await view.findByText('Du bist angemeldet.')).toBeTruthy();
    const accountStatus = view.getByTestId('account-session-status');
    expect(accountStatus.props.accessibilityRole).toBe('text');
    expect(accountStatus.props.accessibilityLabel).toBe('Angemeldet. test@example.invalid');
    expect(accountStatus.props.accessibilityLiveRegion).toBe('polite');

    const successMessage = view.getByTestId('auth-success-message');
    expect(successMessage.props.accessibilityLiveRegion).toBe('none');
    expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
    expect(view.queryByTestId('confirmation-resend-recipient')).toBeNull();
    expect(view.queryByTestId('registration-request-recipient')).toBeNull();
    expect(announceForAccessibility).not.toHaveBeenCalled();
    expect(sendAccessibilityFocus).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test('verwirft unter Android eine verspätete Bestätigungsadresse nach direkter Anmeldung', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  let finishSignUp!: (result: { data: { session: null }; error: null }) => void;
  auth.signUp.mockImplementation(
    () => new Promise((resolve) => { finishSignUp = resolve; }),
  );

  try {
    const view = await openSettings();
    await fireEvent.press(view.getByTestId('auth-mode-toggle'));
    await enterCredentials(view);
    announceForAccessibility.mockClear();
    sendAccessibilityFocus.mockClear();
    await fireEvent.press(view.getByTestId('auth-submit-button'));
    await waitFor(() => expect(finishSignUp).toBeDefined());

    const signedInSession = {
      ...testSession,
      user: {
        ...testSession.user,
        email_confirmed_at: '2026-11-14T12:00:00.000Z',
      },
    };
    await act(async () => {
      mockSupabase.__emitAuthStateChange('SIGNED_IN', signedInSession);
    });

    await act(async () => finishSignUp({ data: { session: null }, error: null }));

    const accountStatus = view.getByTestId('account-session-status');
    expect(accountStatus.props.accessibilityLabel).toBe('Angemeldet. test@example.invalid');
    expect(accountStatus.props.accessibilityLiveRegion).toBe('polite');
    expect(await view.findByText('Du bist angemeldet.')).toBeTruthy();
    expect(view.queryByText(
      'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
    )).toBeNull();
    expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
    expect(view.queryByTestId('confirmation-resend-recipient')).toBeNull();
    expect(view.queryByTestId('registration-request-recipient')).toBeNull();
    expect(view.getByTestId('auth-success-message').props.accessibilityLiveRegion).toBe('none');
    expect(announceForAccessibility).not.toHaveBeenCalled();
    expect(sendAccessibilityFocus).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test('sendet nach geänderter E-Mail-Adresse weiter an die registrierte Adresse', async () => {
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await enterCredentials(view);
  await fireEvent.press(view.getByTestId('auth-submit-button'));
  await view.findByTestId('registration-resend-confirmation-button');

  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'changed@example.invalid');
  expect(view.getByTestId('auth-email-input').props.value).toBe('changed@example.invalid');
  expect(view.getByText('Der Bestätigungslink wird an test@example.invalid gesendet.')).toBeTruthy();

  await fireEvent.press(view.getByTestId('registration-resend-confirmation-button'));

  expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledWith(
    'test@example.invalid',
    'cupcal-test://auth/confirm',
  );
  expect(await view.findByText(
    'Wenn dein Konto noch nicht bestätigt ist, erhältst du in Kürze einen neuen Bestätigungslink.',
  )).toBeTruthy();
  const resendButton = view.getByTestId('registration-resend-confirmation-button');
  expect(resendButton.props.accessibilityState).toMatchObject({ disabled: true, busy: false });
  expect(resendButton.props.accessibilityLabel).toMatch(
    /^Bestätigungslink erneut senden\. Gesperrt\. Noch \d+ Sekunden Wartezeit\.$/,
  );
  expect(resendButton.props.accessibilityLiveRegion).toBe('none');
  expect(view.getByText(/Erneut senden in \d+ Sekunden/)).toBeTruthy();
  await act(async () => {
    view.unmount();
  });
});

test('zeigt während eines verzögerten Bestätigungsversands weiter das tatsächliche Ziel', async () => {
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  let finishFirstRequest: (() => void) | undefined;
  mockedSupabase.requestEmailConfirmation.mockImplementationOnce(
    () => new Promise<void>((resolve) => {
      finishFirstRequest = resolve;
    }),
  );

  const view = await openSettings();
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'first@example.invalid');
  const resendButton = view.getByTestId('resend-confirmation-button');
  jest.useFakeTimers();

  try {
    await fireEvent.press(resendButton);
    await waitFor(() => expect(finishFirstRequest).toBeDefined());
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledWith(
      'first@example.invalid',
      'cupcal-test://auth/confirm',
    );

    await fireEvent.changeText(view.getByTestId('auth-email-input'), 'second@example.invalid');
    expect(view.getByTestId('auth-email-input').props.value).toBe('second@example.invalid');
    expect(view.getByTestId('confirmation-resend-recipient').props.children).toEqual([
      'Der Bestätigungslink wird an ',
      'first@example.invalid',
      ' gesendet.',
    ]);
    expect(resendButton.props.accessibilityState).toMatchObject({ disabled: true, busy: true });

    await act(async () => finishFirstRequest?.());
    expect(await view.findByText(
      'Wenn dein Konto noch nicht bestätigt ist, erhältst du in Kürze einen neuen Bestätigungslink.',
    )).toBeTruthy();
    expect(view.getByTestId('confirmation-resend-recipient').props.children).toEqual([
      'Der Bestätigungslink wird an ',
      'second@example.invalid',
      ' gesendet.',
    ]);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS * 1000);
    });
    await waitFor(() => {
      expect(resendButton.props.accessibilityState).toMatchObject({ disabled: false, busy: false });
    });
    await fireEvent.press(resendButton);
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenLastCalledWith(
      'second@example.invalid',
      'cupcal-test://auth/confirm',
    );
  } finally {
    await act(async () => {
      view.unmount();
    });
    jest.useRealTimers();
  }
});

test.each(['ios', 'android'] as const)(
  'prüft die letzte Sekunde und die Freigabe der Bestätigungswartezeit auf %s',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const mockedSupabase = jest.requireMock('@/services/supabase') as {
      requestEmailConfirmation: jest.Mock;
    };
    const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
      __values: Map<string, string>;
    };
    const view = await openSettings();
    await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
    const button = view.getByTestId('resend-confirmation-button');
    announceForAccessibility.mockClear();
    sendAccessibilityFocus.mockClear();
    jest.useFakeTimers();

    try {
      await fireEvent.press(button);
      await waitFor(() => expect(button.props.accessibilityState).toEqual({
        disabled: true,
        busy: false,
      }));

      expect(view.getByText(
        `Erneut senden in ${ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS} Sekunden`,
      )).toBeTruthy();
      expect(storageMock.__values.get(ACCOUNT_CONFIRMATION_RESEND_AVAILABLE_AT_KEY))
        .toBe(String(Date.now() + ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS * 1000));
      expect(button.props.accessibilityLabel).toBe(
        `Bestätigungslink erneut senden. Gesperrt. Noch ${ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS} Sekunden Wartezeit.`,
      );
      expect(button.props.accessibilityLiveRegion).toBe('none');
      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenCalledTimes(1);
        expect(announceForAccessibility).toHaveBeenNthCalledWith(
          1,
          `Der Bestätigungslink wurde gesendet. Du kannst in ${ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS} Sekunden erneut einen anfordern.`,
        );
        expect(view.getByTestId('auth-success-message').props.accessibilityLiveRegion).toBe('none');
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
        expect(view.getByTestId('auth-success-message').props.accessibilityLiveRegion).toBe('polite');
      }

      await act(async () => {
        await jest.advanceTimersByTimeAsync(5000);
      });
      expect(button.props.accessibilityLabel).toBe(
        `Bestätigungslink erneut senden. Gesperrt. Noch ${ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS - 5} Sekunden Wartezeit.`,
      );
      if (platform === 'ios') expect(announceForAccessibility).toHaveBeenCalledTimes(1);
      else expect(announceForAccessibility).not.toHaveBeenCalled();
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();

      await fireEvent.press(button);
      expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(1);

      await act(async () => {
        await jest.advanceTimersByTimeAsync((ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS - 6) * 1000);
      });

      expect(view.getByText('Erneut senden in 1 Sekunde')).toBeTruthy();
      expect(button.props.accessibilityLabel)
        .toBe('Bestätigungslink erneut senden. Gesperrt. Noch 1 Sekunde Wartezeit.');
      expect(button.props.accessibilityState).toMatchObject({ disabled: true, busy: false });
      expect(view.queryByTestId('confirmation-resend-cooldown-status')).toBeNull();
      if (platform === 'ios') expect(announceForAccessibility).toHaveBeenCalledTimes(1);
      else expect(announceForAccessibility).not.toHaveBeenCalled();
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();

      await fireEvent.press(button);
      expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(1);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(1000);
      });

      expect(button.props.accessibilityState).toMatchObject({ disabled: false, busy: false });
      expect(button.props.accessibilityRole).toBe('button');
      expect(button.props.accessibilityLabel).toBe('Bestätigungslink erneut senden');
      expect(button.props.accessibilityLiveRegion).toBe('none');
      expect(view.getByText('Bestätigungslink erneut senden')).toBeTruthy();
      const completionStatus = view.getByTestId('confirmation-resend-cooldown-status');
      expect(completionStatus.props.accessible).toBe(true);
      expect(completionStatus.props.accessibilityRole).toBe('text');
      expect(completionStatus.props.children)
        .toBe('Die Wartezeit ist vorbei. Du kannst jetzt einen neuen Bestätigungslink anfordern.');
      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenCalledTimes(2);
        expect(announceForAccessibility).toHaveBeenNthCalledWith(
          2,
          'Die Wartezeit ist vorbei. Du kannst jetzt einen neuen Bestätigungslink anfordern.',
        );
        expect(completionStatus.props.accessibilityLiveRegion).toBe('none');
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
        expect(completionStatus.props.accessibilityLiveRegion).toBe('polite');
      }
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(5000);
      });
      if (platform === 'ios') expect(announceForAccessibility).toHaveBeenCalledTimes(2);
      else expect(announceForAccessibility).not.toHaveBeenCalled();
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();

      await fireEvent.press(button);
      await waitFor(() => expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(2));
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();
    } finally {
      await act(async () => {
        view.unmount();
      });
      jest.useRealTimers();
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each(['ios', 'android'] as const)(
  'prüft Ansage und erneuten Versand nach der Registrierung auf %s',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const mockedSupabase = jest.requireMock('@/services/supabase') as {
      requestEmailConfirmation: jest.Mock;
    };
    let view: Awaited<ReturnType<typeof openSettings>> | undefined;

    try {
      view = await openSettings();
      await fireEvent.press(view.getByTestId('auth-mode-toggle'));
      await enterCredentials(view);
      await fireEvent.press(view.getByTestId('auth-submit-button'));
      const resendButton = await view.findByTestId('registration-resend-confirmation-button');
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 75));
      });
      announceForAccessibility.mockClear();
      sendAccessibilityFocus.mockClear();
      jest.useFakeTimers();

      await fireEvent.press(resendButton);
      await waitFor(() => {
        expect(resendButton.props.accessibilityState).toMatchObject({
          disabled: true,
          busy: false,
        });
      });
      expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(1);
      expect(resendButton.props.accessibilityLabel).toMatch(
        /^Bestätigungslink erneut senden\. Gesperrt\. Noch \d+ Sekunden Wartezeit\.$/,
      );
      expect(resendButton.props.accessibilityLiveRegion).toBe('none');

      announceForAccessibility.mockClear();
      sendAccessibilityFocus.mockClear();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS * 1000);
      });

      const completionStatus = view.getByTestId('confirmation-resend-cooldown-status');
      expect(completionStatus.props.children)
        .toBe('Die Wartezeit ist vorbei. Du kannst jetzt einen neuen Bestätigungslink anfordern.');
      expect(resendButton.props.accessibilityState).toMatchObject({
        disabled: false,
        busy: false,
      });
      expect(resendButton.props.accessibilityRole).toBe('button');
      expect(resendButton.props.accessibilityLabel).toBe('Bestätigungslink erneut senden');
      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenCalledTimes(1);
        expect(announceForAccessibility).toHaveBeenCalledWith(
          'Die Wartezeit ist vorbei. Du kannst jetzt einen neuen Bestätigungslink anfordern.',
        );
        expect(completionStatus.props.accessibilityLiveRegion).toBe('none');
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
        expect(completionStatus.props.accessibilityLiveRegion).toBe('polite');
      }
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();

      await fireEvent.press(resendButton);
      await waitFor(() => {
        expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(2);
      });
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();
    } finally {
      if (view) {
        const mountedView = view;
        await act(async () => {
          mountedView.unmount();
        });
      }
      jest.useRealTimers();
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('zeigt einen Fehler beim erneuten Senden direkt nach der Registrierung', async () => {
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  mockedSupabase.requestEmailConfirmation.mockImplementation(async () => {
    throw new Error('Email rate limit exceeded');
  });
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await enterCredentials(view);
  await fireEvent.press(view.getByTestId('auth-submit-button'));
  await view.findByTestId('registration-resend-confirmation-button');

  await fireEvent.press(view.getByTestId('registration-resend-confirmation-button'));

  expect(await view.findByTestId('auth-error-message')).toBeTruthy();
  expect(view.getByText(
    'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.',
  )).toBeTruthy();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  expect(view.getByTestId('resend-confirmation-button').props.accessibilityState)
    .toMatchObject({ disabled: false, busy: false });
});

test('zeigt einen Registrierungsfehler sichtbar an', async () => {
  auth.signUp.mockResolvedValue({
    data: { session: null },
    error: new Error('weak password'),
  });
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  sendAccessibilityFocus.mockClear();
  await enterCredentials(view);

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  const errorMessage = await view.findByTestId('auth-error-message');
  expect(errorMessage.props.accessibilityRole).toBe('alert');
  expect(errorMessage.props.accessibilityLiveRegion).toBe('assertive');
  expect(errorMessage.props.children).toBe(
    'Das Passwort ist zu kurz oder zu unsicher. Bitte wähle ein stärkeres Passwort.',
  );
  await waitFor(() => expect(sendAccessibilityFocus).toHaveBeenCalledTimes(1));
});

test('meldet unter TalkBack einen verzögerten Registrierungsfehler statt einer Bestätigung', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  let rejectSignUp!: (error: Error) => void;
  auth.signUp.mockImplementation(
    () => new Promise((_resolve, reject) => { rejectSignUp = reject; }),
  );

  try {
    const view = await openSettings();
    await fireEvent.press(view.getByTestId('auth-mode-toggle'));
    await enterCredentials(view);
    announceForAccessibility.mockClear();
    sendAccessibilityFocus.mockClear();

    await fireEvent.press(view.getByTestId('auth-submit-button'));
    await waitFor(() => expect(rejectSignUp).toBeDefined());

    const pendingNotice = view.getByTestId('registration-request-recipient');
    expect(pendingNotice.props).toMatchObject({
      accessible: true,
      accessibilityRole: 'text',
      accessibilityLiveRegion: 'polite',
    });
    expect(pendingNotice.props.children).toEqual([
      'Die Registrierung wird für ',
      'test@example.invalid',
      ' angefordert.',
    ]);

    await act(async () => rejectSignUp(new Error('weak password')));

    const errorMessage = await view.findByTestId('auth-error-message');
    expect(errorMessage.props).toMatchObject({
      accessible: true,
      accessibilityRole: 'alert',
      accessibilityLiveRegion: 'assertive',
    });
    expect(errorMessage.props.children).toBe(
      'Das Passwort ist zu kurz oder zu unsicher. Bitte wähle ein stärkeres Passwort.',
    );
    expect(errorMessage.props.children).not.toContain('test@example.invalid');
    expect(view.queryByTestId('registration-request-recipient')).toBeNull();
    expect(view.queryByTestId('auth-success-message')).toBeNull();
    expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
    expect(view.queryByTestId('confirmation-resend-recipient')).toBeNull();
    expect(announceForAccessibility).not.toHaveBeenCalled();
    expect(sendAccessibilityFocus).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test('bewahrt bei Registrierungsfehler die E-Mail-Leerzeichen und sendet beim Versuch die bereinigte Adresse', async () => {
  auth.signUp
    .mockResolvedValueOnce({
      data: { session: null },
      error: new Error('weak password'),
    })
    .mockResolvedValueOnce({
      data: { session: null },
      error: null,
    });
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), '  test@example.invalid  ');
  await fireEvent.changeText(view.getByTestId('auth-password-input'), 'test-password');

  const submitButton = view.getByTestId('auth-submit-button');
  await fireEvent.press(submitButton);

  expect(await view.findByTestId('auth-error-message')).toBeTruthy();
  expect(view.getByTestId('auth-email-input').props.value).toBe('  test@example.invalid  ');
  expect(auth.signUp).toHaveBeenNthCalledWith(1, {
    email: 'test@example.invalid',
    password: 'test-password',
    options: { emailRedirectTo: 'cupcal-test://auth/confirm' },
  });

  await fireEvent.press(submitButton);

  expect(await view.findByTestId('auth-success-message')).toBeTruthy();
  expect(view.getByTestId('auth-email-input').props.value).toBe('  test@example.invalid  ');
  expect(auth.signUp).toHaveBeenNthCalledWith(2, {
    email: 'test@example.invalid',
    password: 'test-password',
    options: { emailRedirectTo: 'cupcal-test://auth/confirm' },
  });
});

test.each([
  ['iOS', 'ios', 'Anmeldung', 'sign-in'],
  ['Android', 'android', 'Anmeldung', 'sign-in'],
  ['iOS', 'ios', 'Registrierung', 'sign-up'],
  ['Android', 'android', 'Registrierung', 'sign-up'],
  ['iOS', 'ios', 'Passwortlink', 'forgot-password'],
  ['Android', 'android', 'Passwortlink', 'forgot-password'],
] as const)(
  '%s fokussiert wiederholte Fehler bei %s erneut, ohne das Ziel zu wechseln',
  async (_platformName, platform, _flowName, mode) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    try {
      const error = new Error(mode === 'sign-up' ? 'weak password' : 'Invalid login credentials');
      if (mode === 'sign-in') {
        auth.signInWithPassword.mockResolvedValue({ error });
      } else if (mode === 'sign-up') {
        auth.signUp.mockResolvedValue({ data: { session: null }, error });
      } else {
        auth.resetPasswordForEmail.mockResolvedValue({ error });
      }

      const view = await openSettings();
      if (mode === 'sign-up') {
        await fireEvent.press(view.getByTestId('auth-mode-toggle'));
        await enterCredentials(view);
      } else if (mode === 'forgot-password') {
        await fireEvent.press(view.getByTestId('forgot-password-button'));
        await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
      } else {
        await enterCredentials(view);
      }
      sendAccessibilityFocus.mockClear();

      let firstErrorText: unknown;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        await fireEvent.press(view.getByTestId('auth-submit-button'));
        const errorMessage = await view.findByTestId('auth-error-message');
        expect(errorMessage.props).toMatchObject({
          accessible: true,
          accessibilityRole: 'alert',
          accessibilityLiveRegion: 'assertive',
        });
        if (platform === 'ios') {
          await waitFor(() => expect(sendAccessibilityFocus).toHaveBeenCalledTimes(attempt));
          const [focusTarget, focusEvent] = sendAccessibilityFocus.mock.calls[attempt - 1]!;
          expect(focusEvent).toBe('focus');
          expect((focusTarget as { props?: { testID?: string } } | null)?.props?.testID)
            .toBe('auth-error-message');
        } else {
          expect(sendAccessibilityFocus).not.toHaveBeenCalled();
          expect(announceForAccessibility).not.toHaveBeenCalled();
        }
        if (attempt === 1) {
          firstErrorText = errorMessage.props.children;
        } else {
          expect(errorMessage.props.children).toBe(firstErrorText);
        }
      }

      if (platform === 'ios') expect(sendAccessibilityFocus).toHaveBeenCalledTimes(2);
      else expect(sendAccessibilityFocus).not.toHaveBeenCalled();
      if (mode === 'sign-in') expect(auth.signInWithPassword).toHaveBeenCalledTimes(2);
      if (mode === 'sign-up') expect(auth.signUp).toHaveBeenCalledTimes(2);
      if (mode === 'forgot-password') expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('verrät bei unbekannter Wiederherstellungsadresse nicht, ob ein Konto besteht', async () => {
  auth.resetPasswordForEmail.mockResolvedValueOnce({ error: null });
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('forgot-password-button'));

  expect(view.getByText('Passwort zurücksetzen')).toBeTruthy();
  expect(view.queryByTestId('auth-password-input')).toBeNull();
  expect(view.getByTestId('auth-email-input').props.accessibilityHint).toBe(
    'Gib die E-Mail-Adresse für den Wiederherstellungslink ein.',
  );
  await fireEvent.changeText(view.getByTestId('auth-email-input'), ' unknown@example.invalid ');
  await fireEvent.press(view.getByTestId('auth-submit-button'));

  const successMessage = await view.findByTestId('auth-success-message');
  expect(successMessage.props.children).toBe(
    'Wenn zu dieser E-Mail ein CupCal-Konto besteht, erhältst du in Kürze einen Wiederherstellungslink. Der Versand kann etwas dauern. Prüfe auch deinen Spam-Ordner.',
  );
  expect(successMessage.props.children).not.toMatch(/nicht gefunden|nicht registriert|kein Konto/i);
  expect(successMessage.props.children).not.toContain('unknown@example.invalid');
  expect(view.getByTestId('auth-email-input').props.value).toBe(' unknown@example.invalid ');
  expect(auth.resetPasswordForEmail).toHaveBeenCalledWith('unknown@example.invalid', {
    redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
  });
});

test.each(['ios', 'android'] as const)(
  'benennt Eingabe, Linkanfrage und Zurück für Screenreader auf %s',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    try {
      const view = await openSettings();
      await fireEvent.press(view.getByTestId('forgot-password-button'));

      const emailInput = view.getByTestId('auth-email-input');
      const requestButton = view.getByTestId('auth-submit-button');
      const backButton = view.getByTestId('auth-mode-toggle');

      expect(emailInput.props.accessibilityLabel).toBe('E-Mail-Adresse');
      expect(emailInput.props.accessibilityHint).toBe(
        'Gib die E-Mail-Adresse für den Wiederherstellungslink ein.',
      );
      expect(requestButton.props.accessibilityRole).toBe('button');
      expect(requestButton.props.accessibilityLabel).toBe('Link anfordern');
      expect(requestButton.props.accessibilityHint).toBe(
        'Sendet einen Link an die angegebene E-Mail-Adresse.',
      );
      expect(requestButton.props.accessibilityState).toMatchObject({
        disabled: false,
        busy: false,
      });
      expect(backButton.props.accessibilityRole).toBe('button');
      expect(backButton.props.accessibilityLabel).toBe('Zurück zur Anmeldung');
      expect(backButton.props.accessibilityHint).toBe('Kehrt zur Anmeldung zurück.');
      expect(backButton.props.accessibilityState?.disabled).not.toBe(true);

      sendAccessibilityFocus.mockClear();
      announceForAccessibility.mockClear();
      await fireEvent.press(backButton);
      expect(view.getByText('Bei CupCal anmelden')).toBeTruthy();
      expect(view.getByTestId('account-session-status').props).toMatchObject({
        children: 'Bei CupCal anmelden',
        testID: 'account-session-status',
        accessibilityRole: 'header',
        accessibilityLiveRegion: platform === 'android' ? 'polite' : 'none',
      });
      expect(announceForAccessibility).not.toHaveBeenCalled();
      if (platform === 'ios') {
        await waitFor(() => expect(sendAccessibilityFocus).toHaveBeenCalledTimes(1));
        const [focusTarget, focusEvent] = sendAccessibilityFocus.mock.calls[0]!;
        expect(focusEvent).toBe('focus');
        expect((focusTarget as { props?: { children?: string; testID?: string } }).props)
          .toMatchObject({
            children: 'Bei CupCal anmelden',
            testID: 'account-session-status',
          });
      } else {
        expect(sendAccessibilityFocus).not.toHaveBeenCalled();
      }
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each(['ios', 'android'] as const)(
  'meldet den erfolgreichen Wiederherstellungsversand auf %s an, ohne den Fokus zu verschieben',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    try {
      const view = await openSettings();
      await fireEvent.press(view.getByTestId('forgot-password-button'));
      await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
      if (platform === 'ios') {
        await waitFor(() => expect(sendAccessibilityFocus).toHaveBeenCalled());
      } else {
        expect(sendAccessibilityFocus).not.toHaveBeenCalled();
      }
      sendAccessibilityFocus.mockClear();
      announceForAccessibility.mockClear();

      await fireEvent.press(view.getByTestId('auth-submit-button'));

      const successMessage = await view.findByTestId('auth-success-message');
      expect(successMessage.props.accessible).toBe(true);
      expect(successMessage.props.accessibilityRole).toBe('alert');
      expect(successMessage.props.accessibilityLiveRegion).toBe('polite');
      expect(successMessage.props.children).toContain(
        'erhältst du in Kürze einen Wiederherstellungslink.',
      );
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();
      expect(announceForAccessibility).not.toHaveBeenCalled();
      expect(view.getByTestId('auth-submit-button').props.accessibilityLabel).toBe('Link anfordern');
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each(['ios', 'android'] as const)(
  'öffnet nach einem abgelaufenen Reset auf %s die Linkanfrage mit sinnvollem Fokus',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    mockRouteParams.authMode = 'forgot-password';
    mockRouteParams.focusAccount = 'true';

    try {
      const view = await openSettings();
      const recoveryHeading = view.getByTestId('account-session-status');

      expect(recoveryHeading.props).toMatchObject({
        accessible: true,
        accessibilityRole: 'header',
        children: 'Passwort zurücksetzen',
      });
      await waitFor(() => expect(sendAccessibilityFocus).toHaveBeenCalledTimes(1));
      const [focusTarget, focusEvent] = sendAccessibilityFocus.mock.calls[0]!;
      expect(focusEvent).toBe('focus');
      expect((focusTarget as { props?: { testID?: string; children?: string } }).props)
        .toMatchObject({
          testID: 'account-session-status',
          children: 'Passwort zurücksetzen',
        });
      expect(view.queryByTestId('auth-password-input')).toBeNull();
      expect(view.getByTestId('auth-email-input').props.accessibilityLabel).toBe('E-Mail-Adresse');
      expect(view.getByTestId('auth-submit-button').props.accessibilityLabel).toBe('Link anfordern');

      await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
      await fireEvent.press(view.getByTestId('auth-submit-button'));

      const successMessage = await view.findByTestId('auth-success-message');
      expect(successMessage.props).toMatchObject({
        accessible: true,
        accessibilityRole: 'alert',
        accessibilityLiveRegion: 'polite',
      });
      expect(successMessage.props.children).toContain(
        'erhältst du in Kürze einen Wiederherstellungslink.',
      );
      expect(sendAccessibilityFocus).toHaveBeenCalledTimes(1);
      expect(auth.resetPasswordForEmail).toHaveBeenCalledWith('test@example.invalid', {
        redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
      });
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('öffnet bei aktualisiertem Routenparameter die Linkanfrage und entfernt den alten Konto-Fehler', async () => {
  const view = await openSettings();

  await fireEvent.press(view.getByTestId('auth-submit-button'));
  expect(await view.findByTestId('auth-error-message')).toBeTruthy();

  mockRouteParams.authMode = 'forgot-password';
  await view.rerender(<SettingsScreen />);

  await waitFor(() => {
    expect(view.getByText('Passwort zurücksetzen')).toBeTruthy();
    expect(view.queryByTestId('auth-error-message')).toBeNull();
    expect(view.queryByTestId('auth-password-input')).toBeNull();
  });

  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
  await fireEvent.press(view.getByTestId('auth-submit-button'));

  expect(await view.findByTestId('auth-success-message')).toBeTruthy();
  expect(auth.resetPasswordForEmail).toHaveBeenCalledWith('test@example.invalid', {
    redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
  });
});

test.each([
  ['entfernt', undefined],
  ['auf Anmeldung geändert', 'sign-in'],
] as const)(
  'kehrt zurück zur Anmeldung, wenn der Routenparameter %s wird',
  async (_change, nextAuthMode) => {
    mockRouteParams.authMode = 'forgot-password';
    auth.resetPasswordForEmail.mockResolvedValue({
      error: new Error('Email rate limit exceeded'),
    });
    const view = await openSettings();
    await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
    await fireEvent.press(view.getByTestId('auth-submit-button'));
    expect(await view.findByTestId('auth-error-message')).toBeTruthy();

    mockRouteParams.authMode = nextAuthMode;
    await view.rerender(<SettingsScreen />);

    await waitFor(() => {
      expect(view.getByText('Bei CupCal anmelden')).toBeTruthy();
      expect(view.queryByTestId('auth-error-message')).toBeNull();
      expect(view.queryByTestId('auth-success-message')).toBeNull();
      expect(view.getByTestId('auth-password-input')).toBeTruthy();
    });

    mockRouteParams.authMode = 'forgot-password';
    await view.rerender(<SettingsScreen />);

    await waitFor(() => {
      expect(view.getByText('Passwort zurücksetzen')).toBeTruthy();
      expect(view.queryByTestId('auth-error-message')).toBeNull();
      expect(view.queryByTestId('auth-success-message')).toBeNull();
    });
  },
);

test('entfernt eine erfolgreiche Wiederherstellungsmeldung beim Zurückwechseln zur Anmeldung', async () => {
  mockRouteParams.authMode = 'forgot-password';
  const view = await openSettings();
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
  await fireEvent.press(view.getByTestId('auth-submit-button'));
  expect(await view.findByTestId('auth-success-message')).toBeTruthy();

  mockRouteParams.authMode = undefined;
  await view.rerender(<SettingsScreen />);

  await waitFor(() => {
    expect(view.getByText('Bei CupCal anmelden')).toBeTruthy();
    expect(view.queryByTestId('auth-success-message')).toBeNull();
    expect(view.queryByTestId('auth-error-message')).toBeNull();
  });
});

test.each([
  ['iOS', 'ios', 'Fehler', { error: new Error('Email rate limit exceeded') }],
  ['iOS', 'ios', 'Erfolg', { error: null }],
  ['Android', 'android', 'Fehler', { error: new Error('Email rate limit exceeded') }],
  ['Android', 'android', 'Erfolg', { error: null }],
] as const)(
  'setzt auf %s nach dem Passwortlink-Routenwechsel den Fokus zurück zur Anmeldung',
  async (platformName, platform, _resultName, result) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    auth.resetPasswordForEmail.mockResolvedValue(result);
    mockRouteParams.authMode = 'forgot-password';

    try {
      const view = await openSettings();
      await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
      await fireEvent.press(view.getByTestId('auth-submit-button'));

      if (result.error) {
        expect(await view.findByTestId('auth-error-message')).toBeTruthy();
      } else {
        expect(await view.findByTestId('auth-success-message')).toBeTruthy();
      }

      sendAccessibilityFocus.mockClear();
      announceForAccessibility.mockClear();
      mockRouteParams.authMode = 'sign-in';
      await view.rerender(<SettingsScreen />);

      await waitFor(() => {
        expect(view.getByTestId('account-session-status').props).toMatchObject({
          accessible: true,
          accessibilityRole: 'header',
          children: 'Bei CupCal anmelden',
          testID: 'account-session-status',
          accessibilityLiveRegion: platform === 'android' ? 'polite' : 'none',
        });
        expect(view.queryByTestId('auth-error-message')).toBeNull();
        expect(view.queryByTestId('auth-success-message')).toBeNull();
        expect(announceForAccessibility).not.toHaveBeenCalled();
      });

      if (platform === 'ios') {
        await waitFor(() => expect(sendAccessibilityFocus).toHaveBeenCalledTimes(1));
        const [focusTarget, focusEvent] = sendAccessibilityFocus.mock.calls[0]!;
        expect(focusEvent).toBe('focus');
        expect((focusTarget as { props?: { testID?: string; children?: string; accessibilityRole?: string } })
          .props).toMatchObject({
          testID: 'account-session-status',
          children: 'Bei CupCal anmelden',
          accessibilityRole: 'header',
        });
      } else {
        expect(sendAccessibilityFocus).not.toHaveBeenCalled();
      }
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each([
  ['Fehlermeldung', { error: new Error('Email rate limit exceeded') }],
  ['Erfolgsmeldung', { error: null }],
] as const)(
  'bewahrt die ausstehende Registrierungsbestätigung beim Entfernen des Passwortlink-Modus trotz alter %s',
  async (_messageType, result) => {
    const registeredEmail = 'pending.registration@example.invalid';
    const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
      __values: Map<string, string>;
      default: { getItem: jest.Mock };
    };
    storageMock.__values.set(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY, registeredEmail);
    let finishPendingEmailLoad!: (value: string | null) => void;
    storageMock.default.getItem.mockImplementation((...args: unknown[]) => {
      const key = String(args[0] ?? '');
      if (key === PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY) {
        return new Promise((resolve) => {
          finishPendingEmailLoad = resolve;
        });
      }
      return Promise.resolve(storageMock.__values.get(key) ?? null);
    });
    auth.resetPasswordForEmail.mockResolvedValue(result);
    mockRouteParams.authMode = 'forgot-password';
    try {
      const view = await openSettings();
      await waitFor(() => expect(finishPendingEmailLoad).toBeDefined());
      await act(async () => finishPendingEmailLoad(registeredEmail));

      await fireEvent.changeText(view.getByTestId('auth-email-input'), 'recovery@example.invalid');
      await fireEvent.press(view.getByTestId('auth-submit-button'));

      if (result.error) {
        expect(await view.findByTestId('auth-error-message')).toBeTruthy();
      } else {
        expect(await view.findByTestId('auth-success-message')).toBeTruthy();
      }

      mockRouteParams.authMode = undefined;
      await view.rerender(<SettingsScreen />);

      await waitFor(() => {
        expect(view.getByText('Bei CupCal anmelden')).toBeTruthy();
        expect(view.queryByTestId('auth-error-message')).toBeNull();
        expect(view.getByTestId('auth-success-message').props.children).toBe(
          'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
        );
        expect(view.queryByText(/Wiederherstellungslink/)).toBeNull();
        expect(view.getByTestId('confirmation-resend-recipient').props.children).toEqual([
          'Der Bestätigungslink wird an ',
          registeredEmail,
          ' gesendet.',
        ]);
        expect(view.getByTestId('registration-resend-confirmation-button')).toBeTruthy();
      });
    } finally {
      storageMock.default.getItem.mockImplementation(async (...args: unknown[]) => {
        const key = String(args[0] ?? '');
        return storageMock.__values.get(key) ?? null;
      });
    }
  },
);

test('entfernt eine alte Wiederherstellungsbestätigung vor erneutem Öffnen über Routenparameter', async () => {
  mockRouteParams.authMode = 'forgot-password';
  const view = await openSettings();
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
  await fireEvent.press(view.getByTestId('auth-submit-button'));
  expect(await view.findByTestId('auth-success-message')).toBeTruthy();
  expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);

  mockRouteParams.authMode = undefined;
  await view.rerender(<SettingsScreen />);
  await waitFor(() => {
    expect(view.getByText('Bei CupCal anmelden')).toBeTruthy();
    expect(view.queryByTestId('auth-success-message')).toBeNull();
  });

  mockRouteParams.authMode = 'forgot-password';
  await view.rerender(<SettingsScreen />);
  await waitFor(() => {
    expect(view.getByText('Passwort zurücksetzen')).toBeTruthy();
    expect(view.queryByTestId('auth-success-message')).toBeNull();
  });
  expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
});

test.each([
  ['Fehler', { error: new Error('Email rate limit exceeded') }],
  ['Erfolg', { error: null }],
] as const)(
  'verwirft eine verspätete Wiederherstellungsantwort (%s) nach Wechsel des Routenmodus',
  async (_resultType, result) => {
    let finishReset!: (result: { error: Error | null }) => void;
    auth.resetPasswordForEmail.mockImplementation(
      () => new Promise((resolve) => { finishReset = resolve; }),
    );
    mockRouteParams.authMode = 'forgot-password';
    const view = await openSettings();
    await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
    await fireEvent.press(view.getByTestId('auth-submit-button'));

    mockRouteParams.authMode = undefined;
    await view.rerender(<SettingsScreen />);
    await waitFor(() => {
      expect(view.getByText('Bei CupCal anmelden')).toBeTruthy();
      expect(view.queryByTestId('auth-error-message')).toBeNull();
      expect(view.queryByTestId('auth-success-message')).toBeNull();
    });

    await act(async () => finishReset(result));

    expect(view.queryByTestId('auth-error-message')).toBeNull();
    expect(view.queryByTestId('auth-success-message')).toBeNull();
    expect(view.getByText('Bei CupCal anmelden')).toBeTruthy();
  },
);

test.each([
  ['Erfolg', null],
  ['Fehler', new Error('Email rate limit exceeded')],
] as const)(
  'verwirft eine verspätete Registrierungsantwort (%s) nach Wechsel des Routenmodus',
  async (_resultType, error) => {
    type SignUpResult = { data: { session: null }; error: Error | null };
    let finishSignUp!: (result: SignUpResult) => void;
    auth.signUp.mockImplementation(
      () => new Promise((resolve) => { finishSignUp = resolve; }),
    );
    const view = await openSettings();
    await fireEvent.press(view.getByTestId('auth-mode-toggle'));
    await enterCredentials(view);
    await fireEvent.press(view.getByTestId('auth-submit-button'));

    expect(auth.signUp).toHaveBeenCalledTimes(1);
    mockRouteParams.authMode = 'forgot-password';
    await view.rerender(<SettingsScreen />);
    await waitFor(() => {
      expect(view.getByText('Passwort zurücksetzen')).toBeTruthy();
      expect(view.queryByTestId('auth-error-message')).toBeNull();
      expect(view.queryByTestId('auth-success-message')).toBeNull();
    });

    await act(async () => finishSignUp({ data: { session: null }, error }));

    expect(view.getByText('Passwort zurücksetzen')).toBeTruthy();
    expect(view.queryByTestId('auth-error-message')).toBeNull();
    expect(view.queryByTestId('auth-success-message')).toBeNull();
    expect(view.getByTestId('auth-submit-button').props.accessibilityState).toMatchObject({
      disabled: false,
      busy: false,
    });
  },
);

test.each(['Erfolg', 'Fehler'] as const)(
  'verwirft die verspätete Bestätigungsversand-Antwort (%s) nach Wechsel des Routenmodus',
  async (resultType) => {
    const mockedSupabase = jest.requireMock('@/services/supabase') as {
      requestEmailConfirmation: jest.Mock;
    };
    let finishResend!: (error?: Error) => void;
    mockedSupabase.requestEmailConfirmation.mockImplementationOnce(
      () => new Promise<void>((resolve, reject) => {
        finishResend = (error) => (error ? reject(error) : resolve());
      }),
    );

    const view = await openSettings();
    await fireEvent.press(view.getByTestId('auth-mode-toggle'));
    await enterCredentials(view);
    await fireEvent.press(view.getByTestId('auth-submit-button'));
    const resendButton = await view.findByTestId('registration-resend-confirmation-button');
    await fireEvent.press(resendButton);
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(1);

    mockRouteParams.authMode = 'forgot-password';
    await view.rerender(<SettingsScreen />);
    await waitFor(() => {
      expect(view.getByText('Passwort zurücksetzen')).toBeTruthy();
      expect(view.queryByTestId('auth-error-message')).toBeNull();
      expect(view.queryByTestId('auth-success-message')).toBeNull();
    });

    await act(async () => {
      finishResend(resultType === 'Fehler' ? new Error('Email rate limit exceeded') : undefined);
    });

    expect(view.getByText('Passwort zurücksetzen')).toBeTruthy();
    expect(view.queryByTestId('auth-error-message')).toBeNull();
    expect(view.queryByTestId('auth-success-message')).toBeNull();
    expect(view.getByTestId('auth-submit-button').props.accessibilityState).toMatchObject({
      disabled: false,
      busy: false,
    });
  },
);

test('verwirft den alten Erfolg nach erneutem Öffnen und erlaubt eine neue Passwortlink-Anfrage', async () => {
  let finishOldRequest!: (result: { error: Error | null }) => void;
  let finishNewRequest!: (result: { error: Error | null }) => void;
  auth.resetPasswordForEmail
    .mockImplementationOnce(
      () => new Promise((resolve) => { finishOldRequest = resolve; }),
    )
    .mockImplementationOnce(
      () => new Promise((resolve) => { finishNewRequest = resolve; }),
    );
  mockRouteParams.authMode = 'forgot-password';
  const view = await openSettings();
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
  await fireEvent.press(view.getByTestId('auth-submit-button'));

  expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('auth-submit-button').props.accessibilityState).toMatchObject({
    disabled: true,
    busy: true,
  });

  mockRouteParams.authMode = undefined;
  await view.rerender(<SettingsScreen />);
  await waitFor(() => {
    expect(view.getByText('Bei CupCal anmelden')).toBeTruthy();
    expect(view.queryByTestId('auth-success-message')).toBeNull();
  });

  mockRouteParams.authMode = 'forgot-password';
  await view.rerender(<SettingsScreen />);
  await waitFor(() => {
    expect(view.getByText('Passwort zurücksetzen')).toBeTruthy();
    expect(view.queryByTestId('auth-success-message')).toBeNull();
  });

  await act(async () => finishOldRequest({ error: null }));
  await waitFor(() => {
    expect(view.getByTestId('auth-submit-button').props.accessibilityState).toMatchObject({
      disabled: false,
      busy: false,
    });
    expect(view.queryByTestId('auth-success-message')).toBeNull();
  });

  await fireEvent.press(view.getByTestId('auth-submit-button'));
  expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(2);
  expect(view.getByTestId('auth-submit-button').props.accessibilityState).toMatchObject({
    disabled: true,
    busy: true,
  });

  await act(async () => finishNewRequest({ error: null }));
  const successMessage = await view.findByTestId('auth-success-message');
  expect(successMessage.props.children).toContain('erhältst du in Kürze einen Wiederherstellungslink.');
  expect(view.getAllByTestId('auth-success-message')).toHaveLength(1);
});

test('zeigt im direkt geöffneten Wiederherstellungsmodus den Fehler einer neuen Linkanfrage verständlich an', async () => {
  mockRouteParams.authMode = 'forgot-password';
  auth.resetPasswordForEmail.mockResolvedValue({
    error: new Error('Email rate limit exceeded'),
  });
  const view = await openSettings();
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  const errorMessage = await view.findByTestId('auth-error-message');
  expect(errorMessage.props.accessibilityRole).toBe('alert');
  expect(errorMessage.props.children).toBe(
    'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.',
  );
});

test('hält Wiederherstellungsfehler und Aktionen bei 200 Prozent Schrift auf kleinem Display lesbar', async () => {
  const compactDimensions = { width: 320, height: 480, scale: 1, fontScale: 2 };
  Dimensions.set({
    window: compactDimensions,
    screen: compactDimensions,
  });
  mockRouteParams.authMode = 'forgot-password';
  auth.resetPasswordForEmail.mockResolvedValue({
    error: new Error('Email rate limit exceeded'),
  });

  const view = await openSettings();
  const scrollView = view.getByTestId('settings-scroll-view');
  const compactScreen = within(scrollView);
  await fireEvent.changeText(compactScreen.getByTestId('auth-email-input'), 'test@example.invalid');
  await fireEvent.press(compactScreen.getByTestId('auth-submit-button'));

  const errorMessage = await compactScreen.findByTestId('auth-error-message');
  const emailInput = compactScreen.getByTestId('auth-email-input');
  const submitButton = compactScreen.getByTestId('auth-submit-button');
  const submitLabel = compactScreen.getByText('Link anfordern');
  const backButton = compactScreen.getByTestId('auth-mode-toggle');
  const backLabel = compactScreen.getByText('Zurück zur Anmeldung');

  expect(Dimensions.get('window').fontScale).toBe(2);
  expect(scrollView.props.scrollEnabled).toBe(true);
  expect(StyleSheet.flatten(scrollView.props.style).flex).toBe(1);
  expect(errorMessage.props.accessibilityRole).toBe('alert');
  expect(errorMessage.props.allowFontScaling).not.toBe(false);
  expect(errorMessage.props.numberOfLines).toBeUndefined();
  expect(errorMessage.props.ellipsizeMode).toBeUndefined();
  expect(StyleSheet.flatten(errorMessage.props.style).lineHeight).toBeUndefined();
  expect(emailInput).toBeTruthy();
  expect(submitButton).toBeTruthy();
  expect(backButton).toBeTruthy();
  expect(StyleSheet.flatten(submitLabel.props.style)).toMatchObject({
    width: '100%',
    flexShrink: 1,
    textAlign: 'center',
  });
  expect(submitLabel.props.allowFontScaling).not.toBe(false);
  expect(submitLabel.props.numberOfLines).toBeUndefined();
  expect(submitLabel.props.ellipsizeMode).toBeUndefined();
  expect(backLabel.props.allowFontScaling).not.toBe(false);
  expect(backLabel.props.numberOfLines).toBeUndefined();
  expect(backLabel.props.ellipsizeMode).toBeUndefined();

  await fireEvent.scroll(scrollView, {
    nativeEvent: {
      contentOffset: { x: 0, y: 600 },
      contentSize: { width: compactDimensions.width, height: 1200 },
      layoutMeasurement: { width: compactDimensions.width, height: compactDimensions.height },
    },
  });

  expect(compactScreen.getByTestId('auth-email-input')).toBeTruthy();
  expect(compactScreen.getByTestId('auth-error-message')).toBeTruthy();
  expect(compactScreen.getByTestId('auth-submit-button')).toBeTruthy();
  expect(compactScreen.getByTestId('auth-mode-toggle')).toBeTruthy();
});

test.each([
  [
    'Anmeldung',
    'sign-in',
    new Error('Invalid login credentials'),
    'E-Mail-Adresse oder Passwort stimmen nicht. Prüfe deine Eingaben oder fordere einen neuen Passwort-Link an.',
  ],
  [
    'Registrierung',
    'sign-up',
    Object.assign(new Error('User already registered'), { code: 'user_already_registered' }),
    'Für diese E-Mail-Adresse gibt es bereits ein Konto. Melde dich an oder fordere einen neuen Passwort-Link an.',
  ],
] as const)(
  'zeigt den vollständigen %s-Fehler bei 200 Prozent Schrift und hält Eingaben und Aktionen erreichbar',
  async (_name, mode, error, expectedError) => {
    const compactDimensions = { width: 320, height: 480, scale: 1, fontScale: 2 };
    Dimensions.set({
      window: compactDimensions,
      screen: compactDimensions,
    });
    if (mode === 'sign-in') {
      auth.signInWithPassword.mockResolvedValue({ error });
    } else {
      auth.signUp.mockResolvedValue({ data: { session: null }, error });
    }

    const view = await openSettings();
    const scrollView = view.getByTestId('settings-scroll-view');
    const compactScreen = within(scrollView);
    if (mode === 'sign-up') {
      await fireEvent.press(compactScreen.getByTestId('auth-mode-toggle'));
    }
    await fireEvent.changeText(compactScreen.getByTestId('auth-email-input'), 'test@example.invalid');
    await fireEvent.changeText(compactScreen.getByTestId('auth-password-input'), 'test-password');
    await fireEvent.press(compactScreen.getByTestId('auth-submit-button'));

    const errorMessage = await compactScreen.findByTestId('auth-error-message');
    const emailInput = compactScreen.getByTestId('auth-email-input');
    const passwordInput = compactScreen.getByTestId('auth-password-input');
    const submitButton = compactScreen.getByTestId('auth-submit-button');
    const submitLabel = within(submitButton).getByText(
      mode === 'sign-in' ? 'Anmelden' : 'Konto erstellen',
    );
    const modeToggle = compactScreen.getByTestId('auth-mode-toggle');
    const modeToggleLabel = within(modeToggle).getByText(
      mode === 'sign-in' ? 'Noch kein Konto? Registrieren' : 'Schon ein Konto? Anmelden',
    );
    expect(StyleSheet.flatten(submitButton.props.style)).toMatchObject({ minHeight: 48 });
    expect(StyleSheet.flatten(submitButton.props.style).height).toBeUndefined();
    expect(StyleSheet.flatten(submitButton.props.style).maxHeight).toBeUndefined();
    expect(StyleSheet.flatten(modeToggle.props.style)).toMatchObject({ minHeight: 40 });
    expect(StyleSheet.flatten(modeToggle.props.style).height).toBeUndefined();
    expect(StyleSheet.flatten(modeToggle.props.style).maxHeight).toBeUndefined();

    expect(Dimensions.get('window').fontScale).toBe(2);
    expect(scrollView.props.scrollEnabled).toBe(true);
    expect(errorMessage.props.children).toBe(expectedError);
    expect(errorMessage.props.accessibilityRole).toBe('alert');
    expect(errorMessage.props.allowFontScaling).not.toBe(false);
    expect(errorMessage.props.numberOfLines).toBeUndefined();
    expect(errorMessage.props.ellipsizeMode).toBeUndefined();
    expect(StyleSheet.flatten(errorMessage.props.style).lineHeight).toBe(30);
    expect(emailInput.props.value).toBe('test@example.invalid');
    expect(passwordInput.props.value).toBe('test-password');
    expect(StyleSheet.flatten(submitLabel.props.style)).toMatchObject({
      width: '100%',
      flexShrink: 1,
      textAlign: 'center',
    });
    expect(submitLabel.props.allowFontScaling).not.toBe(false);
    expect(submitLabel.props.numberOfLines).toBeUndefined();
    expect(submitLabel.props.ellipsizeMode).toBeUndefined();
    expect(modeToggleLabel.props.allowFontScaling).not.toBe(false);
    expect(modeToggleLabel.props.numberOfLines).toBeUndefined();
    expect(modeToggleLabel.props.ellipsizeMode).toBeUndefined();
    expect(submitButton.props.accessibilityState).toMatchObject({ disabled: false, busy: false });
    expect(modeToggle).toBeTruthy();

    await fireEvent.scroll(scrollView, {
      nativeEvent: {
        contentOffset: { x: 0, y: 600 },
        contentSize: { width: compactDimensions.width, height: 1200 },
        layoutMeasurement: { width: compactDimensions.width, height: compactDimensions.height },
      },
    });

    expect(compactScreen.getByTestId('auth-email-input')).toBeTruthy();
    expect(compactScreen.getByTestId('auth-password-input')).toBeTruthy();
    expect(compactScreen.getByTestId('auth-error-message').props.children).toBe(expectedError);
    expect(compactScreen.getByTestId('auth-submit-button')).toBeTruthy();
    expect(compactScreen.getByTestId('auth-mode-toggle')).toBeTruthy();
    if (mode === 'sign-in') {
      expect(compactScreen.getByTestId('forgot-password-button')).toBeTruthy();
      expect(compactScreen.getByTestId('resend-confirmation-button')).toBeTruthy();
      expect(compactScreen.getByText('Bestätigungslink erneut senden')).toBeTruthy();
    }
    await fireEvent.press(compactScreen.getByTestId('auth-submit-button'));
    expect(compactScreen.getByTestId('auth-error-message').props.children).toBe(expectedError);
    if (mode === 'sign-in') {
      expect(auth.signInWithPassword).toHaveBeenCalledTimes(2);
    } else {
      expect(auth.signUp).toHaveBeenCalledTimes(2);
    }
  },
);

test('hält Eingabe, Rückmeldung und Zurück-Aktion auf kleinem Display erreichbar', async () => {
  const compactDimensions = { width: 320, height: 568, scale: 1, fontScale: 1 };
  Dimensions.set({
    window: compactDimensions,
    screen: compactDimensions,
  });
  const view = await openSettings();
  const scrollView = view.getByTestId('settings-scroll-view');
  const contentStyle = StyleSheet.flatten(scrollView.props.contentContainerStyle);

  expect(scrollView.props.scrollEnabled).toBe(true);
  expect(StyleSheet.flatten(scrollView.props.style).flex).toBe(1);
  expect(contentStyle).toMatchObject({
    flexGrow: 1,
    paddingHorizontal: 14,
    paddingTop: 2,
    paddingBottom: 24,
  });

  await fireEvent.press(view.getByTestId('forgot-password-button'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
  await fireEvent.press(view.getByTestId('auth-submit-button'));

  const compactScreen = within(scrollView);
  expect(compactScreen.getByTestId('auth-email-input')).toBeTruthy();
  expect(compactScreen.getByTestId('auth-success-message')).toBeTruthy();
  expect(compactScreen.getByTestId('auth-mode-toggle')).toBeTruthy();
  expect(compactScreen.getByText('Zurück zur Anmeldung')).toBeTruthy();
});

test('hält Erklärung und Aktionen des Löschdialogs bei großer Schrift erreichbar', async () => {
  const compactDimensions = { width: 320, height: 480, scale: 1, fontScale: 2 };
  Dimensions.set({
    window: compactDimensions,
    screen: compactDimensions,
  });
  auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
  const view = await render(<SettingsScreen />);
  expect(await view.findByText('test@example.invalid')).toBeTruthy();

  const scrollView = view.getByTestId('settings-scroll-view');
  const compactScreen = within(scrollView);
  expect(Dimensions.get('window').fontScale).toBe(2);
  expect(scrollView.props.scrollEnabled).toBe(true);
  expect(StyleSheet.flatten(scrollView.props.style).flex).toBe(1);

  await fireEvent.press(compactScreen.getByTestId('delete-account-button'));
  const title = compactScreen.getByText('Konto wirklich löschen?');
  const description = compactScreen.getByTestId('delete-account-confirmation-description');
  expect(title).toBeTruthy();
  expect(description.props.allowFontScaling).not.toBe(false);
  expect(description.props.numberOfLines).toBeUndefined();
  expect(description.props.ellipsizeMode).toBeUndefined();
  expect(compactScreen.getByText(
    'Dein Konto und deine gespeicherten Favoriten werden endgültig entfernt. Zuerst senden wir einen Link an deine E-Mail-Adresse. Gelöscht wird erst, wenn du diesen Link öffnest.',
  )).toBeTruthy();

  await fireEvent.scroll(scrollView, {
    nativeEvent: {
      contentOffset: { x: 0, y: 800 },
      contentSize: { width: compactDimensions.width, height: 1280 },
      layoutMeasurement: { width: compactDimensions.width, height: compactDimensions.height },
    },
  });

  expect(compactScreen.getByTestId('delete-account-confirm-button')).toBeTruthy();
  const confirmLabel = compactScreen.getByText('Löschbestätigungslink anfordern');
  const cancelButton = compactScreen.getByTestId('delete-account-cancel-button');
  const cancelLabel = compactScreen.getByText('Abbrechen');
  expect(confirmLabel.props.allowFontScaling).not.toBe(false);
  expect(confirmLabel.props.numberOfLines).toBeUndefined();
  expect(confirmLabel.props.ellipsizeMode).toBeUndefined();
  expect(cancelButton).toBeTruthy();
  expect(cancelLabel.props.allowFontScaling).not.toBe(false);
  expect(cancelLabel.props.numberOfLines).toBeUndefined();
  expect(cancelLabel.props.ellipsizeMode).toBeUndefined();

  await fireEvent.press(cancelButton);
  expect(compactScreen.queryByText('Konto wirklich löschen?')).toBeNull();
});

test.each(['ios', 'android'] as const)(
  'hält Erklärung und beide Löschaktionen nach einer Drehung auf %s erreichbar',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const portraitDimensions = { width: 320, height: 568, scale: 1, fontScale: 1 };
    Dimensions.set({ window: portraitDimensions, screen: portraitDimensions });
    auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });

    try {
      const view = await render(<SettingsScreen />);
      expect(await view.findByText('test@example.invalid')).toBeTruthy();
      const scrollView = view.getByTestId('settings-scroll-view');
      await fireEvent.press(view.getByTestId('delete-account-button'));
      expect(view.getByTestId('delete-account-confirmation-dialog')).toBeTruthy();

      const landscapeDimensions = { width: 568, height: 320, scale: 1, fontScale: 1 };
      await act(async () => {
        Dimensions.set({ window: landscapeDimensions, screen: landscapeDimensions });
      });

      expect(Dimensions.get('window')).toEqual(landscapeDimensions);
      expect(scrollView.props.scrollEnabled).toBe(true);
      await fireEvent.scroll(scrollView, {
        nativeEvent: {
          contentOffset: { x: 0, y: 900 },
          contentSize: { width: 568, height: 1800 },
          layoutMeasurement: { width: 568, height: landscapeDimensions.height },
        },
      });

      const resizedScreen = within(scrollView);
      expect(resizedScreen.getByTestId('delete-account-confirmation-description').props.children)
        .toBe(
          'Dein Konto und deine gespeicherten Favoriten werden endgültig entfernt. Zuerst senden wir einen Link an deine E-Mail-Adresse. Gelöscht wird erst, wenn du diesen Link öffnest.',
        );
      await fireEvent.scroll(scrollView, {
        nativeEvent: {
          contentOffset: { x: 0, y: 1500 },
          contentSize: { width: 568, height: 1800 },
          layoutMeasurement: { width: 568, height: landscapeDimensions.height },
        },
      });

      const confirmButton = resizedScreen.getByTestId('delete-account-confirm-button');
      const cancelButton = resizedScreen.getByTestId('delete-account-cancel-button');
      expect(confirmButton.props.accessibilityState).toMatchObject({ disabled: false, busy: false });
      expect(cancelButton).toBeTruthy();
      await fireEvent.press(cancelButton);
      expect(view.queryByTestId('delete-account-confirmation-dialog')).toBeNull();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each(['ios', 'android'] as const)(
  'hält Über-CupCal-Texte bei 200 Prozent Schrift auf schmalem %s Display vollständig lesbar',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const compactDimensions = { width: 320, height: 480, scale: 1, fontScale: 2 };
    Dimensions.set({ window: compactDimensions, screen: compactDimensions });

    try {
      const view = await openSettings();
      const scrollView = view.getByTestId('settings-scroll-view');
      expect(Dimensions.get('window').fontScale).toBe(2);
      expect(scrollView.props.scrollEnabled).toBe(true);
      expect(StyleSheet.flatten(scrollView.props.style).flex).toBe(1);
      await fireEvent.scroll(scrollView, {
        nativeEvent: {
          contentOffset: { x: 0, y: 1600 },
          contentSize: { width: 320, height: 2400 },
          layoutMeasurement: { width: 320, height: compactDimensions.height },
        },
      });

      const compactScreen = within(scrollView);
      const aboutTitle = compactScreen.getByText('Inoffizielle Begleit-App');
      const aboutCopy = compactScreen.getByText(
        'CupCal ist ein unabhängiges Fanprojekt. Fortnite-Wettbewerbe und Turniertermine sind kostenlos zugänglich.',
      );
      const disclaimer = compactScreen.getByText(
        'Teile der verwendeten Materialien sind Marken und/oder urheberrechtlich geschützte Werke von Epic Games, Inc. Alle Rechte vorbehalten. Dieses Material ist inoffiziell und wird nicht von Epic Games unterstützt.',
      );
      const version = compactScreen.getByText('CupCal · Vorschau');

      expect(aboutCopy.props.allowFontScaling).not.toBe(false);
      expect(aboutCopy.props.numberOfLines).toBeUndefined();
      expect(aboutCopy.props.ellipsizeMode).toBeUndefined();
      expect(StyleSheet.flatten(aboutCopy.props.style)).toMatchObject({
        lineHeight: 36,
      });
      expect(disclaimer.props.allowFontScaling).not.toBe(false);
      expect(disclaimer.props.numberOfLines).toBeUndefined();
      expect(disclaimer.props.ellipsizeMode).toBeUndefined();
      expect(StyleSheet.flatten(disclaimer.props.style)).toMatchObject({
        lineHeight: 30,
      });

      for (const text of [aboutTitle, aboutCopy, disclaimer, version]) {
        const style = StyleSheet.flatten(text.props.style);
        expect(text.props.allowFontScaling).not.toBe(false);
        expect(text.props.numberOfLines).toBeUndefined();
        expect(text.props.ellipsizeMode).toBeUndefined();
        expect(style.height).toBeUndefined();
        expect(style.maxHeight).toBeUndefined();
      }
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('hält Wiederherstellungsaktionen bei großer Schrift und geöffneter Tastatur erreichbar', async () => {
  const compactDimensions = { width: 320, height: 568, scale: 1, fontScale: 2 };
  Dimensions.set({
    window: compactDimensions,
    screen: compactDimensions,
  });
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('forgot-password-button'));

  const focusedEmailInput = view.getByTestId('auth-email-input');
  await fireEvent(focusedEmailInput, 'focus');
  const keyboardVisibleWindow = { ...compactDimensions, height: 320 };
  await act(async () => {
    Dimensions.set({
      window: keyboardVisibleWindow,
      screen: compactDimensions,
    });
  });

  const scrollView = view.getByTestId('settings-scroll-view');
  expect(scrollView.props.scrollEnabled).toBe(true);
  expect(scrollView.props.keyboardShouldPersistTaps).toBe('handled');
  await fireEvent.scroll(scrollView, {
    nativeEvent: {
      contentOffset: { x: 0, y: 600 },
      contentSize: { width: 320, height: 1000 },
      layoutMeasurement: { width: 320, height: keyboardVisibleWindow.height },
    },
  });

  const compactScreen = within(scrollView);
  const emailInput = compactScreen.getByTestId('auth-email-input');
  const submitButton = compactScreen.getByTestId('auth-submit-button');
  const backButton = compactScreen.getByTestId('auth-mode-toggle');
  const submitLabel = compactScreen.getByText('Link anfordern');
  expect(emailInput).toBeTruthy();
  expect(submitButton).toBeTruthy();
  expect(backButton).toBeTruthy();
  expect(emailInput.props.allowFontScaling).not.toBe(false);
  expect(StyleSheet.flatten(emailInput.props.style).height).toBeUndefined();
  expect(submitLabel.props.allowFontScaling).not.toBe(false);
  expect(submitLabel.props.numberOfLines).toBeUndefined();
  expect(submitLabel.props.ellipsizeMode).toBeUndefined();
  expect(backButton.props.accessibilityState?.disabled).not.toBe(true);
  expect(StyleSheet.flatten(compactScreen.getByText('Zurück zur Anmeldung').props.style))
    .toMatchObject({ width: '100%', flexShrink: 1, textAlign: 'center' });
  expect(compactScreen.getByText('Zurück zur Anmeldung').props.numberOfLines).toBeUndefined();
  expect(compactScreen.getByText('Zurück zur Anmeldung').props.ellipsizeMode).toBeUndefined();
  await fireEvent.changeText(compactScreen.getByTestId('auth-email-input'), 'test@example.invalid');
  await fireEvent.press(submitButton);

  expect(await compactScreen.findByTestId('auth-success-message')).toBeTruthy();
  await fireEvent.press(backButton);
  expect(compactScreen.getByText('Bei CupCal anmelden')).toBeTruthy();
  expect(compactScreen.queryByTestId('auth-success-message')).toBeNull();
});

test.each(['ios', 'android'] as const)(
  'hält Anmeldung mit geöffneter Tastatur auf %s bedienbar',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const compactDimensions = { width: 320, height: 568, scale: 1, fontScale: 1 };
    Dimensions.set({ window: compactDimensions, screen: compactDimensions });

    try {
      const view = await openSettings();
      const emailInput = view.getByTestId('auth-email-input');
      const passwordInput = view.getByTestId('auth-password-input');
      await fireEvent(passwordInput, 'focus');
      const keyboardVisibleWindow = { ...compactDimensions, height: 320 };
      await act(async () => {
        Dimensions.set({ window: keyboardVisibleWindow, screen: compactDimensions });
      });

      const scrollView = view.getByTestId('settings-scroll-view');
      expect(scrollView.props.scrollEnabled).toBe(true);
      expect(scrollView.props.keyboardShouldPersistTaps).toBe('handled');
      await fireEvent.scroll(scrollView, {
        nativeEvent: {
          contentOffset: { x: 0, y: 800 },
          contentSize: { width: 320, height: 1200 },
          layoutMeasurement: { width: 320, height: keyboardVisibleWindow.height },
        },
      });

      expect(emailInput.props.editable).not.toBe(false);
      expect(passwordInput.props.editable).not.toBe(false);
      await fireEvent.changeText(emailInput, 'test@example.invalid');
      await fireEvent.changeText(passwordInput, 'test-password');

      const modeToggle = view.getByTestId('auth-mode-toggle');
      expect(modeToggle.props.accessibilityState?.disabled).not.toBe(true);
      await fireEvent.press(modeToggle);
      expect(view.getByTestId('account-session-status').props.children).toBe('Konto erstellen');
      expect(Dimensions.get('window').height).toBe(keyboardVisibleWindow.height);
      await fireEvent.press(view.getByTestId('auth-mode-toggle'));
      expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');

      await fireEvent.press(view.getByTestId('auth-submit-button'));
      expect(auth.signInWithPassword).toHaveBeenCalledWith({
        email: 'test@example.invalid',
        password: 'test-password',
      });
      expect(await view.findByTestId('account-session-status')).toBeTruthy();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each(['ios', 'android'] as const)(
  'hält Registrierung mit geöffneter Tastatur auf %s bedienbar',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const compactDimensions = { width: 320, height: 568, scale: 1, fontScale: 1 };
    Dimensions.set({ window: compactDimensions, screen: compactDimensions });

    try {
      const view = await openSettings();
      const emailInput = view.getByTestId('auth-email-input');
      await fireEvent(emailInput, 'focus');
      const keyboardVisibleWindow = { ...compactDimensions, height: 320 };
      await act(async () => {
        Dimensions.set({ window: keyboardVisibleWindow, screen: compactDimensions });
      });

      const scrollView = view.getByTestId('settings-scroll-view');
      expect(scrollView.props.scrollEnabled).toBe(true);
      expect(scrollView.props.keyboardShouldPersistTaps).toBe('handled');
      await fireEvent.scroll(scrollView, {
        nativeEvent: {
          contentOffset: { x: 0, y: 800 },
          contentSize: { width: 320, height: 1200 },
          layoutMeasurement: { width: 320, height: keyboardVisibleWindow.height },
        },
      });

      await fireEvent.press(view.getByTestId('auth-mode-toggle'));
      expect(view.getByTestId('account-session-status').props.children).toBe('Konto erstellen');
      expect(Dimensions.get('window').height).toBe(keyboardVisibleWindow.height);
      expect(view.getByTestId('auth-email-input').props.editable).not.toBe(false);
      expect(view.getByTestId('auth-password-input').props.editable).not.toBe(false);
      await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
      await fireEvent.changeText(view.getByTestId('auth-password-input'), 'test-password');

      await fireEvent.press(view.getByTestId('auth-submit-button'));
      expect(auth.signUp).toHaveBeenCalledWith({
        email: 'test@example.invalid',
        password: 'test-password',
        options: { emailRedirectTo: 'cupcal-test://auth/confirm' },
      });
      expect(await view.findByTestId('auth-success-message')).toBeTruthy();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each(['ios', 'android'] as const)(
  'hält Wiederherstellungsfehler und erneuten Versand bei offener Tastatur auf %s erreichbar',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const compactDimensions = { width: 320, height: 568, scale: 1, fontScale: 1 };
    Dimensions.set({ window: compactDimensions, screen: compactDimensions });
    auth.resetPasswordForEmail
      .mockRejectedValueOnce(new Error('Email rate limit exceeded'))
      .mockResolvedValueOnce({ error: null });

    try {
      const view = await openSettings();
      await fireEvent.press(view.getByTestId('forgot-password-button'));
      const emailInput = view.getByTestId('auth-email-input');
      await fireEvent.changeText(emailInput, 'first@example.invalid');
      await fireEvent(emailInput, 'focus');

      const keyboardVisibleWindow = { ...compactDimensions, height: 320 };
      await act(async () => {
        Dimensions.set({ window: keyboardVisibleWindow, screen: compactDimensions });
      });
      const scrollView = view.getByTestId('settings-scroll-view');
      expect(scrollView.props.scrollEnabled).toBe(true);
      expect(scrollView.props.keyboardShouldPersistTaps).toBe('handled');
      await fireEvent.scroll(scrollView, {
        nativeEvent: {
          contentOffset: { x: 0, y: 600 },
          contentSize: { width: 320, height: 1000 },
          layoutMeasurement: { width: 320, height: keyboardVisibleWindow.height },
        },
      });

      await fireEvent.press(view.getByTestId('auth-submit-button'));
      const errorMessage = await view.findByTestId('auth-error-message');
      expect(errorMessage.props.accessibilityRole).toBe('alert');
      expect(errorMessage.props.children).toBe(
        'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.',
      );
      expect(Dimensions.get('window').height).toBe(keyboardVisibleWindow.height);
      await fireEvent.scroll(scrollView, {
        nativeEvent: {
          contentOffset: { x: 0, y: 800 },
          contentSize: { width: 320, height: 1200 },
          layoutMeasurement: { width: 320, height: keyboardVisibleWindow.height },
        },
      });

      const compactScreen = within(scrollView);
      expect(compactScreen.getByTestId('auth-error-message')).toBeTruthy();
      expect(compactScreen.getByTestId('auth-email-input').props.value).toBe('first@example.invalid');
      expect(compactScreen.getByTestId('auth-email-input').props.editable).toBe(true);
      expect(compactScreen.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
        disabled: false,
        busy: false,
      });

      await fireEvent.changeText(
        compactScreen.getByTestId('auth-email-input'),
        'corrected@example.invalid',
      );
      await fireEvent.press(compactScreen.getByTestId('auth-submit-button'));

      expect(await compactScreen.findByTestId('auth-success-message')).toBeTruthy();
      expect(compactScreen.queryByTestId('auth-error-message')).toBeNull();
      expect(auth.resetPasswordForEmail).toHaveBeenNthCalledWith(
        1,
        'first@example.invalid',
        { redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset' },
      );
      expect(auth.resetPasswordForEmail).toHaveBeenNthCalledWith(
        2,
        'corrected@example.invalid',
        { redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset' },
      );
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each(['ios', 'android'] as const)(
  'zeigt einen verständlichen Fehler beim Anfordern des Wiederherstellungslinks auf %s',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    try {
      auth.resetPasswordForEmail.mockResolvedValue({
        error: new Error('Email rate limit exceeded'),
      });
      const view = await openSettings();
      await fireEvent.press(view.getByTestId('forgot-password-button'));
      await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
      sendAccessibilityFocus.mockClear();
      announceForAccessibility.mockClear();

      await fireEvent.press(view.getByTestId('auth-submit-button'));

      const errorMessage = await view.findByTestId('auth-error-message');
      expect(errorMessage.props.accessible).toBe(true);
      expect(errorMessage.props.accessibilityRole).toBe('alert');
      expect(errorMessage.props.accessibilityLiveRegion).toBe('assertive');
      expect(errorMessage.props.children).toBe(
        'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.',
      );
      if (platform === 'ios') {
        await waitFor(() => expect(sendAccessibilityFocus).toHaveBeenCalledTimes(1));
      } else {
        expect(sendAccessibilityFocus).not.toHaveBeenCalled();
        expect(announceForAccessibility).not.toHaveBeenCalled();
      }
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('sendet bei Mehrfachklicks während einer laufenden Wiederherstellung nur eine Anfrage', async () => {
  let finishReset!: (result: { error: null }) => void;
  auth.resetPasswordForEmail.mockImplementation(
    () => new Promise((resolve) => { finishReset = resolve; }),
  );
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('forgot-password-button'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
  sendAccessibilityFocus.mockClear();

  const submitButton = view.getByTestId('auth-submit-button');
  const target = {};
  await act(async () => {
    const click = submitButton.props.onClick as (event: {
      currentTarget: object;
      target: object;
    }) => void;
    click({ currentTarget: target, target });
    click({ currentTarget: target, target });
    click({ currentTarget: target, target });
  });

  expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
    disabled: true,
    busy: true,
  });
  await act(async () => finishReset({ error: null }));
  expect(await view.findByTestId('auth-success-message')).toBeTruthy();
  expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
});

test('verwirft einen verspäteten Wiederherstellungsfehler nach Änderung der E-Mail und erlaubt einen neuen Versuch', async () => {
  let finishReset!: (result: { error: Error }) => void;
  auth.resetPasswordForEmail
    .mockImplementationOnce(
      () => new Promise((resolve) => { finishReset = resolve; }),
    )
    .mockResolvedValueOnce({ error: null });
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('forgot-password-button'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'original@example.invalid');

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  const emailInput = view.getByTestId('auth-email-input');
  expect(emailInput.props.editable).toBe(true);
  expect(emailInput.props.accessibilityHint).toBe(
    'Gib die E-Mail-Adresse für den Wiederherstellungslink ein.',
  );
  await fireEvent.changeText(emailInput, 'changed@example.invalid');
  expect(view.getByTestId('auth-email-input').props.value).toBe('changed@example.invalid');
  expect(auth.resetPasswordForEmail).toHaveBeenCalledWith('original@example.invalid', {
    redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
  });

  await act(async () => finishReset({ error: new Error('Email rate limit exceeded') }));

  expect(view.queryByTestId('auth-error-message')).toBeNull();
  expect(view.queryByTestId('auth-success-message')).toBeNull();
  expect(view.getByTestId('auth-email-input').props.value).toBe('changed@example.invalid');
  expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
    disabled: false,
    busy: false,
  });

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  expect(await view.findByTestId('auth-success-message')).toBeTruthy();
  expect(auth.resetPasswordForEmail).toHaveBeenNthCalledWith(2, 'changed@example.invalid', {
    redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
  });
});

test('verwirft einen verspäteten Wiederherstellungserfolg nach Änderung der E-Mail und erlaubt einen neuen Versuch', async () => {
  let finishReset!: (result: { error: null }) => void;
  auth.resetPasswordForEmail
    .mockImplementationOnce(
      () => new Promise((resolve) => { finishReset = resolve; }),
    )
    .mockResolvedValueOnce({ error: null });
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('forgot-password-button'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'original@example.invalid');

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  const emailInput = view.getByTestId('auth-email-input');
  await fireEvent.changeText(emailInput, 'corrected@example.invalid');
  expect(view.getByTestId('auth-email-input').props.value).toBe('corrected@example.invalid');

  await act(async () => finishReset({ error: null }));

  expect(view.queryByTestId('auth-success-message')).toBeNull();
  expect(view.getByTestId('auth-email-input').props.value).toBe('corrected@example.invalid');
  expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
    disabled: false,
    busy: false,
  });

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  expect(await view.findByTestId('auth-success-message')).toBeTruthy();
  expect(auth.resetPasswordForEmail).toHaveBeenNthCalledWith(1, 'original@example.invalid', {
    redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
  });
  expect(auth.resetPasswordForEmail).toHaveBeenNthCalledWith(2, 'corrected@example.invalid', {
    redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
  });
  expect(view.getAllByTestId('auth-success-message')).toHaveLength(1);
});

test('ermöglicht nach einem fehlgeschlagenen Wiederherstellungsversand einen neuen Versuch', async () => {
  auth.resetPasswordForEmail
    .mockRejectedValueOnce(new Error('Email rate limit exceeded'))
    .mockResolvedValueOnce({ error: null });
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('forgot-password-button'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), '  test@example.invalid  ');

  await fireEvent.press(view.getByTestId('auth-submit-button'));
  expect(await view.findByTestId('auth-error-message')).toBeTruthy();
  const emailInputAfterFailure = view.getByTestId('auth-email-input');
  expect(emailInputAfterFailure.props.editable).toBe(true);
  expect(emailInputAfterFailure.props.value).toBe('  test@example.invalid  ');
  await fireEvent.changeText(emailInputAfterFailure, 'corrected@example.invalid');
  expect(view.getByTestId('auth-email-input').props.value).toBe('corrected@example.invalid');
  expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
    disabled: false,
    busy: false,
  });

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  expect(await view.findByText(
    'Wenn zu dieser E-Mail ein CupCal-Konto besteht, erhältst du in Kürze einen Wiederherstellungslink. Der Versand kann etwas dauern. Prüfe auch deinen Spam-Ordner.',
  )).toBeTruthy();
  expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(2);
  expect(auth.resetPasswordForEmail).toHaveBeenNthCalledWith(1, 'test@example.invalid', {
    redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
  });
  expect(auth.resetPasswordForEmail).toHaveBeenNthCalledWith(2, 'corrected@example.invalid', {
    redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
  });
});

test.each([
  ['leere', ''],
  ['nur aus Leerzeichen bestehende', '   \t  '],
] as const)(
  'fordert nach einem fehlgeschlagenen Versand bei einer %s Wiederherstellungsadresse keinen Link an',
  async (_description, invalidEmail) => {
    auth.resetPasswordForEmail.mockResolvedValueOnce({
      error: new Error('Email rate limit exceeded'),
    });
    const view = await openSettings();
    await fireEvent.press(view.getByTestId('forgot-password-button'));
    await fireEvent.changeText(view.getByTestId('auth-email-input'), 'original@example.invalid');

    await fireEvent.press(view.getByTestId('auth-submit-button'));
    expect(await view.findByTestId('auth-error-message')).toBeTruthy();
    expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);

    await fireEvent.changeText(view.getByTestId('auth-email-input'), invalidEmail);
    await fireEvent.press(view.getByTestId('auth-submit-button'));

    const validationMessage = await view.findByTestId('auth-error-message');
    expect(validationMessage.props.children).toBe('Bitte gib deine E-Mail-Adresse ein.');
    expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
      disabled: false,
      busy: false,
    });
  },
);

test('entfernt die alte Versandbestätigung nach Änderung der Wiederherstellungsadresse', async () => {
  auth.resetPasswordForEmail
    .mockResolvedValueOnce({ error: null })
    .mockResolvedValueOnce({ error: null });
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('forgot-password-button'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'old@example.invalid');

  await fireEvent.press(view.getByTestId('auth-submit-button'));
  expect(await view.findByTestId('auth-success-message')).toBeTruthy();

  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'new@example.invalid');
  expect(view.queryByTestId('auth-success-message')).toBeNull();

  await fireEvent.press(view.getByTestId('auth-submit-button'));
  const currentSuccessMessage = await view.findByTestId('auth-success-message');
  expect(currentSuccessMessage.props.children).toBe(
    'Wenn zu dieser E-Mail ein CupCal-Konto besteht, erhältst du in Kürze einen Wiederherstellungslink. Der Versand kann etwas dauern. Prüfe auch deinen Spam-Ordner.',
  );
  expect(auth.resetPasswordForEmail).toHaveBeenNthCalledWith(1, 'old@example.invalid', {
    redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
  });
  expect(auth.resetPasswordForEmail).toHaveBeenNthCalledWith(2, 'new@example.invalid', {
    redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
  });
  expect(view.getAllByTestId('auth-success-message')).toHaveLength(1);
});

test('bewahrt die Registrierungsbestätigung beim Ändern der Wiederherstellungsadresse', async () => {
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
  };
  storageMock.__values.set(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY, 'registered@example.invalid');
  mockRouteParams.authMode = 'forgot-password';
  const view = await openSettings();

  const registrationMessage = await view.findByTestId('auth-success-message');
  expect(registrationMessage.props.children).toBe(
    'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
  );

  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'recovery@example.invalid');

  expect(view.getByTestId('auth-success-message').props.children).toBe(
    'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
  );
});

test('entfernt den veralteten Wiederherstellungsfehler beim Ändern der E-Mail-Adresse', async () => {
  auth.resetPasswordForEmail
    .mockResolvedValueOnce({ error: new Error('Email rate limit exceeded') })
    .mockResolvedValueOnce({ error: null });
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('forgot-password-button'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'old@example.invalid');

  await fireEvent.press(view.getByTestId('auth-submit-button'));
  expect(await view.findByTestId('auth-error-message')).toBeTruthy();

  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'new@example.invalid');
  expect(view.queryByTestId('auth-error-message')).toBeNull();
  expect(view.getByTestId('auth-email-input').props.value).toBe('new@example.invalid');

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  expect(await view.findByTestId('auth-success-message')).toBeTruthy();
  expect(auth.resetPasswordForEmail).toHaveBeenNthCalledWith(1, 'old@example.invalid', {
    redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
  });
  expect(auth.resetPasswordForEmail).toHaveBeenNthCalledWith(2, 'new@example.invalid', {
    redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
  });
});

test('verhindert doppelte Passwortlink-Anfragen bei schnellen Tastaturaktivierungen', async () => {
  const pendingResets: Array<(result: { error: Error | null }) => void> = [];
  auth.resetPasswordForEmail.mockImplementation(
    () => new Promise((resolve) => { pendingResets.push(resolve); }),
  );
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('forgot-password-button'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');

  const keyboardButton = await renderBrowserKeyboardButton(view.getByTestId('auth-submit-button'));
  await act(async () => {
    pressBrowserButtonWithKey(keyboardButton, 'Enter');
    pressBrowserButtonWithKey(keyboardButton, 'Enter');
  });

  expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  expect(pendingResets).toHaveLength(1);
  expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
    disabled: true,
    busy: true,
  });

  await act(async () => pendingResets[0]!({ error: null }));
  expect(await view.findByTestId('auth-success-message')).toBeTruthy();
});

test('zeigt den Ladezustand und sperrt die Schaltflächen während der Linkanfrage', async () => {
  let finishReset!: (result: { error: null }) => void;
  auth.resetPasswordForEmail.mockImplementation(
    () => new Promise((resolve) => { finishReset = resolve; }),
  );
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('forgot-password-button'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
  sendAccessibilityFocus.mockClear();

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  await waitFor(() => {
    expect(view.getByText('Einen Moment …')).toBeTruthy();
    expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
      disabled: true,
      busy: true,
    });
    expect(view.getByTestId('auth-submit-button').props.accessibilityLabel).toBe(
      'Passwortlink wird angefordert',
    );
    expect(view.getByTestId('auth-mode-toggle').props.accessibilityState).toEqual({
      disabled: true,
    });
  });
  expect(sendAccessibilityFocus).not.toHaveBeenCalled();
  await act(async () => finishReset({ error: null }));

  expect(await view.findByTestId('auth-success-message')).toBeTruthy();
  expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
    disabled: false,
    busy: false,
  });
});

test('sperrt den Moduswechsel bis die verzögerte Passwortlink-Antwort eintrifft', async () => {
  let finishReset!: (result: { error: null }) => void;
  auth.resetPasswordForEmail.mockImplementation(
    () => new Promise((resolve) => { finishReset = resolve; }),
  );
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('forgot-password-button'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');

  const submitButton = view.getByTestId('auth-submit-button');
  const modeToggle = view.getByTestId('auth-mode-toggle');
  const submitClick = submitButton.props.onClick as (event: {
    currentTarget: unknown;
    target: unknown;
    nativeEvent: object;
    stopPropagation: () => void;
  }) => void;
  const toggleClick = modeToggle.props.onClick as (event: {
    currentTarget: unknown;
    target: unknown;
    nativeEvent: object;
    stopPropagation: () => void;
  }) => void;
  const clickEvent = (target: unknown) => ({
    currentTarget: target,
    target,
    nativeEvent: {},
    stopPropagation: jest.fn(),
  });
  await act(async () => {
    submitClick(clickEvent(submitButton));
    toggleClick(clickEvent(modeToggle));
  });

  expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  expect(view.getByText('Passwort zurücksetzen')).toBeTruthy();
  expect(view.getByTestId('auth-mode-toggle').props.accessibilityState).toMatchObject({
    disabled: true,
  });
  expect(view.getByTestId('auth-submit-button').props.accessibilityLabel).toBe(
    'Passwortlink wird angefordert',
  );
  expect(view.queryByTestId('auth-success-message')).toBeNull();

  await act(async () => finishReset({ error: null }));

  expect(view.getByText('Passwort zurücksetzen')).toBeTruthy();
  expect(view.getByTestId('auth-mode-toggle').props.accessibilityLabel)
    .toBe('Zurück zur Anmeldung');
  expect(view.getByTestId('auth-success-message').props.children).toBe(
    'Wenn zu dieser E-Mail ein CupCal-Konto besteht, erhältst du in Kürze einen Wiederherstellungslink. Der Versand kann etwas dauern. Prüfe auch deinen Spam-Ordner.',
  );
});

test('hält nach einem verzögerten Passwortlink-Fehler den Wiederherstellungsmodus offen und erlaubt einen neuen Versuch', async () => {
  let finishReset!: (result: { error: Error | null }) => void;
  let finishRetry!: (result: { error: Error | null }) => void;
  auth.resetPasswordForEmail
    .mockImplementationOnce(
      () => new Promise((resolve) => { finishReset = resolve; }),
    )
    .mockImplementationOnce(
      () => new Promise((resolve) => { finishRetry = resolve; }),
    );
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('forgot-password-button'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  expect(view.getByText('Passwort zurücksetzen')).toBeTruthy();
  expect(view.getByTestId('auth-mode-toggle').props.accessibilityState).toEqual({
    disabled: true,
  });
  expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);

  await act(async () => finishReset({ error: new Error('Email rate limit exceeded') }));

  const errorMessage = await view.findByTestId('auth-error-message');
  expect(errorMessage.props.children).toBe(
    'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.',
  );
  expect(view.getByText('Passwort zurücksetzen')).toBeTruthy();
  expect(view.getByTestId('auth-mode-toggle').props.accessibilityLabel)
    .toBe('Zurück zur Anmeldung');
  expect(view.getByTestId('auth-mode-toggle').props.accessibilityState).toEqual({
    disabled: false,
  });
  expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
    disabled: false,
    busy: false,
  });

  await fireEvent.press(view.getByTestId('auth-submit-button'));

  expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(2);
  expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
    disabled: true,
    busy: true,
  });
  expect(view.queryByTestId('auth-error-message')).toBeNull();
  await act(async () => finishRetry({ error: null }));
  expect(await view.findByTestId('auth-success-message')).toBeTruthy();
});

test.each([
  [
    408,
    'Die Anfrage hat zu lange gedauert. Bitte prüfe deine Verbindung und versuche es erneut.',
  ],
  [
    425,
    'Der Server kann die Anfrage gerade noch nicht bearbeiten. Bitte warte kurz und versuche es erneut.',
  ],
] as const)(
  'behält nach HTTP-%s beim Passwortlink die E-Mail und erlaubt einen neuen Versuch',
  async (status, expectedError) => {
    auth.resetPasswordForEmail
      .mockResolvedValueOnce({
        error: Object.assign(new Error(`Temporary request failure (${status})`), { status }),
      })
      .mockResolvedValueOnce({ error: null });
    const email = 'test@example.invalid';
    const view = await openSettings();
    await fireEvent.press(view.getByTestId('forgot-password-button'));
    await fireEvent.changeText(view.getByTestId('auth-email-input'), email);

    await fireEvent.press(view.getByTestId('auth-submit-button'));

    const errorMessage = await view.findByTestId('auth-error-message');
    expect(errorMessage.props.children).toBe(expectedError);
    expect(view.getByTestId('auth-email-input').props.value).toBe(email);
    expect(view.getByTestId('auth-submit-button').props.accessibilityState).toEqual({
      disabled: false,
      busy: false,
    });
    expect(view.getByText('Passwort zurücksetzen')).toBeTruthy();

    await fireEvent.press(view.getByTestId('auth-submit-button'));

    expect(await view.findByTestId('auth-success-message')).toBeTruthy();
    expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(2);
    expect(auth.resetPasswordForEmail).toHaveBeenNthCalledWith(1, email, {
      redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
    });
    expect(auth.resetPasswordForEmail).toHaveBeenNthCalledWith(2, email, {
      redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
    });
  },
);

test.each([
  [
    408,
    'Die Anfrage hat zu lange gedauert. Bitte prüfe deine Verbindung und versuche es erneut.',
  ],
  [
    425,
    'Der Server kann die Anfrage gerade noch nicht bearbeiten. Bitte warte kurz und versuche es erneut.',
  ],
] as const)(
  'stellt den vollständigen HTTP-%s-Wiederholhinweis auf Android über eine einzelne Live-Region bereit',
  async (status, expectedError) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    auth.resetPasswordForEmail.mockResolvedValueOnce({
      error: Object.assign(new Error(`Temporary request failure (${status})`), { status }),
    });

    try {
      const view = await openSettings();
      await fireEvent.press(view.getByTestId('forgot-password-button'));
      await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
      sendAccessibilityFocus.mockClear();
      announceForAccessibility.mockClear();

      await fireEvent.press(view.getByTestId('auth-submit-button'));

      const errorMessage = await view.findByTestId('auth-error-message');
      expect(view.getAllByTestId('auth-error-message')).toHaveLength(1);
      expect(errorMessage.props.accessible).toBe(true);
      expect(errorMessage.props.accessibilityRole).toBe('alert');
      expect(errorMessage.props.accessibilityLiveRegion).toBe('assertive');
      expect(errorMessage.props.children).toBe(expectedError);
      expect(errorMessage.props.children).toContain('versuche es erneut');
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();
      expect(announceForAccessibility).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: originalPlatformOS,
      });
    }
  },
);

test('sperrt den Android-Passwortlink-Versand bis die Supabase-Wartezeit abgelaufen ist', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const retryAfterSeconds = 5;
  const email = 'test@example.invalid';
  auth.resetPasswordForEmail
    .mockResolvedValueOnce({
      error: Object.assign(new Error('Too many requests'), {
        code: 'over_email_send_rate_limit',
        status: 429,
        retryAfter: retryAfterSeconds,
      }),
    })
    .mockResolvedValueOnce({ error: null });
  let view: Awaited<ReturnType<typeof render>> | undefined;

  try {
    view = await openSettings();
    await fireEvent.press(view.getByTestId('forgot-password-button'));
    await fireEvent.changeText(view.getByTestId('auth-email-input'), email);
    jest.useFakeTimers();

    await fireEvent.press(view.getByTestId('auth-submit-button'));

    const errorMessage = await view.findByTestId('auth-error-message');
    expect(errorMessage.props.children).toBe(
      'Zu viele Versuche in kurzer Zeit. Bitte warte noch 5 Sekunden und versuche es dann erneut.',
    );
    expect(view.getByTestId('auth-email-input').props.value).toBe(email);
    const submitButton = view.getByTestId('auth-submit-button');
    expect(submitButton.props.accessibilityState).toEqual({ disabled: true, busy: false });
    expect(submitButton.props.accessibilityLabel)
      .toBe('Passwortlink erneut anfordern. Gesperrt. Noch 5 Sekunden Wartezeit.');
    expect(view.getByText('Erneut senden in 5 Sekunden')).toBeTruthy();

    await fireEvent.press(submitButton);
    expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(3000);
    });
    expect(view.getByText('Erneut senden in 2 Sekunden')).toBeTruthy();
    expect(submitButton.props.accessibilityState).toEqual({ disabled: true, busy: false });
    await fireEvent.press(submitButton);
    expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(2000);
    });
    await waitFor(() => {
      expect(submitButton.props.accessibilityState).toEqual({ disabled: false, busy: false });
    });
    expect(submitButton.props.accessibilityLabel).toBe('Link anfordern');
    expect(view.queryByTestId('auth-error-message')).toBeNull();
    expect(view.getByTestId('password-link-retry-after-status').props.children).toBe(
      'Die Wartezeit ist vorbei. Du kannst jetzt einen neuen Passwortlink anfordern.',
    );

    await fireEvent.press(submitButton);

    expect(await view.findByTestId('auth-success-message')).toBeTruthy();
    expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(2);
    expect(auth.resetPasswordForEmail).toHaveBeenNthCalledWith(1, email, {
      redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
    });
    expect(auth.resetPasswordForEmail).toHaveBeenNthCalledWith(2, email, {
      redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
    });
  } finally {
    if (view) {
      await act(async () => {
        view!.unmount();
      });
    }
    jest.useRealTimers();
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: originalPlatformOS,
    });
  }
});

test('zeigt bei HTTP 429 ohne Retry-After den allgemeinen Wartehinweis auf Android', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  auth.resetPasswordForEmail.mockResolvedValueOnce({
    error: Object.assign(new Error('Too many requests'), {
      code: 'over_email_send_rate_limit',
      status: 429,
    }),
  });

  try {
    const view = await openSettings();
    await fireEvent.press(view.getByTestId('forgot-password-button'));
    await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
    await fireEvent.press(view.getByTestId('auth-submit-button'));

    const errorMessage = await view.findByTestId('auth-error-message');
    expect(errorMessage.props.children).toBe(
      'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.',
    );
    expect(view.getByTestId('auth-email-input').props.value).toBe('test@example.invalid');
    expect(view.getByTestId('auth-submit-button').props.accessibilityState)
      .toEqual({ disabled: false, busy: false });
    expect(view.queryByTestId('password-link-retry-after-status')).toBeNull();
  } finally {
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: originalPlatformOS,
    });
  }
});

test('zeigt bei unbekanntem Passwortlink-Fehler eine sichere Meldung und behält die E-Mail-Adresse', async () => {
  const technicalMessage = 'private@example.invalid: unexpected_auth_error at https://auth.example.invalid (HTTP 400)';
  auth.resetPasswordForEmail.mockResolvedValueOnce({
    error: Object.assign(new Error(technicalMessage), {
      code: 'unexpected_auth_error',
      status: 400,
    }),
  });

  const view = await openSettings();
  await fireEvent.press(view.getByTestId('forgot-password-button'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
  await fireEvent.press(view.getByTestId('auth-submit-button'));

  const errorMessage = await view.findByTestId('auth-error-message');
  expect(errorMessage.props.children).toBe(
    'Der Passwortlink konnte nicht angefordert werden. Bitte prüfe deine Verbindung und versuche es erneut.',
  );
  expect(errorMessage.props.children).not.toContain('unexpected_auth_error');
  expect(errorMessage.props.children).not.toContain('HTTP 400');
  expect(errorMessage.props.children).not.toContain('private@example.invalid');
  expect(errorMessage.props.children).not.toContain('auth.example.invalid');
  expect(view.getByTestId('auth-email-input').props.value).toBe('test@example.invalid');
  expect(auth.resetPasswordForEmail).toHaveBeenCalledWith('test@example.invalid', {
    redirectTo: 'cupcal-test://auth/reset?flow=cupcal-password-reset',
  });
});

test.each(['ios', 'android'] as const)(
  'hält den Passwortlink-Modus während eines Wechselversuchs auf %s gesperrt',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    try {
      let finishReset!: (result: { error: null }) => void;
      auth.resetPasswordForEmail.mockImplementation(
        () => new Promise((resolve) => { finishReset = resolve; }),
      );
      const view = await openSettings();
      await fireEvent.press(view.getByTestId('forgot-password-button'));
      await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
      await fireEvent.press(view.getByTestId('auth-submit-button'));

      expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
      expect(typeof finishReset).toBe('function');
      const modeToggle = view.getByTestId('auth-mode-toggle');
      expect(modeToggle.props.accessibilityState).toEqual({ disabled: true });

      await fireEvent.press(modeToggle);

      expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
      expect(view.getByTestId('account-session-status').props.children).toBe('Passwort zurücksetzen');
      expect(view.queryByTestId('auth-success-message')).toBeNull();
      expect(view.getByTestId('auth-mode-toggle').props.accessibilityState).toEqual({
        disabled: true,
      });

      await act(async () => finishReset({ error: null }));

      expect(view.getByTestId('account-session-status').props.children).toBe('Passwort zurücksetzen');
      expect(view.getByTestId('auth-mode-toggle').props.accessibilityLabel).toBe(
        'Zurück zur Anmeldung',
      );
      expect(view.getByTestId('auth-mode-toggle').props.accessibilityState).toEqual({
        disabled: false,
      });
      expect(view.getByTestId('auth-success-message').props.children).toBe(
        'Wenn zu dieser E-Mail ein CupCal-Konto besteht, erhältst du in Kürze einen Wiederherstellungslink. Der Versand kann etwas dauern. Prüfe auch deinen Spam-Ordner.',
      );
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('hält die aktuelle Wartezeit bei fehlgeschlagenem Speichern nach erfolgreichem Versand ein', async () => {
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    default: {
      setItem: {
        mockImplementationOnce: (implementation: () => Promise<void>) => unknown;
      };
    };
  };
  storageMock.default.setItem.mockImplementationOnce(async () => {
    throw new Error('Speicher nicht verfügbar');
  });

  const view = await openSettings();
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
  const button = view.getByTestId('resend-confirmation-button');
  jest.useFakeTimers();

  try {
    await fireEvent.press(button);

    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(1);
    expect(await view.findByText(
      'Die Anfrage wurde gesendet, aber die Wartezeit konnte auf diesem Gerät nicht gespeichert werden. Serverseitige Versandlimits gelten weiterhin.',
    )).toBeTruthy();
    expect(view.getByText(
      `Erneut senden in ${ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS} Sekunden`,
    )).toBeTruthy();
    expect(button.props.accessibilityState).toMatchObject({ disabled: true, busy: false });
    expect(button.props.accessibilityLabel).toMatch(
      /^Bestätigungslink erneut senden\. Gesperrt\. Noch \d+ Sekunden Wartezeit\.$/,
    );

    await fireEvent.press(button);
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => {
      view.unmount();
    });
    jest.useRealTimers();
  }
});

test('sperrt das erneute Senden, solange die gespeicherte Wartezeit noch geladen wird', async () => {
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
    default: {
      getItem: jest.Mock<(...args: unknown[]) => Promise<string | null>>;
    };
  };
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const originalGetItem = storageMock.default.getItem.getMockImplementation();
  let finishCooldownRead: ((value: string | null) => void) | undefined;
  storageMock.default.getItem.mockImplementation((key: unknown) => {
    if (String(key) === ACCOUNT_CONFIRMATION_RESEND_AVAILABLE_AT_KEY) {
      return new Promise((resolve) => {
        finishCooldownRead = resolve;
      });
    }
    return Promise.resolve(storageMock.__values.get(String(key)) ?? null);
  });

  const view = await render(<SettingsScreen />);

  try {
    await waitFor(() => expect(view.getByText('Bei CupCal anmelden')).toBeTruthy());
    await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');

    const button = view.getByTestId('resend-confirmation-button');
    expect(button.props.accessibilityState).toMatchObject({ disabled: true, busy: false });
    expect(button.props.accessibilityLabel).toBe('Bestätigungswartezeit wird geladen');
    expect(view.getByText('Bestätigungswartezeit wird geladen')).toBeTruthy();

    await fireEvent.press(button);
    expect(mockedSupabase.requestEmailConfirmation).not.toHaveBeenCalled();

    await act(async () => {
      finishCooldownRead?.(null);
    });
    await waitFor(() => {
      expect(view.getByTestId('resend-confirmation-button').props.accessibilityLabel)
        .toBe('Bestätigungslink erneut senden');
    });
    expect(mockedSupabase.requestEmailConfirmation).not.toHaveBeenCalled();
  } finally {
    await act(async () => {
      finishCooldownRead?.(null);
      view.unmount();
    });
    storageMock.default.getItem.mockImplementation(originalGetItem ?? (async (key: unknown) =>
      storageMock.__values.get(String(key)) ?? null));
  }
});

test('lässt den Passwortlink trotz blockiertem Laden der Bestätigungswartezeit abschließen', async () => {
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
    default: {
      getItem: jest.Mock<(...args: unknown[]) => Promise<string | null>>;
    };
  };
  const originalGetItem = storageMock.default.getItem.getMockImplementation();
  let finishCooldownRead: ((value: string | null) => void) | undefined;
  storageMock.default.getItem.mockImplementation((key: unknown) => {
    if (String(key) === ACCOUNT_CONFIRMATION_RESEND_AVAILABLE_AT_KEY) {
      return new Promise((resolve) => {
        finishCooldownRead = resolve;
      });
    }
    return Promise.resolve(storageMock.__values.get(String(key)) ?? null);
  });

  let view: RenderedSettings | undefined;
  try {
    view = await render(<SettingsScreen />);
    await waitFor(() => {
      expect(view?.getByText('Bei CupCal anmelden')).toBeTruthy();
      expect(finishCooldownRead).toBeDefined();
    });

    const confirmationButton = view.getByTestId('resend-confirmation-button');
    expect(confirmationButton.props.accessibilityLabel).toBe('Bestätigungswartezeit wird geladen');
    expect(confirmationButton.props.accessibilityState).toMatchObject({
      disabled: true,
      busy: false,
    });

    await fireEvent.press(view.getByTestId('forgot-password-button'));
    await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
    await fireEvent.press(view.getByTestId('auth-submit-button'));

    expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
    expect(await view.findByTestId('auth-success-message')).toBeTruthy();
    expect(finishCooldownRead).toBeDefined();

    await fireEvent.press(view.getByTestId('auth-mode-toggle'));
    const confirmationButtonAfterRecovery = view.getByTestId('resend-confirmation-button');
    expect(confirmationButtonAfterRecovery.props.accessibilityLabel)
      .toBe('Bestätigungswartezeit wird geladen');
    expect(confirmationButtonAfterRecovery.props.accessibilityState).toMatchObject({
      disabled: true,
      busy: false,
    });

    await act(async () => {
      finishCooldownRead?.(null);
    });
    await waitFor(() => {
      expect(view?.getByTestId('resend-confirmation-button').props.accessibilityLabel)
        .toBe('Bestätigungslink erneut senden');
    });
    expect(view.getByTestId('resend-confirmation-button').props.accessibilityState)
      .toMatchObject({ disabled: false, busy: false });
  } finally {
    if (view) {
      await act(async () => {
        finishCooldownRead?.(null);
        view?.unmount();
      });
    }
    storageMock.default.getItem.mockImplementation(originalGetItem ?? (async (key: unknown) =>
      storageMock.__values.get(String(key)) ?? null));
  }
});

test('ignoriert eine verspätete Wartezeitantwort nach dem Schließen der Einstellungen', async () => {
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
    default: {
      getItem: jest.Mock<(...args: unknown[]) => Promise<string | null>>;
    };
  };
  const originalGetItem = storageMock.default.getItem.getMockImplementation();
  let finishCooldownRead: ((value: string | null) => void) | undefined;
  storageMock.default.getItem.mockImplementation((key: unknown) => {
    if (String(key) === ACCOUNT_CONFIRMATION_RESEND_AVAILABLE_AT_KEY) {
      return new Promise((resolve) => {
        finishCooldownRead = resolve;
      });
    }
    return Promise.resolve(storageMock.__values.get(String(key)) ?? null);
  });

  const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  let view: RenderedSettings | undefined;
  let isUnmounted = false;
  try {
    view = await render(<SettingsScreen />);
    await waitFor(() => {
      expect(view?.getByText('Bei CupCal anmelden')).toBeTruthy();
      expect(finishCooldownRead).toBeDefined();
    });
    expect(view.getByTestId('resend-confirmation-button').props.accessibilityLabel)
      .toBe('Bestätigungswartezeit wird geladen');

    await act(async () => {
      view?.unmount();
      isUnmounted = true;
    });
    await act(async () => {
      finishCooldownRead?.(String(Date.now() + 60_000));
    });

    expect(consoleError).not.toHaveBeenCalled();
  } finally {
    if (view && !isUnmounted) {
      await act(async () => {
        finishCooldownRead?.(null);
        view?.unmount();
      });
    } else {
      await act(async () => {
        finishCooldownRead?.(null);
      });
    }
    consoleError.mockRestore();
    storageMock.default.getItem.mockImplementation(originalGetItem ?? (async (key: unknown) =>
      storageMock.__values.get(String(key)) ?? null));
  }
});

test('erklärt fehlende lokale Wartezeit nach einem Lesefehler und lässt die Anfrage zu', async () => {
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
    default: { getItem: jest.Mock<(...args: unknown[]) => Promise<string | null>> };
  };
  storageMock.default.getItem.mockImplementation(async (key: unknown) => {
    const storageKey = String(key);
    if (storageKey === ACCOUNT_CONFIRMATION_RESEND_AVAILABLE_AT_KEY) {
      throw new Error('Wartezeit konnte nicht gelesen werden');
    }
    return storageMock.__values.get(storageKey) ?? null;
  });
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };

  const view = await openSettings();
  jest.useFakeTimers();

  try {
    const errorMessage = await view.findByTestId('auth-error-message');
    expect(errorMessage.props.children).toBe(
      'Die lokale Wartezeit konnte nicht geladen werden. Serverseitige Versandlimits gelten weiterhin.',
    );

    await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
    const button = view.getByTestId('resend-confirmation-button');
    expect(button.props.accessibilityState).toMatchObject({ disabled: false, busy: false });
    expect(button.props.accessibilityLabel).toBe('Bestätigungslink erneut senden');

    await fireEvent.press(button);

    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledWith(
      'test@example.invalid',
      'cupcal-test://auth/confirm',
    );
    expect(await view.findByText(
      'Wenn dein Konto noch nicht bestätigt ist, erhältst du in Kürze einen neuen Bestätigungslink.',
    )).toBeTruthy();
    await waitFor(() => {
      expect(button.props.accessibilityState).toMatchObject({ disabled: true, busy: false });
    });
  } finally {
    await act(async () => {
      view.unmount();
    });
    jest.useRealTimers();
    storageMock.default.getItem.mockImplementation(async (key: unknown) =>
      storageMock.__values.get(String(key)) ?? null);
  }
});

test('macht den asynchronen Wartezeitfehler auf Android als Warnung hörbar', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
    default: {
      getItem: {
        getMockImplementation: () => ((key: unknown) => Promise<string | null>) | undefined;
        mockImplementation: (implementation: (key: unknown) => Promise<string | null>) => unknown;
      };
    };
  };
  const originalGetItem = storageMock.default.getItem.getMockImplementation();
  storageMock.default.getItem.mockImplementation(async (key: unknown) => {
    const storageKey = String(key);
    if (storageKey === ACCOUNT_CONFIRMATION_RESEND_AVAILABLE_AT_KEY) {
      throw new Error('Wartezeit konnte nicht gelesen werden');
    }
    return storageMock.__values.get(storageKey) ?? null;
  });
  sendAccessibilityFocus.mockClear();
  const view = await render(<SettingsScreen />);

  try {
    const errorMessage = await view.findByTestId('auth-error-message');
    expect(errorMessage.props.accessible).toBe(true);
    expect(errorMessage.props.accessibilityRole).toBe('alert');
    expect(errorMessage.props.accessibilityLiveRegion).toBe('assertive');
    expect(errorMessage.props.children).toBe(
      'Die lokale Wartezeit konnte nicht geladen werden. Serverseitige Versandlimits gelten weiterhin.',
    );
    expect(sendAccessibilityFocus).not.toHaveBeenCalled();
  } finally {
    await act(async () => {
      view.unmount();
    });
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    storageMock.default.getItem.mockImplementation(originalGetItem ?? (async (key: unknown) =>
      storageMock.__values.get(String(key)) ?? null));
  }
});

test('erklärt Serverlimits auch bei fehlender lokaler Wartezeit für eine offene Registrierung', async () => {
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
    default: {
      getItem: {
        getMockImplementation: () => ((key: unknown) => Promise<string | null>) | undefined;
        mockImplementation: (implementation: (key: unknown) => Promise<string | null>) => unknown;
      };
    };
  };
  const originalGetItem = storageMock.default.getItem.getMockImplementation();
  let rejectCooldownRead: ((error: Error) => void) | undefined;
  storageMock.default.getItem.mockImplementation((key: unknown) => {
    if (String(key) === ACCOUNT_CONFIRMATION_RESEND_AVAILABLE_AT_KEY) {
      return new Promise((_resolve, reject) => {
        rejectCooldownRead = reject;
      });
    }
    return Promise.resolve(storageMock.__values.get(String(key)) ?? null);
  });
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const view = await render(<SettingsScreen />);
  await waitFor(() => expect(rejectCooldownRead).toBeDefined());

  try {
    await waitFor(() => {
      expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');
    });
    await fireEvent.press(view.getByTestId('auth-mode-toggle'));
    await enterCredentials(view);
    await fireEvent.press(view.getByTestId('auth-submit-button'));
    const resendButton = await view.findByTestId('registration-resend-confirmation-button');

    await act(async () => {
      rejectCooldownRead?.(new Error('Wartezeit konnte nicht gelesen werden'));
    });

    expect(await view.findByText(
      'Die lokale Wartezeit konnte nicht geladen werden. Serverseitige Versandlimits gelten weiterhin.',
    )).toBeTruthy();
    expect(view.getByTestId('auth-success-message').props.children).toBe(
      'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
    );
    expect(resendButton.props.accessibilityState).toMatchObject({ disabled: false, busy: false });
    expect(resendButton.props.accessibilityLabel).toBe('Bestätigungslink erneut senden');

    jest.useFakeTimers();
    await fireEvent.press(resendButton);
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledWith(
      'test@example.invalid',
      'cupcal-test://auth/confirm',
    );
    expect(resendButton.props.accessibilityState).toMatchObject({ disabled: true, busy: false });
    expect(resendButton.props.accessibilityLabel).toMatch(
      /^Bestätigungslink erneut senden\. Gesperrt\. Noch \d+ Sekunden Wartezeit\.$/,
    );
  } finally {
    await act(async () => {
      rejectCooldownRead?.(new Error('Wartezeit konnte nicht gelesen werden'));
      view.unmount();
    });
    jest.useRealTimers();
    storageMock.default.getItem.mockImplementation(originalGetItem ?? (async (key: unknown) =>
      storageMock.__values.get(String(key)) ?? null));
  }
});

test('zeigt und sendet im Kontobereich die bereinigte Bestätigungsadresse', async () => {
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const view = await openSettings();
  await fireEvent.changeText(view.getByTestId('auth-email-input'), ' test@example.invalid ');

  expect(view.getByTestId('confirmation-resend-recipient').props.children).toEqual([
    'Der Bestätigungslink wird an ',
    'test@example.invalid',
    ' gesendet.',
  ]);

  await fireEvent.press(view.getByTestId('resend-confirmation-button'));

  expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledWith(
    'test@example.invalid',
    'cupcal-test://auth/confirm',
  );
  expect(await view.findByText(
    'Wenn dein Konto noch nicht bestätigt ist, erhältst du in Kürze einen neuen Bestätigungslink.',
  )).toBeTruthy();
});

test.each([
  ['leerer', ''],
  ['nur aus Leerzeichen bestehender', '   '],
])('fordert ohne %s Eingabe keinen Bestätigungslink an', async (_case, email) => {
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const view = await openSettings();
  await fireEvent.changeText(view.getByTestId('auth-email-input'), email);

  const resendButton = view.getByTestId('resend-confirmation-button');
  expect(resendButton.props.accessibilityState).toMatchObject({ disabled: true });
  expect(resendButton.props.accessibilityLabel).toBe(
    'Gib zuerst eine E-Mail-Adresse ein, um den Bestätigungslink erneut zu senden',
  );
  expect(view.getByText('Zuerst E-Mail-Adresse eingeben')).toBeTruthy();

  await fireEvent.press(resendButton);

  expect(mockedSupabase.requestEmailConfirmation).not.toHaveBeenCalled();
});

test('macht den gesperrten Bestätigungsversand auf Android verständlich', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };

  try {
    const view = await openSettings();
    const resendButton = view.getByTestId('resend-confirmation-button');

    expect(view.getByTestId('auth-email-input').props.value).toBe('');
    expect(resendButton.props.accessibilityRole).toBe('button');
    expect(resendButton.props.accessibilityLabel).toBe(
      'Gib zuerst eine E-Mail-Adresse ein, um den Bestätigungslink erneut zu senden',
    );
    expect(resendButton.props.accessibilityState).toMatchObject({
      disabled: true,
      busy: false,
    });
    expect(within(resendButton).getByText('Zuerst E-Mail-Adresse eingeben')).toBeTruthy();

    await fireEvent.press(resendButton);
    expect(mockedSupabase.requestEmailConfirmation).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test('zeigt den Adresshinweis bei 200 Prozent Schrift auf kleinem Display vollständig und erreichbar', async () => {
  const compactDimensions = { width: 320, height: 480, scale: 1, fontScale: 2 };
  Dimensions.set({
    window: compactDimensions,
    screen: compactDimensions,
  });

  const view = await openSettings();
  const scrollView = view.getByTestId('settings-scroll-view');
  const compactScreen = within(scrollView);
  const emailInput = compactScreen.getByTestId('auth-email-input');
  const resendButton = compactScreen.getByTestId('resend-confirmation-button');
  const hint = within(resendButton).getByText('Zuerst E-Mail-Adresse eingeben');

  expect(Dimensions.get('window')).toMatchObject({ width: 320, height: 480, fontScale: 2 });
  expect(emailInput.props.value).toBe('');
  expect(scrollView.props.scrollEnabled).toBe(true);
  expect(resendButton.props.accessibilityRole).toBe('button');
  expect(resendButton.props.accessibilityState).toMatchObject({ disabled: true });
  expect(resendButton.props.accessibilityLabel).toBe(
    'Gib zuerst eine E-Mail-Adresse ein, um den Bestätigungslink erneut zu senden',
  );
  expect(hint.props.allowFontScaling).not.toBe(false);
  expect(hint.props.numberOfLines).toBeUndefined();
  expect(hint.props.ellipsizeMode).toBeUndefined();
  expect(StyleSheet.flatten(resendButton.props.style).minHeight).toBeGreaterThanOrEqual(40);
});

test('zeigt einen Fehler beim erneuten Anfordern des Bestätigungslinks', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const normalizedEmail = 'test@example.invalid';
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  mockedSupabase.requestEmailConfirmation.mockImplementationOnce(async () => {
    throw Object.assign(new Error('Too many requests'), {
      code: 'over_email_send_rate_limit',
      status: 429,
    });
  });
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
  };
  let view: Awaited<ReturnType<typeof render>> | undefined;
  try {
    view = await openSettings();
    await fireEvent.changeText(view.getByTestId('auth-email-input'), `  ${normalizedEmail}  `);

    await fireEvent.press(view.getByTestId('resend-confirmation-button'));

    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenNthCalledWith(
      1,
      normalizedEmail,
      'cupcal-test://auth/confirm',
    );
    const errorMessage = await view.findByTestId('auth-error-message');
    expect(errorMessage.props.accessibilityRole).toBe('alert');
    expect(errorMessage.props.children).toBe(
      'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.',
    );
    expect(view.queryByTestId('auth-success-message')).toBeNull();
    expect(view.queryByTestId('confirmation-resend-cooldown-status')).toBeNull();
    expect(view.queryByText(/Erneut senden in \d+ Sekunden/)).toBeNull();
    expect(storageMock.__values.has(ACCOUNT_CONFIRMATION_RESEND_AVAILABLE_AT_KEY)).toBe(false);
    expect(view.getByTestId('confirmation-resend-recipient').props.children).toEqual([
      'Der Bestätigungslink wird an ',
      normalizedEmail,
      ' gesendet.',
    ]);
    const resendButton = view.getByTestId('resend-confirmation-button');
    expect(resendButton.props.accessibilityState).toMatchObject({ disabled: false, busy: false });
    expect(resendButton.props.accessibilityLabel).toBe('Bestätigungslink erneut senden');

    await fireEvent.press(resendButton);

    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(2);
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenLastCalledWith(
      normalizedEmail,
      'cupcal-test://auth/confirm',
    );
    expect(await view.findByText(
      'Wenn dein Konto noch nicht bestätigt ist, erhältst du in Kürze einen neuen Bestätigungslink.',
    )).toBeTruthy();
  } finally {
    if (view) {
      await act(async () => view!.unmount());
    }
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test('sperrt den Android-Bestätigungslinkversand bis Retry-After abgelaufen ist', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const retryAfterSeconds = 5;
  const email = 'test@example.invalid';
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
  };
  mockedSupabase.requestEmailConfirmation
    .mockImplementationOnce(async () => {
      throw Object.assign(new Error('Too many requests'), {
        code: 'over_email_send_rate_limit',
        status: 429,
        retryAfter: retryAfterSeconds,
      });
    })
    .mockImplementationOnce(async () => {});
  let view: Awaited<ReturnType<typeof render>> | undefined;

  try {
    view = await openSettings();
    await fireEvent.changeText(view.getByTestId('auth-email-input'), email);
    const resendButton = view.getByTestId('resend-confirmation-button');
    jest.useFakeTimers();

    await fireEvent.press(resendButton);

    const errorMessage = await view.findByTestId('auth-error-message');
    expect(errorMessage.props.children).toBe(
      'Zu viele Versuche in kurzer Zeit. Bitte warte noch 5 Sekunden und versuche es dann erneut.',
    );
    expect(resendButton.props.accessibilityState).toEqual({ disabled: true, busy: false });
    expect(resendButton.props.accessibilityLabel)
      .toBe('Bestätigungslink erneut senden. Gesperrt. Noch 5 Sekunden Wartezeit.');
    expect(view.getByText('Erneut senden in 5 Sekunden')).toBeTruthy();
    expect(view.getByTestId('auth-email-input').props.value).toBe(email);
    const availableAt = Number(storageMock.__values.get(ACCOUNT_CONFIRMATION_RESEND_AVAILABLE_AT_KEY));
    expect(availableAt - Date.now()).toBe(retryAfterSeconds * 1000);

    await fireEvent.press(resendButton);
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(1);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(3000);
    });
    expect(view.getByText('Erneut senden in 2 Sekunden')).toBeTruthy();
    expect(resendButton.props.accessibilityState).toEqual({ disabled: true, busy: false });
    await fireEvent.press(resendButton);
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(1);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(2000);
    });
    await waitFor(() => {
      expect(resendButton.props.accessibilityState).toEqual({ disabled: false, busy: false });
    });
    expect(view.getByTestId('confirmation-resend-cooldown-status').props.children).toBe(
      'Die Wartezeit ist vorbei. Du kannst jetzt einen neuen Bestätigungslink anfordern.',
    );
    expect(view.queryByTestId('auth-error-message')).toBeNull();

    await fireEvent.press(resendButton);

    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(2);
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenLastCalledWith(
      email,
      'cupcal-test://auth/confirm',
    );
    expect(await view.findByText(
      'Wenn dein Konto noch nicht bestätigt ist, erhältst du in Kürze einen neuen Bestätigungslink.',
    )).toBeTruthy();
  } finally {
    if (view) {
      await act(async () => view!.unmount());
    }
    jest.useRealTimers();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test('sendet bei synchronen Mehrfachklicks nur eine Bestätigung und erlaubt den Versuch nach der Wartezeit', async () => {
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const pendingConfirmations: Array<() => void> = [];
  mockedSupabase.requestEmailConfirmation.mockImplementation(
    () => new Promise<void>((resolve) => {
      pendingConfirmations.push(resolve);
    }),
  );
  const view = await openSettings();
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
  const resendButton = view.getByTestId('resend-confirmation-button');
  jest.useFakeTimers();
  const target = {};

  try {
    await act(async () => {
      const click = resendButton.props.onClick as (event: {
        currentTarget: object;
        target: object;
      }) => void;
      click({ currentTarget: target, target });
      click({ currentTarget: target, target });
      click({ currentTarget: target, target });
    });

    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(1);
    expect(pendingConfirmations).toHaveLength(1);
    expect(resendButton.props.accessibilityState).toEqual({
      disabled: true,
      busy: true,
    });
    expect(resendButton.props.accessibilityLabel).toBe('Bestätigungslink wird gesendet');

    await act(async () => pendingConfirmations[0]!());
    expect(view.getByTestId('auth-success-message')).toBeTruthy();
    expect(resendButton.props.accessibilityState).toMatchObject({
      disabled: true,
      busy: false,
    });
    expect(resendButton.props.accessibilityLabel).toMatch(
      /^Bestätigungslink erneut senden\. Gesperrt\. Noch \d+ Sekunden Wartezeit\.$/,
    );
    await fireEvent.press(resendButton);
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(1);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS * 1000);
    });
    expect(resendButton.props.accessibilityState).toMatchObject({
      disabled: false,
      busy: false,
    });
    await fireEvent.press(resendButton);
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(2);
    expect(pendingConfirmations).toHaveLength(2);

    await act(async () => pendingConfirmations[1]!());
    expect(view.getByTestId('auth-success-message')).toBeTruthy();
    expect(resendButton.props.accessibilityState).toMatchObject({
      disabled: true,
      busy: false,
    });
  } finally {
    await act(async () => view.unmount());
    jest.useRealTimers();
  }
});

test('sendet aus der Registrierungsbestätigung bei synchronen Mehrfachklicks nur einen Link', async () => {
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  let finishConfirmation!: () => void;
  mockedSupabase.requestEmailConfirmation.mockImplementation(
    () => new Promise<void>((resolve) => {
      finishConfirmation = resolve;
    }),
  );
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await enterCredentials(view);
  await fireEvent.press(view.getByTestId('auth-submit-button'));
  const resendButton = await view.findByTestId('registration-resend-confirmation-button');
  const target = {};
  await act(async () => {
    const click = resendButton.props.onClick as (event: {
      currentTarget: object;
      target: object;
    }) => void;
    click({ currentTarget: target, target });
    click({ currentTarget: target, target });
    click({ currentTarget: target, target });
  });

  expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(1);
  expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledWith(
    'test@example.invalid',
    'cupcal-test://auth/confirm',
  );
  await act(async () => finishConfirmation());
  expect(await view.findByText(
    'Wenn dein Konto noch nicht bestätigt ist, erhältst du in Kürze einen neuen Bestätigungslink.',
  )).toBeTruthy();
});

test.each(['ios', 'android'] as const)(
  'meldet über die Einstellungsseite auf %s ab und kündigt den Status nur einmal an',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    try {
      auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
      const view = await render(<SettingsScreen />);
      expect(await view.findByText('test@example.invalid')).toBeTruthy();
      announceForAccessibility.mockClear();

      await fireEvent.press(view.getByTestId('sign-out-button'));

      const successMessage = await view.findByTestId('auth-success-message');
      expect(successMessage.props.children).toBe('Du bist abgemeldet.');
      expect(successMessage.props.accessibilityRole).toBe('text');
      expect(successMessage.props.accessibilityLiveRegion).toBe('none');
      expect(view.getByText('Bei CupCal anmelden')).toBeTruthy();
      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenCalledTimes(2);
        expect(announceForAccessibility).toHaveBeenNthCalledWith(
          1,
          'Abmeldung läuft. Bitte warten.',
        );
        expect(announceForAccessibility).toHaveBeenNthCalledWith(
          2,
          'Abgemeldet. Bei CupCal anmelden.',
        );
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
        expect(view.getByTestId('account-session-status').props.accessibilityLiveRegion)
          .toBe('polite');
      }
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('zeigt nach Wiederherstellung einer gespeicherten Sitzung das angemeldete Konto', async () => {
  auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
  const view = await render(<SettingsScreen />);

  expect(await view.findByText('Angemeldet')).toBeTruthy();
  expect(view.getByText('test@example.invalid')).toBeTruthy();
  expect(view.getByTestId('sign-out-button')).toBeTruthy();
});

test('behält beim Start den Kontostatus nach einem Refresh-Ausfall und zeigt die spätere Erneuerung', async () => {
  // Supabase liefert nach einem fehlgeschlagenen vorzeitigen Refresh weiterhin
  // die lokal gespeicherte Sitzung, solange deren Zugriffstoken noch gültig ist.
  auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
  const view = await render(<SettingsScreen />);

  expect(await view.findByTestId('account-session-status')).toMatchObject({
    props: { children: 'Angemeldet' },
  });
  expect(view.getByText('test@example.invalid')).toBeTruthy();
  expect(view.queryByTestId('auth-error-message')).toBeNull();

  const renewedSession = {
    ...testSession,
    access_token: 'recovered-access-token',
    refresh_token: 'recovered-refresh-token',
  };
  await act(async () => mockSupabase.__emitAuthStateChange('TOKEN_REFRESHED', renewedSession));

  expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
  expect(view.getByText('test@example.invalid')).toBeTruthy();
  expect(view.getByTestId('sign-out-button')).toBeTruthy();
  expect(view.queryByTestId('auth-error-message')).toBeNull();
});

test('zeigt bei einer beschädigten gespeicherten Sitzung sicher den Anmeldezustand', async () => {
  auth.getSession.mockResolvedValue({
    data: { session: null },
    error: new Error('corrupted stored session'),
  });
  const view = await render(<SettingsScreen />);

  const status = await view.findByTestId('account-session-status');
  expect(status.props.children).toBe('Bei CupCal anmelden');
  expect(view.getByTestId('auth-error-message').props.children).toBe(
    'Die Sitzung konnte nicht geladen werden. Bitte melde dich erneut an.',
  );
  expect(view.queryByTestId('sign-out-button')).toBeNull();
  expect(view.queryByText('Turniertermine importieren')).toBeNull();
});

test('behält eine bestätigte Anmeldung bei verspäteter leerer Sitzungswiederherstellung', async () => {
  let finishSessionCheck!: (
    result: { data: { session: typeof testSession | null }; error: null },
  ) => void;
  auth.getSession.mockImplementation(
    () => new Promise((resolve) => {
      finishSessionCheck = resolve;
    }),
  );
  const view = await render(<SettingsScreen />);
  await waitFor(() => expect(finishSessionCheck).toBeDefined());

  const confirmedSession = {
    ...testSession,
    user: {
      ...testSession.user,
      email_confirmed_at: '2026-11-14T12:00:00.000Z',
    },
  };
  await act(async () => mockSupabase.__emitAuthStateChange('SIGNED_IN', confirmedSession));

  expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
  expect(view.getByText('test@example.invalid')).toBeTruthy();
  expect(view.getByTestId('sign-out-button')).toBeTruthy();
  expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
  expect(view.queryByTestId('resend-confirmation-button')).toBeNull();

  await act(async () => {
    finishSessionCheck({ data: { session: null }, error: null });
  });

  expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
  expect(view.getByText('test@example.invalid')).toBeTruthy();
  expect(view.getByTestId('sign-out-button')).toBeTruthy();
  expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
  expect(view.queryByTestId('resend-confirmation-button')).toBeNull();
  expect(view.queryByTestId('confirmation-resend-recipient')).toBeNull();
});

test('bleibt abgemeldet, wenn nach SIGNED_OUT eine gespeicherte Sitzung verspätet eintrifft', async () => {
  let finishSessionCheck!: (
    result: { data: { session: typeof testSession | null }; error: null },
  ) => void;
  auth.getSession.mockImplementation(
    () => new Promise((resolve) => {
      finishSessionCheck = resolve;
    }),
  );
  const view = await render(<SettingsScreen />);
  await waitFor(() => expect(finishSessionCheck).toBeDefined());

  await act(async () => {
    mockSupabase.__emitAuthStateChange('SIGNED_OUT', null);
  });
  expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');

  await act(async () => {
    finishSessionCheck({ data: { session: testSession }, error: null });
  });

  expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');
  expect(view.queryByText('test@example.invalid')).toBeNull();
  expect(view.queryByTestId('sign-out-button')).toBeNull();
  expect(view.queryByText('Turniertermine importieren')).toBeNull();
});

test('ignoriert ein spätes Anmeldeereignis nach dem Verlassen der Einstellungen', async () => {
  const originalPlatformOS = Platform.OS;
  let finishSessionCheck!: (
    result: { data: { session: typeof testSession | null }; error: null },
  ) => void;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  auth.getSession.mockImplementation(
    () => new Promise((resolve) => {
      finishSessionCheck = resolve;
    }),
  );

  try {
    const view = await render(<SettingsScreen />);
    await waitFor(() => expect(finishSessionCheck).toBeDefined());

    await act(async () => {
      await view.unmount();
    });
    announceForAccessibility.mockClear();

    await act(async () => {
      mockSupabase.__emitAuthStateChange('SIGNED_IN', testSession);
      finishSessionCheck({ data: { session: testSession }, error: null });
    });

    expect(announceForAccessibility).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test('stellt eine verspätet geladene Bestätigungsadresse nach Sitzungsstart nicht wieder her', async () => {
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
    default: { getItem: jest.Mock };
  };
  storageMock.__values.set(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY, 'old@example.invalid');

  let finishSessionCheck!: (
    result: { data: { session: typeof testSession | null }; error: null },
  ) => void;
  auth.getSession.mockImplementation(
    () => new Promise((resolve) => {
      finishSessionCheck = resolve;
    }),
  );

  let finishPendingEmailLoad!: (value: string | null) => void;
  storageMock.default.getItem.mockImplementation((...args: unknown[]) => {
    const key = String(args[0] ?? '');
    if (key === PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY) {
      return new Promise((resolve) => {
        finishPendingEmailLoad = resolve;
      });
    }
    return Promise.resolve(storageMock.__values.get(key) ?? null);
  });

  const view = await render(<SettingsScreen />);
  await waitFor(() => expect(finishSessionCheck).toBeDefined());
  await act(async () => finishSessionCheck({ data: { session: null }, error: null }));
  await waitFor(() => expect(finishPendingEmailLoad).toBeDefined());

  const confirmedSession = {
    ...testSession,
    user: {
      ...testSession.user,
      email_confirmed_at: '2026-11-14T12:00:00.000Z',
    },
  };
  announceForAccessibility.mockClear();
  await act(async () => {
    mockSupabase.__emitAuthStateChange('SIGNED_IN', confirmedSession);
    finishPendingEmailLoad('old@example.invalid');
  });
  storageMock.default.getItem.mockImplementation(async (...args) => {
    const key = String(args[0] ?? '');
    return storageMock.__values.get(key) ?? null;
  });

  await waitFor(() => {
    expect(storageMock.__values.has(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY)).toBe(false);
  });
  expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
  expect(view.queryByTestId('registration-resend-confirmation-button')).toBeNull();
  expect(view.queryByTestId('confirmation-resend-recipient')).toBeNull();
  expect(view.queryByText(
    'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
  )).toBeNull();
  expect(announceForAccessibility).not.toHaveBeenCalledWith(
    expect.stringContaining('old@example.invalid'),
  );
});

test.each([
  ['ios', 'angemeldete', testSession, 'Angemeldet'],
  ['ios', 'abgemeldete', null, 'Bei CupCal anmelden'],
  ['android', 'angemeldete', testSession, 'Angemeldet'],
  ['android', 'abgemeldete', null, 'Bei CupCal anmelden'],
] as const)(
  'macht den Prüfhinweis und die %s-%s Sitzung hörbar',
  async (platform, _name, session, finalStatus) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    let finishSessionCheck!: (result: { data: { session: typeof testSession | null }; error: null }) => void;
    auth.getSession.mockImplementation(
      () => new Promise((resolve) => {
        finishSessionCheck = resolve;
      }),
    );

    try {
      const view = await render(<SettingsScreen />);
      const loadingStatus = view.getByTestId('account-session-status');
      expect(loadingStatus.props.accessible).toBe(true);
      expect(loadingStatus.props.accessibilityRole).toBe('text');
      expect(loadingStatus.props.accessibilityLiveRegion).toBe(
        platform === 'android' ? 'polite' : 'none',
      );
      expect(loadingStatus.props.children).toBe('Sitzung wird geprüft …');
      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenCalledTimes(1);
        expect(announceForAccessibility).toHaveBeenCalledWith('Sitzung wird geprüft …');
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
      }

      await act(async () => finishSessionCheck({ data: { session }, error: null }));

      const resolvedStatus = await view.findByTestId('account-session-status');
      expect(resolvedStatus.props.children).toBe(finalStatus);
      expect(resolvedStatus.props.accessible).toBe(true);
      expect(resolvedStatus.props.accessibilityRole)
        .toBe(finalStatus === 'Bei CupCal anmelden' ? 'header' : 'text');
      expect(resolvedStatus.props.accessibilityLiveRegion).toBe(
        platform === 'android' ? 'polite' : 'none',
      );
      if (session) {
        expect(resolvedStatus.props.accessibilityLabel).toBe('Angemeldet. test@example.invalid');
        expect(view.getByText('test@example.invalid')).toBeTruthy();
      }
      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenCalledTimes(2);
        expect(announceForAccessibility).toHaveBeenLastCalledWith(
          session ? 'Angemeldet. test@example.invalid' : 'Abgemeldet. Bei CupCal anmelden.',
        );
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
      }
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each(['ios', 'android'] as const)(
  'kündigt spätere Sitzungswechsel bei aktivem Kontobereich auf %s genau einmal an',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    try {
      auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
      const view = await render(<SettingsScreen />);
      await waitFor(() => {
        expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');
      });
      announceForAccessibility.mockClear();
      sendAccessibilityFocus.mockClear();

      await act(async () => mockSupabase.__emitAuthStateChange('SIGNED_IN', testSession));

      const signedInStatus = view.getByTestId('account-session-status');
      expect(signedInStatus.props.children).toBe('Angemeldet');
      expect(signedInStatus.props.accessible).toBe(true);
      expect(signedInStatus.props.accessibilityRole).toBe('text');
      expect(signedInStatus.props.accessibilityLiveRegion).toBe(
        platform === 'android' ? 'polite' : 'none',
      );
      expect(view.getByText('test@example.invalid')).toBeTruthy();

      await act(async () => mockSupabase.__emitAuthStateChange('SIGNED_OUT', null));

      const signedOutStatus = view.getByTestId('account-session-status');
      expect(signedOutStatus.props.children).toBe('Bei CupCal anmelden');
      expect(signedOutStatus.props.accessible).toBe(true);
      expect(signedOutStatus.props.accessibilityRole).toBe('header');
      expect(signedOutStatus.props.accessibilityLiveRegion).toBe(
        platform === 'android' ? 'polite' : 'none',
      );
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();
      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenCalledTimes(2);
        expect(announceForAccessibility).toHaveBeenNthCalledWith(
          1,
          'Angemeldet. test@example.invalid',
        );
        expect(announceForAccessibility).toHaveBeenNthCalledWith(
          2,
          'Abgemeldet. Bei CupCal anmelden.',
        );
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
      }

      await act(async () => mockSupabase.__emitAuthStateChange('SIGNED_OUT', null));

      const repeatedSignedOutStatus = view.getByTestId('account-session-status');
      expect(repeatedSignedOutStatus.props.children).toBe('Bei CupCal anmelden');
      expect(repeatedSignedOutStatus.props.accessible).toBe(true);
      expect(repeatedSignedOutStatus.props.accessibilityRole).toBe('header');
      expect(repeatedSignedOutStatus.props.accessibilityLiveRegion).toBe(
        platform === 'android' ? 'polite' : 'none',
      );
      expect(view.getByText('Bei CupCal anmelden')).toBeTruthy();
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();
      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenCalledTimes(2);
        expect(announceForAccessibility).toHaveBeenNthCalledWith(
          2,
          'Abgemeldet. Bei CupCal anmelden.',
        );
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
      }
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('stellt nach dem Android-App-Neustart den Kontostatus ohne veraltete oder doppelte Ausgabe wieder her', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  let finishSessionCheck!: (
    result: { data: { session: typeof testSession | null }; error: null },
  ) => void;
  auth.getSession.mockImplementation(
    () => new Promise((resolve) => {
      finishSessionCheck = resolve;
    }),
  );
  announceForAccessibility.mockClear();

  try {
    const view = await render(<SettingsScreen />);
    await waitFor(() => expect(finishSessionCheck).toBeDefined());
    const loadingStatus = view.getByTestId('account-session-status');
    expect(loadingStatus.props.accessible).toBe(true);
    expect(loadingStatus.props.accessibilityLiveRegion).toBe('polite');
    expect(loadingStatus.props.children).toBe('Sitzung wird geprüft …');

    await act(async () => {
      finishSessionCheck({ data: { session: testSession }, error: null });
    });

    const restoredStatus = await view.findByTestId('account-session-status');
    expect(restoredStatus.props.accessible).toBe(true);
    expect(restoredStatus.props.accessibilityRole).toBe('text');
    expect(restoredStatus.props.accessibilityLiveRegion).toBe('polite');
    expect(restoredStatus.props.accessibilityLabel).toBe('Angemeldet. test@example.invalid');
    expect(view.getByText('test@example.invalid')).toBeTruthy();

    const refreshedSession = {
      ...testSession,
      access_token: 'restart-restored-refresh-token',
      expires_in: 7200,
    };
    await act(async () => {
      mockSupabase.__emitAuthStateChange('TOKEN_REFRESHED', refreshedSession);
      mockSupabase.__emitAuthStateChange('SIGNED_IN', refreshedSession);
    });

    const finalStatus = view.getByTestId('account-session-status');
    expect(finalStatus.props.accessibilityLabel).toBe('Angemeldet. test@example.invalid');
    expect(finalStatus.props.accessibilityLiveRegion).toBe('polite');
    expect(view.getByText('test@example.invalid')).toBeTruthy();
    expect(announceForAccessibility).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test.each(['ios', 'android'] as const)(
  'unterdrückt Statusansagen auf dem verborgenen Info-Tab und zeigt nach der Rückkehr den aktuellen Status auf %s',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    mockIsSettingsFocused = false;
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null });

    try {
      const view = await render(<SettingsScreen />);
      await waitFor(() => {
        expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');
      });
      expect(view.getByTestId('account-session-status').props.accessibilityLiveRegion).toBe('none');
      announceForAccessibility.mockClear();
      sendAccessibilityFocus.mockClear();

      await act(async () => mockSupabase.__emitAuthStateChange('SIGNED_IN', testSession));

      const hiddenStatus = view.getByTestId('account-session-status');
      expect(hiddenStatus.props.children).toBe('Angemeldet');
      expect(hiddenStatus.props.accessibilityLabel).toBe('Angemeldet. test@example.invalid');
      expect(hiddenStatus.props.accessibilityLiveRegion).toBe('none');
      expect(announceForAccessibility).not.toHaveBeenCalled();
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();

      mockIsSettingsFocused = true;
      await act(async () => {
        view.rerender(<SettingsScreen />);
      });

      const currentStatus = view.getByTestId('account-session-status');
      expect(currentStatus.props.children).toBe('Angemeldet');
      expect(currentStatus.props.accessibilityLabel).toBe('Angemeldet. test@example.invalid');
      expect(currentStatus.props.accessibilityLiveRegion)
        .toBe(platform === 'android' ? 'polite' : 'none');
      expect(view.getByText('test@example.invalid')).toBeTruthy();
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();
      if (platform === 'ios') {
        await waitFor(() => {
          expect(announceForAccessibility).toHaveBeenCalledTimes(1);
          expect(announceForAccessibility).toHaveBeenCalledWith('Angemeldet. test@example.invalid');
        });
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
      }
    } finally {
      mockIsSettingsFocused = true;
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('kündigt auf iOS echte Sitzungswechsel an, aber keine Token-Erneuerung oder doppelte Anmeldung', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });

  try {
    auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
    const view = await render(<SettingsScreen />);
    await waitFor(() => {
      expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
    });
    announceForAccessibility.mockClear();

    const refreshedSession = {
      ...testSession,
      access_token: 'refreshed-fake-token',
      expires_in: 7200,
    };
    await act(async () => mockSupabase.__emitAuthStateChange('TOKEN_REFRESHED', refreshedSession));
    expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
    expect(announceForAccessibility).not.toHaveBeenCalled();

    await act(async () => mockSupabase.__emitAuthStateChange('SIGNED_OUT', null));
    expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');
    expect(announceForAccessibility).toHaveBeenCalledTimes(1);
    expect(announceForAccessibility).toHaveBeenLastCalledWith('Abgemeldet. Bei CupCal anmelden.');

    await act(async () => mockSupabase.__emitAuthStateChange('SIGNED_IN', testSession));
    expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
    expect(announceForAccessibility).toHaveBeenCalledTimes(2);
    expect(announceForAccessibility).toHaveBeenLastCalledWith(
      'Angemeldet. test@example.invalid',
    );

    const duplicateSignInSession = {
      ...testSession,
      access_token: 'another-refreshed-fake-token',
      expires_in: 10800,
    };
    await act(async () => mockSupabase.__emitAuthStateChange('SIGNED_IN', duplicateSignInSession));

    const status = view.getByTestId('account-session-status');
    expect(status.props.children).toBe('Angemeldet');
    expect(status.props.accessible).toBe(true);
    expect(status.props.accessibilityRole).toBe('text');
    expect(status.props.accessibilityLiveRegion).toBe('none');
    expect(status.props.accessibilityLabel).toBe('Angemeldet. test@example.invalid');
    expect(view.getByText('test@example.invalid')).toBeTruthy();
    expect(announceForAccessibility).toHaveBeenCalledTimes(2);
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test.each(['ios', 'android'] as const)(
  'macht einen direkten Kontowechsel auf %s mit der neuen Adresse zugänglich',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    try {
      auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
      const view = await render(<SettingsScreen />);
      await waitFor(() => {
        expect(view.getByTestId('account-session-status').props.accessibilityLabel)
          .toBe('Angemeldet. test@example.invalid');
      });
      announceForAccessibility.mockClear();

      const nextAccount = {
        ...testSession,
        user: { id: 'second-user', email: 'second@example.invalid' },
      };
      await act(async () => mockSupabase.__emitAuthStateChange('SIGNED_IN', nextAccount));

      const status = view.getByTestId('account-session-status');
      expect(status.props.children).toBe('Angemeldet');
      expect(status.props.accessible).toBe(true);
      expect(status.props.accessibilityRole).toBe('text');
      expect(status.props.accessibilityLiveRegion).toBe(
        platform === 'android' ? 'polite' : 'none',
      );
      expect(status.props.accessibilityLabel).toBe('Angemeldet. second@example.invalid');
      expect(view.getByText('second@example.invalid')).toBeTruthy();
      expect(view.queryByText('test@example.invalid')).toBeNull();

      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenCalledTimes(1);
        expect(announceForAccessibility).toHaveBeenCalledWith(
          'Angemeldet. second@example.invalid',
        );
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
      }
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each(['ios', 'android'] as const)(
  'kündigt bei schnellem Kontowechsel auf %s nur den letzten Status an',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    try {
      auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
      const view = await render(<SettingsScreen />);
      await waitFor(() => {
        expect(view.getByTestId('account-session-status').props.accessibilityLabel)
          .toBe('Angemeldet. test@example.invalid');
      });
      announceForAccessibility.mockClear();

      const intermediateAccount = {
        ...testSession,
        user: { id: 'intermediate-user', email: 'intermediate@example.invalid' },
      };
      const finalAccount = {
        ...testSession,
        user: { id: 'final-user', email: 'final@example.invalid' },
      };

      await act(async () => {
        mockSupabase.__emitAuthStateChange('SIGNED_IN', intermediateAccount);
        mockSupabase.__emitAuthStateChange('SIGNED_IN', finalAccount);
      });

      const status = view.getByTestId('account-session-status');
      expect(status.props.accessibilityLabel).toBe('Angemeldet. final@example.invalid');
      expect(status.props.accessibilityLiveRegion).toBe(
        platform === 'android' ? 'polite' : 'none',
      );
      expect(view.getByText('final@example.invalid')).toBeTruthy();
      expect(view.queryByText('intermediate@example.invalid')).toBeNull();
      expect(view.queryByText('test@example.invalid')).toBeNull();

      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenCalledTimes(1);
        expect(announceForAccessibility).toHaveBeenCalledWith(
          'Angemeldet. final@example.invalid',
        );
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
      }
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('aktualisiert bei gleicher Nutzer-ID die Statusadresse und sagt sie auf iOS einmal an', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });

  try {
    auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
    const view = await render(<SettingsScreen />);
    await waitFor(() => {
      expect(view.getByTestId('account-session-status').props.accessibilityLabel)
        .toBe('Angemeldet. test@example.invalid');
    });
    announceForAccessibility.mockClear();

    const updatedEmail = 'updated@example.invalid';
    const updatedSession = {
      ...testSession,
      access_token: 'updated-email-session-token',
      user: { ...testSession.user, email: updatedEmail },
    };
    await act(async () => mockSupabase.__emitAuthStateChange('USER_UPDATED', updatedSession));

    const status = view.getByTestId('account-session-status');
    expect(status.props.accessibilityLabel).toBe(`Angemeldet. ${updatedEmail}`);
    expect(view.getByText(updatedEmail)).toBeTruthy();
    expect(view.queryByText('test@example.invalid')).toBeNull();
    expect(announceForAccessibility).toHaveBeenCalledTimes(1);
    expect(announceForAccessibility).toHaveBeenCalledWith(`Angemeldet. ${updatedEmail}`);

    const refreshedSession = {
      ...updatedSession,
      access_token: 'refreshed-email-session-token',
      expires_in: 7200,
    };
    await act(async () => mockSupabase.__emitAuthStateChange('TOKEN_REFRESHED', refreshedSession));

    expect(view.getByTestId('account-session-status').props.accessibilityLabel)
      .toBe(`Angemeldet. ${updatedEmail}`);
    expect(announceForAccessibility).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test('ignoriert eine verspätete Sitzung derselben Nutzer-ID nach USER_UPDATED auf Android', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  let finishSessionCheck!: (
    result: { data: { session: typeof testSession | null }; error: null },
  ) => void;
  auth.getSession.mockImplementation(
    () => new Promise((resolve) => {
      finishSessionCheck = resolve;
    }),
  );

  try {
    const view = await render(<SettingsScreen />);
    await waitFor(() => expect(finishSessionCheck).toBeDefined());
    announceForAccessibility.mockClear();

    const updatedEmail = 'updated@example.invalid';
    const updatedSession = {
      ...testSession,
      access_token: 'updated-email-session-token',
      user: { ...testSession.user, email: updatedEmail },
    };
    expect(updatedSession.user.id).toBe(testSession.user.id);
    await act(async () => mockSupabase.__emitAuthStateChange('USER_UPDATED', updatedSession));

    const updatedStatus = view.getByTestId('account-session-status');
    expect(updatedStatus.props.accessible).toBe(true);
    expect(updatedStatus.props.accessibilityRole).toBe('text');
    expect(updatedStatus.props.accessibilityLiveRegion).toBe('polite');
    expect(updatedStatus.props.accessibilityLabel).toBe(`Angemeldet. ${updatedEmail}`);
    expect(view.getByText(updatedEmail)).toBeTruthy();
    expect(view.queryByText(testSession.user.email)).toBeNull();
    expect(announceForAccessibility).not.toHaveBeenCalled();

    await act(async () => {
      finishSessionCheck({ data: { session: testSession }, error: null });
    });

    const finalStatus = view.getByTestId('account-session-status');
    expect(finalStatus.props.accessibilityLabel).toBe(`Angemeldet. ${updatedEmail}`);
    expect(view.getByText(updatedEmail)).toBeTruthy();
    expect(view.queryByText(testSession.user.email)).toBeNull();
    expect(finalStatus.props.accessibilityLiveRegion).toBe('polite');
    expect(announceForAccessibility).not.toHaveBeenCalled();
    expect(announceForAccessibility).not.toHaveBeenCalledWith(
      `Angemeldet. ${testSession.user.email}`,
    );
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test('verarbeitet wiederholte Android-USER_UPDATED-Ereignisse ohne manuelle Doppelansage', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });

  try {
    auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
    const view = await render(<SettingsScreen />);
    await waitFor(() => {
      expect(view.getByTestId('account-session-status').props.accessibilityLabel)
        .toBe('Angemeldet. test@example.invalid');
    });
    announceForAccessibility.mockClear();
    sendAccessibilityFocus.mockClear();

    const updatedEmail = 'updated@example.invalid';
    const updatedSession = {
      ...testSession,
      access_token: 'updated-email-session-token',
      user: { ...testSession.user, email: updatedEmail },
    };
    await act(async () => mockSupabase.__emitAuthStateChange('USER_UPDATED', updatedSession));
    await act(async () => mockSupabase.__emitAuthStateChange('USER_UPDATED', {
      ...updatedSession,
      access_token: 'repeated-updated-email-session-token',
    }));

    const status = view.getByTestId('account-session-status');
    expect(status.props).toMatchObject({
      accessible: true,
      accessibilityRole: 'text',
      accessibilityLiveRegion: 'polite',
      accessibilityLabel: `Angemeldet. ${updatedEmail}`,
    });
    expect(view.getByText(updatedEmail)).toBeTruthy();
    expect(view.queryByText(testSession.user.email)).toBeNull();
    expect(view.queryAllByTestId('account-session-status')).toHaveLength(1);
    expect(announceForAccessibility).not.toHaveBeenCalled();
    expect(sendAccessibilityFocus).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test('zeigt die lokale Abmeldung an, wenn die globale Offline-Abmeldung scheitert', async () => {
  let currentSession = null as typeof testSession | null;
  auth.getSession.mockImplementation(async () => ({
    data: { session: currentSession },
    error: null,
  }));
  let signOutCalls = 0;
  auth.signOut.mockImplementation(async () => {
    signOutCalls += 1;
    if (signOutCalls === 2) {
      currentSession = null;
      mockSupabase.__emitAuthStateChange('SIGNED_OUT', null);
    }
    return { error: new TypeError('Network request failed') };
  });
  const view = await render(<SettingsScreen />);
  await act(async () => {
    currentSession = testSession;
    mockSupabase.__emitAuthStateChange('SIGNED_IN', testSession);
  });
  expect(await view.findByText('test@example.invalid')).toBeTruthy();

  await fireEvent.press(view.getByTestId('sign-out-button'));

  expect(await view.findByText(
    'Du bist auf diesem Gerät abgemeldet. Die Abmeldung auf anderen Geräten konnte nicht bestätigt werden.',
  )).toBeTruthy();
  expect(view.getByText('Bei CupCal anmelden')).toBeTruthy();
  expect(auth.signOut).toHaveBeenNthCalledWith(1);
  expect(auth.signOut).toHaveBeenNthCalledWith(2, { scope: 'local' });
});

test('zeigt einen Abmeldefehler sichtbar an', async () => {
  auth.getSession
    .mockResolvedValueOnce({ data: { session: null }, error: null })
    .mockResolvedValueOnce({ data: { session: testSession }, error: null })
    .mockResolvedValueOnce({ data: { session: testSession }, error: null });
  auth.signOut
    .mockResolvedValueOnce({ error: new Error('Globale Abmeldung fehlgeschlagen') })
    .mockResolvedValueOnce({ error: new Error('Lokale Sitzung konnte nicht gelöscht werden') })
    .mockImplementationOnce(async () => {
      mockSupabase.__emitAuthStateChange('SIGNED_OUT', null);
      return { error: null };
    });
  const view = await openSettings();
  await enterCredentials(view);
  await act(async () => mockSupabase.__emitAuthStateChange('SIGNED_IN', testSession));
  expect(await view.findByText('test@example.invalid')).toBeTruthy();

  await fireEvent.press(view.getByTestId('sign-out-button'));

  expect(await view.findByText(
    'Die lokale Sitzung konnte nicht sicher gelöscht werden. Sie kann beim nächsten Start wiederhergestellt werden. Bitte versuche es erneut.',
  )).toBeTruthy();
  expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
  expect(view.getByText('test@example.invalid')).toBeTruthy();
  expect(view.getByTestId('sign-out-button')).toBeTruthy();
  expect(view.queryByTestId('auth-email-input')).toBeNull();
  expect(view.queryByTestId('auth-password-input')).toBeNull();
  await fireEvent.press(view.getByTestId('sign-out-button'));

  await waitFor(() => {
    expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');
  });
  expect(view.getByTestId('auth-email-input').props.value).toBe('');
  expect(view.getByTestId('auth-password-input').props.value).toBe('');
  expect(auth.signOut).toHaveBeenCalledTimes(3);
});

test('behält nach Netzwerk-Ausnahmen beim Abmelden das Konto bis zum erfolgreichen Versuch', async () => {
  auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
  auth.signOut
    .mockRejectedValueOnce(new TypeError('Network request failed'))
    .mockRejectedValueOnce(new TypeError('Network request failed'))
    .mockImplementationOnce(async () => {
      mockSupabase.__emitAuthStateChange('SIGNED_OUT', null);
      return { error: null };
    });
  const view = await render(<SettingsScreen />);
  expect(await view.findByText('test@example.invalid')).toBeTruthy();

  await fireEvent.press(view.getByTestId('sign-out-button'));

  expect(await view.findByText(
    'Die lokale Sitzung konnte nicht sicher gelöscht werden. Sie kann beim nächsten Start wiederhergestellt werden. Bitte versuche es erneut.',
  )).toBeTruthy();
  expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
  expect(view.getByText('test@example.invalid')).toBeTruthy();
  expect(view.getByTestId('sign-out-button').props.accessibilityState)
    .toMatchObject({ disabled: false, busy: false });
  expect(view.queryByTestId('auth-email-input')).toBeNull();
  expect(view.queryByTestId('auth-password-input')).toBeNull();
  expect(auth.signOut).toHaveBeenNthCalledWith(1);
  expect(auth.signOut).toHaveBeenNthCalledWith(2, { scope: 'local' });

  await fireEvent.press(view.getByTestId('sign-out-button'));

  await waitFor(() => {
    expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');
  });
  expect(view.getByTestId('auth-email-input').props.value).toBe('');
  expect(view.getByTestId('auth-password-input').props.value).toBe('');
  expect(view.queryByTestId('sign-out-button')).toBeNull();
  expect(view.getByTestId('auth-success-message').props.children).toBe('Du bist abgemeldet.');
  expect(auth.signOut).toHaveBeenCalledTimes(3);
});

test('startet bei synchronen Abmeldeklicks nur eine Anfrage', async () => {
  auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
  let finishSignOut!: (result: { error: Error | null }) => void;
  auth.signOut.mockImplementation(
    () => new Promise((resolve) => {
      finishSignOut = resolve;
    }),
  );
  const view = await render(<SettingsScreen />);
  expect(await view.findByText('test@example.invalid')).toBeTruthy();

  const signOutButton = view.getByTestId('sign-out-button');
  const target = {};
  await act(async () => {
    const click = signOutButton.props.onClick as (event: {
      currentTarget: object;
      target: object;
    }) => void;
    click({ currentTarget: target, target });
    click({ currentTarget: target, target });
    click({ currentTarget: target, target });
  });

  expect(auth.signOut).toHaveBeenCalledTimes(1);

  await act(async () => {
    finishSignOut({ error: null });
  });
});

test.each(['ios', 'android'] as const)(
  'kündigt die laufende Abmeldung auf %s an und aktualisiert den Status nach Erfolg',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    let finishSignOut!: (result: { error: Error | null }) => void;
    auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
    auth.signOut.mockImplementation(
      () => new Promise((resolve) => {
        finishSignOut = resolve;
      }),
    );

    try {
      const view = await render(<SettingsScreen />);
      expect(await view.findByText('test@example.invalid')).toBeTruthy();
      announceForAccessibility.mockClear();
      sendAccessibilityFocus.mockClear();

      await fireEvent.press(view.getByTestId('sign-out-button'));

      const pendingStatus = view.getByTestId('sign-out-status');
      expect(pendingStatus.props.accessible).toBe(true);
      expect(pendingStatus.props.accessibilityRole).toBe('text');
      expect(pendingStatus.props.children).toBe('Abmeldung läuft. Bitte warten.');
      expect(pendingStatus.props.accessibilityLiveRegion).toBe(
        platform === 'android' ? 'polite' : 'none',
      );
      expect(view.getByTestId('sign-out-button').props.accessibilityLabel).toBe('Abmeldung läuft');
      expect(view.getByTestId('sign-out-button').props.accessibilityState).toEqual({
        disabled: true,
        busy: true,
      });
      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenCalledTimes(1);
        expect(announceForAccessibility).toHaveBeenCalledWith('Abmeldung läuft. Bitte warten.');
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
      }
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();

      await act(async () => {
        mockSupabase.__emitAuthStateChange('SIGNED_OUT', null);
        finishSignOut({ error: null });
      });

      expect(view.queryByTestId('sign-out-status')).toBeNull();
      expect(view.getByTestId('auth-success-message').props.children).toBe('Du bist abgemeldet.');
      expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');
      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenCalledTimes(2);
        expect(announceForAccessibility).toHaveBeenLastCalledWith(
          'Abgemeldet. Bei CupCal anmelden.',
        );
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
      }
      expect(sendAccessibilityFocus).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each(['success', 'error'] as const)(
  'behält auf Android nach Hintergrund und Rückkehr die laufende Abmeldung bis zum %s bei',
  async (outcome) => {
    const originalPlatformOS = Platform.OS;
    const originalAppState = AppState.currentState;
    const pendingSignOuts: Array<(result: { error: Error | null }) => void> = [];
    const settledSignOuts = new Set<number>();
    const finishSignOut = (index: number, result: { error: Error | null }) => {
      if (settledSignOuts.has(index)) return;
      const resolve = pendingSignOuts[index];
      if (!resolve) return;
      settledSignOuts.add(index);
      resolve(result);
    };
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
    auth.signOut.mockImplementation(
      () => new Promise((resolve) => { pendingSignOuts.push(resolve); }),
    );
    let view: RenderedSettings | undefined;

    const switchAppState = async () => {
      await act(async () => {
        Object.defineProperty(AppState, 'currentState', {
          configurable: true,
          value: 'background',
        });
      });
      await act(async () => {
        Object.defineProperty(AppState, 'currentState', {
          configurable: true,
          value: 'active',
        });
        view?.rerender(<SettingsScreen />);
      });
    };
    const expectSignOutPending = () => {
      expect(view?.getByTestId('sign-out-status').props).toMatchObject({
        accessible: true,
        accessibilityLiveRegion: 'polite',
        children: 'Abmeldung läuft. Bitte warten.',
      });
      expect(view?.getByTestId('sign-out-button').props.accessibilityLabel).toBe('Abmeldung läuft');
      expect(view?.getByTestId('sign-out-button').props.accessibilityState).toEqual({
        disabled: true,
        busy: true,
      });
    };

    try {
      view = await render(<SettingsScreen />);
      expect(await view.findByText('test@example.invalid')).toBeTruthy();
      await fireEvent.press(view.getByTestId('sign-out-button'));
      expect(pendingSignOuts).toHaveLength(1);
      await waitFor(expectSignOutPending);

      await switchAppState();
      expectSignOutPending();

      if (outcome === 'success') {
        await act(async () => {
          mockSupabase.__emitAuthStateChange('SIGNED_OUT', null);
          finishSignOut(0, { error: null });
        });
        expect(view.queryByTestId('sign-out-status')).toBeNull();
        expect(view.getByTestId('auth-success-message').props.children).toBe('Du bist abgemeldet.');
        expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');
      } else {
        await act(async () => {
          finishSignOut(0, { error: new Error('Globale Abmeldung fehlgeschlagen') });
        });
        await waitFor(() => expect(auth.signOut).toHaveBeenCalledTimes(2));
        expect(pendingSignOuts).toHaveLength(2);
        await switchAppState();
        expectSignOutPending();

        await act(async () => {
          finishSignOut(1, { error: new Error('Lokale Sitzung konnte nicht gelöscht werden') });
        });
        const errorMessage = await view.findByTestId('auth-error-message');
        expect(errorMessage.props.children).toBe(
          'Die lokale Sitzung konnte nicht sicher gelöscht werden. Sie kann beim nächsten Start wiederhergestellt werden. Bitte versuche es erneut.',
        );
        expect(view.queryByTestId('sign-out-status')).toBeNull();
        expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
      }
    } finally {
      for (let index = 0; index < pendingSignOuts.length; index += 1) {
        if (!settledSignOuts.has(index)) {
          await act(async () => finishSignOut(index, {
            error: new Error('Testabmeldung wurde aufgeräumt'),
          }));
        }
      }
      await act(async () => view?.unmount());
      Object.defineProperty(AppState, 'currentState', {
        configurable: true,
        value: originalAppState,
      });
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('wertet eine Token-Erneuerung während der Android-Abmeldung nicht als Kontowechsel', async () => {
  const originalPlatformOS = Platform.OS;
  let finishSignOut: ((result: { error: Error | null }) => void) | undefined;
  let signOutCompleted = false;
  const completeSignOut = (result: { error: Error | null }) => {
    if (!finishSignOut || signOutCompleted) return;
    signOutCompleted = true;
    finishSignOut(result);
  };
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
  auth.signOut.mockImplementation(
    () => new Promise((resolve) => { finishSignOut = resolve; }),
  );

  try {
    const view = await render(<SettingsScreen />);
    expect(await view.findByText('test@example.invalid')).toBeTruthy();
    await fireEvent.press(view.getByTestId('sign-out-button'));
    await waitFor(() => {
      expect(view.getByTestId('sign-out-button').props.accessibilityState).toEqual({
        disabled: true,
        busy: true,
      });
    });

    const refreshedSession = {
      ...testSession,
      access_token: 'refreshed-during-signout-token',
      refresh_token: 'refreshed-during-signout-refresh-token',
    };
    await act(async () => {
      mockSupabase.__emitAuthStateChange('TOKEN_REFRESHED', refreshedSession);
    });
    expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
    expect(view.getByText('test@example.invalid')).toBeTruthy();
    expect(view.getByTestId('sign-out-status').props.children).toBe(
      'Abmeldung läuft. Bitte warten.',
    );
    expect(view.getByTestId('sign-out-button').props.accessibilityLabel).toBe('Abmeldung läuft');
    expect(view.getByTestId('sign-out-button').props.accessibilityState).toEqual({
      disabled: true,
      busy: true,
    });
    expect(view.queryByTestId('auth-error-message')).toBeNull();

    await act(async () => {
      mockSupabase.__emitAuthStateChange('SIGNED_OUT', null);
      completeSignOut({ error: null });
    });
    expect(view.queryByTestId('sign-out-status')).toBeNull();
    expect(view.getByTestId('auth-success-message').props.children).toBe('Du bist abgemeldet.');
    expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');
  } finally {
    if (!signOutCompleted) {
      await act(async () => completeSignOut({ error: new Error('Testabmeldung wurde aufgeräumt') }));
    }
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test('verwirft eine verspätete Abmeldeantwort nach einem externen Sitzungswechsel', async () => {
  auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
  let finishSignOut!: (result: { error: Error | null }) => void;
  auth.signOut.mockImplementation(
    () => new Promise((resolve) => {
      finishSignOut = resolve;
    }),
  );
  const view = await render(<SettingsScreen />);
  expect(await view.findByText('test@example.invalid')).toBeTruthy();

  await fireEvent.press(view.getByTestId('sign-out-button'));

  const nextSession = {
    ...testSession,
    access_token: 'second-account-token',
    user: { id: 'second-user', email: 'second@example.invalid' },
  };
  await act(async () => mockSupabase.__emitAuthStateChange('SIGNED_IN', nextSession));
  expect(view.getByTestId('account-session-status').props.accessibilityLabel)
    .toBe('Angemeldet. second@example.invalid');
  expect(view.getByText('second@example.invalid')).toBeTruthy();
  expect(view.queryByText('test@example.invalid')).toBeNull();

  await act(async () => finishSignOut({ error: null }));

  expect(view.getByTestId('account-session-status').props.accessibilityLabel)
    .toBe('Angemeldet. second@example.invalid');
  expect(view.getByText('second@example.invalid')).toBeTruthy();
  expect(view.queryByTestId('auth-success-message')).toBeNull();
});

test('verwirft einen verspäteten Abmeldefehler nach einer externen Anmeldung', async () => {
  const nextSession = {
    ...testSession,
    access_token: 'second-account-token',
    user: { id: 'second-user', email: 'second@example.invalid' },
  };
  auth.getSession
    .mockResolvedValueOnce({ data: { session: testSession }, error: null })
    .mockResolvedValue({ data: { session: nextSession }, error: null });
  let finishSignOut!: (result: { error: Error | null }) => void;
  auth.signOut.mockImplementation(
    () => new Promise((resolve) => {
      finishSignOut = resolve;
    }),
  );
  const view = await render(<SettingsScreen />);
  expect(await view.findByText('test@example.invalid')).toBeTruthy();

  await fireEvent.press(view.getByTestId('sign-out-button'));
  await act(async () => mockSupabase.__emitAuthStateChange('SIGNED_IN', nextSession));

  expect(view.getByTestId('account-session-status').props.accessibilityLabel)
    .toBe('Angemeldet. second@example.invalid');
  expect(view.getByText('second@example.invalid')).toBeTruthy();

  await act(async () => finishSignOut({ error: new Error('Globale Abmeldung fehlgeschlagen') }));

  expect(view.getByTestId('account-session-status').props.accessibilityLabel)
    .toBe('Angemeldet. second@example.invalid');
  expect(view.getByText('second@example.invalid')).toBeTruthy();
  expect(view.queryByText('test@example.invalid')).toBeNull();
  expect(view.queryByTestId('auth-error-message')).toBeNull();
  expect(view.queryByText(
    'Die Sitzung hat sich während der Abmeldung geändert oder konnte nicht geprüft werden. Bitte prüfe den aktuellen Kontostatus; eine neue Sitzung wurde nicht abgemeldet.',
  )).toBeNull();
  expect(auth.signOut).toHaveBeenCalledTimes(1);
});

test.each(['ios', 'android'] as const)(
  'ersetzt den Status der laufenden Abmeldung auf %s nach einem Fehler',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    let finishGlobalSignOut!: (result: { error: Error | null }) => void;
    let finishLocalSignOut!: (result: { error: Error | null }) => void;
    let signOutCalls = 0;
    auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
    auth.signOut.mockImplementation(
      () => new Promise((resolve) => {
        signOutCalls += 1;
        if (signOutCalls === 1) {
          finishGlobalSignOut = resolve;
        } else {
          finishLocalSignOut = resolve;
        }
      }),
    );

    try {
      const view = await render(<SettingsScreen />);
      expect(await view.findByText('test@example.invalid')).toBeTruthy();
      announceForAccessibility.mockClear();
      sendAccessibilityFocus.mockClear();

      await fireEvent.press(view.getByTestId('sign-out-button'));
      expect(view.getByTestId('sign-out-status').props.children).toBe(
        'Abmeldung läuft. Bitte warten.',
      );

      await act(async () => {
        finishGlobalSignOut({ error: new Error('Globale Abmeldung fehlgeschlagen') });
      });
      await waitFor(() => expect(auth.signOut).toHaveBeenCalledTimes(2));
      await act(async () => {
        finishLocalSignOut({ error: new Error('Lokale Sitzung konnte nicht gelöscht werden') });
      });

      expect(view.queryByTestId('sign-out-status')).toBeNull();
      const errorMessage = view.getByTestId('auth-error-message');
      expect(errorMessage.props.children).toBe(
        'Die lokale Sitzung konnte nicht sicher gelöscht werden. Sie kann beim nächsten Start wiederhergestellt werden. Bitte versuche es erneut.',
      );
      expect(errorMessage.props.accessible).toBe(true);
      expect(errorMessage.props.accessibilityRole).toBe('alert');
      expect(errorMessage.props.accessibilityLiveRegion).toBe('assertive');
      expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
      expect(announceForAccessibility).toHaveBeenCalledTimes(platform === 'ios' ? 1 : 0);
      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenCalledWith('Abmeldung läuft. Bitte warten.');
        await waitFor(() => expect(sendAccessibilityFocus).toHaveBeenCalledTimes(1));
        expect(sendAccessibilityFocus).toHaveBeenCalledWith(expect.anything(), 'focus');
      } else {
        expect(sendAccessibilityFocus).not.toHaveBeenCalled();
      }
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('macht den Abmeldefehler auf Android einmalig über die Alert-Live-Region hörbar', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
  auth.signOut
    .mockResolvedValueOnce({ error: new Error('Globale Abmeldung fehlgeschlagen') })
    .mockResolvedValueOnce({ error: new Error('Lokale Sitzung konnte nicht gelöscht werden') })
    .mockImplementationOnce(async () => {
      mockSupabase.__emitAuthStateChange('SIGNED_OUT', null);
      return { error: null };
    });

  try {
    const view = await render(<SettingsScreen />);
    expect(await view.findByText('test@example.invalid')).toBeTruthy();
    announceForAccessibility.mockClear();
    sendAccessibilityFocus.mockClear();

    await fireEvent.press(view.getByTestId('sign-out-button'));

    const errorMessage = await view.findByTestId('auth-error-message');
    expect(errorMessage.props.accessible).toBe(true);
    expect(errorMessage.props.accessibilityRole).toBe('alert');
    expect(errorMessage.props.accessibilityLiveRegion).toBe('assertive');
    expect(errorMessage.props.children).toBe(
      'Die lokale Sitzung konnte nicht sicher gelöscht werden. Sie kann beim nächsten Start wiederhergestellt werden. Bitte versuche es erneut.',
    );
    expect(view.getByTestId('account-session-status').props.children).toBe('Angemeldet');
    expect(view.getByText('test@example.invalid')).toBeTruthy();
    expect(view.getByTestId('sign-out-button').props.accessibilityState)
      .toMatchObject({ disabled: false, busy: false });
    expect(announceForAccessibility).not.toHaveBeenCalled();
    expect(sendAccessibilityFocus).not.toHaveBeenCalled();

    await fireEvent.press(view.getByTestId('sign-out-button'));
    await waitFor(() => {
      expect(view.getByTestId('account-session-status').props.children).toBe('Bei CupCal anmelden');
    });
    expect(view.getByTestId('auth-email-input').props.value).toBe('');
    expect(view.getByTestId('auth-password-input').props.value).toBe('');
    expect(view.queryByTestId('sign-out-button')).toBeNull();
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test('fragt vor dem Versand des Kontolöschungslinks ausdrücklich nach', async () => {
  auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
  const view = await render(<SettingsScreen />);
  expect(await view.findByText('test@example.invalid')).toBeTruthy();

  await fireEvent.press(view.getByTestId('delete-account-button'));
  expect(view.getByText('Konto wirklich löschen?')).toBeTruthy();

  await fireEvent.press(view.getByTestId('delete-account-cancel-button'));

  expect(view.queryByText('Konto wirklich löschen?')).toBeNull();
  const mockedApi = jest.requireMock('@workspace/api-client-react') as {
    __requestAccountDeletion: jest.Mock;
  };
  expect(mockedApi.__requestAccountDeletion).not.toHaveBeenCalled();
});

test('sendet nach Bestätigung einen zeitlich befristeten Löschlink an das angemeldete Konto', async () => {
  auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
  const view = await render(<SettingsScreen />);
  expect(await view.findByText('test@example.invalid')).toBeTruthy();

  await fireEvent.press(view.getByTestId('delete-account-button'));
  await fireEvent.press(view.getByTestId('delete-account-confirm-button'));

  expect(await view.findByText(/Bestätigungslink an test@example\.invalid gesendet/)).toBeTruthy();
  expect(auth.signInWithOtp).toHaveBeenCalledWith({
    email: 'test@example.invalid',
    options: {
      emailRedirectTo:
        'cupcal-test://auth/confirm?flow=cupcal-account-deletion&deletion_token=signed.confirmation.token',
      shouldCreateUser: false,
    },
  });
});

test('zeigt bei 429 für den Kontolöschlink einen Fehler statt Erfolg', async () => {
  auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
  auth.signInWithOtp.mockResolvedValueOnce({
    error: Object.assign(new Error('Too many requests'), {
      code: 'over_email_send_rate_limit',
      status: 429,
    }),
  });
  const mockedApi = jest.requireMock('@workspace/api-client-react') as {
    __requestAccountDeletion: jest.Mock;
  };
  const view = await render(<SettingsScreen />);
  expect(await view.findByText('test@example.invalid')).toBeTruthy();

  await fireEvent.press(view.getByTestId('delete-account-button'));
  await fireEvent.press(view.getByTestId('delete-account-confirm-button'));

  const errorMessage = await view.findByTestId('auth-error-message');
  expect(errorMessage.props.children).toBe(
    'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.',
  );
  expect(errorMessage.props.accessible).toBe(true);
  expect(errorMessage.props.accessibilityRole).toBe('alert');
  expect(view.queryByTestId('auth-success-message')).toBeNull();
  expect(view.getByTestId('delete-account-confirmation-title')).toBeTruthy();
  expect(view.getByTestId('delete-account-confirm-button').props.accessibilityState)
    .toMatchObject({ disabled: false, busy: false });
  expect(auth.signInWithOtp).toHaveBeenCalledTimes(1);
  expect(mockedApi.__requestAccountDeletion).toHaveBeenCalledTimes(1);
});

async function renderBrowserKeyboardButton(sourceButton: { props: Record<string, unknown> }) {
  jest.doMock('react-native-web/dist/cjs/modules/useHover', () => ({
    __esModule: true,
    default: () => {},
  }));
  const BrowserPressable = (
    jest.requireActual('react-native-web') as { Pressable: React.ComponentType<any> }
  ).Pressable;
  const sourceOnClick = sourceButton.props.onClick as
    | ((event: { altKey: boolean; preventDefault: () => void; stopPropagation: () => void }) => void)
    | undefined;
  if (!sourceOnClick) throw new Error('Der Browser-Button besitzt keine Aktivierungsaktion.');

  const browserView = await render(
    <BrowserPressable
      accessibilityRole="button"
      disabled={sourceButton.props.focusable === false || sourceButton.props.disabled === true}
      onPress={() =>
        sourceOnClick({
          altKey: false,
          preventDefault: jest.fn(),
          stopPropagation: jest.fn(),
        })}
    />,
  );
  if (!browserView.root) throw new Error('Der Browser-Button wurde nicht gerendert.');
  return browserView.root;
}

function pressBrowserButtonWithKey(button: { props: Record<string, unknown> }, key: string) {
  if (!['Enter', ' ', 'Spacebar'].includes(key)) {
    throw new Error(`Nicht unterstützte Taste für einen Browser-Button: ${key}`);
  }
  expect(button.props.role).toBe('button');
  expect(button.props.tabIndex).toBe(0);
  let handleKeyUp: ((event: unknown) => void) | undefined;
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      addEventListener: (_type: string, listener: (event: unknown) => void) => {
        handleKeyUp = listener;
      },
      removeEventListener: jest.fn(),
    },
  });

  try {
    const target = {
      tagName: 'DIV',
      getAttribute: (attribute: string) => (attribute === 'role' ? 'button' : null),
    };
    const event = {
      key,
      target,
      currentTarget: target,
      nativeEvent: { type: 'keydown' },
      persist: jest.fn(),
      preventDefault: jest.fn(),
      stopPropagation: jest.fn(),
    };
    const onKeyDown = button.props.onKeyDown as ((event: unknown) => void) | undefined;
    if (!onKeyDown) throw new Error('Der Browser-Button besitzt keinen Tastatur-Handler.');
    onKeyDown(event);
    if (!handleKeyUp) throw new Error('Der Browser-Button hat keinen Tastaturabschluss registriert.');
    handleKeyUp({ ...event, nativeEvent: { type: 'keyup' } });
  } finally {
    if (previousDocument) {
      Object.defineProperty(globalThis, 'document', previousDocument);
    } else {
      Reflect.deleteProperty(globalThis, 'document');
    }
  }
}

test.each(['ios', 'android'] as const)(
  'ordnet den Löschdialog und seine Rückmeldungen für %s zugänglich',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    let finishDeletionRequest!: (result: {
      confirmationToken: string;
      expiresAt: string;
    }) => void;
    const mockedApi = jest.requireMock('@workspace/api-client-react') as {
      __requestAccountDeletion: jest.Mock;
    };
    mockedApi.__requestAccountDeletion.mockImplementation(
      () => new Promise((resolve) => {
        finishDeletionRequest = resolve;
      }),
    );

    try {
      auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
      const view = await render(<SettingsScreen />);
      expect(await view.findByText('test@example.invalid')).toBeTruthy();
      announceForAccessibility.mockClear();

      await fireEvent.press(view.getByTestId('delete-account-button'));
      const title = view.getByTestId('delete-account-confirmation-title');
      const description = view.getByTestId('delete-account-confirmation-description');
      const confirmButton = view.getByTestId('delete-account-confirm-button');
      const cancelButton = view.getByTestId('delete-account-cancel-button');
      const dialog = view.getByTestId('delete-account-confirmation-dialog');
      expect(dialog.props.accessibilityViewIsModal).toBe(platform === 'ios');
      expect(dialog.props.importantForAccessibility).toBe(platform === 'android' ? 'yes' : 'auto');
      expect(dialog.props.children
        .filter(Boolean)
        .map((child: { props: { testID?: string } }) => child.props.testID)).toEqual([
        'delete-account-confirmation-title',
        'delete-account-confirmation-description',
        'delete-account-confirm-button',
        'delete-account-cancel-button',
      ]);
      expect(title.props.accessible).toBe(true);
      expect(title.props.accessibilityRole).toBe('header');
      expect(description.props.accessible).toBe(true);
      expect(description.props.accessibilityRole).toBe('text');
      await waitFor(() => {
        const focusedTitle = sendAccessibilityFocus.mock.calls.find(([target]) =>
          (target as { props?: { testID?: string } }).props?.testID === 'delete-account-confirmation-title');
        expect(focusedTitle?.[1]).toBe('focus');
      });
      expect(confirmButton.props.accessibilityRole).toBe('button');
      expect(confirmButton.props.accessibilityLabel).toBe('Löschbestätigungslink anfordern');
      expect(confirmButton.props.accessibilityHint).toContain('erst gelöscht');
      expect(cancelButton.props.accessibilityRole).toBe('button');
      expect(cancelButton.props.accessibilityLabel).toBe('Abbrechen');
      expect(cancelButton.props.accessibilityHint).toContain('ohne einen Link');
      expect(announceForAccessibility).not.toHaveBeenCalled();

      await fireEvent.press(cancelButton);
      expect(view.queryByTestId('delete-account-confirmation-title')).toBeNull();
      expect(announceForAccessibility).toHaveBeenLastCalledWith(
        'Abgebrochen. Es wurde kein Bestätigungslink angefordert.',
      );
      await waitFor(() => {
        const restoredStart = sendAccessibilityFocus.mock.calls.find(([target]) =>
          (target as { props?: { testID?: string } }).props?.testID === 'delete-account-button');
        expect(restoredStart?.[1]).toBe('focus');
      });
      expect(view.getByTestId('delete-account-button')).toBeTruthy();
      expect(view.queryByTestId('delete-account-confirm-button')).toBeNull();
      expect(view.queryByTestId('delete-account-cancel-button')).toBeNull();
      expect(mockedApi.__requestAccountDeletion).not.toHaveBeenCalled();
      announceForAccessibility.mockClear();

      await fireEvent.press(view.getByTestId('delete-account-button'));
      const rapidPressButton = view.getByTestId('delete-account-confirm-button');
      await act(async () => {
        rapidPressButton.props.onClick();
        rapidPressButton.props.onClick();
      });
      const pendingButton = view.getByTestId('delete-account-confirm-button');
      expect(mockedApi.__requestAccountDeletion).toHaveBeenCalledTimes(1);
      expect(pendingButton.props.accessibilityLabel)
        .toBe('Die Link-Anfrage läuft und kann nicht abgebrochen werden');
      expect(pendingButton.props.accessibilityLiveRegion).toBe(platform === 'android' ? 'polite' : 'none');
      expect(pendingButton.props.accessibilityState).toMatchObject({
        disabled: true,
        busy: true,
      });
      expect(view.getByTestId('delete-account-pending-status').props.children)
        .toBe('Die Link-Anfrage läuft bereits und kann nicht abgebrochen werden.');
      expect(view.queryByTestId('delete-account-cancel-button')).toBeNull();
      expect(view.getByText('Link-Anfrage läuft …')).toBeTruthy();
      if (platform === 'ios') {
        expect(announceForAccessibility).toHaveBeenLastCalledWith(
          'Die Link-Anfrage läuft bereits und kann nicht abgebrochen werden.',
        );
      } else {
        expect(announceForAccessibility).not.toHaveBeenCalled();
      }

      await act(async () => finishDeletionRequest({
        confirmationToken: 'signed.confirmation.token',
        expiresAt: '2026-11-12T12:30:00.000Z',
      }));
      expect(auth.signInWithOtp).toHaveBeenCalledTimes(1);
      const successMessage = await view.findByTestId('auth-success-message');
      expect(successMessage.props.accessible).toBe(true);
      expect(successMessage.props.accessibilityRole).toBe('alert');
      expect(successMessage.props.accessibilityLiveRegion).toBe('polite');
      expect(successMessage.props.children).toMatch(/Bestätigungslink an test@example\.invalid gesendet/);
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('schließt der Browser-Löschdialog per Tastatur-Abbrechen ohne API-Anfrage', async () => {
  const originalPlatformOS = Platform.OS;
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const focus = jest.fn();
  const documentMock = {
    getElementById: jest.fn((_id: string) => ({ focus })),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: documentMock,
  });
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  const mockedApi = jest.requireMock('@workspace/api-client-react') as {
    __requestAccountDeletion: jest.Mock;
  };

  try {
    auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
    const view = await render(<SettingsScreen />);
    expect(await view.findByText('test@example.invalid')).toBeTruthy();
    await fireEvent.press(view.getByTestId('delete-account-button'));

    const cancelButton = view.getByTestId('delete-account-cancel-button');
    expect(cancelButton.props.accessibilityRole).toBe('button');
    const browserCancelButton = await renderBrowserKeyboardButton(cancelButton);
    await act(async () => pressBrowserButtonWithKey(browserCancelButton, ' '));

    expect(view.queryByTestId('delete-account-confirmation-dialog')).toBeNull();
    expect(documentMock.getElementById).toHaveBeenCalledWith('delete-account-trigger');
    expect(focus).toHaveBeenCalledTimes(1);
    expect(mockedApi.__requestAccountDeletion).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    if (previousDocument) {
      Object.defineProperty(globalThis, 'document', previousDocument);
    } else {
      Reflect.deleteProperty(globalThis, 'document');
    }
  }
});

test('schließt der Browser-Löschdialog mit Escape ohne API-Anfrage', async () => {
  const originalPlatformOS = Platform.OS;
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const focus = jest.fn();
  let handleKeyDown: ((event: unknown) => void) | undefined;
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      getElementById: jest.fn(() => ({ focus })),
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        if (type === 'keydown') handleKeyDown = listener;
      },
      removeEventListener: jest.fn(),
    },
  });
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  const mockedApi = jest.requireMock('@workspace/api-client-react') as {
    __requestAccountDeletion: jest.Mock;
  };

  try {
    auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
    const view = await render(<SettingsScreen />);
    expect(await view.findByText('test@example.invalid')).toBeTruthy();
    await fireEvent.press(view.getByTestId('delete-account-button'));

    expect(view.getByTestId('delete-account-confirmation-dialog')).toBeTruthy();
    if (!handleKeyDown) throw new Error('Der Browser-Löschdialog hat keinen Escape-Handler registriert.');
    const preventDefault = jest.fn();
    await act(async () => {
      handleKeyDown?.({ key: 'Escape', preventDefault });
    });

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(view.queryByTestId('delete-account-confirmation-dialog')).toBeNull();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(mockedApi.__requestAccountDeletion).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    if (previousDocument) {
      Object.defineProperty(globalThis, 'document', previousDocument);
    } else {
      Reflect.deleteProperty(globalThis, 'document');
    }
  }
});

test.each(['ios', 'android'] as const)(
  'macht einen Fehler beim Anfordern des Kontolöschlinks auf %s hörbar',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const rawServerMessage = 'Internal deletion failure at db-private-17; trace=delete-account-8842';
    const rawServerCode = 'internal_deletion_error';
    try {
      auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
      auth.signInWithOtp
        .mockResolvedValueOnce({
          error: Object.assign(new Error(rawServerMessage), { code: rawServerCode }),
        })
        .mockResolvedValueOnce({ error: null });
      const view = await render(<SettingsScreen />);
      expect(await view.findByText('test@example.invalid')).toBeTruthy();
      sendAccessibilityFocus.mockClear();
      await fireEvent.press(view.getByTestId('delete-account-button'));
      await fireEvent.press(view.getByTestId('delete-account-confirm-button'));

      const errorMessage = await view.findByTestId('auth-error-message');
      expect(errorMessage.props.accessible).toBe(true);
      expect(errorMessage.props.accessibilityRole).toBe('alert');
      expect(errorMessage.props.accessibilityLiveRegion).toBe('assertive');
      expect(errorMessage.props.children).toBe(
        'Der Bestätigungslink konnte nicht gesendet werden. Bitte versuche es erneut.',
      );
      expect(errorMessage.props.children).not.toContain(rawServerMessage);
      expect(errorMessage.props.children).not.toContain(rawServerCode);
      const focusedError = () => sendAccessibilityFocus.mock.calls.find(([target]) =>
        (target as { props?: { testID?: string } }).props?.testID === 'auth-error-message');
      if (platform === 'ios') {
        await waitFor(() => expect(focusedError()?.[1]).toBe('focus'));
      } else {
        expect(focusedError()).toBeUndefined();
      }

      expect(view.getByTestId('delete-account-confirmation-title')).toBeTruthy();
      const retryButton = view.getByTestId('delete-account-confirm-button');
      expect(retryButton.props.accessibilityState).toMatchObject({
        disabled: false,
        busy: false,
      });
      await fireEvent.press(retryButton);
      expect(await view.findByText(/Bestätigungslink an test@example\.invalid gesendet/)).toBeTruthy();
      expect(view.queryByTestId('delete-account-confirmation-title')).toBeNull();
      expect(auth.signInWithOtp).toHaveBeenCalledTimes(2);
      const mockedApi = jest.requireMock('@workspace/api-client-react') as {
        __requestAccountDeletion: jest.Mock;
      };
      expect(mockedApi.__requestAccountDeletion).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('hält Kontolöschfehler und beide Aktionen bei 200 Prozent Schrift sichtbar', async () => {
  const compactDimensions = { width: 320, height: 480, scale: 1, fontScale: 2 };
  Dimensions.set({
    window: compactDimensions,
    screen: compactDimensions,
  });
  auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
  auth.signInWithOtp.mockResolvedValueOnce({
    error: new Error('Internal deletion failure at db-private-17'),
  });

  const view = await render(<SettingsScreen />);
  expect(await view.findByText('test@example.invalid')).toBeTruthy();
  const scrollView = view.getByTestId('settings-scroll-view');
  const compactScreen = within(scrollView);
  expect(Dimensions.get('window').fontScale).toBe(2);
  expect(scrollView.props.scrollEnabled).toBe(true);

  await fireEvent.press(compactScreen.getByTestId('delete-account-button'));
  await fireEvent.press(compactScreen.getByTestId('delete-account-confirm-button'));

  const errorMessage = await compactScreen.findByTestId('auth-error-message');
  expect(errorMessage.props.children).toBe(
    'Der Bestätigungslink konnte nicht gesendet werden. Bitte versuche es erneut.',
  );
  expect(errorMessage.props.allowFontScaling).not.toBe(false);
  expect(errorMessage.props.numberOfLines).toBeUndefined();
  expect(errorMessage.props.ellipsizeMode).toBeUndefined();
  expect(StyleSheet.flatten(errorMessage.props.style).lineHeight).toBeGreaterThanOrEqual(36);

  await fireEvent.scroll(scrollView, {
    nativeEvent: {
      contentOffset: { x: 0, y: 800 },
      contentSize: { width: compactDimensions.width, height: 1600 },
      layoutMeasurement: { width: compactDimensions.width, height: compactDimensions.height },
    },
  });

  const retryButton = compactScreen.getByTestId('delete-account-confirm-button');
  const retryLabel = compactScreen.getByText('Löschbestätigungslink anfordern');
  const cancelButton = compactScreen.getByTestId('delete-account-cancel-button');
  const cancelLabel = compactScreen.getByText('Abbrechen');
  expect(retryButton.props.accessibilityState).toMatchObject({ disabled: false, busy: false });
  expect(retryLabel.props.allowFontScaling).not.toBe(false);
  expect(retryLabel.props.numberOfLines).toBeUndefined();
  expect(retryLabel.props.ellipsizeMode).toBeUndefined();
  expect(StyleSheet.flatten(retryLabel.props.style).lineHeight).toBeGreaterThanOrEqual(32);
  expect(cancelButton).toBeTruthy();
  expect(cancelLabel.props.allowFontScaling).not.toBe(false);
  expect(cancelLabel.props.numberOfLines).toBeUndefined();
  expect(cancelLabel.props.ellipsizeMode).toBeUndefined();
  expect(StyleSheet.flatten(cancelLabel.props.style).lineHeight).toBeGreaterThanOrEqual(32);

  await fireEvent.press(cancelButton);
  expect(compactScreen.queryByTestId('delete-account-confirmation-dialog')).toBeNull();
  expect(compactScreen.getByTestId('auth-error-message')).toBeTruthy();
});

test.each(['ios', 'android'] as const)(
  'sperrt den Löschlinkversand auf %s bis die Supabase-Wartezeit abgelaufen ist',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const retryAfterSeconds = 5;
    const mockedApi = jest.requireMock('@workspace/api-client-react') as {
      __requestAccountDeletion: jest.Mock;
    };
    mockedApi.__requestAccountDeletion
      .mockImplementationOnce(async () => ({
        confirmationToken: 'initial.rate-limit.token',
        expiresAt: '2026-11-12T12:30:00.000Z',
      }))
      .mockImplementationOnce(async () => ({
        confirmationToken: 'retry.after.rate-limit.token',
        expiresAt: '2026-11-12T12:30:00.000Z',
      }));
    auth.signInWithOtp
      .mockResolvedValueOnce({
        error: Object.assign(new Error('Too many requests'), {
          code: 'over_email_send_rate_limit',
          status: 429,
          retryAfter: retryAfterSeconds,
        }),
      })
      .mockResolvedValueOnce({ error: null });

    let view: Awaited<ReturnType<typeof render>> | undefined;
    try {
      auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
      view = await render(<SettingsScreen />);
      expect(await view.findByText('test@example.invalid')).toBeTruthy();
      await fireEvent.press(view.getByTestId('delete-account-button'));
      jest.useFakeTimers();

      await fireEvent.press(view.getByTestId('delete-account-confirm-button'));

      const errorMessage = await view.findByTestId('auth-error-message');
      expect(errorMessage.props.children).toBe(
        'Zu viele Versuche in kurzer Zeit. Bitte warte noch 5 Sekunden und versuche es dann erneut.',
      );
      expect(view.getByTestId('delete-account-confirmation-title')).toBeTruthy();
      const confirmButton = view.getByTestId('delete-account-confirm-button');
      expect(confirmButton.props.accessibilityState).toMatchObject({
        disabled: true,
        busy: false,
      });
      expect(confirmButton.props.accessibilityLabel)
        .toBe('Löschlink erneut anfordern. Gesperrt. Noch 5 Sekunden Wartezeit.');
      expect(view.getByText('Noch 5 Sekunden warten')).toBeTruthy();
      expect(mockedApi.__requestAccountDeletion).toHaveBeenCalledTimes(1);
      expect(auth.signInWithOtp).toHaveBeenCalledTimes(1);

      await fireEvent.press(confirmButton);
      expect(mockedApi.__requestAccountDeletion).toHaveBeenCalledTimes(1);
      expect(auth.signInWithOtp).toHaveBeenCalledTimes(1);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(3000);
      });
      expect(view.getByText('Noch 2 Sekunden warten')).toBeTruthy();
      expect(confirmButton.props.accessibilityState).toMatchObject({
        disabled: true,
        busy: false,
      });

      await act(async () => {
        await jest.advanceTimersByTimeAsync(2000);
      });
      expect(confirmButton.props.accessibilityState).toMatchObject({
        disabled: false,
        busy: false,
      });
      expect(confirmButton.props.accessibilityLabel).toBe('Löschbestätigungslink anfordern');
      expect(view.getByTestId('delete-account-retry-after-status').props.children)
        .toBe('Die Wartezeit ist vorbei. Du kannst jetzt erneut einen Löschbestätigungslink anfordern.');

      await fireEvent.press(confirmButton);
      expect(await view.findByText(/Bestätigungslink an test@example\.invalid gesendet/)).toBeTruthy();
      expect(mockedApi.__requestAccountDeletion).toHaveBeenCalledTimes(2);
      expect(auth.signInWithOtp).toHaveBeenCalledTimes(2);
      expect(auth.signInWithOtp).toHaveBeenLastCalledWith({
        email: 'test@example.invalid',
        options: {
          emailRedirectTo:
            'cupcal-test://auth/confirm?flow=cupcal-account-deletion&deletion_token=retry.after.rate-limit.token',
          shouldCreateUser: false,
        },
      });
    } finally {
      if (view) {
        await act(async () => {
          view!.unmount();
        });
      }
      jest.useRealTimers();
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('verhindert doppelte Kontolöschanfragen bei verzögertem API-Fehler und erlaubt den erneuten Versuch', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  let rejectFirstDeletionRequest!: (error: Error) => void;
  const mockedApi = jest.requireMock('@workspace/api-client-react') as {
    __requestAccountDeletion: jest.Mock;
  };
  mockedApi.__requestAccountDeletion
    .mockImplementationOnce(
      () => new Promise<{ confirmationToken: string; expiresAt: string }>((_resolve, reject) => {
        rejectFirstDeletionRequest = reject;
      }),
    )
    .mockImplementationOnce(async () => ({
      confirmationToken: 'retry.confirmation.token',
      expiresAt: '2026-11-12T12:30:00.000Z',
    }));
  auth.signInWithOtp.mockResolvedValueOnce({ error: null });

  try {
    auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
    const view = await render(<SettingsScreen />);
    expect(await view.findByText('test@example.invalid')).toBeTruthy();
    await fireEvent.press(view.getByTestId('delete-account-button'));

    const confirmButton = view.getByTestId('delete-account-confirm-button');
    expect(confirmButton.props.accessibilityRole).toBe('button');
    const browserConfirmButton = await renderBrowserKeyboardButton(confirmButton);
    await act(async () => pressBrowserButtonWithKey(browserConfirmButton, 'Enter'));

    expect(mockedApi.__requestAccountDeletion).toHaveBeenCalledTimes(1);
    const pendingButton = view.getByTestId('delete-account-confirm-button');
    expect(view.getByTestId('delete-account-pending-status').props.children)
      .toBe('Die Link-Anfrage läuft bereits und kann nicht abgebrochen werden.');
    expect(view.queryByTestId('delete-account-cancel-button')).toBeNull();
    expect(view.getByText('Link-Anfrage läuft …')).toBeTruthy();
    expect(pendingButton.props.accessibilityState).toMatchObject({
      disabled: true,
      busy: true,
    });
    expect(pendingButton.props.focusable).toBe(false);
    const browserPendingButton = await renderBrowserKeyboardButton(pendingButton);
    expect(browserPendingButton.props.tabIndex).toBe(-1);
    const pendingOnClick = pendingButton.props.onClick as
      | ((event: { altKey: boolean; preventDefault: () => void; stopPropagation: () => void }) => void)
      | undefined;
    if (!pendingOnClick) throw new Error('Der laufende Browser-Button besitzt keinen Click-Handler.');
    await act(async () => {
      pendingOnClick({ altKey: false, preventDefault: jest.fn(), stopPropagation: jest.fn() });
      pendingOnClick({ altKey: false, preventDefault: jest.fn(), stopPropagation: jest.fn() });
    });
    expect(mockedApi.__requestAccountDeletion).toHaveBeenCalledTimes(1);

    await act(async () => {
      rejectFirstDeletionRequest(
        new Error('Internal deletion failure at db-private-17; trace=slow-api-delete-8842'),
      );
    });

    expect((await view.findByTestId('auth-error-message')).props.children).toBe(
      'Der Bestätigungslink konnte nicht gesendet werden. Bitte versuche es erneut.',
    );
    expect(view.getByTestId('auth-error-message').props.children)
      .not.toContain('slow-api-delete-8842');
    expect(view.getByTestId('delete-account-confirm-button').props.accessibilityState).toMatchObject({
      disabled: false,
      busy: false,
    });
    expect(auth.signInWithOtp).not.toHaveBeenCalled();

    const browserRetryButton = await renderBrowserKeyboardButton(
      view.getByTestId('delete-account-confirm-button'),
    );
    await act(async () => pressBrowserButtonWithKey(browserRetryButton, 'Enter'));

    expect(await view.findByText(/Bestätigungslink an test@example\.invalid gesendet/)).toBeTruthy();
    expect(view.queryByTestId('delete-account-confirmation-title')).toBeNull();
    expect(mockedApi.__requestAccountDeletion).toHaveBeenCalledTimes(2);
    expect(auth.signInWithOtp).toHaveBeenCalledTimes(1);
    expect(auth.signInWithOtp).toHaveBeenLastCalledWith({
      email: 'test@example.invalid',
      options: {
        emailRedirectTo:
          'cupcal-test://auth/confirm?flow=cupcal-account-deletion&deletion_token=retry.confirmation.token',
        shouldCreateUser: false,
      },
    });
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test('erlaubt nach einem API-Fehler im Browser einen neuen Löschlink-Versuch', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  const mockedApi = jest.requireMock('@workspace/api-client-react') as {
    __requestAccountDeletion: jest.Mock;
  };
  mockedApi.__requestAccountDeletion
    .mockImplementationOnce(async () => {
      throw Object.assign(
        new Error('Internal deletion failure at db-private-17; trace=api-delete-3901'),
        { code: 'internal_deletion_error' },
      );
    })
    .mockImplementationOnce(async () => ({
      confirmationToken: 'api-retry.confirmation.token',
      expiresAt: '2026-11-12T12:30:00.000Z',
    }));

  try {
    auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
    const view = await render(<SettingsScreen />);
    expect(await view.findByText('test@example.invalid')).toBeTruthy();
    await fireEvent.press(view.getByTestId('delete-account-button'));
    await fireEvent.press(view.getByTestId('delete-account-confirm-button'));

    const errorMessage = await view.findByTestId('auth-error-message');
    expect(errorMessage.props.children).toBe(
      'Der Bestätigungslink konnte nicht gesendet werden. Bitte versuche es erneut.',
    );
    expect(errorMessage.props.accessible).toBe(true);
    expect(errorMessage.props.accessibilityRole).toBe('alert');
    expect(errorMessage.props.accessibilityLiveRegion).toBe('assertive');
    expect(view.getByTestId('delete-account-confirmation-title')).toBeTruthy();
    expect(view.getByTestId('delete-account-confirm-button').props.accessibilityState).toMatchObject({
      disabled: false,
      busy: false,
    });
    expect(auth.signInWithOtp).not.toHaveBeenCalled();

    await fireEvent.press(view.getByTestId('delete-account-confirm-button'));

    expect(await view.findByText(/Bestätigungslink an test@example\.invalid gesendet/)).toBeTruthy();
    expect(view.queryByTestId('delete-account-confirmation-title')).toBeNull();
    expect(mockedApi.__requestAccountDeletion).toHaveBeenCalledTimes(2);
    expect(auth.signInWithOtp).toHaveBeenCalledTimes(1);
    expect(auth.signInWithOtp).toHaveBeenCalledWith({
      email: 'test@example.invalid',
      options: {
        emailRedirectTo:
          'cupcal-test://auth/confirm?flow=cupcal-account-deletion&deletion_token=api-retry.confirmation.token',
        shouldCreateUser: false,
      },
    });
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test.each(['ios', 'android'] as const)(
  'ermöglicht nach einem Fehler beim Erstellen des Löschlinks einen neuen Versuch auf %s',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const rawServerMessage = 'Private signing failure at deletion-token-72';
    const rawServerCode = 'deletion_signing_failed';
    const mockedApi = jest.requireMock('@workspace/api-client-react') as {
      __requestAccountDeletion: jest.Mock;
    };
    mockedApi.__requestAccountDeletion
      .mockImplementationOnce(async () => {
        throw Object.assign(new Error(rawServerMessage), { code: rawServerCode });
      })
      .mockImplementationOnce(async () => ({
        confirmationToken: 'retry.signed.confirmation.token',
        expiresAt: '2026-11-12T12:30:00.000Z',
      }));

    try {
      auth.getSession.mockResolvedValue({ data: { session: testSession }, error: null });
      const view = await render(<SettingsScreen />);
      expect(await view.findByText('test@example.invalid')).toBeTruthy();
      sendAccessibilityFocus.mockClear();
      await fireEvent.press(view.getByTestId('delete-account-button'));
      await fireEvent.press(view.getByTestId('delete-account-confirm-button'));

      const errorMessage = await view.findByTestId('auth-error-message');
      expect(errorMessage.props.accessible).toBe(true);
      expect(errorMessage.props.accessibilityRole).toBe('alert');
      expect(errorMessage.props.accessibilityLiveRegion).toBe('assertive');
      expect(errorMessage.props.children).toBe(
        'Der Bestätigungslink konnte nicht gesendet werden. Bitte versuche es erneut.',
      );
      expect(errorMessage.props.children).not.toContain(rawServerMessage);
      expect(errorMessage.props.children).not.toContain(rawServerCode);
      expect(view.getByTestId('delete-account-confirmation-title')).toBeTruthy();
      const focusedError = () => sendAccessibilityFocus.mock.calls.find(([target]) =>
        (target as { props?: { testID?: string } }).props?.testID === 'auth-error-message');
      if (platform === 'ios') {
        await waitFor(() => expect(focusedError()?.[1]).toBe('focus'));
      } else {
        expect(focusedError()).toBeUndefined();
      }

      const retryButton = view.getByTestId('delete-account-confirm-button');
      expect(retryButton.props.accessibilityState).toMatchObject({
        disabled: false,
        busy: false,
      });
      expect(auth.signInWithOtp).not.toHaveBeenCalled();
      await fireEvent.press(retryButton);

      expect(await view.findByText(/Bestätigungslink an test@example\.invalid gesendet/)).toBeTruthy();
      expect(view.queryByTestId('delete-account-confirmation-title')).toBeNull();
      expect(mockedApi.__requestAccountDeletion).toHaveBeenCalledTimes(2);
      expect(auth.signInWithOtp).toHaveBeenCalledTimes(1);
      expect(auth.signInWithOtp).toHaveBeenCalledWith({
        email: 'test@example.invalid',
        options: {
          emailRedirectTo:
            'cupcal-test://auth/confirm?flow=cupcal-account-deletion&deletion_token=retry.signed.confirmation.token',
          shouldCreateUser: false,
        },
      });
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('stellt eine lange Bestätigungsadresse nach Neustart bei großer Schrift wieder her', async () => {
  const compactDimensions = { width: 320, height: 480, scale: 1, fontScale: 2 };
  Dimensions.set({
    window: compactDimensions,
    screen: compactDimensions,
  });
  const registeredEmail =
    'cupcal.tournament.registration+restored.address.verification@example.invalid';
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
  };
  const view = await openSettings();
  await fireEvent.press(view.getByTestId('auth-mode-toggle'));
  await fireEvent.changeText(view.getByTestId('auth-email-input'), registeredEmail);
  await fireEvent.changeText(view.getByTestId('auth-password-input'), 'test-password');
  await fireEvent.press(view.getByTestId('auth-submit-button'));
  await view.findByTestId('registration-resend-confirmation-button');
  expect(storageMock.__values.get(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY))
    .toBe(registeredEmail);

  await act(async () => {
    view.unmount();
  });

  const restartedView = await render(<SettingsScreen />);
  const restartedScrollView = restartedView.getByTestId('settings-scroll-view');
  const restartedScreen = within(restartedScrollView);
  const restoredSuccessMessage = await restartedScreen.findByTestId('auth-success-message');
  const restoredRecipient = restartedScreen.getByTestId('confirmation-resend-recipient');
  expect(Dimensions.get('window')).toMatchObject({ width: 320, height: 480, fontScale: 2 });
  expect(restartedScrollView.props.scrollEnabled).toBe(true);
  expect(restoredSuccessMessage.props.accessibilityLabel).toBe(
    'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach. '
    + `Der Bestätigungslink wird an ${registeredEmail} gesendet.`,
  );
  expect(restoredSuccessMessage.props.numberOfLines).toBeUndefined();
  expect(restoredSuccessMessage.props.ellipsizeMode).toBeUndefined();
  expect(restoredRecipient.props.allowFontScaling).not.toBe(false);
  expect(restoredRecipient.props.children).toEqual([
    'Der Bestätigungslink wird an ',
    registeredEmail,
    ' gesendet.',
  ]);
  expect(restoredRecipient.props.numberOfLines).toBeUndefined();
  expect(restoredRecipient.props.ellipsizeMode).toBeUndefined();
  expect(StyleSheet.flatten(restoredRecipient.props.style).lineHeight).toBe(34);

  await fireEvent.scroll(restartedScrollView, {
    nativeEvent: {
      contentOffset: { x: 0, y: 800 },
      contentSize: { width: compactDimensions.width, height: 1400 },
      layoutMeasurement: { width: compactDimensions.width, height: compactDimensions.height },
    },
  });

  const resendButton = restartedScreen.getByTestId('registration-resend-confirmation-button');
  const resendLabel = restartedScreen.getByText('Bestätigungslink erneut senden');
  await waitFor(() => expect(resendButton.props.accessibilityState?.disabled).not.toBe(true));
  expect(resendButton.props.accessibilityRole).toBe('button');
  expect(resendLabel.props.allowFontScaling).not.toBe(false);
  expect(resendLabel.props.numberOfLines).toBeUndefined();
  expect(resendLabel.props.ellipsizeMode).toBeUndefined();

  await fireEvent.changeText(
    restartedView.getByTestId('auth-email-input'),
    'changed@example.invalid',
  );
  expect(restartedScreen.getByTestId('auth-success-message').props.accessibilityLabel).toContain(
    registeredEmail,
  );
  await fireEvent.press(resendButton);

  expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledWith(
    registeredEmail,
    'cupcal-test://auth/confirm',
  );
  expect(await restartedView.findByText(
    'Wenn dein Konto noch nicht bestätigt ist, erhältst du in Kürze einen neuen Bestätigungslink.',
  )).toBeTruthy();

  await act(async () => {
    mockSupabase.__emitAuthStateChange('SIGNED_IN', testSession);
  });
  await waitFor(() => {
    expect(storageMock.__values.has(PENDING_ACCOUNT_CONFIRMATION_EMAIL_KEY)).toBe(false);
  });
  await act(async () => {
    restartedView.unmount();
  });

  const cooldownView = await openSettings();
  await fireEvent.changeText(cooldownView.getByTestId('auth-email-input'), 'test@example.invalid');
  await fireEvent.press(cooldownView.getByTestId('resend-confirmation-button'));
  expect(storageMock.__values.has(ACCOUNT_CONFIRMATION_RESEND_AVAILABLE_AT_KEY)).toBe(true);
  await act(async () => cooldownView.unmount());

  const cooldownRestartedView = await openSettings();
  const button = cooldownRestartedView.getByTestId('resend-confirmation-button');
  expect(button.props.accessibilityState).toMatchObject({ disabled: true, busy: false });
  expect(button.props.accessibilityLabel).toBe(
    'Gib zuerst eine E-Mail-Adresse ein, um den Bestätigungslink erneut zu senden',
  );
  expect(cooldownRestartedView.getByText('Zuerst E-Mail-Adresse eingeben')).toBeTruthy();

  await fireEvent.changeText(
    cooldownRestartedView.getByTestId('auth-email-input'),
    'test@example.invalid',
  );
  expect(button.props.accessibilityLabel).toMatch(
    /^Bestätigungslink erneut senden\. Gesperrt\. Noch \d+ Sekunden Wartezeit\.$/,
  );
  expect(cooldownRestartedView.getByText(/Erneut senden in \d+ Sekunden/)).toBeTruthy();

  await fireEvent.press(button);
  expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(1);
  await act(async () => {
    cooldownRestartedView.unmount();
  });
});

test('berechnet die Bestätigungswartezeit nach einer längeren App-Pause neu', async () => {
  let notifyAppStateChange: ((state: AppStateStatus) => void) | undefined;
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const appStateSubscription = { remove: jest.fn() };
  const addAppStateListener = jest.spyOn(AppState, 'addEventListener').mockImplementation(
    (event, listener) => {
      if (event === 'change') {
        notifyAppStateChange = listener;
      }
      return appStateSubscription;
    },
  );
  const view = await openSettings();
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
  jest.useFakeTimers();

  try {
    await fireEvent.press(view.getByTestId('resend-confirmation-button'));
    expect(await view.findByText(
      `Erneut senden in ${ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS} Sekunden`,
    )).toBeTruthy();
    expect(notifyAppStateChange).toBeDefined();

    await act(async () => {
      notifyAppStateChange?.('background');
      jest.setSystemTime(Date.now() + 20_000);
      notifyAppStateChange?.('active');
    });

    expect(view.getByText('Erneut senden in 10 Sekunden')).toBeTruthy();
    expect(view.getByTestId('resend-confirmation-button').props.accessibilityState)
      .toMatchObject({ disabled: true, busy: false });

    announceForAccessibility.mockClear();
    await act(async () => {
      notifyAppStateChange?.('background');
      jest.setSystemTime(Date.now() + 11_000);
      notifyAppStateChange?.('active');
    });

    const button = view.getByTestId('resend-confirmation-button');
    expect(view.queryByText(/Erneut senden in \d+ Sekunden/)).toBeNull();
    expect(button.props.accessibilityState).toMatchObject({ disabled: false, busy: false });
    expect(announceForAccessibility).toHaveBeenCalledTimes(1);
    expect(announceForAccessibility).toHaveBeenLastCalledWith(
      'Die Wartezeit ist vorbei. Du kannst jetzt einen neuen Bestätigungslink anfordern.',
    );

    await act(async () => {
      notifyAppStateChange?.('active');
    });
    expect(announceForAccessibility).toHaveBeenCalledTimes(1);
    await fireEvent.press(button);
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => {
      view.unmount();
    });
    addAppStateListener.mockRestore();
    jest.useRealTimers();
  }
});

test('berechnet den Bestätigungs-Countdown nach Uhränderungen neu und gibt abgelaufene Anfragen frei', async () => {
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const appStateSubscription = { remove: jest.fn() };
  const addAppStateListener = jest.spyOn(AppState, 'addEventListener').mockImplementation(
    () => appStateSubscription,
  );
  const view = await openSettings();
  await fireEvent.changeText(view.getByTestId('auth-email-input'), 'test@example.invalid');
  jest.useFakeTimers();

  try {
    await fireEvent.press(view.getByTestId('resend-confirmation-button'));
    expect(await view.findByText(
      `Erneut senden in ${ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS} Sekunden`,
    )).toBeTruthy();

    await act(async () => {
      jest.setSystemTime(Date.now() + 8_000);
      jest.advanceTimersByTime(1_000);
    });
    expect(view.getByText('Erneut senden in 21 Sekunden')).toBeTruthy();

    await act(async () => {
      jest.setSystemTime(Date.now() - 15_000);
      jest.advanceTimersByTime(1_000);
    });
    expect(view.getByText('Erneut senden in 35 Sekunden')).toBeTruthy();
    expect(view.getByTestId('resend-confirmation-button').props.accessibilityState)
      .toMatchObject({ disabled: true, busy: false });

    await act(async () => {
      jest.setSystemTime(Date.now() + 35_000);
      jest.advanceTimersByTime(1_000);
    });
    expect(view.queryByText(/Erneut senden in \d+ Sekunden/)).toBeNull();
    expect(view.getByTestId('resend-confirmation-button').props.accessibilityState)
      .toMatchObject({ disabled: false, busy: false });
    expect(announceForAccessibility).toHaveBeenCalledWith(
      'Die Wartezeit ist vorbei. Du kannst jetzt einen neuen Bestätigungslink anfordern.',
    );

    await fireEvent.press(view.getByTestId('resend-confirmation-button'));
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => {
      view.unmount();
    });
    addAppStateListener.mockRestore();
    jest.useRealTimers();
  }
});

test('hält den Registrierungs-Bestätigungslink bis zum Ablauf des Countdowns gesperrt', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const appStateSubscription = { remove: jest.fn() };
  const addAppStateListener = jest.spyOn(AppState, 'addEventListener').mockImplementation(
    () => appStateSubscription,
  );
  let view: RenderedSettings | undefined;

  try {
    view = await openSettings();
    await fireEvent.press(view.getByTestId('auth-mode-toggle'));
    await enterCredentials(view);
    await fireEvent.press(view.getByTestId('auth-submit-button'));

    expect(await view.findByTestId('auth-success-message')).toBeTruthy();
    const resendButton = await view.findByTestId('registration-resend-confirmation-button');
    expect(view.getByTestId('auth-success-message').props.children).toBe(
      'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.',
    );

    jest.useFakeTimers();
    await fireEvent.press(resendButton);
    await waitFor(() => {
      expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(1);
      expect(view?.getByText(
        `Erneut senden in ${ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS} Sekunden`,
      )).toBeTruthy();
      expect(resendButton.props.accessibilityState).toMatchObject({ disabled: true, busy: false });
    });

    await fireEvent.press(resendButton);
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(1);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS * 1000);
    });
    await waitFor(() => {
      expect(resendButton.props.accessibilityState).toMatchObject({ disabled: false, busy: false });
    });

    await fireEvent.press(resendButton);
    await waitFor(() => {
      expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(2);
    });
  } finally {
    if (view) {
      await act(async () => {
        view?.unmount();
      });
    }
    jest.useRealTimers();
    addAppStateListener.mockRestore();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test('stellt den Android-Bestätigungs-Countdown nach einem App-Neustart aus der gespeicherten Zeit wieder her', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const mockedSupabase = jest.requireMock('@/services/supabase') as {
    requestEmailConfirmation: jest.Mock;
  };
  const storageMock = jest.requireMock('@react-native-async-storage/async-storage') as {
    __values: Map<string, string>;
  };
  const appStateSubscription = { remove: jest.fn() };
  const addAppStateListener = jest.spyOn(AppState, 'addEventListener').mockImplementation(
    () => appStateSubscription,
  );
  jest.useFakeTimers();
  const sentAt = Date.now();
  let firstView: RenderedSettings | undefined;
  let restartedView: RenderedSettings | undefined;

  try {
    firstView = await openSettings();
    await fireEvent.changeText(firstView.getByTestId('auth-email-input'), 'test@example.invalid');
    await fireEvent.press(firstView.getByTestId('resend-confirmation-button'));
    await waitFor(() => {
      expect(firstView?.getByText(
        `Erneut senden in ${ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS} Sekunden`,
      )).toBeTruthy();
    });

    const storedAvailableAt = Number(
      storageMock.__values.get(ACCOUNT_CONFIRMATION_RESEND_AVAILABLE_AT_KEY),
    );
    expect(storedAvailableAt).toBe(
      sentAt + ACCOUNT_CONFIRMATION_RESEND_COOLDOWN_SECONDS * 1000,
    );
    await act(async () => firstView?.unmount());
    firstView = undefined;

    jest.setSystemTime(sentAt + 12_000);
    restartedView = await openSettings();
    await fireEvent.changeText(
      restartedView.getByTestId('auth-email-input'),
      'test@example.invalid',
    );
    const resendButton = restartedView.getByTestId('resend-confirmation-button');
    await waitFor(() => {
      expect(resendButton.props.accessibilityLabel)
        .toBe('Bestätigungslink erneut senden. Gesperrt. Noch 18 Sekunden Wartezeit.');
      expect(resendButton.props.accessibilityState).toMatchObject({ disabled: true, busy: false });
    });

    await act(async () => {
      jest.setSystemTime(sentAt + 2_000);
      jest.advanceTimersByTime(1_000);
    });
    await waitFor(() => {
      expect(resendButton.props.accessibilityLabel)
        .toBe('Bestätigungslink erneut senden. Gesperrt. Noch 27 Sekunden Wartezeit.');
      expect(resendButton.props.accessibilityState).toMatchObject({ disabled: true, busy: false });
    });

    expect(Number(
      storageMock.__values.get(ACCOUNT_CONFIRMATION_RESEND_AVAILABLE_AT_KEY),
    )).toBe(storedAvailableAt);
    await act(async () => {
      jest.setSystemTime(storedAvailableAt + 1_000);
      jest.advanceTimersByTime(1_000);
    });
    await waitFor(() => {
      expect(resendButton.props.accessibilityLabel).toBe('Bestätigungslink erneut senden');
      expect(resendButton.props.accessibilityState).toMatchObject({ disabled: false, busy: false });
    });
    await fireEvent.press(resendButton);
    expect(mockedSupabase.requestEmailConfirmation).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => {
      firstView?.unmount();
      restartedView?.unmount();
    });
    jest.useRealTimers();
    addAppStateListener.mockRestore();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});
