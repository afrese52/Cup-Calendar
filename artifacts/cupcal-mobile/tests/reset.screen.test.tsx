import React from 'react';
import { beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import * as ReactNative from 'react-native';
import { AccessibilityInfo, Alert, AppState, Platform } from 'react-native';
import type { AppStateStatus } from 'react-native';

const mockSaveNewPassword = jest.fn(async (_password: string) => {});
const mockSignOut = jest.fn(async (_options: { scope: 'local' }) => ({ error: null as Error | null }));
const mockRouterReplace = jest.fn();
let mockRecoveryPending = true;
let mockPreventRemoveEnabled = false;
let mockPreventRemoveCallback: ((options: { data: { action: unknown }; repeat: () => void }) => void) | undefined;
const mockGetInitialURL = jest.fn(async () => null as string | null);
const mockHandlePasswordResetUrl = jest.fn(async (_url: string) => false);
const mockRestoreRecoverySession = jest.fn(async () => mockRecoveryPending);
let mockUrlListener: ((event: { url: string }) => void) | undefined;
const mockGetRateLimitRetryAfterSeconds = (error: unknown) => {
  if (!error || typeof error !== 'object') return null;
  const details = error as { retryAfter?: unknown; message?: unknown };
  const value = details.retryAfter;
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 && value <= 86_400 ? Math.ceil(value) : null;
  }
  if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    const seconds = Number(value.trim());
    return Number.isFinite(seconds) && seconds > 0 && seconds <= 86_400 ? Math.ceil(seconds) : null;
  }
  const message = error instanceof Error
    ? error.message
    : typeof details.message === 'string'
      ? details.message
      : '';
  const match = message.match(
    /\bretry after\s+(\d+(?:\.\d+)?)\s*(seconds?|secs?|minutes?|mins?)\b/i,
  );
  if (!match) return null;
  const multiplier = /^(?:minutes?|mins?)$/i.test(match[2]) ? 60 : 1;
  const seconds = Number(match[1]) * multiplier;
  return Number.isFinite(seconds) && seconds > 0 && seconds <= 86_400
    ? Math.ceil(seconds)
    : null;
};
const mockFriendlyAuthError = jest.fn((
  error: unknown,
  fallback: string,
  options: { includeUnknownDetails?: boolean } = {},
) => {
  const details = error && typeof error === 'object'
    ? error as { code?: unknown; status?: unknown; message?: unknown }
    : {};
  const message = error instanceof Error
    ? error.message.toLowerCase()
    : typeof details.message === 'string'
      ? details.message.toLowerCase()
      : '';
  const code = typeof details.code === 'string' ? details.code.toLowerCase() : '';
  if (message.includes('network')) {
    return 'Keine Verbindung möglich. Prüfe deine Internetverbindung und versuche es erneut.';
  }
  if (
    code === 'over_request_rate_limit' ||
    code === 'over_email_send_rate_limit' ||
    message.includes('rate limit') ||
    message.includes('too many requests') ||
    details.status === 429
  ) {
    const retryAfter = mockGetRateLimitRetryAfterSeconds(error);
    if (retryAfter !== null) {
      return `Zu viele Versuche in kurzer Zeit. Bitte warte noch ${retryAfter} ${retryAfter === 1 ? 'Sekunde' : 'Sekunden'} und versuche es dann erneut.`;
    }
    return 'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.';
  }
  if (
    typeof details.status === 'number' &&
    details.status >= 500 &&
    details.status < 600
  ) {
    return 'Supabase ist vorübergehend nicht verfügbar. Warte bitte kurz und versuche es dann erneut.';
  }
  if (code === 'cupcal_password_recovery_link_expired') {
    return 'Der Wiederherstellungslink ist abgelaufen oder wurde bereits verwendet. Fordere bitte einen neuen Link an.';
  }
  if (code === 'cupcal_password_recovery_link_invalid') {
    return 'Der Wiederherstellungslink ist ungültig oder wurde bereits verwendet. Fordere bitte einen neuen Link an.';
  }
  if (code === 'cupcal_password_recovery_link_rejected') {
    return 'Die Wiederherstellung wurde abgelehnt. Bitte fordere einen neuen Link an und öffne ihn erneut.';
  }
  if (code === 'weak_password' || message.includes('weak password')) {
    return 'Das Passwort ist zu kurz oder zu unsicher. Bitte wähle ein stärkeres Passwort.';
  }
  if (options.includeUnknownDetails === false) return fallback;
  if (message || code || typeof details.status === 'number') {
    return `Supabase hat die Anfrage abgelehnt: ${message} · Code: ${code} · HTTP ${details.status}`;
  }
  return fallback;
});
const mockUsePreventRemove = jest.fn(
  (preventRemove: boolean, callback?: (options: { data: { action: unknown }; repeat: () => void }) => void) => {
    mockPreventRemoveEnabled = preventRemove;
    mockPreventRemoveCallback = callback;
    return jest.fn();
  },
);

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('expo-linking', () => ({
  getInitialURL: mockGetInitialURL,
  addEventListener: (_type: string, listener: (event: { url: string }) => void) => {
    mockUrlListener = listener;
    return { remove: jest.fn() };
  },
}));
jest.mock('expo-router', () => ({
  router: { replace: mockRouterReplace },
  usePreventRemove: mockUsePreventRemove,
}));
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
    destructive: '#c00',
    accent: '#def',
    border: '#ddd',
    input: '#fff',
  }),
}));
jest.mock('@/services/supabase', () => ({
  supabase: {
    auth: {
      getSession: jest.fn(async () => ({
        data: { session: { user: { id: 'account-id' } } },
        error: null,
      })),
      signOut: mockSignOut,
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: jest.fn() } },
      }),
    },
  },
  isPasswordRecoveryPending: () => mockRecoveryPending,
  markPasswordRecoverySession: jest.fn(),
  restorePasswordRecoverySession: mockRestoreRecoverySession,
  handlePasswordResetUrl: mockHandlePasswordResetUrl,
  friendlyPasswordResetError: (error: unknown, fallback: string) =>
    mockFriendlyAuthError(error, fallback, { includeUnknownDetails: false }),
  PASSWORD_MIN_LENGTH: 6,
  saveNewPassword: mockSaveNewPassword,
  getRateLimitRetryAfterSeconds: (error: unknown) => {
    return mockGetRateLimitRetryAfterSeconds(error);
  },
}));

const { default: ResetPasswordScreen } = require('../app/auth/reset') as {
  default: React.ComponentType;
};

beforeEach(() => {
  mockFriendlyAuthError.mockClear();
  mockSaveNewPassword.mockReset().mockRejectedValue(new Error('Network request failed'));
  mockSignOut.mockReset().mockResolvedValue({ error: null });
  mockRouterReplace.mockClear();
  mockRecoveryPending = true;
  mockGetInitialURL.mockReset().mockResolvedValue(null);
  mockHandlePasswordResetUrl.mockReset().mockResolvedValue(false);
  mockRestoreRecoverySession.mockReset().mockImplementation(async () => mockRecoveryPending);
  mockUrlListener = undefined;
  mockUsePreventRemove.mockClear();
  mockPreventRemoveEnabled = false;
  mockPreventRemoveCallback = undefined;
});

test.each([
  [
    'mit Retry-After',
    Object.assign(new Error('Too many requests retry after 30 seconds'), {
      code: 'over_request_rate_limit',
      status: 429,
    }),
    'Zu viele Versuche in kurzer Zeit. Bitte warte noch 30 Sekunden und versuche es dann erneut.',
    true,
  ],
  [
    'ohne Retry-After',
    Object.assign(new Error('Too many requests'), {
      code: 'over_request_rate_limit',
      status: 429,
    }),
    'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.',
    false,
  ],
])(
  'zeigt beim Prüfen des Wiederherstellungslinks die Serverwartezeit %s',
  async (_case, error, expectedMessage, hasExactWait) => {
    mockRecoveryPending = false;
    mockGetInitialURL.mockResolvedValueOnce(
      'cupcal-android://auth/reset?flow=cupcal-password-reset&code=retryable-code',
    );
    mockHandlePasswordResetUrl.mockRejectedValueOnce(error);

    const view = await render(<ResetPasswordScreen />);

    expect(await view.findByText(expectedMessage)).toBeTruthy();
    expect(view.getByText(/Die Anfrage wurde vorübergehend begrenzt/)).toBeTruthy();
    expect(view.queryByText(/ungültig, abgelaufen oder wurde bereits verwendet/)).toBeNull();
    expect(mockHandlePasswordResetUrl).toHaveBeenCalledTimes(1);
    if (hasExactWait) {
      const countdownText = view
        .getByTestId('reset-password-retry-countdown')
        .props.children.join('');
      expect(countdownText).toMatch(/^Du kannst es in \d+ Sekunden erneut versuchen\.$/);
    } else {
      expect(view.queryByTestId('reset-password-retry-countdown')).toBeNull();
    }
  },
);

test('zeigt den HTTP-503-Fehler am Reset-Link und öffnet nach erfolgreichem Versuch das Formular', async () => {
  const recoveryUrl =
    'cupcal-android://auth/reset?flow=cupcal-password-reset&code=retryable-code';
  const serverError = { message: 'Service unavailable', status: 503 };
  const serverMessage =
    'Supabase ist vorübergehend nicht verfügbar. Warte bitte kurz und versuche es dann erneut.';
  mockRecoveryPending = false;
  mockGetInitialURL.mockResolvedValueOnce(recoveryUrl);
  mockHandlePasswordResetUrl
    .mockRejectedValueOnce(serverError)
    .mockResolvedValueOnce(true);

  const view = await render(<ResetPasswordScreen />);

  expect(serverError instanceof Error).toBe(false);
  expect(await view.findByText(serverMessage)).toBeTruthy();
  expect(view.getByText(
    'Der Wiederherstellungslink konnte noch nicht geprüft werden. Bitte versuche es in Kürze erneut.',
  )).toBeTruthy();
  expect(view.queryByText(/ungültig, abgelaufen oder wurde bereits verwendet/)).toBeNull();
  expect(view.queryByTestId('reset-password-input')).toBeNull();
  expect(mockHandlePasswordResetUrl).toHaveBeenCalledTimes(1);

  mockRecoveryPending = true;
  await act(async () => {
    mockUrlListener?.({ url: recoveryUrl });
  });

  expect(await view.findByTestId('reset-password-input')).toBeTruthy();
  expect(view.getByTestId('reset-password-confirm-input')).toBeTruthy();
  expect(view.queryByText(serverMessage)).toBeNull();
  expect(view.getByText('Lege ein neues Passwort für dein CupCal-Konto fest.')).toBeTruthy();
  expect(mockHandlePasswordResetUrl).toHaveBeenCalledTimes(2);
  expect(mockHandlePasswordResetUrl).toHaveBeenNthCalledWith(1, recoveryUrl);
  expect(mockHandlePasswordResetUrl).toHaveBeenNthCalledWith(2, recoveryUrl);
});

test('zeigt die geltende Passwortlänge vor dem Speichern', async () => {
  const view = await render(<ResetPasswordScreen />);

  expect(
    await view.findByText(
      'Mindestens 6 Zeichen. CupCal zählt einzelne Unicode-Zeichen. Ein zusammengesetztes Emoji kann aus mehreren Unicode-Zeichen bestehen. Ein Akzentbuchstabe kann je nach Schreibweise aus einem oder zwei Unicode-Zeichen bestehen.',
    ),
  ).toBeTruthy();
  expect(view.getByTestId('reset-password-submit-button')).toBeTruthy();
});

test('hält Passwortregel, Eingaben, Fehlermeldung und Rückkehraktion bei 200 Prozent Schrift erreichbar', async () => {
  const originalWindow = ReactNative.Dimensions.get('window');
  const originalScreen = ReactNative.Dimensions.get('screen');
  const originalPlatformOS = Platform.OS;
  const compactDimensions = { width: 320, height: 480, scale: 1, fontScale: 2 };
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  ReactNative.Dimensions.set({
    window: compactDimensions,
    screen: compactDimensions,
  });
  mockSaveNewPassword
    .mockRejectedValueOnce(Object.assign(new Error('Service unavailable'), { status: 503 }))
    .mockResolvedValueOnce(undefined);

  try {
    const view = await render(<ResetPasswordScreen />);
    const scrollView = view.getByTestId('reset-password-scroll-view');
    const policy = view.getByTestId('reset-password-policy');
    const fullPolicy =
      'Mindestens 6 Zeichen. CupCal zählt einzelne Unicode-Zeichen. Ein zusammengesetztes Emoji kann aus mehreren Unicode-Zeichen bestehen. Ein Akzentbuchstabe kann je nach Schreibweise aus einem oder zwei Unicode-Zeichen bestehen.';

    expect(ReactNative.Dimensions.get('window').fontScale).toBe(2);
    expect(scrollView.props.scrollEnabled).toBe(true);
    expect(ReactNative.StyleSheet.flatten(scrollView.props.style).flex).toBe(1);
    expect(policy.props.children).toBe(fullPolicy);
    expect(policy.props.accessibilityLabel).toBe(fullPolicy);
    expect(policy.props.allowFontScaling).not.toBe(false);
    expect(policy.props.numberOfLines).toBeUndefined();
    expect(policy.props.ellipsizeMode).toBeUndefined();
    expect(ReactNative.StyleSheet.flatten(policy.props.style).lineHeight).toBe(36);

    const passwordInput = view.getByTestId('reset-password-input');
    const confirmationInput = view.getByTestId('reset-password-confirm-input');
    const saveButton = view.getByTestId('reset-password-submit-button');
    expect(passwordInput.props.allowFontScaling).not.toBe(false);
    expect(confirmationInput.props.allowFontScaling).not.toBe(false);
    expect(ReactNative.StyleSheet.flatten(passwordInput.props.style).height).toBeUndefined();
    expect(ReactNative.StyleSheet.flatten(confirmationInput.props.style).height).toBeUndefined();
    expect(saveButton.props.accessibilityLabel).toBe('Passwort speichern');

    await fireEvent.scroll(scrollView, {
      nativeEvent: {
        contentOffset: { x: 0, y: 600 },
        contentSize: { width: 320, height: 1200 },
        layoutMeasurement: { width: 320, height: 320 },
      },
    });
    expect(view.getByTestId('reset-password-input')).toBeTruthy();
    expect(view.getByTestId('reset-password-confirm-input')).toBeTruthy();
    expect(view.getByTestId('reset-password-submit-button')).toBeTruthy();

    await fireEvent.changeText(passwordInput, 'Mein-neues-Passwort-123');
    await fireEvent.changeText(confirmationInput, 'Mein-neues-Passwort-123');
    await fireEvent.press(view.getByTestId('reset-password-submit-button'));

    const error = await view.findByText(
      'Supabase ist vorübergehend nicht verfügbar. Warte bitte kurz und versuche es dann erneut.',
    );
    expect(error.props.numberOfLines).toBeUndefined();
    expect(error.props.ellipsizeMode).toBeUndefined();
    expect(error.props.allowFontScaling).not.toBe(false);
    expect(ReactNative.StyleSheet.flatten(error.props.style).lineHeight).toBe(36);
    expect(view.getByTestId('reset-password-submit-button').props.disabled).not.toBe(true);

    await fireEvent.press(view.getByTestId('reset-password-submit-button'));
    const success = await view.findByTestId('reset-password-success-message');
    expect(success.props.accessibilityRole).toBe('status');
    expect(success.props.accessibilityLiveRegion).toBe('polite');
    expect(success.props.numberOfLines).toBeUndefined();
    expect(success.props.allowFontScaling).not.toBe(false);
    expect(ReactNative.StyleSheet.flatten(success.props.style).lineHeight).toBe(42);
    expect(view.getByTestId('reset-password-return-button').props.accessibilityLabel)
      .toBe('Zur Anmeldung');
  } finally {
    await act(async () => {
      ReactNative.Dimensions.set({
        window: originalWindow,
        screen: originalScreen,
      });
    });
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test.each(['ios', 'android'] as const)(
  'stellt die vollständige Passwortregel auf %s als einzelne Screenreader-Beschriftung bereit',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const announceSpy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});

    try {
      const view = await render(<ResetPasswordScreen />);
      await waitFor(() => expect(view.getByTestId('reset-password-policy')).toBeTruthy());

      const policy = view.getByTestId('reset-password-policy');
      const fullPolicy =
        'Mindestens 6 Zeichen. CupCal zählt einzelne Unicode-Zeichen. Ein zusammengesetztes Emoji kann aus mehreren Unicode-Zeichen bestehen. Ein Akzentbuchstabe kann je nach Schreibweise aus einem oder zwei Unicode-Zeichen bestehen.';
      expect(view.queryAllByTestId('reset-password-policy')).toHaveLength(1);
      expect(policy.props.children).toBe(fullPolicy);
      expect(policy.props.accessible).toBe(true);
      expect(policy.props.accessibilityRole).toBe('text');
      expect(policy.props.accessibilityLabel).toBe(fullPolicy);
      expect(policy.props.accessibilityLiveRegion).toBeUndefined();
      expect(announceSpy).not.toHaveBeenCalled();
    } finally {
      announceSpy.mockRestore();
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('stellt eine gespeicherte Recovery-Sitzung beim Neustart für den Passwortwechsel wieder her', async () => {
  mockRecoveryPending = false;
  mockRestoreRecoverySession.mockImplementation(async () => {
    mockRecoveryPending = true;
    return true;
  });
  mockSaveNewPassword.mockResolvedValue(undefined);

  const view = await render(<ResetPasswordScreen />);
  expect(await view.findByTestId('reset-password-submit-button')).toBeTruthy();
  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  expect(await view.findByTestId('reset-password-success-message')).toBeTruthy();
  expect(mockRestoreRecoverySession).toHaveBeenCalledTimes(1);
  expect(mockSaveNewPassword).toHaveBeenCalledWith('Mein-neues-Passwort-123');
});

test('bewahrt führende und abschließende Leerzeichen im neuen Passwort', async () => {
  const password = '  Mein-neues-Passwort-123  ';
  mockSaveNewPassword.mockResolvedValue(undefined);

  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  const passwordInput = view.getByTestId('reset-password-input');
  const confirmInput = view.getByTestId('reset-password-confirm-input');
  await fireEvent.changeText(passwordInput, password);
  await fireEvent.changeText(confirmInput, password);

  expect(passwordInput.props.value).toBe(password);
  expect(confirmInput.props.value).toBe(password);

  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  expect(await view.findByTestId('reset-password-success-message')).toBeTruthy();
  expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);
  expect(mockSaveNewPassword).toHaveBeenCalledWith(password);
});

test('fordert nach dem Neustart einen neuen Link an, wenn keine Recovery-Sitzung besteht', async () => {
  mockRecoveryPending = false;
  mockRestoreRecoverySession.mockResolvedValue(false);

  const view = await render(<ResetPasswordScreen />);

  expect(await view.findByText(
    'Der Wiederherstellungslink ist ungültig, abgelaufen oder wurde bereits verwendet. Fordere bitte einen neuen Link an.',
  )).toBeTruthy();
  expect(mockRestoreRecoverySession).toHaveBeenCalledTimes(1);
  expect(view.queryByTestId('reset-password-input')).toBeNull();
  expect(view.queryByTestId('reset-password-confirm-input')).toBeNull();
  expect(view.queryByTestId('reset-password-submit-button')).toBeNull();
});

test.each([
  [
    'abgelaufenen Link',
    'cupcal-android://auth/reset?error_code=otp_expired',
    Object.assign(new Error('Provider reported an expired link'), {
      code: 'cupcal_password_recovery_link_expired',
    }),
    'Der Wiederherstellungslink ist abgelaufen oder wurde bereits verwendet. Fordere bitte einen neuen Link an.',
  ],
  [
    'ungültigen Link',
    'cupcal-android://auth/reset?error_code=email_link_invalid',
    Object.assign(new Error('Provider reported an invalid link'), {
      code: 'cupcal_password_recovery_link_invalid',
    }),
    'Der Wiederherstellungslink ist ungültig oder wurde bereits verwendet. Fordere bitte einen neuen Link an.',
  ],
  [
    'abgelehnten Link',
    'cupcal-android://auth/reset?error=access_denied',
    Object.assign(new Error('Provider rejected the recovery link'), {
      code: 'cupcal_password_recovery_link_rejected',
    }),
    'Die Wiederherstellung wurde abgelehnt. Bitte fordere einen neuen Link an und öffne ihn erneut.',
  ],
  [
    'unbekannten Providerfehler',
    'cupcal-android://auth/reset?error_code=provider_private_code',
    Object.assign(new Error('Internal provider failure: private recovery details'), {
      code: 'provider_private_code',
    }),
    'Die Wiederherstellung konnte nicht geprüft werden. Bitte öffne den Link erneut oder fordere in den Einstellungen einen neuen Wiederherstellungslink an.',
  ],
])(
  'liest TalkBack den passenden sicheren Hinweis für einen %s vor',
  async (_case, url, error, expectedMessage) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    mockRecoveryPending = false;
    mockGetInitialURL.mockResolvedValueOnce(url);
    mockHandlePasswordResetUrl.mockRejectedValueOnce(error);

    try {
      const view = await render(<ResetPasswordScreen />);
      const message = await view.findByText(expectedMessage);

      expect(message.props.accessible).toBe(true);
      expect(message.props.accessibilityRole).toBe('text');
      expect(message.props.accessibilityLiveRegion).toBe('assertive');
      expect(mockHandlePasswordResetUrl).toHaveBeenCalledWith(url);
      expect(view.queryByText(/private recovery details|provider_private_code/i)).toBeNull();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('blockiert das Reset-Formular bei einem Speicherlesefehler und zeigt sichere nächste Schritte', async () => {
  mockRecoveryPending = false;
  mockRestoreRecoverySession.mockRejectedValue(
    new Error('SecureStore read failed: private storage detail'),
  );

  const view = await render(<ResetPasswordScreen />);

  const nextStepMessage = await view.findByText(
    'Die Wiederherstellung konnte nicht geprüft werden. Bitte öffne den Link erneut oder fordere in den Einstellungen einen neuen Wiederherstellungslink an.',
  );
  expect(nextStepMessage.props.accessible).toBe(true);
  expect(nextStepMessage.props.accessibilityRole).toBe('alert');
  expect(view.getByTestId('reset-password-return-button')).toBeTruthy();
  expect(view.queryByTestId('reset-password-input')).toBeNull();
  expect(view.queryByTestId('reset-password-confirm-input')).toBeNull();
  expect(view.queryByTestId('reset-password-submit-button')).toBeNull();
  expect(view.queryByText(/SecureStore read failed|private storage detail/i)).toBeNull();
  expect(mockRestoreRecoverySession).toHaveBeenCalledTimes(1);
  expect(mockSaveNewPassword).not.toHaveBeenCalled();
});

test('weist beim Zurücksetzen fünf Emojis sichtbar ab und akzeptiert sechs', async () => {
  mockSaveNewPassword.mockImplementation(async (password: string) => {
    if ([...password].length < 6) {
      throw Object.assign(new Error('Password is too weak'), { code: 'weak_password' });
    }
  });

  const view = await render(<ResetPasswordScreen />);
  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('reset-password-input'), '😀'.repeat(5));
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), '😀'.repeat(5));
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  expect(await view.findByText(
    'Das Passwort ist zu kurz oder zu unsicher. Bitte wähle ein stärkeres Passwort.',
  )).toBeTruthy();
  expect(view.getByTestId('reset-password-submit-button')).toBeTruthy();
  expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);
  expect(mockSaveNewPassword).toHaveBeenCalledWith('😀'.repeat(5));

  await fireEvent.changeText(view.getByTestId('reset-password-input'), '😀'.repeat(6));
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), '😀'.repeat(6));
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  expect(await view.findByText('Passwort geändert')).toBeTruthy();
  expect(mockSaveNewPassword).toHaveBeenNthCalledWith(2, '😀'.repeat(6));
});

test('behält einen Speicher-Netzwerkfehler beim Bearbeiten und ersetzt ihn beim nächsten Versuch', async () => {
  const networkErrorMessage =
    'Keine Verbindung möglich. Prüfe deine Internetverbindung und versuche es erneut.';
  const serverErrorMessage =
    'Supabase ist vorübergehend nicht verfügbar. Warte bitte kurz und versuche es dann erneut.';
  mockSaveNewPassword
    .mockRejectedValueOnce(new Error('Network request failed'))
    .mockRejectedValueOnce(Object.assign(new Error('Service unavailable'), { status: 503 }));

  const view = await render(<ResetPasswordScreen />);
  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  const passwordInput = view.getByTestId('reset-password-input');
  const confirmInput = view.getByTestId('reset-password-confirm-input');
  await fireEvent.changeText(passwordInput, 'Mein-neues-Passwort-123');
  await fireEvent.changeText(confirmInput, 'Mein-neues-Passwort-123');
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  expect(await view.findByText(networkErrorMessage)).toBeTruthy();

  await fireEvent.changeText(passwordInput, 'Mein-neues-Passwort-456');
  expect(view.getByText(networkErrorMessage)).toBeTruthy();
  await fireEvent.changeText(confirmInput, 'Mein-neues-Passwort-456');
  expect(view.getByText(networkErrorMessage)).toBeTruthy();

  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  expect(await view.findByText(serverErrorMessage)).toBeTruthy();
  expect(view.queryByText(networkErrorMessage)).toBeNull();
  expect(mockSaveNewPassword).toHaveBeenCalledTimes(2);
  expect(mockSaveNewPassword).toHaveBeenNthCalledWith(2, 'Mein-neues-Passwort-456');
});

test.each([
  { field: 'Neues Passwort', testID: 'reset-password-input' },
  { field: 'Passwortbestätigung', testID: 'reset-password-confirm-input' },
])('fängt Aktualisieren und Schließen bei Eingaben im Feld „$field“ ab', async ({ testID }) => {
  const originalPlatformOS = Platform.OS;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const addEventListener = jest.fn<(type: string, listener: EventListenerOrEventListenerObject) => void>();
  const removeEventListener = jest.fn<(type: string, listener: EventListenerOrEventListenerObject) => void>();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { addEventListener, removeEventListener },
  });
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });

  try {
    const view = await render(<ResetPasswordScreen />);
    await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
    expect(addEventListener).not.toHaveBeenCalled();

    await fireEvent.changeText(view.getByTestId(testID), 'Mein-neues-Passwort');
    expect(addEventListener).toHaveBeenCalledWith('beforeunload', expect.any(Function));

    const listener = addEventListener.mock.calls.find(([eventName]) => eventName === 'beforeunload')?.[1];
    if (typeof listener !== 'function') throw new Error('beforeunload-Listener wurde nicht registriert.');
    const preventDefault = jest.fn();
    const event = {
      preventDefault,
      returnValue: undefined,
    } as unknown as BeforeUnloadEvent;
    (listener as (event: BeforeUnloadEvent) => void)(event);

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(event.returnValue).toBe('');

    await fireEvent.changeText(view.getByTestId(testID), '');
    expect(removeEventListener).toHaveBeenCalledWith('beforeunload', listener);
  } finally {
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: originalPlatformOS,
    });
    if (originalWindow) {
      Object.defineProperty(globalThis, 'window', originalWindow);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  }
});

test('hält die Browserwarnung während einer verzögerten Speicherung aktiv und entfernt sie nach Erfolg', async () => {
  const originalPlatformOS = Platform.OS;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const addEventListener = jest.fn<(type: string, listener: EventListenerOrEventListenerObject) => void>();
  const removeEventListener = jest.fn<(type: string, listener: EventListenerOrEventListenerObject) => void>();
  let finishSave!: () => void;
  mockSaveNewPassword.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishSave = resolve;
      }),
  );
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { addEventListener, removeEventListener },
  });
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });

  try {
    const view = await render(<ResetPasswordScreen />);
    await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
    await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort');
    await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort');
    const listenerBeforeSave = addEventListener.mock.calls.at(-1)?.[1];
    if (typeof listenerBeforeSave !== 'function') {
      throw new Error('beforeunload-Listener wurde vor dem Speichern nicht registriert.');
    }

    await fireEvent.press(view.getByTestId('reset-password-submit-button'));
    await waitFor(() => expect(view.getByText('Wird gespeichert …')).toBeTruthy());
    const listenerDuringSave = addEventListener.mock.calls.at(-1)?.[1];
    if (typeof listenerDuringSave !== 'function') {
      throw new Error('beforeunload-Listener fehlt während des Speicherns.');
    }

    expect(removeEventListener).toHaveBeenCalledWith('beforeunload', listenerBeforeSave);
    expect(removeEventListener).not.toHaveBeenCalledWith('beforeunload', listenerDuringSave);
    const preventDefault = jest.fn();
    const event = { preventDefault, returnValue: undefined } as unknown as BeforeUnloadEvent;
    (listenerDuringSave as (event: BeforeUnloadEvent) => void)(event);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(event.returnValue).toBe('');

    await act(async () => finishSave());
    expect(await view.findByText('Passwort geändert')).toBeTruthy();
    await waitFor(() => expect(removeEventListener).toHaveBeenCalledWith('beforeunload', listenerDuringSave));
  } finally {
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: originalPlatformOS,
    });
    if (originalWindow) {
      Object.defineProperty(globalThis, 'window', originalWindow);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  }
});

test.each(['ios', 'android'] as const)(
  'stellt die unabhängigen Passwortschalter für %s screenreaderfreundlich bereit',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });

    try {
      const view = await render(<ResetPasswordScreen />);

      await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
      await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
      await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');

      expect(view.getByTestId('reset-password-input').props.accessibilityLabel).toBe('Neues Passwort');
      expect(view.getByTestId('reset-password-confirm-input').props.accessibilityLabel).toBe(
        'Neues Passwort bestätigen',
      );
      expect(view.getByTestId('reset-password-input').props.secureTextEntry).toBe(true);
      expect(view.getByTestId('reset-password-confirm-input').props.secureTextEntry).toBe(true);

      const passwordToggle = view.getByTestId('reset-password-visibility-toggle');
      const confirmToggle = view.getByTestId('reset-password-confirm-visibility-toggle');
      expect(passwordToggle.props.accessibilityRole).toBe('switch');
      expect(passwordToggle.props.accessibilityLabel).toBe('Neues Passwort anzeigen');
      expect(passwordToggle.props.accessibilityState).toEqual({ checked: false });
      expect(confirmToggle.props.accessibilityRole).toBe('switch');
      expect(confirmToggle.props.accessibilityLabel).toBe('Passwortbestätigung anzeigen');
      expect(confirmToggle.props.accessibilityState).toEqual({ checked: false });

      await fireEvent.press(passwordToggle);

      expect(view.getByTestId('reset-password-input').props.secureTextEntry).toBe(false);
      expect(view.getByTestId('reset-password-visibility-toggle').props.accessibilityLabel).toBe(
        'Neues Passwort verbergen',
      );
      expect(view.getByTestId('reset-password-visibility-toggle').props.accessibilityState).toEqual({
        checked: true,
      });
      expect(view.getByTestId('reset-password-confirm-input').props.secureTextEntry).toBe(true);
      expect(view.getByTestId('reset-password-confirm-visibility-toggle').props.accessibilityLabel).toBe(
        'Passwortbestätigung anzeigen',
      );
      expect(view.getByTestId('reset-password-confirm-visibility-toggle').props.accessibilityState).toEqual({
        checked: false,
      });

      await fireEvent.press(view.getByTestId('reset-password-confirm-visibility-toggle'));

      expect(view.getByTestId('reset-password-input').props.secureTextEntry).toBe(false);
      expect(view.getByTestId('reset-password-confirm-input').props.secureTextEntry).toBe(false);
      expect(view.getByTestId('reset-password-confirm-visibility-toggle').props.accessibilityLabel).toBe(
        'Passwortbestätigung verbergen',
      );
      expect(view.getByTestId('reset-password-confirm-visibility-toggle').props.accessibilityState).toEqual({
        checked: true,
      });

      await fireEvent.press(view.getByTestId('reset-password-visibility-toggle'));

      expect(view.getByTestId('reset-password-input').props.secureTextEntry).toBe(true);
      expect(view.getByTestId('reset-password-confirm-input').props.secureTextEntry).toBe(false);
      expect(view.getByTestId('reset-password-visibility-toggle').props.accessibilityLabel).toBe(
        'Neues Passwort anzeigen',
      );
      expect(view.getByTestId('reset-password-visibility-toggle').props.accessibilityState).toEqual({
        checked: false,
      });
      expect(view.getByTestId('reset-password-confirm-visibility-toggle').props.accessibilityState).toEqual({
        checked: true,
      });
      expect(view.getByTestId('reset-password-input').props.value).toBe('Mein-neues-Passwort-123');
      expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('Mein-neues-Passwort-123');
    } finally {
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: originalPlatformOS,
      });
    }
  },
);

test.each(['ios', 'android'] as const)(
  'behält bei langen Passwörtern auf %s Cursorposition und aktives Feld beim Einblenden',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const focusTextInputSpy = jest
      .spyOn(ReactNative.TextInput.State, 'focusTextInput')
      .mockImplementation(() => {});
    const longPassword = `CupCal-${'LangUndSicher-123'.repeat(8)}-Ende!`;
    const selection = { start: 84, end: 84 };

    try {
      const view = await render(<ResetPasswordScreen />);
      await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());

      const passwordInput = view.getByTestId('reset-password-input');
      await fireEvent.changeText(passwordInput, longPassword);
      await fireEvent(passwordInput, 'focus');
      await fireEvent(passwordInput, 'selectionChange', { nativeEvent: { selection } });
      const passwordToggle = view.getByTestId('reset-password-visibility-toggle');
      await fireEvent(passwordToggle, 'pressIn');
      await fireEvent(passwordInput, 'blur');
      await fireEvent.press(passwordToggle);

      await waitFor(() => expect(view.getByTestId('reset-password-input').props.secureTextEntry).toBe(false));
      await waitFor(() => expect(focusTextInputSpy).toHaveBeenCalledTimes(1));
      expect(view.getByTestId('reset-password-input').props.value).toBe(longPassword);
      expect(view.getByTestId('reset-password-input').props.selection).toEqual(selection);
      const continuedPassword = `${longPassword.slice(0, selection.start)}X${longPassword.slice(selection.end)}`;
      const continuedSelection = { start: selection.start + 1, end: selection.start + 1 };
      await fireEvent.changeText(view.getByTestId('reset-password-input'), continuedPassword);
      await fireEvent(view.getByTestId('reset-password-input'), 'selectionChange', {
        nativeEvent: { selection: continuedSelection },
      });
      expect(view.getByTestId('reset-password-input').props.value).toBe(continuedPassword);
      expect(view.getByTestId('reset-password-input').props.selection).toEqual(continuedSelection);

      const confirmInput = view.getByTestId('reset-password-confirm-input');
      await fireEvent.changeText(confirmInput, longPassword);
      await fireEvent(confirmInput, 'focus');
      await fireEvent(confirmInput, 'selectionChange', { nativeEvent: { selection } });
      const confirmToggle = view.getByTestId('reset-password-confirm-visibility-toggle');
      await fireEvent(confirmToggle, 'pressIn');
      await fireEvent(confirmInput, 'blur');
      await fireEvent.press(confirmToggle);

      await waitFor(() => expect(view.getByTestId('reset-password-confirm-input').props.secureTextEntry).toBe(false));
      await waitFor(() => expect(focusTextInputSpy).toHaveBeenCalledTimes(2));
      expect(view.getByTestId('reset-password-confirm-input').props.value).toBe(longPassword);
      expect(view.getByTestId('reset-password-confirm-input').props.selection).toEqual(selection);
      await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), continuedPassword);
      await fireEvent(view.getByTestId('reset-password-confirm-input'), 'selectionChange', {
        nativeEvent: { selection: continuedSelection },
      });
      expect(view.getByTestId('reset-password-confirm-input').props.value).toBe(continuedPassword);
      expect(view.getByTestId('reset-password-confirm-input').props.selection).toEqual(continuedSelection);
    } finally {
      focusTextInputSpy.mockRestore();
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('vergleicht Passwörter nach dem Sichtbar-Schalten weiterhin vor dem Speichern', async () => {
  mockSaveNewPassword.mockResolvedValue(undefined);
  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Anderes-Passwort-456');
  await fireEvent.press(view.getByTestId('reset-password-visibility-toggle'));
  await fireEvent.press(view.getByTestId('reset-password-confirm-visibility-toggle'));
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  expect(await view.findByText('Die Passwörter stimmen nicht überein.')).toBeTruthy();
  expect(mockSaveNewPassword).not.toHaveBeenCalled();

  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  expect(await view.findByText('Passwort geändert')).toBeTruthy();
  expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);
  expect(mockSaveNewPassword).toHaveBeenCalledWith('Mein-neues-Passwort-123');
});

test.each([
  {
    name: 'NFC-Passwort mit NFD-Bestätigung',
    password: 'Sicher-é-123',
    confirmPassword: 'Sicher-e\u0301-123',
    shouldMatch: false,
  },
  {
    name: 'NFD-Passwort mit NFC-Bestätigung',
    password: 'Sicher-e\u0301-123',
    confirmPassword: 'Sicher-é-123',
    shouldMatch: false,
  },
  {
    name: 'identische NFC-Eingaben',
    password: 'Sicher-é-123',
    confirmPassword: 'Sicher-é-123',
    shouldMatch: true,
  },
  {
    name: 'identische NFD-Eingaben',
    password: 'Sicher-e\u0301-123',
    confirmPassword: 'Sicher-e\u0301-123',
    shouldMatch: true,
  },
])(
  'vergleicht Akzentpasswörter exakt bei $name',
  async ({ password, confirmPassword, shouldMatch }) => {
    mockSaveNewPassword.mockResolvedValue(undefined);
    const view = await render(<ResetPasswordScreen />);

    await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
    await fireEvent.changeText(view.getByTestId('reset-password-input'), password);
    await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), confirmPassword);
    await fireEvent.press(view.getByTestId('reset-password-submit-button'));

    if (shouldMatch) {
      expect(await view.findByTestId('reset-password-success-message')).toBeTruthy();
      expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);
      expect(mockSaveNewPassword).toHaveBeenCalledWith(password);
    } else {
      const errorMessage = await view.findByText('Die Passwörter stimmen nicht überein.');
      expect(errorMessage.props.accessible).toBe(true);
      expect(mockSaveNewPassword).not.toHaveBeenCalled();
    }
  },
);

test.each([
  {
    name: 'beiden leeren Feldern',
    password: '',
    confirmPassword: '',
    message: 'Bitte gib dein neues Passwort ein und bestätige es.',
    platform: 'ios' as const,
  },
  {
    name: 'beiden leeren Feldern',
    password: '',
    confirmPassword: '',
    message: 'Bitte gib dein neues Passwort ein und bestätige es.',
    platform: 'android' as const,
  },
  {
    name: 'fehlendem neuen Passwort',
    password: '',
    confirmPassword: 'Mein-neues-Passwort-123',
    message: 'Bitte gib dein neues Passwort ein.',
    platform: 'ios' as const,
  },
  {
    name: 'fehlendem neuen Passwort',
    password: '',
    confirmPassword: 'Mein-neues-Passwort-123',
    message: 'Bitte gib dein neues Passwort ein.',
    platform: 'android' as const,
  },
  {
    name: 'fehlender Passwortbestätigung',
    password: 'Mein-neues-Passwort-123',
    confirmPassword: '',
    message: 'Bitte bestätige dein neues Passwort.',
    platform: 'ios' as const,
  },
  {
    name: 'fehlender Passwortbestätigung',
    password: 'Mein-neues-Passwort-123',
    confirmPassword: '',
    message: 'Bitte bestätige dein neues Passwort.',
    platform: 'android' as const,
  },
])(
  'zeigt bei $name auf $platform eine zugängliche Aufforderung und speichert nicht',
  async ({ password, confirmPassword, message, platform }) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    try {
      const view = await render(<ResetPasswordScreen />);

      await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
      if (password) {
        await fireEvent.changeText(view.getByTestId('reset-password-input'), password);
      }
      if (confirmPassword) {
        await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), confirmPassword);
      }
      await fireEvent.press(view.getByTestId('reset-password-submit-button'));

      const errorMessage = await view.findByText(message);
      expect(errorMessage.props.accessible).toBe(true);
      expect(errorMessage.props.accessibilityRole).toBe(platform === 'ios' ? 'alert' : 'text');
      expect(errorMessage.props.accessibilityLiveRegion).toBe(platform === 'android' ? 'assertive' : undefined);
      expect(mockSaveNewPassword).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each([
  {
    name: 'beiden leeren Feldern',
    password: '',
    confirmPassword: '',
    message: 'Bitte gib dein neues Passwort ein und bestätige es.',
  },
  {
    name: 'fehlendem neuen Passwort',
    password: '',
    confirmPassword: 'Mein-neues-Passwort-123',
    message: 'Bitte gib dein neues Passwort ein.',
  },
  {
    name: 'fehlender Passwortbestätigung',
    password: 'Mein-neues-Passwort-123',
    confirmPassword: '',
    message: 'Bitte bestätige dein neues Passwort.',
  },
  {
    name: 'abweichenden Passwörtern',
    password: 'Mein-neues-Passwort-123',
    confirmPassword: 'Anderes-neues-Passwort-456',
    message: 'Die Passwörter stimmen nicht überein.',
  },
])(
  'zeigt bei $name nach Enter die zugängliche Fehlermeldung auf iOS und Android',
  async ({ password, confirmPassword, message }) => {
    for (const platform of ['ios', 'android'] as const) {
      const originalPlatformOS = Platform.OS;
      Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
      try {
        const view = await render(<ResetPasswordScreen />);

        await waitFor(() => expect(view.getByTestId('reset-password-confirm-input')).toBeTruthy());
        if (password) {
          await fireEvent.changeText(view.getByTestId('reset-password-input'), password);
        }
        if (confirmPassword) {
          await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), confirmPassword);
        }
        await fireEvent(view.getByTestId('reset-password-confirm-input'), 'submitEditing', {
          nativeEvent: { text: confirmPassword },
        });

        const errorMessage = await view.findByText(message);
        expect(errorMessage.props.accessible).toBe(true);
        expect(errorMessage.props.accessibilityRole).toBe(platform === 'ios' ? 'alert' : 'text');
        expect(errorMessage.props.accessibilityLiveRegion).toBe(platform === 'android' ? 'assertive' : undefined);
        expect(mockSaveNewPassword).not.toHaveBeenCalled();
        await act(async () => view.unmount());
      } finally {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
      }
    }
  },
);

test.each(['ios', 'android'] as const)(
  'aktualisiert und entfernt veraltete Passwortfehler für Screenreader auf %s',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    try {
      const view = await render(<ResetPasswordScreen />);

      await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
      await fireEvent.press(view.getByTestId('reset-password-submit-button'));
      const bothMissingError = await view.findByText(
        'Bitte gib dein neues Passwort ein und bestätige es.',
      );
      expect(bothMissingError.props.accessible).toBe(true);

      await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
      expect(view.queryByText('Bitte gib dein neues Passwort ein und bestätige es.')).toBeNull();
      const confirmationMissingError = view.getByText('Bitte bestätige dein neues Passwort.');
      expect(confirmationMissingError.props.accessible).toBe(true);
      expect(confirmationMissingError.props.accessibilityRole).toBe(platform === 'ios' ? 'alert' : 'text');
      expect(confirmationMissingError.props.accessibilityLiveRegion).toBe(
        platform === 'android' ? 'assertive' : undefined,
      );

      await fireEvent.changeText(
        view.getByTestId('reset-password-confirm-input'),
        'Mein-neues-Passwort-123',
      );
      expect(view.queryByText('Bitte bestätige dein neues Passwort.')).toBeNull();
      expect(view.queryByText('Bitte gib dein neues Passwort ein und bestätige es.')).toBeNull();
      expect(mockSaveNewPassword).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('prüft fehlende Passwörter beim Bestätigen mit Enter im Browser', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  try {
    const view = await render(<ResetPasswordScreen />);

    await waitFor(() => expect(view.getByTestId('reset-password-confirm-input')).toBeTruthy());
    await fireEvent(view.getByTestId('reset-password-confirm-input'), 'submitEditing');

    const errorMessage = await view.findByText(
      'Bitte gib dein neues Passwort ein und bestätige es.',
    );
    expect(errorMessage.props.accessible).toBe(true);
    expect(errorMessage.props.accessibilityRole).toBe('text');
    expect(mockSaveNewPassword).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test.each(['ios', 'android'] as const)(
  'verhindert das Speichern unterschiedlicher Passwörter mit zugänglicher Fehlermeldung auf %s',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    try {
      const view = await render(<ResetPasswordScreen />);

      await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
      await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
      await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Ein-anderes-Passwort-456');
      await fireEvent.press(view.getByTestId('reset-password-submit-button'));

      const errorMessage = await view.findByText('Die Passwörter stimmen nicht überein.');
      expect(errorMessage.props.accessible).toBe(true);
      expect(errorMessage.props.accessibilityRole).toBe(platform === 'ios' ? 'alert' : 'text');
      expect(errorMessage.props.accessibilityLiveRegion).toBe(platform === 'android' ? 'assertive' : undefined);
      expect(mockSaveNewPassword).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each(['ios', 'android'] as const)(
  'entfernt den veralteten Passwortabweichungsfehler für Screenreader auf %s',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    try {
      const view = await render(<ResetPasswordScreen />);

      await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
      await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
      await fireEvent.changeText(
        view.getByTestId('reset-password-confirm-input'),
        'Ein-anderes-Passwort-456',
      );
      await fireEvent.press(view.getByTestId('reset-password-submit-button'));

      const mismatchError = await view.findByText('Die Passwörter stimmen nicht überein.');
      expect(mismatchError.props.accessible).toBe(true);
      expect(mismatchError.props.accessibilityRole).toBe(platform === 'ios' ? 'alert' : 'text');
      expect(mismatchError.props.accessibilityLiveRegion).toBe(
        platform === 'android' ? 'assertive' : undefined,
      );

      await fireEvent.changeText(
        view.getByTestId('reset-password-confirm-input'),
        'Mein-neues-Passwort-123',
      );
      expect(view.queryByText('Die Passwörter stimmen nicht überein.')).toBeNull();
      expect(mockSaveNewPassword).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test.each(['ios', 'android'] as const)(
  'meldet die erfolgreiche Passwortänderung unter %s als Screenreader-Status und lässt die Rückkehr zu',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: platform,
    });
    const focusSpy = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => {});
    const findNodeHandleSpy = jest.spyOn(ReactNative, 'findNodeHandle').mockReturnValue(123);
    const announceSpy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    mockSaveNewPassword.mockResolvedValue(undefined);
    try {
      const view = await render(<ResetPasswordScreen />);

      await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
      await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
      await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
      await fireEvent.press(view.getByTestId('reset-password-submit-button'));

      const successMessage = await view.findByTestId('reset-password-success-message');
      expect(successMessage.props.accessible).toBe(true);
      expect(successMessage.props.accessibilityRole).toBe('status');
      expect(successMessage.props.accessibilityLiveRegion).toBe('polite');
      expect(successMessage.props.children).toBe(
        'Dein neues Passwort ist gespeichert. Du kannst dich jetzt mit diesem Passwort anmelden.',
      );
      expect(view.getByText('Passwort geändert')).toBeTruthy();
      if (platform === 'ios') {
        await waitFor(() => expect(focusSpy).toHaveBeenCalledWith(123));
        expect(findNodeHandleSpy).toHaveBeenCalledTimes(1);
        expect(focusSpy).toHaveBeenCalledTimes(1);
      } else {
        expect(findNodeHandleSpy).not.toHaveBeenCalled();
        expect(focusSpy).not.toHaveBeenCalled();
      }
      if (platform === 'android') {
        expect(
          announceSpy.mock.calls.filter(([message]) => message === successMessage.props.children),
        ).toHaveLength(0);
      }

      const returnButton = view.getByTestId('reset-password-return-button');
      expect(returnButton.props.accessibilityRole).toBe('button');
      expect(returnButton.props.accessibilityLabel).toBe('Zur Anmeldung');
      expect(view.getByText('Zur Anmeldung')).toBeTruthy();
      await fireEvent.press(returnButton);
      expect(mockSignOut).toHaveBeenCalledWith({ scope: 'local' });
      expect(mockRouterReplace).toHaveBeenCalledWith(
        '/(tabs)/settings?authMode=sign-in&focusAccount=true',
      );
      expect(focusSpy).toHaveBeenCalledTimes(platform === 'ios' ? 1 : 0);
      expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);
    } finally {
      focusSpy.mockRestore();
      findNodeHandleSpy.mockRestore();
      announceSpy.mockRestore();
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: originalPlatformOS,
      });
    }
  },
);

test('sagt den Passworterfolg auf iOS an, wenn kein nativer Fokus-Handle verfügbar ist', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', {
    configurable: true,
    value: 'ios',
  });
  const announceSpy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  const focusSpy = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => {});
  const findNodeHandleSpy = jest.spyOn(ReactNative, 'findNodeHandle').mockReturnValue(undefined);
  mockSaveNewPassword.mockResolvedValue(undefined);

  try {
    const view = await render(<ResetPasswordScreen />);

    await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
    await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
    await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
    await fireEvent.press(view.getByTestId('reset-password-submit-button'));

    const successMessage = await view.findByTestId('reset-password-success-message');
    expect(findNodeHandleSpy).toHaveBeenCalledWith(expect.anything());
    expect(focusSpy).not.toHaveBeenCalled();
    expect(announceSpy).toHaveBeenCalledWith(successMessage.props.children);
  } finally {
    announceSpy.mockRestore();
    focusSpy.mockRestore();
    findNodeHandleSpy.mockRestore();
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: originalPlatformOS,
    });
  }
});

test('stellt den Passworterfolg auf Android ohne Fokus-Handle als höflichen Status bereit', async () => {
  const originalPlatformOS = Platform.OS;
  Object.defineProperty(Platform, 'OS', {
    configurable: true,
    value: 'android',
  });
  const announceSpy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  const focusSpy = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => {});
  const findNodeHandleSpy = jest.spyOn(ReactNative, 'findNodeHandle').mockReturnValue(undefined);
  mockSaveNewPassword.mockResolvedValue(undefined);

  try {
    const view = await render(<ResetPasswordScreen />);

    await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
    await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
    await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
    await fireEvent.press(view.getByTestId('reset-password-submit-button'));

    const successMessage = await view.findByTestId('reset-password-success-message');
    expect(findNodeHandleSpy).not.toHaveBeenCalled();
    expect(focusSpy).not.toHaveBeenCalled();
    expect(announceSpy).not.toHaveBeenCalled();
    expect(successMessage.props.accessible).toBe(true);
    expect(successMessage.props.accessibilityRole).toBe('status');
    expect(successMessage.props.accessibilityLiveRegion).toBe('polite');
    expect(successMessage.props.children).toBe(
      'Dein neues Passwort ist gespeichert. Du kannst dich jetzt mit diesem Passwort anmelden.',
    );
  } finally {
    announceSpy.mockRestore();
    focusSpy.mockRestore();
    findNodeHandleSpy.mockRestore();
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: originalPlatformOS,
    });
  }
});

test('behält den Reset-Erfolg, wenn die Anmeldung nicht geöffnet werden kann', async () => {
  mockSaveNewPassword.mockResolvedValue(undefined);
  mockSignOut.mockResolvedValueOnce({ error: new Error('Network request failed') });
  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));
  expect(await view.findByTestId('reset-password-success-message')).toBeTruthy();

  await fireEvent.press(view.getByTestId('reset-password-return-button'));

  expect(await view.findByText(
    'Dein Passwort ist geändert, aber die Anmeldung konnte nicht geöffnet werden. Bitte versuche es erneut.',
  )).toBeTruthy();
  expect(view.getByTestId('reset-password-success-message').props.children).toContain(
    'Passwort ist gespeichert',
  );
  expect(mockRouterReplace).not.toHaveBeenCalled();
  expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);

  await fireEvent.press(view.getByTestId('reset-password-return-button'));
  expect(mockRouterReplace).toHaveBeenCalledWith(
    '/(tabs)/settings?authMode=sign-in&focusAccount=true',
  );
});

test.each(['ios', 'android'] as const)(
  'kündigt einen Speicherfehler auf %s plattformgerecht an und erlaubt einen erneuten Versuch',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: platform,
    });
    const announceSpy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    try {
      const view = await render(<ResetPasswordScreen />);

      await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
      await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
      await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
      await fireEvent.press(view.getByTestId('reset-password-submit-button'));

      const errorMessage = await view.findByText(
        'Keine Verbindung möglich. Prüfe deine Internetverbindung und versuche es erneut.',
      );
      expect(errorMessage.props.accessible).toBe(true);
      expect(errorMessage.props.accessibilityRole).toBe('text');
      expect(errorMessage.props.accessibilityLiveRegion).toBe(platform === 'android' ? 'assertive' : undefined);
      expect(errorMessage.props.children).toContain('versuche es erneut');
      const failureMessage = 'Keine Verbindung möglich. Prüfe deine Internetverbindung und versuche es erneut.';
      if (platform === 'ios') {
        expect(announceSpy).toHaveBeenCalledWith('Passwort wird gespeichert …');
        expect(announceSpy.mock.calls.filter(([announcement]) => announcement === failureMessage))
          .toHaveLength(1);
      } else {
        expect(announceSpy).not.toHaveBeenCalled();
      }
      expect(view.getByTestId('reset-password-input').props.value).toBe('Mein-neues-Passwort-123');
      expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('Mein-neues-Passwort-123');
      expect(view.getByTestId('reset-password-input').props.editable).toBe(true);
      expect(view.getByTestId('reset-password-confirm-input').props.editable).toBe(true);
      expect(view.getByTestId('reset-password-submit-button')).toBeTruthy();
      expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);

      mockSaveNewPassword.mockResolvedValue(undefined);
      await fireEvent.press(view.getByTestId('reset-password-submit-button'));

      await waitFor(() => expect(view.getByText('Passwort geändert')).toBeTruthy());
      expect(view.queryByText(failureMessage)).toBeNull();
      expect(view.getByTestId('reset-password-success-message').props.children).toContain('Passwort ist gespeichert');
      if (platform === 'ios') {
        expect(announceSpy.mock.calls.filter(([announcement]) => announcement === failureMessage)).toHaveLength(1);
      }
      expect(mockSaveNewPassword).toHaveBeenCalledTimes(2);
    } finally {
      announceSpy.mockRestore();
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: originalPlatformOS,
      });
    }
  },
);

test('behält Eingaben und ermöglicht nach vorübergehender Passwort-Drosselung einen erneuten Versuch', async () => {
  mockSaveNewPassword
    .mockReset()
    .mockRejectedValueOnce(
      Object.assign(new Error('Too many requests'), {
        code: 'over_request_rate_limit',
        status: 429,
      }),
    )
    .mockResolvedValueOnce(undefined);
  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  const errorMessage = await view.findByText(
    'Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.',
  );
  expect(errorMessage.props.accessibilityRole).toBe('text');
  expect(errorMessage.props.accessibilityLiveRegion).toBe(Platform.OS === 'android' ? 'assertive' : undefined);
  expect(view.getByTestId('reset-password-input').props.value).toBe('Mein-neues-Passwort-123');
  expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('Mein-neues-Passwort-123');
  expect(view.getByTestId('reset-password-submit-button').props.accessibilityState).toEqual({
    disabled: false,
    busy: false,
  });

  await fireEvent.press(view.getByTestId('reset-password-submit-button'));
  expect(await view.findByText('Passwort geändert')).toBeTruthy();
  expect(mockSaveNewPassword).toHaveBeenCalledTimes(2);
  expect(mockSaveNewPassword).toHaveBeenNthCalledWith(1, 'Mein-neues-Passwort-123');
  expect(mockSaveNewPassword).toHaveBeenNthCalledWith(2, 'Mein-neues-Passwort-123');
});

test.each(['ios', 'android'] as const)(
  'zeigt die Wartezeit ohne Sekundenansagen und kündigt das Ende auf %s einmal an',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    mockSaveNewPassword
      .mockReset()
      .mockRejectedValueOnce(
        Object.assign(new Error('Too many requests'), {
          code: 'over_request_rate_limit',
          status: 429,
          retryAfter: 1,
        }),
      )
      .mockResolvedValueOnce(undefined);
    const view = await render(<ResetPasswordScreen />);

    await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
    await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
    await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
    const announceSpy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    const focusSpy = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => {});
    jest.useFakeTimers({ now: Date.now() });
    try {
      await fireEvent.press(view.getByTestId('reset-password-submit-button'));

      expect(
        view.getByText('Zu viele Versuche in kurzer Zeit. Bitte warte noch 1 Sekunde und versuche es dann erneut.'),
      ).toBeTruthy();
      const countdown = view.getByTestId('reset-password-retry-countdown');
      expect(countdown.props.children.join('')).toBe('Du kannst es in 1 Sekunde erneut versuchen.');
      expect(countdown.props.accessible).toBe(true);
      expect(countdown.props.accessibilityRole).toBe('text');
      expect(countdown.props.accessibilityLabel).toBe(
        'Wartezeit: Du kannst es in 1 Sekunde erneut versuchen.',
      );
      expect(countdown.props.accessibilityLiveRegion).toBeUndefined();
      expect(view.getByTestId('reset-password-submit-button').props.accessibilityLiveRegion).toBeUndefined();
      expect(view.getByTestId('reset-password-submit-button').props.accessibilityState).toMatchObject({
        disabled: true,
        busy: false,
      });
      expect(view.getByTestId('reset-password-input').props.value).toBe('Mein-neues-Passwort-123');
      expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('Mein-neues-Passwort-123');

      await act(async () => {
        jest.advanceTimersByTime(1_000);
      });
      const submitButton = view.getByTestId('reset-password-submit-button');
      expect(submitButton.props.accessibilityState).toMatchObject({
        disabled: false,
        busy: false,
      });
      const readyMessage = view.getByTestId('reset-password-retry-ready');
      expect(readyMessage.props.children).toBe(
        'Die Wartezeit ist abgelaufen. Du kannst es jetzt erneut versuchen.',
      );
      expect(readyMessage.props.accessible).toBe(true);
      expect(readyMessage.props.accessibilityRole).toBe('status');
      expect(readyMessage.props.accessibilityLiveRegion).toBe(platform === 'android' ? 'polite' : undefined);
      expect(focusSpy).not.toHaveBeenCalled();
      const readyAnnouncement = 'Die Wartezeit ist abgelaufen. Du kannst es jetzt erneut versuchen.';
      expect(announceSpy.mock.calls.filter(([message]) => message === readyAnnouncement)).toHaveLength(
        platform === 'ios' ? 1 : 0,
      );

      await fireEvent.press(submitButton);
      expect(view.getByText('Passwort geändert')).toBeTruthy();
      expect(mockSaveNewPassword).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => view.unmount());
      announceSpy.mockRestore();
      focusSpy.mockRestore();
      jest.useRealTimers();
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('berechnet die Passwort-Wartezeit nach einer längeren App-Pause neu', async () => {
  let notifyAppStateChange: ((state: AppStateStatus) => void) | undefined;
  const appStateSubscription = { remove: jest.fn() };
  const addAppStateListener = jest.spyOn(AppState, 'addEventListener').mockImplementation(
    (event, listener) => {
      if (event === 'change') notifyAppStateChange = listener;
      return appStateSubscription;
    },
  );
  mockSaveNewPassword
    .mockReset()
    .mockRejectedValueOnce(
      Object.assign(new Error('Too many requests'), {
        code: 'over_request_rate_limit',
        status: 429,
        retryAfter: 45,
      }),
    )
    .mockResolvedValueOnce(undefined);
  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
  jest.useFakeTimers({ now: Date.now() });

  try {
    await fireEvent.press(view.getByTestId('reset-password-submit-button'));
    expect(view.getByTestId('reset-password-retry-countdown').props.children.join('')).toBe(
      'Du kannst es in 45 Sekunden erneut versuchen.',
    );
    expect(notifyAppStateChange).toBeDefined();
    expect(view.getByTestId('reset-password-input').props.value).toBe('Mein-neues-Passwort-123');
    expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('Mein-neues-Passwort-123');

    await act(async () => {
      notifyAppStateChange?.('background');
      jest.setSystemTime(Date.now() + 17_000);
      notifyAppStateChange?.('active');
    });

    expect(view.getByTestId('reset-password-retry-countdown').props.children.join('')).toBe(
      'Du kannst es in 28 Sekunden erneut versuchen.',
    );
    expect(view.getByTestId('reset-password-submit-button').props.accessibilityState).toMatchObject({
      disabled: true,
      busy: false,
    });
    expect(view.getByTestId('reset-password-input').props.value).toBe('Mein-neues-Passwort-123');
    expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('Mein-neues-Passwort-123');
    expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);

    await act(async () => {
      notifyAppStateChange?.('background');
      jest.setSystemTime(Date.now() + 28_000);
      notifyAppStateChange?.('active');
    });

    expect(view.queryByTestId('reset-password-retry-countdown')).toBeNull();
    expect(view.getByTestId('reset-password-retry-ready').props.children).toBe(
      'Die Wartezeit ist abgelaufen. Du kannst es jetzt erneut versuchen.',
    );
    expect(view.getByTestId('reset-password-submit-button').props.accessibilityState).toMatchObject({
      disabled: false,
      busy: false,
    });
    expect(view.getByTestId('reset-password-input').props.value).toBe('Mein-neues-Passwort-123');
    expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('Mein-neues-Passwort-123');

    await fireEvent.press(view.getByTestId('reset-password-submit-button'));
    expect(await view.findByText('Passwort geändert')).toBeTruthy();
    expect(mockSaveNewPassword).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => view.unmount());
    expect(appStateSubscription.remove).toHaveBeenCalled();
    addAppStateListener.mockRestore();
    jest.useRealTimers();
  }
});

test('hält das Speichern bis zur exakten abgerundeten Ablaufgrenze gesperrt und behält beide Eingaben', async () => {
  mockSaveNewPassword
    .mockReset()
    .mockRejectedValueOnce(
      Object.assign(new Error('Too many requests'), {
        code: 'over_request_rate_limit',
        status: 429,
        retryAfter: 1.001,
      }),
    )
    .mockResolvedValueOnce(undefined);
  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
  jest.useFakeTimers({ now: Date.now() });
  try {
    await fireEvent.press(view.getByTestId('reset-password-submit-button'));

    expect(view.getByTestId('reset-password-retry-countdown').props.children.join('')).toBe(
      'Du kannst es in 2 Sekunden erneut versuchen.',
    );
    expect(view.getByTestId('reset-password-submit-button').props.accessibilityState).toMatchObject({
      disabled: true,
      busy: false,
    });
    expect(view.getByTestId('reset-password-input').props.value).toBe('Mein-neues-Passwort-123');
    expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('Mein-neues-Passwort-123');

    const updatedPassword = 'Ein-anderes-Passwort-456';
    await fireEvent.changeText(view.getByTestId('reset-password-input'), updatedPassword);
    await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), updatedPassword);
    expect(view.getByTestId('reset-password-retry-countdown').props.children.join('')).toBe(
      'Du kannst es in 2 Sekunden erneut versuchen.',
    );
    expect(view.getByTestId('reset-password-submit-button').props.accessibilityState).toMatchObject({
      disabled: true,
      busy: false,
    });
    expect(view.getByTestId('reset-password-input').props.value).toBe(updatedPassword);
    expect(view.getByTestId('reset-password-confirm-input').props.value).toBe(updatedPassword);

    await fireEvent(view.getByTestId('reset-password-confirm-input'), 'submitEditing');
    expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('reset-password-retry-countdown').props.children.join('')).toBe(
      'Du kannst es in 2 Sekunden erneut versuchen.',
    );

    await act(async () => {
      jest.advanceTimersByTime(1_999);
    });
    expect(view.getByTestId('reset-password-submit-button').props.accessibilityState).toMatchObject({
      disabled: true,
      busy: false,
    });
    expect(view.getByTestId('reset-password-input').props.value).toBe(updatedPassword);
    expect(view.getByTestId('reset-password-confirm-input').props.value).toBe(updatedPassword);
    expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(view.getByTestId('reset-password-submit-button').props.accessibilityState).toMatchObject({
      disabled: false,
      busy: false,
    });
    expect(view.getByTestId('reset-password-input').props.value).toBe(updatedPassword);
    expect(view.getByTestId('reset-password-confirm-input').props.value).toBe(updatedPassword);
    expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);

    await fireEvent.press(view.getByTestId('reset-password-submit-button'));
    expect(await view.findByText('Passwort geändert')).toBeTruthy();
    expect(mockSaveNewPassword).toHaveBeenCalledTimes(2);
    expect(mockSaveNewPassword).toHaveBeenNthCalledWith(2, updatedPassword);
  } finally {
    await act(async () => view.unmount());
    jest.useRealTimers();
  }
});

test.each([
  {
    seconds: 59,
    duration: '59 Sekunden',
  },
  {
    seconds: 60,
    duration: '1 Minute',
  },
  {
    seconds: 61,
    duration: '1 Minute und 1 Sekunde',
  },
  {
    seconds: 120,
    duration: '2 Minuten',
  },
  {
    seconds: 121,
    duration: '2 Minuten und 1 Sekunde',
  },
  {
    seconds: 125,
    duration: '2 Minuten und 5 Sekunden',
  },
])('formatiert eine Wartezeit von $seconds Sekunden passend zur Minutengrenze', async ({ seconds, duration }) => {
  mockSaveNewPassword.mockRejectedValueOnce(
    Object.assign(new Error('Too many requests'), {
      code: 'over_request_rate_limit',
      status: 429,
      retryAfter: seconds,
    }),
  );
  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
  jest.useFakeTimers({ now: Date.now() });
  try {
    await fireEvent.press(view.getByTestId('reset-password-submit-button'));

    expect(
      view.getByText(
        `Zu viele Versuche in kurzer Zeit. Bitte warte noch ${duration} und versuche es dann erneut.`,
      ),
    ).toBeTruthy();
    expect(view.getByTestId('reset-password-retry-countdown').props.children.join('')).toBe(
      `Du kannst es in ${duration} erneut versuchen.`,
    );
    expect(view.getByTestId('reset-password-retry-countdown').props.accessibilityLabel).toBe(
      `Wartezeit: Du kannst es in ${duration} erneut versuchen.`,
    );
    expect(view.getByText(`Bitte warten (${duration})`)).toBeTruthy();
  } finally {
    await act(async () => view.unmount());
    jest.useRealTimers();
  }
});

test('hält lange Drosselungstexte bei schmaler Breite lesbar und den gesperrten Button erreichbar', async () => {
  const originalWindow = ReactNative.Dimensions.get('window');
  const originalScreen = ReactNative.Dimensions.get('screen');
  const narrowDimensions = { width: 320, height: 480, scale: 1, fontScale: 2 };
  ReactNative.Dimensions.set({
    window: narrowDimensions,
    screen: narrowDimensions,
  });
  mockSaveNewPassword.mockRejectedValueOnce(
    Object.assign(new Error('Too many requests'), {
      code: 'over_request_rate_limit',
      status: 429,
      retryAfter: 3_665,
    }),
  );
  let view: Awaited<ReturnType<typeof render>> | undefined;

  try {
    const rendered = await render(<ResetPasswordScreen />);
    view = rendered;
    await waitFor(() => expect(rendered.getByTestId('reset-password-submit-button')).toBeTruthy());
    await fireEvent.changeText(rendered.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
    await fireEvent.changeText(rendered.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
    jest.useFakeTimers({ now: Date.now() });
    await fireEvent.press(rendered.getByTestId('reset-password-submit-button'));

    const scrollView = rendered.getByTestId('reset-password-scroll-view');
    const error = rendered.getByText(
      'Zu viele Versuche in kurzer Zeit. Bitte warte noch 61 Minuten und 5 Sekunden und versuche es dann erneut.',
    );
    const countdown = rendered.getByTestId('reset-password-retry-countdown');
    const countdownText = rendered.getByText('Du kannst es in 61 Minuten und 5 Sekunden erneut versuchen.');
    const button = rendered.getByTestId('reset-password-submit-button');
    const buttonText = rendered.getByText('Bitte warten (61 Minuten und 5 Sekunden)');

    expect(ReactNative.Dimensions.get('window').width).toBe(320);
    expect(scrollView.props.scrollEnabled).toBe(true);
    expect(ReactNative.StyleSheet.flatten(scrollView.props.style).flex).toBe(1);
    expect(countdown.props.accessibilityLabel).toBe(
      'Wartezeit: Du kannst es in 61 Minuten und 5 Sekunden erneut versuchen.',
    );
    expect(button.props.accessibilityState).toMatchObject({ disabled: true, busy: false });
    expect(buttonText.props.children).toBe('Bitte warten (61 Minuten und 5 Sekunden)');

    for (const text of [error, countdown, countdownText, buttonText]) {
      expect(text.props.numberOfLines).toBeUndefined();
      expect(text.props.ellipsizeMode).toBeUndefined();
      expect(text.props.allowFontScaling).not.toBe(false);
    }
    expect(ReactNative.StyleSheet.flatten(error.props.style).lineHeight).toBe(36);
    expect(ReactNative.StyleSheet.flatten(countdown.props.style).lineHeight).toBe(36);

    await fireEvent.scroll(scrollView, {
      nativeEvent: {
        contentOffset: { x: 0, y: 800 },
        contentSize: { width: 320, height: 1_600 },
        layoutMeasurement: { width: 320, height: 320 },
      },
    });
    expect(rendered.getByText(
      'Zu viele Versuche in kurzer Zeit. Bitte warte noch 61 Minuten und 5 Sekunden und versuche es dann erneut.',
    )).toBeTruthy();
    expect(rendered.getByTestId('reset-password-retry-countdown')).toBeTruthy();
    expect(rendered.getByText('Bitte warten (61 Minuten und 5 Sekunden)')).toBeTruthy();
    expect(rendered.getByTestId('reset-password-submit-button').props.accessibilityState)
      .toMatchObject({ disabled: true, busy: false });
  } finally {
    if (view) await act(async () => view?.unmount());
    jest.useRealTimers();
    await act(async () => {
      ReactNative.Dimensions.set({
        window: originalWindow,
        screen: originalScreen,
      });
    });
  }
});

test.each([
  ['fehlender Wert', undefined],
  ['Nullwert', null],
  ['leerer Text', ''],
  ['nicht numerischer Text', 'später'],
  ['Null', 0],
  ['negative Zahl', -1],
  ['unendlicher Wert', Infinity],
  ['nicht endliche Zahl', NaN],
  ['Wert über der Obergrenze', 86_401],
  ['sehr großer Wert', '1e100'],
])('startet für eine ungültige Serverwartezeit (%s) keinen Countdown', async (_label, retryAfter) => {
  const error = Object.assign(new Error('Too many requests'), {
    code: 'over_request_rate_limit',
    status: 429,
    ...(retryAfter === undefined ? {} : { retryAfter }),
  });
  mockSaveNewPassword.mockRejectedValueOnce(error);
  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  expect(
    await view.findByText('Zu viele Versuche in kurzer Zeit. Warte bitte einige Minuten und versuche es dann erneut.'),
  ).toBeTruthy();
  expect(view.queryByTestId('reset-password-retry-countdown')).toBeNull();
  expect(view.getByTestId('reset-password-submit-button').props.accessibilityState).toMatchObject({
    disabled: false,
    busy: false,
  });
  expect(view.getByTestId('reset-password-input').props.value).toBe('Mein-neues-Passwort-123');
  expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('Mein-neues-Passwort-123');
  await act(async () => view.unmount());
});

test('zeigt bei unerwarteten Serverfehlern nur einen sicheren Hinweis ohne Passwortdetails', async () => {
  const password = 'Mein-geheimes-Passwort-314';
  const rawServerMessage = `DB exception: failed to save password ${password}; internal host db-auth-01`;
  const serverError = Object.assign(new Error(rawServerMessage), {
    code: 'unexpected_auth_error',
    status: 400,
  });
  mockSaveNewPassword.mockRejectedValue(serverError);
  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('reset-password-input'), password);
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), password);
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  const fallback = 'Das Passwort konnte nicht gespeichert werden. Bitte versuche es erneut.';
  const errorMessage = await view.findByText(fallback);
  expect(errorMessage.props.accessibilityRole).toBe('text');
  expect(errorMessage.props.accessibilityLiveRegion).toBe(Platform.OS === 'android' ? 'assertive' : undefined);
  expect(errorMessage.props.children).toBe(fallback);
  expect(errorMessage.props.children).not.toContain(password);
  expect(errorMessage.props.children).not.toContain(rawServerMessage);
  expect(errorMessage.props.children).not.toContain('unexpected_auth_error');
  expect(errorMessage.props.children).not.toContain('db-auth-01');
  expect(mockFriendlyAuthError).toHaveBeenLastCalledWith(serverError, fallback, {
    includeUnknownDetails: false,
  });
  expect(view.getByTestId('reset-password-submit-button')).toBeTruthy();
  expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);
});

test.each(['ios', 'android'] as const)(
  'kündigt eine abgelaufene Sitzung unter %s an und entfernt das Passwortformular',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    try {
      mockSaveNewPassword.mockImplementation(async () => {
        mockRecoveryPending = false;
        throw Object.assign(new Error('Invalid token: expired'), {
          code: 'otp_expired',
        });
      });
      const view = await render(<ResetPasswordScreen />);

      await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
      await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
      await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
      await fireEvent.press(view.getByTestId('reset-password-submit-button'));

      const errorMessage = await view.findByText(
        'Die Wiederherstellungssitzung ist abgelaufen oder ungültig. Bitte fordere in den Einstellungen einen neuen Wiederherstellungslink an.',
      );
      expect(errorMessage.props.accessible).toBe(true);
      expect(errorMessage.props.accessibilityRole).toBe('text');
      expect(errorMessage.props.accessibilityLiveRegion).toBe(platform === 'android' ? 'assertive' : undefined);
      expect(view.queryByTestId('reset-password-input')).toBeNull();
      expect(view.queryByTestId('reset-password-confirm-input')).toBeNull();
      expect(view.queryByTestId('reset-password-submit-button')).toBeNull();
      expect(view.getByTestId('reset-password-return-button').props.accessibilityRole).toBe('button');
      await fireEvent.press(view.getByTestId('reset-password-return-button'));
      expect(mockRouterReplace).toHaveBeenCalledWith(
        '/(tabs)/settings?authMode=forgot-password&focusAccount=true',
      );
      expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    }
  },
);

test('behält Formular und Eingaben nach einer Passwort-Ablehnung für eine Korrektur', async () => {
  mockSaveNewPassword.mockRejectedValue(Object.assign(new Error('Password is too weak'), { code: 'weak_password' }));
  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'kurz');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'kurz');
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  expect(
    await view.findByText('Das Passwort ist zu kurz oder zu unsicher. Bitte wähle ein stärkeres Passwort.'),
  ).toBeTruthy();
  expect(view.getByTestId('reset-password-input').props.value).toBe('kurz');
  expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('kurz');
  expect(view.getByTestId('reset-password-submit-button').props.accessibilityState).toEqual({
    disabled: false,
    busy: false,
  });
  expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);
});

test('speichert nach einer Passwort-Ablehnung beide korrigierten Eingaben erfolgreich', async () => {
  mockSaveNewPassword
    .mockReset()
    .mockRejectedValueOnce(
      Object.assign(new Error('Password is too weak'), {
        code: 'weak_password',
      }),
    )
    .mockResolvedValueOnce(undefined);
  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'kurz');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'kurz');
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  const errorMessage = await view.findByText(
    'Das Passwort ist zu kurz oder zu unsicher. Bitte wähle ein stärkeres Passwort.',
  );
  expect(errorMessage.props.accessibilityRole).toBe('text');

  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
  expect(
    view.queryByText('Das Passwort ist zu kurz oder zu unsicher. Bitte wähle ein stärkeres Passwort.'),
  ).toBeNull();
  expect(view.getByText('Die Passwörter stimmen nicht überein.')).toBeTruthy();
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
  expect(view.queryByText('Die Passwörter stimmen nicht überein.')).toBeNull();
  expect(view.getByTestId('reset-password-input').props.value).toBe('Mein-neues-Passwort-123');
  expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('Mein-neues-Passwort-123');

  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  expect(await view.findByText('Passwort geändert')).toBeTruthy();
  expect(
    view.getByText('Dein neues Passwort ist gespeichert. Du kannst dich jetzt mit diesem Passwort anmelden.'),
  ).toBeTruthy();
  expect(mockSaveNewPassword).toHaveBeenCalledTimes(2);
  expect(mockSaveNewPassword).toHaveBeenNthCalledWith(1, 'kurz');
  expect(mockSaveNewPassword).toHaveBeenNthCalledWith(2, 'Mein-neues-Passwort-123');
});

test('behält korrigierte Eingaben nach einer zweiten Passwort-Ablehnung für einen dritten Versuch', async () => {
  mockSaveNewPassword
    .mockReset()
    .mockRejectedValueOnce(
      Object.assign(new Error('Password is too weak'), {
        code: 'weak_password',
      }),
    )
    .mockRejectedValueOnce(new Error('Unexpected server error'))
    .mockResolvedValueOnce(undefined);
  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'kurz');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'kurz');
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  expect(
    await view.findByText('Das Passwort ist zu kurz oder zu unsicher. Bitte wähle ein stärkeres Passwort.'),
  ).toBeTruthy();

  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  const secondErrorMessage = await view.findByText(
    'Das Passwort konnte nicht gespeichert werden. Bitte versuche es erneut.',
  );
  expect(secondErrorMessage.props.accessible).toBe(true);
  expect(secondErrorMessage.props.accessibilityRole).toBe('text');
  expect(secondErrorMessage.props.accessibilityLiveRegion).toBe(Platform.OS === 'android' ? 'assertive' : undefined);
  expect(view.getByTestId('reset-password-input').props.value).toBe('Mein-neues-Passwort-123');
  expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('Mein-neues-Passwort-123');
  expect(view.getByTestId('reset-password-submit-button').props.accessibilityState).toEqual({
    disabled: false,
    busy: false,
  });
  expect(mockSaveNewPassword).toHaveBeenCalledTimes(2);
  expect(mockSaveNewPassword).toHaveBeenNthCalledWith(1, 'kurz');
  expect(mockSaveNewPassword).toHaveBeenNthCalledWith(2, 'Mein-neues-Passwort-123');

  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  expect(await view.findByText('Passwort geändert')).toBeTruthy();
  expect(mockSaveNewPassword).toHaveBeenCalledTimes(3);
  expect(mockSaveNewPassword).toHaveBeenNthCalledWith(3, 'Mein-neues-Passwort-123');
});

test('ermöglicht nach Passwortfehlern weitere korrigierte Versuche über Fertig auf der Tastatur', async () => {
  mockSaveNewPassword
    .mockReset()
    .mockRejectedValueOnce(
      Object.assign(new Error('Password is too weak'), {
        code: 'weak_password',
      }),
    )
    .mockRejectedValueOnce(new Error('Unexpected server error'))
    .mockResolvedValueOnce(undefined);
  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-confirm-input')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'kurz');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'kurz');
  await fireEvent(view.getByTestId('reset-password-confirm-input'), 'submitEditing', {
    nativeEvent: { text: 'kurz' },
  });

  expect(
    await view.findByText('Das Passwort ist zu kurz oder zu unsicher. Bitte wähle ein stärkeres Passwort.'),
  ).toBeTruthy();
  expect(view.getByTestId('reset-password-input').props.value).toBe('kurz');
  expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('kurz');

  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
  await fireEvent(view.getByTestId('reset-password-confirm-input'), 'submitEditing', {
    nativeEvent: { text: 'Mein-neues-Passwort-123' },
  });

  expect(
    await view.findByText('Das Passwort konnte nicht gespeichert werden. Bitte versuche es erneut.'),
  ).toBeTruthy();
  expect(view.getByTestId('reset-password-input').props.value).toBe('Mein-neues-Passwort-123');
  expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('Mein-neues-Passwort-123');
  expect(view.getByTestId('reset-password-submit-button').props.accessibilityState).toEqual({
    disabled: false,
    busy: false,
  });

  await fireEvent(view.getByTestId('reset-password-confirm-input'), 'submitEditing', {
    nativeEvent: { text: 'Mein-neues-Passwort-123' },
  });

  expect(await view.findByText('Passwort geändert')).toBeTruthy();
  expect(mockSaveNewPassword).toHaveBeenCalledTimes(3);
  expect(mockSaveNewPassword).toHaveBeenNthCalledWith(1, 'kurz');
  expect(mockSaveNewPassword).toHaveBeenNthCalledWith(2, 'Mein-neues-Passwort-123');
  expect(mockSaveNewPassword).toHaveBeenNthCalledWith(3, 'Mein-neues-Passwort-123');
});

test('führt die externe Tastatur sinnvoll durch das Reset-Formular und speichert per Enter nur einmal', async () => {
  let finishSave!: () => void;
  mockSaveNewPassword.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishSave = resolve;
      }),
  );
  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  const focusOrderPattern =
    /^reset-password-(?:input|visibility-toggle|confirm-input|confirm-visibility-toggle|submit-button)$/;
  expect(view.getAllByTestId(focusOrderPattern).map((element) => element.props.testID)).toEqual([
    'reset-password-input',
    'reset-password-visibility-toggle',
    'reset-password-confirm-input',
    'reset-password-confirm-visibility-toggle',
    'reset-password-submit-button',
  ]);

  const passwordInput = view.getByTestId('reset-password-input');
  const confirmInput = view.getByTestId('reset-password-confirm-input');
  expect(passwordInput.props.focusable).toBe(true);
  expect(passwordInput.props.returnKeyType).toBe('next');
  expect(passwordInput.props.blurOnSubmit).toBe(false);
  expect(passwordInput.props.onSubmitEditing).toEqual(expect.any(Function));
  expect(view.getByTestId('reset-password-visibility-toggle').props.focusable).toBe(true);
  expect(confirmInput.props.focusable).toBe(true);
  expect(confirmInput.props.returnKeyType).toBe('done');
  expect(confirmInput.props.onSubmitEditing).toEqual(expect.any(Function));
  expect(view.getByTestId('reset-password-confirm-visibility-toggle').props.focusable).toBe(true);
  expect(view.getByTestId('reset-password-submit-button').props.focusable).toBe(true);

  await fireEvent.changeText(passwordInput, 'Mein-neues-Passwort-123');
  await fireEvent.changeText(confirmInput, 'Mein-neues-Passwort-123');
  await fireEvent(passwordInput, 'submitEditing', {
    nativeEvent: { text: 'Mein-neues-Passwort-123' },
  });
  expect(mockSaveNewPassword).not.toHaveBeenCalled();

  const submitFromKeyboard = confirmInput.props.onSubmitEditing as () => void;
  await act(async () => {
    submitFromKeyboard();
    submitFromKeyboard();
  });

  expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('reset-password-submit-button').props.accessibilityState).toEqual({
    disabled: true,
    busy: true,
  });
  await act(async () => finishSave());
  expect(await view.findByTestId('reset-password-success-message')).toBeTruthy();
  expect(view.getByTestId('reset-password-return-button').props.focusable).toBe(true);
});

test('prüft nach einer Passwort-Ablehnung weiterhin beide Eingaben vor jedem Speichern', async () => {
  mockSaveNewPassword
    .mockReset()
    .mockRejectedValueOnce(
      Object.assign(new Error('Password is too weak'), {
        code: 'weak_password',
      }),
    )
    .mockResolvedValueOnce(undefined);
  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'kurz');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'kurz');
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  expect(
    await view.findByText('Das Passwort ist zu kurz oder zu unsicher. Bitte wähle ein stärkeres Passwort.'),
  ).toBeTruthy();
  expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);

  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Anderes-neues-Passwort-456');
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  const mismatchMessage = await view.findByText('Die Passwörter stimmen nicht überein.');
  expect(mismatchMessage.props.accessible).toBe(true);
  expect(mismatchMessage.props.accessibilityRole).toBe(Platform.OS === 'ios' ? 'alert' : 'text');
  expect(mismatchMessage.props.accessibilityLiveRegion).toBe(Platform.OS === 'android' ? 'assertive' : undefined);
  expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);

  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  expect(await view.findByText('Passwort geändert')).toBeTruthy();
  expect(mockSaveNewPassword).toHaveBeenCalledTimes(2);
  expect(mockSaveNewPassword).toHaveBeenNthCalledWith(1, 'kurz');
  expect(mockSaveNewPassword).toHaveBeenNthCalledWith(2, 'Mein-neues-Passwort-123');
});

test.each(['ios', 'android'] as const)(
  'kündigt den laufenden Speichervorgang auf %s an und sperrt weitere Versuche',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: platform,
    });
    const announceSpy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    const focusSpy = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => {});
    const findNodeHandleSpy = jest.spyOn(ReactNative, 'findNodeHandle').mockReturnValue(123);
    let finishSave!: () => void;
    mockSaveNewPassword.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishSave = resolve;
        }),
    );
    try {
      const view = await render(<ResetPasswordScreen />);

      await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
      await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
      await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
      announceSpy.mockClear();

      await fireEvent.press(view.getByTestId('reset-password-submit-button'));
      await fireEvent.press(view.getByTestId('reset-password-submit-button'));
      await fireEvent.press(view.getByTestId('reset-password-submit-button'));

      expect(mockSaveNewPassword).toHaveBeenCalledTimes(1);
      const savingButton = view.getByTestId('reset-password-submit-button');
      expect(savingButton.props.accessibilityRole).toBe('button');
      expect(savingButton.props.accessibilityState).toEqual({
        disabled: true,
        busy: true,
      });
      expect(savingButton.props.accessibilityLabel).toBe('Passwort wird gespeichert');
      expect(savingButton.props.accessibilityLiveRegion).toBe(platform === 'android' ? 'polite' : undefined);
      expect(view.getByText('Wird gespeichert …')).toBeTruthy();
      const passwordInput = view.getByTestId('reset-password-input');
      const confirmInput = view.getByTestId('reset-password-confirm-input');
      expect(passwordInput.props.editable).toBe(false);
      expect(confirmInput.props.editable).toBe(false);
      expect(passwordInput.props.value).toBe('Mein-neues-Passwort-123');
      expect(confirmInput.props.value).toBe('Mein-neues-Passwort-123');
      await fireEvent.changeText(passwordInput, 'zwischenzeitlicher-neuer-wert');
      await fireEvent.changeText(confirmInput, 'anderer-wert');
      expect(view.getByTestId('reset-password-input').props.value).toBe('Mein-neues-Passwort-123');
      expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('Mein-neues-Passwort-123');
      const savingAnnouncements = announceSpy.mock.calls.filter(
        ([message]) => message === 'Passwort wird gespeichert …',
      );
      expect(savingAnnouncements).toHaveLength(platform === 'ios' ? 1 : 0);
      if (platform === 'ios') {
        expect(announceSpy).toHaveBeenCalledWith('Passwort wird gespeichert …');
      }

      await act(async () => finishSave());
      expect(await view.findByText('Passwort geändert')).toBeTruthy();
      expect(mockSaveNewPassword).toHaveBeenCalledWith('Mein-neues-Passwort-123');
      expect(view.queryByTestId('reset-password-input')).toBeNull();
      expect(view.queryByTestId('reset-password-confirm-input')).toBeNull();
      expect(announceSpy.mock.calls.filter(([message]) => message === 'Passwort wird gespeichert …')).toHaveLength(
        platform === 'ios' ? 1 : 0,
      );
      if (platform === 'ios') {
        expect(focusSpy).toHaveBeenCalledWith(expect.any(Number));
        expect(findNodeHandleSpy).toHaveBeenCalledWith(expect.anything());
      } else {
        expect(focusSpy).not.toHaveBeenCalled();
        expect(findNodeHandleSpy).not.toHaveBeenCalled();
      }
    } finally {
      announceSpy.mockRestore();
      focusSpy.mockRestore();
      findNodeHandleSpy.mockRestore();
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: originalPlatformOS,
      });
    }
  },
);

test('verhindert das Verlassen, solange die Passwortänderung noch gespeichert wird', async () => {
  let finishSave!: () => void;
  mockSaveNewPassword.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishSave = resolve;
      }),
  );
  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort-123');
  await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort-123');
  await fireEvent.press(view.getByTestId('reset-password-submit-button'));

  expect(mockPreventRemoveEnabled).toBe(true);
  expect(mockPreventRemoveCallback).toBeDefined();
  const repeatBlockedNavigation = jest.fn();
  mockPreventRemoveCallback?.({
    data: { action: { type: 'GO_BACK' } },
    repeat: repeatBlockedNavigation,
  });

  expect(repeatBlockedNavigation).not.toHaveBeenCalled();
  expect(view.getByText('Neues Passwort')).toBeTruthy();
  expect(view.getByText('Wird gespeichert …')).toBeTruthy();

  await act(async () => finishSave());

  expect(await view.findByText('Passwort geändert')).toBeTruthy();
  expect(mockPreventRemoveEnabled).toBe(false);
});

test.each(['ios', 'android'] as const)(
  'stellt die Passwortwarnung unter %s mit Screenreader-klaren Entscheidungen dar',
  async (platform) => {
    const originalPlatformOS = Platform.OS;
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: platform,
    });

    try {
      const view = await render(<ResetPasswordScreen />);

      await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
      await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort');
      await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort');

      expect(mockPreventRemoveEnabled).toBe(true);
      const repeatBlockedNavigation = jest.fn();
      mockPreventRemoveCallback?.({
        data: { action: { type: 'GO_BACK' } },
        repeat: repeatBlockedNavigation,
      });

      if (platform === 'android') {
        expect(alertSpy.mock.calls[0]?.slice(0, 3)).toEqual([
          'Passwort nicht gespeichert',
          'Wenn du jetzt gehst, gehen deine Eingaben verloren.',
          expect.any(Array),
        ]);
        expect(alertSpy.mock.calls[0]?.[3]).toEqual({ cancelable: true });
      } else {
        expect(alertSpy).toHaveBeenCalledWith(
          'Passwort nicht gespeichert',
          'Wenn du jetzt gehst, gehen deine Eingaben verloren.',
          expect.any(Array),
        );
      }
      const buttons = alertSpy.mock.calls[0]?.[2];
      expect(buttons?.map((button) => button.text)).toEqual(['Abbrechen', 'Verwerfen']);
      expect(buttons?.[0]).toMatchObject({
        text: 'Abbrechen',
        style: 'cancel',
      });
      expect(buttons?.[1]).toMatchObject({
        text: 'Verwerfen',
        style: 'destructive',
      });

      buttons?.find((button) => button.text === 'Abbrechen')?.onPress?.();

      expect(repeatBlockedNavigation).not.toHaveBeenCalled();
      expect(view.getByTestId('reset-password-input').props.value).toBe('Mein-neues-Passwort');
      expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('Mein-neues-Passwort');
      expect(mockPreventRemoveEnabled).toBe(true);
    } finally {
      alertSpy.mockRestore();
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: originalPlatformOS,
      });
    }
  },
);

test('schließt die Passwortwarnung über Android-Zurück und zeigt sie beim nächsten Versuch erneut', async () => {
  const originalPlatformOS = Platform.OS;
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });

  try {
    const view = await render(<ResetPasswordScreen />);
    await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
    await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort');
    await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort');

    const firstRepeat = jest.fn();
    mockPreventRemoveCallback?.({
      data: { action: { type: 'GO_BACK' } },
      repeat: firstRepeat,
    });

    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0]?.[3]).toEqual({ cancelable: true });
    expect(firstRepeat).not.toHaveBeenCalled();

    // Kein Button wurde gewählt: Auf Android kann die bestätigungsfähige Warnung
    // mit der Zurück-Taste geschlossen und anschließend erneut geöffnet werden.
    const secondRepeat = jest.fn();
    mockPreventRemoveCallback?.({
      data: { action: { type: 'GO_BACK' } },
      repeat: secondRepeat,
    });

    expect(alertSpy).toHaveBeenCalledTimes(2);
    expect(alertSpy.mock.calls[1]?.[3]).toEqual({ cancelable: true });
    expect(firstRepeat).not.toHaveBeenCalled();
    expect(secondRepeat).not.toHaveBeenCalled();
    expect(view.getByTestId('reset-password-input').props.value).toBe('Mein-neues-Passwort');
    expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('Mein-neues-Passwort');
    expect(mockPreventRemoveEnabled).toBe(true);
  } finally {
    alertSpy.mockRestore();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  }
});

test.each([
  { decision: 'Abbrechen', confirmResult: false },
  { decision: 'Verlassen', confirmResult: true },
])('bestätigt die Web-Zurücknavigation und behandelt „$decision“ korrekt', async ({
  confirmResult,
}) => {
  const originalPlatformOS = Platform.OS;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const confirm = jest.fn<(message: string) => boolean>(() => confirmResult);
  const addEventListener = jest.fn();
  const removeEventListener = jest.fn();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { addEventListener, removeEventListener, confirm },
  });
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });

  try {
    const view = await render(<ResetPasswordScreen />);
    await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
    await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort');
    await fireEvent.changeText(view.getByTestId('reset-password-confirm-input'), 'Mein-neues-Passwort');

    expect(mockPreventRemoveEnabled).toBe(true);
    const repeatBlockedNavigation = jest.fn();
    mockPreventRemoveCallback?.({
      data: { action: { type: 'GO_BACK' } },
      repeat: repeatBlockedNavigation,
    });

    expect(confirm).toHaveBeenCalledWith(
      'Passwort nicht gespeichert\n\nWenn du jetzt gehst, gehen deine Eingaben verloren.',
    );
    if (confirmResult) {
      expect(repeatBlockedNavigation).toHaveBeenCalledTimes(1);
    } else {
      expect(repeatBlockedNavigation).not.toHaveBeenCalled();
      expect(view.getByTestId('reset-password-input').props.value).toBe('Mein-neues-Passwort');
      expect(view.getByTestId('reset-password-confirm-input').props.value).toBe('Mein-neues-Passwort');
      expect(mockPreventRemoveEnabled).toBe(true);
    }
    await act(async () => view.unmount());
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    if (originalWindow) {
      Object.defineProperty(globalThis, 'window', originalWindow);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  }
});

test('verlässt den Bildschirm nach Bestätigung und verwirft die Passwort-Eingaben', async () => {
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<ResetPasswordScreen />);

  await waitFor(() => expect(view.getByTestId('reset-password-submit-button')).toBeTruthy());
  await fireEvent.changeText(view.getByTestId('reset-password-input'), 'Mein-neues-Passwort');

  expect(mockPreventRemoveEnabled).toBe(true);
  const repeatBlockedNavigation = jest.fn();
  mockPreventRemoveCallback?.({
    data: { action: { type: 'GO_BACK' } },
    repeat: repeatBlockedNavigation,
  });

  const buttons = alertSpy.mock.calls[0]?.[2];
  expect(buttons?.map((button) => button.text)).toEqual(['Abbrechen', 'Verwerfen']);
  buttons?.find((button) => button.text === 'Verwerfen')?.onPress?.();

  expect(repeatBlockedNavigation).toHaveBeenCalledTimes(1);
  alertSpy.mockRestore();
});
