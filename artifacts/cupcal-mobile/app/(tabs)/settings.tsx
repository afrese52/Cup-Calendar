import { Feather } from '@expo/vector-icons';
import {
  getGetAdminImportAccessQueryKey,
  useGetAdminImportAccess,
  useRequestAccountDeletion,
} from '@workspace/api-client-react';
import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  AccessibilityInfo,
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type TextInputInstance,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Session } from '@supabase/supabase-js';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { useColors } from '@/hooks/useColors';
import {
  clearPendingAccountConfirmationEmail,
  loadPendingAccountConfirmationEmail,
  loadAccountConfirmationResendAvailableAt,
  getRateLimitRetryAfterSeconds,
  friendlyAuthError,
  resendAccountConfirmation,
  savePendingAccountConfirmationEmail,
  saveAccountConfirmationResendAvailableAt,
  signOutAccount,
  submitAccountAuth,
  watchAuthSession,
} from '@/services/accountAuth';
import { PASSWORD_LENGTH_POLICY_MESSAGE } from '@/services/passwordRecovery';
import {
  getAccountDeletionRedirectUrl,
  getEmailConfirmationRedirectUrl,
  isSupabaseConfigured,
  requestEmailConfirmation,
  requestPasswordReset,
  supabase,
  supabaseConfigurationMessage,
} from '@/services/supabase';
import { requestAccountDeletionConfirmation } from '@/services/accountDeletion';
import { useCupCal } from '@/state/AppContext';

const DISCLAIMER =
  'Teile der verwendeten Materialien sind Marken und/oder urheberrechtlich geschützte Werke von Epic Games, Inc. Alle Rechte vorbehalten. Dieses Material ist inoffiziell und wird nicht von Epic Games unterstützt.';
const AUTH_MODE_FOCUS_DELAY_MS = 50;
const EMAIL_FOCUS_AFTER_HEADING_DELAY_MS = 750;
const PENDING_REGISTRATION_CONFIRMATION_MESSAGE =
  'Dein Konto ist erstellt. Bitte bestätige deine E-Mail-Adresse über den Link in deinem Postfach.';

type AuthMode = 'sign-in' | 'sign-up' | 'forgot-password';
type AuthAction = 'submit' | 'resend-confirmation' | 'sign-out' | 'delete-account';

function SettingRow({
  icon,
  title,
  subtitle,
  onPress,
  destructive = false,
}: {
  icon: React.ComponentProps<typeof Feather>['name'];
  title: string;
  subtitle: string;
  onPress?: () => void;
  destructive?: boolean;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        { borderBottomColor: colors.border },
        pressed && onPress ? styles.pressed : null,
      ]}
    >
      <View style={[styles.rowIcon, { backgroundColor: destructive ? colors.destructive + '20' : colors.secondary }]}>
        <Feather name={icon} size={17} color={destructive ? colors.destructive : colors.secondaryForeground} />
      </View>
      <View style={styles.rowCopy}>
        <Text style={[styles.rowTitle, { color: destructive ? colors.destructive : colors.foreground }]}>{title}</Text>
        <Text style={[styles.rowSubtitle, { color: colors.mutedForeground }]}>{subtitle}</Text>
      </View>
      {onPress ? <Feather name="chevron-right" size={17} color={colors.mutedForeground} /> : null}
    </Pressable>
  );
}

export default function SettingsScreen() {
  const colors = useColors();
  const router = useRouter();
  const [isSettingsFocused, setIsSettingsFocused] = useState(false);
  const accountFocusGenerationRef = useRef(0);
  const { focusAccount, authMode: requestedAuthMode } = useLocalSearchParams<{
    focusAccount?: string;
    authMode?: string;
  }>();
  const { bookmarkStorageError } = useCupCal();
  const { width, height, fontScale } = useWindowDimensions();
  const isCompactWidth = width < 360;
  const isCompactHeight = height < 640;
  const accountSubtitleLineHeight = Math.max(17, 17 * fontScale);
  const [session, setSession] = useState<Session | null>(null);
  const [isCheckingSession, setIsCheckingSession] = useState(Boolean(supabase));
  const importAccessQuery = useGetAdminImportAccess({
    query: {
      enabled: Boolean(supabase && session?.access_token && !isCheckingSession),
      queryKey: [...getGetAdminImportAccessQueryKey(), session?.user.id ?? 'signed-out'],
      retry: false,
    },
  });
  const [authMode, setAuthMode] = useState<AuthMode>(
    requestedAuthMode === 'forgot-password' ? 'forgot-password' : 'sign-in',
  );
  const previousAuthModeRef = useRef(authMode);
  const authModeFocusGenerationRef = useRef(0);
  const previousRequestedAuthModeRef = useRef(requestedAuthMode);
  const authModeRouteRevisionRef = useRef(0);
  const [email, setEmail] = useState('');
  const [confirmationResendInFlightEmail, setConfirmationResendInFlightEmail] = useState<string | null>(null);
  const [registrationRequestEmail, setRegistrationRequestEmail] = useState<string | null>(null);
  const [registrationConfirmationEmail, setRegistrationConfirmationEmail] = useState<string | null>(null);
  const registrationConfirmationEmailRef = useRef(registrationConfirmationEmail);
  registrationConfirmationEmailRef.current = registrationConfirmationEmail;
  const announcedRegistrationConfirmationEmailRef = useRef<string | null>(null);
  const pendingRegistrationConfirmationLoadRevisionRef = useRef(0);
  const showPendingRegistrationConfirmation =
    registrationConfirmationEmail !== null && !session && authMode !== 'forgot-password';
  const [password, setPassword] = useState('');
  const [submittingAction, setSubmittingAction] = useState<AuthAction | null>(null);
  const isSubmittingAuthRef = useRef(false);
  const isSigningOutRef = useRef(false);
  const isRequestingRecoveryRef = useRef(false);
  const recoveryEmailRevisionRef = useRef(0);
  const isResendingConfirmationRef = useRef(false);
  const isRequestingAccountDeletionRef = useRef(false);
  const isSubmittingAuth = submittingAction !== null;
  const [authError, setAuthError] = useState<string | null>(null);
  const recoveryErrorEmailRef = useRef<string | null>(null);
  const [authErrorFocusRequest, setAuthErrorFocusRequest] = useState(0);
  const authErrorRef = useRef<React.ComponentRef<typeof Text>>(null);
  useFocusEffect(useCallback(() => {
    setIsSettingsFocused(true);
    return () => {
      accountFocusGenerationRef.current += 1;
      setIsSettingsFocused(false);
      setAuthError(null);
      recoveryErrorEmailRef.current = null;
    };
  }, []));
  const accountFocusRef = useRef<React.ComponentRef<typeof Text>>(null);
  const authEmailInputRef = useRef<TextInputInstance>(null);
  const lastAnnouncedAccountStatusRef = useRef<string | null>(null);
  const hasAnnouncedSessionCheckRef = useRef(false);
  const recoverySuccessEmailRef = useRef<string | null>(null);
  const [authMessage, setAuthMessageState] = useState<string | null>(null);
  const setAuthMessage = (message: string | null, recoveryEmail: string | null = null) => {
    recoverySuccessEmailRef.current = message === null ? null : recoveryEmail;
    setAuthMessageState(message);
  };
  const [confirmationResendCooldownStatus, setConfirmationResendCooldownStatus] = useState<string | null>(null);
  const isSessionStatusSuccessMessage =
    (session !== null && authMessage === 'Du bist angemeldet.')
    || (session === null && authMessage === 'Du bist abgemeldet.');
  const isConfirmationResendSuccessMessage =
    authMessage === 'Wenn dein Konto noch nicht bestätigt ist, erhältst du in Kürze einen neuen Bestätigungslink.';
  const [confirmationResendAvailableAt, setConfirmationResendAvailableAt] = useState<number | null>(null);
  const [confirmationResendClock, setConfirmationResendClock] = useState(() => Date.now());
  const [confirmationResendCooldownLoaded, setConfirmationResendCooldownLoaded] = useState(false);
  const announcedResendCooldownCompletionRef = useRef<number | null>(null);
  const confirmationResendRateLimitErrorRef = useRef<string | null>(null);
  const [passwordLinkRetryAvailableAt, setPasswordLinkRetryAvailableAt] = useState<number | null>(null);
  const [passwordLinkRetryClock, setPasswordLinkRetryClock] = useState(() => Date.now());
  const [passwordLinkRetryStatus, setPasswordLinkRetryStatus] = useState<string | null>(null);
  const announcedPasswordLinkRetryCompletionRef = useRef<number | null>(null);
  const sessionRef = useRef<Session | null>(session);
  const sessionSwitchRevisionRef = useRef(0);
  const [showDeleteConfirmation, setShowDeleteConfirmation] = useState(false);
  const [accountDeletionRetryAvailableAt, setAccountDeletionRetryAvailableAt] = useState<number | null>(null);
  const [accountDeletionRetryClock, setAccountDeletionRetryClock] = useState(() => Date.now());
  const [accountDeletionRetryStatus, setAccountDeletionRetryStatus] = useState<string | null>(null);
  const announcedAccountDeletionRetryCompletionRef = useRef<number | null>(null);
  const deleteConfirmationTitleRef = useRef<React.ComponentRef<typeof Text>>(null);
  const deleteAccountButtonRef = useRef<React.ComponentRef<typeof Pressable>>(null);
  const restoreDeleteAccountFocusRef = useRef(false);
  const accountDeletionRequest = useRequestAccountDeletion();
  const reportAuthError = (message: string, recoveryEmail: string | null = null) => {
    confirmationResendRateLimitErrorRef.current = null;
    recoveryErrorEmailRef.current = recoveryEmail;
    setAuthError(message);
    setAuthErrorFocusRequest((request) => request + 1);
  };
  const confirmationResendSecondsLeft = confirmationResendAvailableAt === null
    ? 0
    : Math.max(0, Math.ceil((confirmationResendAvailableAt - confirmationResendClock) / 1000));
  const passwordLinkRetrySecondsLeft = passwordLinkRetryAvailableAt === null
    ? 0
    : Math.max(0, Math.ceil((passwordLinkRetryAvailableAt - passwordLinkRetryClock) / 1000));
  const passwordLinkRetryLocked =
    Platform.OS === 'android'
    && authMode === 'forgot-password'
    && passwordLinkRetrySecondsLeft > 0;
  const passwordLinkRetryTimeLabel = passwordLinkRetrySecondsLeft === 1
    ? '1 Sekunde'
    : `${passwordLinkRetrySecondsLeft} Sekunden`;
  const passwordLinkRetryCountdownLabel = passwordLinkRetrySecondsLeft === 1
    ? 'Erneut senden in 1 Sekunde'
    : `Erneut senden in ${passwordLinkRetrySecondsLeft} Sekunden`;
  const passwordLinkRetryAccessibilityLabel =
    `Passwortlink erneut anfordern. Gesperrt. Noch ${passwordLinkRetryTimeLabel} Wartezeit.`;
  const confirmationResendEmail = (registrationConfirmationEmail ?? email).trim();
  const confirmationResendDisplayEmail =
    submittingAction === 'resend-confirmation' && confirmationResendInFlightEmail !== null
      ? confirmationResendInFlightEmail
      : confirmationResendEmail;
  const confirmationResendHasEmail = confirmationResendEmail.length > 0;
  const confirmationResendDisabled =
    !confirmationResendHasEmail ||
    isSubmittingAuth ||
    !confirmationResendCooldownLoaded ||
    confirmationResendSecondsLeft > 0;
  const confirmationResendCountdownLabel = confirmationResendSecondsLeft === 1
    ? 'Erneut senden in 1 Sekunde'
    : `Erneut senden in ${confirmationResendSecondsLeft} Sekunden`;
  const confirmationResendRemainingTimeLabel = confirmationResendSecondsLeft === 1
    ? 'Noch 1 Sekunde Wartezeit'
    : `Noch ${confirmationResendSecondsLeft} Sekunden Wartezeit`;
  const accountDeletionRetrySecondsLeft = accountDeletionRetryAvailableAt === null
    ? 0
    : Math.max(0, Math.ceil((accountDeletionRetryAvailableAt - accountDeletionRetryClock) / 1000));
  const accountDeletionRetryWaitLabel = accountDeletionRetrySecondsLeft === 1
    ? '1 Sekunde'
    : `${accountDeletionRetrySecondsLeft} Sekunden`;
  const accountDeletionConfirmDisabled =
    isSubmittingAuth || accountDeletionRetrySecondsLeft > 0;
  const confirmationResendAccessibilityLabel = isSubmittingAuth
    ? 'Bestätigungslink wird gesendet'
    : !confirmationResendCooldownLoaded
      ? 'Bestätigungswartezeit wird geladen'
      : !confirmationResendHasEmail
        ? 'Gib zuerst eine E-Mail-Adresse ein, um den Bestätigungslink erneut zu senden'
        : confirmationResendSecondsLeft > 0
          ? `Bestätigungslink erneut senden. Gesperrt. ${confirmationResendRemainingTimeLabel}.`
          : 'Bestätigungslink erneut senden';

  useEffect(() => {
    let active = true;
    void loadAccountConfirmationResendAvailableAt().then((availableAt) => {
      if (!active) return;
      setConfirmationResendAvailableAt(availableAt);
      setConfirmationResendClock(Date.now());
      setConfirmationResendCooldownLoaded(true);
    }).catch(() => {
      if (!active) return;
      setConfirmationResendAvailableAt(null);
      setConfirmationResendCooldownLoaded(true);
      reportAuthError(
        'Die lokale Wartezeit konnte nicht geladen werden. Serverseitige Versandlimits gelten weiterhin.',
      );
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (confirmationResendAvailableAt === null) return;

    const refreshCountdown = () => {
      const now = Date.now();
      setConfirmationResendClock(now);
      if (now >= confirmationResendAvailableAt) {
        setConfirmationResendAvailableAt(null);
        if (announcedResendCooldownCompletionRef.current !== confirmationResendAvailableAt) {
          announcedResendCooldownCompletionRef.current = confirmationResendAvailableAt;
          const status =
            'Die Wartezeit ist vorbei. Du kannst jetzt einen neuen Bestätigungslink anfordern.';
          setConfirmationResendCooldownStatus(status);
          const expiredRateLimitError = confirmationResendRateLimitErrorRef.current;
          if (expiredRateLimitError !== null) {
            setAuthError((current) => current === expiredRateLimitError ? null : current);
            confirmationResendRateLimitErrorRef.current = null;
          }
          if (Platform.OS === 'ios') {
            AccessibilityInfo.announceForAccessibility(status);
          }
        }
      }
    };
    refreshCountdown();
    const timer = setInterval(refreshCountdown, 1000);
    const appStateSubscription = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState === 'active') refreshCountdown();
    });
    return () => {
      clearInterval(timer);
      appStateSubscription.remove();
    };
  }, [confirmationResendAvailableAt]);

  useEffect(() => {
    if (Platform.OS !== 'android' || passwordLinkRetryAvailableAt === null) return;

    const refreshPasswordLinkRetryCountdown = () => {
      const now = Date.now();
      setPasswordLinkRetryClock(now);
      if (now >= passwordLinkRetryAvailableAt) {
        setPasswordLinkRetryAvailableAt(null);
        if (announcedPasswordLinkRetryCompletionRef.current !== passwordLinkRetryAvailableAt) {
          announcedPasswordLinkRetryCompletionRef.current = passwordLinkRetryAvailableAt;
          setAuthError(null);
          setPasswordLinkRetryStatus(
            'Die Wartezeit ist vorbei. Du kannst jetzt einen neuen Passwortlink anfordern.',
          );
        }
      }
    };
    refreshPasswordLinkRetryCountdown();
    const timer = setInterval(refreshPasswordLinkRetryCountdown, 1000);
    const appStateSubscription = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState === 'active') refreshPasswordLinkRetryCountdown();
    });
    return () => {
      clearInterval(timer);
      appStateSubscription.remove();
    };
  }, [passwordLinkRetryAvailableAt]);

  useEffect(() => {
    if (accountDeletionRetryAvailableAt === null) return;

    const refreshDeletionRetryCountdown = () => {
      const now = Date.now();
      setAccountDeletionRetryClock(now);
      if (now >= accountDeletionRetryAvailableAt) {
        setAccountDeletionRetryAvailableAt(null);
        if (announcedAccountDeletionRetryCompletionRef.current !== accountDeletionRetryAvailableAt) {
          announcedAccountDeletionRetryCompletionRef.current = accountDeletionRetryAvailableAt;
          const status = 'Die Wartezeit ist vorbei. Du kannst jetzt erneut einen Löschbestätigungslink anfordern.';
          setAccountDeletionRetryStatus(status);
          if (Platform.OS === 'ios') {
            AccessibilityInfo.announceForAccessibility(status);
          }
        }
      }
    };
    refreshDeletionRetryCountdown();
    const timer = setInterval(refreshDeletionRetryCountdown, 1000);
    const appStateSubscription = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState === 'active') refreshDeletionRetryCountdown();
    });
    return () => {
      clearInterval(timer);
      appStateSubscription.remove();
    };
  }, [accountDeletionRetryAvailableAt]);

  useEffect(() => {
    if (!authError || isSubmittingAuth || !isSettingsFocused || Platform.OS !== 'ios') return;

    if (authErrorRef.current) {
      AccessibilityInfo.sendAccessibilityEvent(authErrorRef.current, 'focus');
    }
  }, [authError, authErrorFocusRequest, isSettingsFocused, isSubmittingAuth]);

  useEffect(() => {
    if (previousAuthModeRef.current === authMode) return;
    previousAuthModeRef.current = authMode;

    const focusGeneration = ++authModeFocusGenerationRef.current;
    if (Platform.OS === 'web' || Platform.OS === 'android' || !isSettingsFocused) return;

    const focusTimer = setTimeout(() => {
      if (
        focusGeneration !== authModeFocusGenerationRef.current ||
        previousAuthModeRef.current !== authMode ||
        !isSettingsFocused
      ) {
        return;
      }

      if (accountFocusRef.current) {
        AccessibilityInfo.sendAccessibilityEvent(accountFocusRef.current, 'focus');
      }
    }, AUTH_MODE_FOCUS_DELAY_MS);

    return () => {
      clearTimeout(focusTimer);
      if (authModeFocusGenerationRef.current === focusGeneration) {
        authModeFocusGenerationRef.current += 1;
      }
    };
  }, [authMode, isSettingsFocused]);

  useEffect(() => {
    if (!showDeleteConfirmation || Platform.OS === 'web' || !deleteConfirmationTitleRef.current) return;

    AccessibilityInfo.sendAccessibilityEvent(deleteConfirmationTitleRef.current, 'focus');
  }, [showDeleteConfirmation]);

  useEffect(() => {
    if (showDeleteConfirmation || !restoreDeleteAccountFocusRef.current) return;

    restoreDeleteAccountFocusRef.current = false;
    if (Platform.OS === 'web') {
      if (typeof document !== 'undefined') {
        document.getElementById('delete-account-trigger')?.focus();
      }
    } else if (deleteAccountButtonRef.current) {
      AccessibilityInfo.sendAccessibilityEvent(deleteAccountButtonRef.current, 'focus');
    }
  }, [showDeleteConfirmation]);

  useEffect(() => {
    if (
      Platform.OS !== 'web' ||
      !showDeleteConfirmation ||
      submittingAction === 'delete-account' ||
      typeof document === 'undefined'
    ) {
      return;
    }

    const closeDeleteConfirmationOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      restoreDeleteAccountFocusRef.current = true;
      setShowDeleteConfirmation(false);
    };

    document.addEventListener('keydown', closeDeleteConfirmationOnEscape);
    return () => {
      document.removeEventListener('keydown', closeDeleteConfirmationOnEscape);
    };
  }, [showDeleteConfirmation, submittingAction]);

  useEffect(() => {
    const previousRequestedAuthMode = previousRequestedAuthModeRef.current;
    previousRequestedAuthModeRef.current = requestedAuthMode;
    const routeModeChanged = previousRequestedAuthMode !== requestedAuthMode;
    if (routeModeChanged) {
      authModeRouteRevisionRef.current += 1;
      recoveryEmailRevisionRef.current += 1;
    }

    if (requestedAuthMode === 'forgot-password') {
      setAuthMode('forgot-password');
      setAuthError(null);
      recoveryErrorEmailRef.current = null;
      setAuthMessage(null);
      setPassword('');
      return;
    }

    if (previousRequestedAuthMode !== 'forgot-password') return;

    setAuthMode('sign-in');
    setAuthError(null);
    recoveryErrorEmailRef.current = null;
    if (registrationConfirmationEmailRef.current !== null) {
      setAuthMessage(PENDING_REGISTRATION_CONFIRMATION_MESSAGE);
    } else if (recoverySuccessEmailRef.current !== null) {
      setAuthMessage(null);
    }
    setPassword('');
  }, [requestedAuthMode]);

  useEffect(() => {
    if (
      focusAccount !== 'true'
      || isCheckingSession
      || !isSettingsFocused
      || Platform.OS === 'web'
    ) {
      return;
    }

    let emailFocusTimer: ReturnType<typeof setTimeout> | null = null;
    const headingFocusTimer = setTimeout(() => {
      if (accountFocusRef.current) {
        AccessibilityInfo.sendAccessibilityEvent(accountFocusRef.current, 'focus');
      }
      if (Platform.OS !== 'android' || requestedAuthMode !== 'sign-in') return;

      emailFocusTimer = setTimeout(() => {
        if (!isSettingsFocused || authMode !== 'sign-in') return;
        const emailInput = authEmailInputRef.current;
        if (emailInput) {
          TextInput.State.focusTextInput(emailInput.getNativeRef());
        }
      }, EMAIL_FOCUS_AFTER_HEADING_DELAY_MS);
    }, 350);

    return () => {
      clearTimeout(headingFocusTimer);
      if (emailFocusTimer !== null) clearTimeout(emailFocusTimer);
    };
  }, [authMode, focusAccount, isCheckingSession, isSettingsFocused, requestedAuthMode]);

  useEffect(() => {
    if (!supabase) return;

    return watchAuthSession(supabase.auth, {
      onSession: (nextSession, event) => {
        if (event === 'SIGNED_IN') sessionSwitchRevisionRef.current += 1;
        sessionRef.current = nextSession;
        setSession(nextSession);
        if (nextSession) {
          setRegistrationConfirmationEmail(null);
          void clearPendingAccountConfirmationEmail().catch(() => {});
        }
        setAuthError(null);
      },
      onError: (_error) => {
        // Keep storage details (which may include malformed persisted data)
        // out of the account UI and ask the user to authenticate again.
        reportAuthError('Die Sitzung konnte nicht geladen werden. Bitte melde dich erneut an.');
      },
      onReady: () => setIsCheckingSession(false),
    });
  }, []);

  useEffect(() => {
    if (isCheckingSession) return;
    let active = true;

    if (session) {
      setRegistrationConfirmationEmail(null);
      void clearPendingAccountConfirmationEmail().catch(() => {});
      return () => {
        active = false;
      };
    }

    const sessionSwitchRevision = sessionSwitchRevisionRef.current;
    const registrationConfirmationLoadRevision =
      pendingRegistrationConfirmationLoadRevisionRef.current;
    void loadPendingAccountConfirmationEmail().then((pendingEmail) => {
      if (
        !active
        || sessionSwitchRevisionRef.current !== sessionSwitchRevision
        || pendingRegistrationConfirmationLoadRevisionRef.current
          !== registrationConfirmationLoadRevision
        || sessionRef.current
        || !pendingEmail
      ) return;
      setRegistrationConfirmationEmail(pendingEmail);
      setAuthMessage(PENDING_REGISTRATION_CONFIRMATION_MESSAGE);
    }).catch(() => {
      if (
        !active
        || sessionSwitchRevisionRef.current !== sessionSwitchRevision
        || sessionRef.current
      ) return;
      reportAuthError('Die ausstehende Bestätigungsadresse konnte nicht geladen werden.');
    });

    return () => {
      active = false;
    };
  }, [isCheckingSession, session]);

  useEffect(() => {
    if (registrationConfirmationEmail === null) {
      announcedRegistrationConfirmationEmailRef.current = null;
      return;
    }
    if (
      Platform.OS !== 'ios'
      || !isSettingsFocused
      || !showPendingRegistrationConfirmation
      || authMessage !== PENDING_REGISTRATION_CONFIRMATION_MESSAGE
      || announcedRegistrationConfirmationEmailRef.current === registrationConfirmationEmail
    ) return;

    announcedRegistrationConfirmationEmailRef.current = registrationConfirmationEmail;
    AccessibilityInfo.announceForAccessibility(
      `${PENDING_REGISTRATION_CONFIRMATION_MESSAGE} Der Bestätigungslink wird an ${registrationConfirmationEmail} gesendet.`,
    );
  }, [
    authMessage,
    isSettingsFocused,
    registrationConfirmationEmail,
    showPendingRegistrationConfirmation,
  ]);

  useEffect(() => {
    if (
      !supabase
      || !isCheckingSession
      || !isSettingsFocused
      || Platform.OS !== 'ios'
      || hasAnnouncedSessionCheckRef.current
    ) return;

    hasAnnouncedSessionCheckRef.current = true;
    AccessibilityInfo.announceForAccessibility('Sitzung wird geprüft …');
  }, [isCheckingSession, isSettingsFocused]);

  useEffect(() => {
    if (!supabase || isCheckingSession || !isSettingsFocused || Platform.OS !== 'ios') return;

    const statusKey = session
      ? `signed-in:${session.user.id}:${session.user.email ?? ''}`
      : 'signed-out';
    if (lastAnnouncedAccountStatusRef.current === statusKey) return;
    lastAnnouncedAccountStatusRef.current = statusKey;

    AccessibilityInfo.announceForAccessibility(
      session
        ? `Angemeldet. ${session.user.email ?? 'Deine CupCal-Sitzung ist aktiv.'}`
        : 'Abgemeldet. Bei CupCal anmelden.',
    );
  }, [isCheckingSession, isSettingsFocused, session]);

  const submitAuth = async () => {
    if (!supabase || isSubmittingAuthRef.current) return;
    if (
      Platform.OS === 'android'
      && authMode === 'forgot-password'
      && passwordLinkRetrySecondsLeft > 0
    ) return;

    const submittedAccountFocusGeneration = accountFocusGenerationRef.current;
    const reportRequestError = (message: string, recoveryEmail: string | null = null) => {
      if (accountFocusGenerationRef.current !== submittedAccountFocusGeneration) return;
      reportAuthError(message, recoveryEmail);
    };
    const normalizedEmail = email.trim();
    const submittedMode = authMode;
    const submittedAuthModeRouteRevision = authModeRouteRevisionRef.current;
    const submittedRecoveryEmailRevision = recoveryEmailRevisionRef.current;
    const submittedSessionSwitchRevision = sessionSwitchRevisionRef.current;
    if (!normalizedEmail || (authMode !== 'forgot-password' && !password)) {
      reportAuthError(
        authMode === 'forgot-password'
          ? 'Bitte gib deine E-Mail-Adresse ein.'
          : 'Bitte gib E-Mail-Adresse und Passwort ein.',
      );
      setAuthMessage(null);
      return;
    }

    isSubmittingAuthRef.current = true;
    isRequestingRecoveryRef.current = submittedMode === 'forgot-password';
    setRegistrationRequestEmail(submittedMode === 'sign-up' ? normalizedEmail : null);
    if (submittedMode === 'sign-up' && Platform.OS === 'ios') {
      AccessibilityInfo.announceForAccessibility(
        `Die Registrierung wird für ${normalizedEmail} angefordert.`,
      );
    }
    setSubmittingAction('submit');
    setAuthError(null);
    recoveryErrorEmailRef.current = null;
    setAuthMessage(null);
    if (submittedMode === 'forgot-password' && Platform.OS === 'android') {
      setPasswordLinkRetryStatus(null);
    }
    const preserveConfirmedSession = () => {
      const currentSession = sessionRef.current;
      if (
        (submittedMode !== 'sign-in' && submittedMode !== 'sign-up')
        || !currentSession
        || sessionSwitchRevisionRef.current === submittedSessionSwitchRevision
      ) return false;
      if (
        submittedMode === 'sign-up'
        && currentSession.user.email?.trim().toLowerCase() !== normalizedEmail.toLowerCase()
      ) return false;
      setAuthError(null);
      setAuthMessage('Du bist angemeldet.');
      setRegistrationConfirmationEmail(null);
      setPassword('');
      void clearPendingAccountConfirmationEmail().catch(() => {});
      return true;
    };
    const restorePendingRegistrationConfirmation = () => {
      if (
        submittedMode !== 'sign-in'
        || registrationConfirmationEmailRef.current === null
        || accountFocusGenerationRef.current !== submittedAccountFocusGeneration
        || authModeRouteRevisionRef.current !== submittedAuthModeRouteRevision
      ) return;
      setAuthMessage(PENDING_REGISTRATION_CONFIRMATION_MESSAGE);
    };
    try {
      const result = await submitAccountAuth(supabase.auth, {
        mode: submittedMode,
        email: normalizedEmail,
        password,
        emailConfirmationRedirectTo: getEmailConfirmationRedirectUrl(),
        requestPasswordReset,
      });
      if (
        submittedMode === 'forgot-password'
        && recoveryEmailRevisionRef.current !== submittedRecoveryEmailRevision
      ) return;
      if (preserveConfirmedSession()) return;
      if (
        submittedMode === 'sign-up'
        && authModeRouteRevisionRef.current !== submittedAuthModeRouteRevision
      ) return;
      if (result.ok) {
        if (submittedMode === 'sign-up') {
          pendingRegistrationConfirmationLoadRevisionRef.current += 1;
        }
        if (result.emailConfirmationRequired) {
          setRegistrationConfirmationEmail(normalizedEmail);
          if (submittedMode === 'sign-up' && Platform.OS === 'ios') {
            announcedRegistrationConfirmationEmailRef.current = normalizedEmail;
            AccessibilityInfo.announceForAccessibility(
              `${result.message} Der Bestätigungslink wird an ${normalizedEmail} gesendet.`,
            );
          }
        }
        setAuthMessage(
          result.message,
          submittedMode === 'forgot-password' ? normalizedEmail : null,
        );
        if (result.emailConfirmationRequired) {
          try {
            await savePendingAccountConfirmationEmail(normalizedEmail);
            if (sessionSwitchRevisionRef.current !== submittedSessionSwitchRevision) {
              try {
                await clearPendingAccountConfirmationEmail();
              } catch {
                // The session listener also attempts cleanup; don't restore the
                // registration resend action after a delayed save completes.
              }
            }
          } catch {
            reportRequestError(
              'Die Registrierung war erfolgreich, aber die Bestätigungsadresse konnte auf diesem Gerät nicht für einen Neustart gespeichert werden. Du kannst den Bestätigungslink auf diesem Bildschirm weiterhin erneut anfordern.',
            );
          }
        } else if (submittedMode === 'sign-up') {
          setRegistrationConfirmationEmail(null);
          try {
            await clearPendingAccountConfirmationEmail();
          } catch {
            reportRequestError(
              'Die Anmeldung war erfolgreich, aber eine frühere Bestätigungsadresse konnte nicht entfernt werden.',
            );
          }
        }
        if (result.clearPassword) setPassword('');
      } else {
        if (
          submittedMode === 'forgot-password'
          && Platform.OS === 'android'
          && typeof result.retryAfterSeconds === 'number'
          && result.retryAfterSeconds > 0
        ) {
          const availableAt = Date.now() + result.retryAfterSeconds * 1000;
          announcedPasswordLinkRetryCompletionRef.current = null;
          setPasswordLinkRetryAvailableAt(availableAt);
          setPasswordLinkRetryClock(Date.now());
          setPasswordLinkRetryStatus(null);
        }
        reportRequestError(
          result.error,
          submittedMode === 'forgot-password' ? normalizedEmail : null,
        );
        restorePendingRegistrationConfirmation();
      }
    } catch (error) {
      if (preserveConfirmedSession()) return;
      if (
        submittedMode === 'sign-up'
        && authModeRouteRevisionRef.current !== submittedAuthModeRouteRevision
      ) return;
      if (
        submittedMode === 'forgot-password'
        && recoveryEmailRevisionRef.current !== submittedRecoveryEmailRevision
      ) return;
      reportRequestError(friendlyAuthError(
        error,
        submittedMode === 'sign-up'
          ? 'Die Registrierung ist fehlgeschlagen. Bitte versuche es erneut.'
          : submittedMode === 'forgot-password'
            ? 'Der Passwortlink konnte nicht angefordert werden. Bitte prüfe deine Verbindung und versuche es erneut.'
            : 'Die Anmeldung ist fehlgeschlagen. Bitte versuche es erneut.',
        { includeUnknownDetails: false },
      ), submittedMode === 'forgot-password' ? normalizedEmail : null);
      restorePendingRegistrationConfirmation();
    } finally {
      isSubmittingAuthRef.current = false;
      isRequestingRecoveryRef.current = false;
      setRegistrationRequestEmail(null);
      setSubmittingAction(null);
    }
  };

  const resendConfirmation = async () => {
    if (
      !supabase ||
      !confirmationResendHasEmail ||
      isResendingConfirmationRef.current ||
      !confirmationResendCooldownLoaded ||
      confirmationResendSecondsLeft > 0
    ) return;

    const submittedEmail = confirmationResendEmail;
    const submittedAuthModeRouteRevision = authModeRouteRevisionRef.current;
    isResendingConfirmationRef.current = true;
    setConfirmationResendInFlightEmail(submittedEmail);
    setSubmittingAction('resend-confirmation');
    setAuthError(null);
    setAuthMessage(null);
    setConfirmationResendCooldownStatus(null);
    try {
      const result = await resendAccountConfirmation({
        email: submittedEmail,
        emailConfirmationRedirectTo: getEmailConfirmationRedirectUrl(),
        requestEmailConfirmation,
      });
      if (authModeRouteRevisionRef.current !== submittedAuthModeRouteRevision) return;
      if (result.ok) {
        setAuthMessage(result.message);
        const availableAt = Date.now() + result.resendCooldownSeconds * 1000;
        setConfirmationResendAvailableAt(availableAt);
        setConfirmationResendClock(Date.now());
        if (Platform.OS === 'ios') {
          const duration = result.resendCooldownSeconds === 1
            ? '1 Sekunde'
            : `${result.resendCooldownSeconds} Sekunden`;
          AccessibilityInfo.announceForAccessibility(
            `Der Bestätigungslink wurde gesendet. Du kannst in ${duration} erneut einen anfordern.`,
          );
        }
        try {
          await saveAccountConfirmationResendAvailableAt(availableAt);
        } catch {
          if (authModeRouteRevisionRef.current !== submittedAuthModeRouteRevision) return;
          reportAuthError(
            'Die Anfrage wurde gesendet, aber die Wartezeit konnte auf diesem Gerät nicht gespeichert werden. Serverseitige Versandlimits gelten weiterhin.',
          );
        }
      } else {
        let retryAfterStorageFailed = false;
        let retryAfterAvailableAt: number | null = null;
        if (
          Platform.OS === 'android'
          && typeof result.retryAfterSeconds === 'number'
          && result.retryAfterSeconds > 0
        ) {
          const availableAt = Date.now() + result.retryAfterSeconds * 1000;
          retryAfterAvailableAt = availableAt;
          try {
            await saveAccountConfirmationResendAvailableAt(availableAt);
          } catch {
            retryAfterStorageFailed = true;
          }
          announcedResendCooldownCompletionRef.current = null;
          setConfirmationResendAvailableAt(availableAt);
          setConfirmationResendClock(Date.now());
          setConfirmationResendCooldownStatus(null);
        }
        if (authModeRouteRevisionRef.current !== submittedAuthModeRouteRevision) return;
        const errorMessage = retryAfterStorageFailed
          ? `${result.error} Die Wartezeit konnte auf diesem Gerät nicht gespeichert werden. Serverseitige Versandlimits gelten weiterhin.`
          : result.error;
        reportAuthError(
          errorMessage,
        );
        if (retryAfterAvailableAt !== null && Platform.OS === 'android') {
          confirmationResendRateLimitErrorRef.current = errorMessage;
        }
      }
    } finally {
      isResendingConfirmationRef.current = false;
      setConfirmationResendInFlightEmail(null);
      setSubmittingAction(null);
    }
  };

  const signOut = async () => {
    if (!supabase || isSigningOutRef.current) return;

    const sessionSwitchRevision = sessionSwitchRevisionRef.current;
    isSigningOutRef.current = true;
    setSubmittingAction('sign-out');
    setAuthError(null);
    setAuthMessage(null);
    if (Platform.OS === 'ios') {
      AccessibilityInfo.announceForAccessibility('Abmeldung läuft. Bitte warten.');
    }
    try {
      const result = await signOutAccount(
        supabase.auth,
        sessionRef.current?.access_token ?? '',
      );
      if (sessionSwitchRevisionRef.current !== sessionSwitchRevision) return;
      if (result.ok) {
        setAuthMessage(result.message);
        setAuthMode('sign-in');
        setRegistrationConfirmationEmail(null);
        setEmail('');
        if (result.clearPassword) setPassword('');
      } else {
        reportAuthError(result.error);
      }
    } finally {
      isSigningOutRef.current = false;
      setSubmittingAction(null);
    }
  };

  const sendAccountDeletionLink = async () => {
    if (!supabase || !session?.user.email) {
      reportAuthError('Für dieses angemeldete Konto ist keine E-Mail-Adresse verfügbar.');
      return;
    }
    if (isRequestingAccountDeletionRef.current) return;
    if (accountDeletionRetrySecondsLeft > 0) return;

    isRequestingAccountDeletionRef.current = true;
    setSubmittingAction('delete-account');
    setAuthError(null);
    setAuthMessage(null);
    setAccountDeletionRetryStatus(null);
    if (Platform.OS === 'ios') {
      AccessibilityInfo.announceForAccessibility(
        'Die Link-Anfrage läuft bereits und kann nicht abgebrochen werden.',
      );
    }
    try {
      const request = await accountDeletionRequest.mutateAsync();
      await requestAccountDeletionConfirmation(
        supabase.auth,
        session.user.email,
        getAccountDeletionRedirectUrl(request.confirmationToken),
      );
      setShowDeleteConfirmation(false);
      setAuthMessage(
        `Wir haben einen Bestätigungslink an ${session.user.email} gesendet. Das Konto wird erst gelöscht, wenn du den Link öffnest. Er ist 30 Minuten gültig.`,
      );
    } catch (error) {
      const retryAfterSeconds = getRateLimitRetryAfterSeconds(error);
      if (retryAfterSeconds !== null) {
        const availableAt = Date.now() + retryAfterSeconds * 1000;
        setAccountDeletionRetryAvailableAt(availableAt);
        setAccountDeletionRetryClock(Date.now());
        setAccountDeletionRetryStatus(null);
      }
      reportAuthError(
        friendlyAuthError(
          error,
          'Der Bestätigungslink konnte nicht gesendet werden. Bitte versuche es erneut.',
          { includeUnknownDetails: false },
        ),
      );
    } finally {
      isRequestingAccountDeletionRef.current = false;
      setSubmittingAction(null);
    }
  };

  const authSubmitLabel =
    authMode === 'forgot-password'
      ? 'Link anfordern'
      : authMode === 'sign-in'
        ? 'Anmelden'
        : 'Konto erstellen';
  const authSubmitButtonDisabled = isSubmittingAuth || passwordLinkRetryLocked;
  const authSubmitAccessibilityLabel = submittingAction === 'submit'
    ? authMode === 'forgot-password'
      ? 'Passwortlink wird angefordert'
      : authMode === 'sign-in'
        ? 'Anmeldung läuft'
        : 'Registrierung läuft'
    : passwordLinkRetryLocked
      ? passwordLinkRetryAccessibilityLabel
      : authSubmitLabel;
  const authSubmitVisibleLabel = submittingAction === 'submit'
    ? 'Einen Moment …'
    : passwordLinkRetryLocked
      ? passwordLinkRetryCountdownLabel
      : authSubmitLabel;

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <KeyboardAwareScrollViewCompat
        testID="settings-scroll-view"
        style={styles.scroll}
        contentContainerStyle={[
          styles.content,
          {
            paddingHorizontal: isCompactWidth ? 14 : 20,
            paddingTop: Platform.OS === 'web' ? 67 : isCompactHeight ? 2 : 10,
            paddingBottom: Platform.OS === 'web' ? 100 : isCompactHeight ? 24 : 40,
          },
        ]}
        scrollEnabled
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        bottomOffset={20}
      >
        <Text style={[styles.eyebrow, { color: colors.primary }]}>CUPCAL</Text>
        <Text style={[styles.heading, { color: colors.foreground }]}>Info</Text>
        <Text style={[styles.intro, { color: colors.mutedForeground }]}>Informationen zu CupCal und deinen lokalen Daten.</Text>

        <Text style={[styles.groupLabel, { color: colors.mutedForeground }]}>KONTO</Text>
        <View style={[styles.accountCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          {isCheckingSession ? (
            <View style={styles.accountStatus}>
              <Text
                ref={accountFocusRef}
                accessible
                accessibilityRole="text"
                accessibilityLiveRegion={
                  Platform.OS === 'android' && isSettingsFocused ? 'polite' : 'none'
                }
                testID="account-session-status"
                style={[styles.accountTitle, { color: colors.foreground }]}
              >
                Sitzung wird geprüft …
              </Text>
            </View>
          ) : session ? (
            <View>
              <View style={styles.accountStatus}>
                <View style={[styles.accountIcon, { backgroundColor: colors.accent }]}>
                  <Feather name="user" size={17} color={colors.primary} />
                </View>
                <View style={styles.accountCopy}>
                  <Text
                    ref={accountFocusRef}
                    accessible
                    accessibilityRole="text"
                    accessibilityLabel={`Angemeldet. ${session.user.email ?? 'Deine CupCal-Sitzung ist aktiv.'}`}
                    accessibilityLiveRegion={
                      Platform.OS === 'android' && isSettingsFocused ? 'polite' : 'none'
                    }
                    testID="account-session-status"
                    style={[styles.accountTitle, { color: colors.foreground }]}
                  >
                    Angemeldet
                  </Text>
                  <Text style={[styles.accountSubtitle, { color: colors.mutedForeground, lineHeight: accountSubtitleLineHeight }]}>
                    {session.user.email ?? 'Deine CupCal-Sitzung ist aktiv.'}
                  </Text>
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={submittingAction === 'sign-out' ? 'Abmeldung läuft' : 'Abmelden'}
                accessibilityState={{
                  disabled: isSubmittingAuth,
                  busy: submittingAction === 'sign-out',
                }}
                testID="sign-out-button"
                disabled={isSubmittingAuth}
                onPress={() => void signOut()}
                style={({ pressed }) => [
                  styles.secondaryButton,
                  { borderColor: colors.border },
                  pressed && !isSubmittingAuth ? styles.pressed : null,
                  isSubmittingAuth ? styles.disabled : null,
                ]}
              >
                <Text style={[styles.secondaryButtonText, { color: colors.foreground }]}>
                  {isSubmittingAuth ? 'Wird abgemeldet …' : 'Abmelden'}
                </Text>
              </Pressable>
              {submittingAction === 'sign-out' ? (
                <Text
                  accessible
                  accessibilityRole="text"
                  accessibilityLiveRegion={Platform.OS === 'android' ? 'polite' : 'none'}
                  testID="sign-out-status"
                  style={[styles.authNotice, { color: colors.mutedForeground }]}
                >
                  Abmeldung läuft. Bitte warten.
                </Text>
              ) : null}
              {showDeleteConfirmation ? (
                <View
                  style={[
                    styles.deleteConfirmation,
                    { backgroundColor: colors.destructive + '12', borderColor: colors.destructive + '66' },
                  ]}
                  accessibilityViewIsModal={Platform.OS === 'ios'}
                  importantForAccessibility={Platform.OS === 'android' ? 'yes' : 'auto'}
                  testID="delete-account-confirmation-dialog"
                >
                    <Text
                      ref={deleteConfirmationTitleRef}
                      accessible
                      accessibilityRole="header"
                      testID="delete-account-confirmation-title"
                      style={[styles.deleteConfirmationTitle, { color: colors.foreground }]}
                    >
                      Konto wirklich löschen?
                    </Text>
                    <Text
                      accessible
                      accessibilityRole="text"
                      testID="delete-account-confirmation-description"
                      style={[styles.deleteConfirmationCopy, { color: colors.mutedForeground }]}
                    >
                      Dein Konto und deine gespeicherten Favoriten werden endgültig entfernt. Zuerst senden wir einen Link an deine E-Mail-Adresse. Gelöscht wird erst, wenn du diesen Link öffnest.
                    </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      submittingAction === 'delete-account'
                        ? 'Die Link-Anfrage läuft und kann nicht abgebrochen werden'
                        : accountDeletionRetrySecondsLeft > 0
                          ? `Löschlink erneut anfordern. Gesperrt. Noch ${accountDeletionRetryWaitLabel} Wartezeit.`
                          : 'Löschbestätigungslink anfordern'
                    }
                    accessibilityHint={
                      submittingAction === 'delete-account'
                        ? 'Die Anfrage wurde bereits gestartet und lässt sich nicht zurücknehmen. Das Konto wird erst gelöscht, wenn du den Link öffnest.'
                        : accountDeletionRetrySecondsLeft > 0
                          ? `Warte noch ${accountDeletionRetryWaitLabel}, bevor du einen neuen Link anforderst.`
                          : 'Fordert einen Link per E-Mail an. Das Konto wird erst gelöscht, wenn du den Link öffnest.'
                    }
                    accessibilityLiveRegion={
                      Platform.OS === 'android' && submittingAction === 'delete-account' ? 'polite' : 'none'
                    }
                    accessibilityState={{
                      disabled: accountDeletionConfirmDisabled,
                      busy: submittingAction === 'delete-account',
                    }}
                    focusable={!accountDeletionConfirmDisabled}
                    testID="delete-account-confirm-button"
                    disabled={accountDeletionConfirmDisabled}
                    onPress={() => void sendAccountDeletionLink()}
                    style={({ pressed }) => [
                      styles.deleteConfirmButton,
                      { backgroundColor: colors.destructive, paddingHorizontal: 8, paddingVertical: 8 },
                      pressed && !accountDeletionConfirmDisabled ? styles.pressed : null,
                      accountDeletionConfirmDisabled ? styles.disabled : null,
                    ]}
                  >
                    {isSubmittingAuth ? (
                      <>
                        <ActivityIndicator color={colors.primaryForeground} />
                        <Text
                          style={[
                            styles.deleteConfirmButtonText,
                            { color: colors.primaryForeground, marginTop: 4 },
                          ]}
                        >
                          Link-Anfrage läuft …
                        </Text>
                      </>
                    ) : accountDeletionRetrySecondsLeft > 0 ? (
                      <Text
                        style={[
                          styles.deleteConfirmButtonText,
                          { color: colors.primaryForeground, lineHeight: Math.max(16, 16 * fontScale) },
                        ]}
                      >
                        Noch {accountDeletionRetryWaitLabel} warten
                      </Text>
                    ) : (
                      <Text
                        style={[
                          styles.deleteConfirmButtonText,
                          { color: colors.primaryForeground, lineHeight: Math.max(16, 16 * fontScale) },
                        ]}
                      >
                        Löschbestätigungslink anfordern
                      </Text>
                    )}
                  </Pressable>
                  {submittingAction === 'delete-account' ? (
                    <Text
                      accessible
                      accessibilityRole="text"
                      testID="delete-account-pending-status"
                      style={[styles.modeToggleText, { color: colors.mutedForeground }]}
                    >
                      Die Link-Anfrage läuft bereits und kann nicht abgebrochen werden.
                    </Text>
                  ) : (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Abbrechen"
                      accessibilityHint="Schließt die Bestätigung, ohne einen Link anzufordern."
                      testID="delete-account-cancel-button"
                      onPress={() => {
                        restoreDeleteAccountFocusRef.current = true;
                        setShowDeleteConfirmation(false);
                        if (Platform.OS !== 'web') {
                          AccessibilityInfo.announceForAccessibility(
                            'Abgebrochen. Es wurde kein Bestätigungslink angefordert.',
                          );
                        }
                      }}
                      style={styles.modeToggle}
                    >
                      <Text
                        style={[
                          styles.modeToggleText,
                          { color: colors.mutedForeground, lineHeight: Math.max(16, 16 * fontScale) },
                        ]}
                      >
                        Abbrechen
                      </Text>
                    </Pressable>
                  )}
                  {accountDeletionRetryStatus ? (
                    <Text
                      accessible
                      accessibilityRole="text"
                      accessibilityLiveRegion={Platform.OS === 'android' ? 'polite' : 'none'}
                      testID="delete-account-retry-after-status"
                      style={[styles.modeToggleText, { color: colors.mutedForeground }]}
                    >
                      {accountDeletionRetryStatus}
                    </Text>
                  ) : null}
                </View>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: isSubmittingAuth }}
                  nativeID="delete-account-trigger"
                  testID="delete-account-button"
                  ref={deleteAccountButtonRef}
                  disabled={isSubmittingAuth}
                  onPress={() => {
                    setAuthError(null);
                    setAuthMessage(null);
                    setShowDeleteConfirmation(true);
                  }}
                  style={({ pressed }) => [
                    styles.deleteAccountButton,
                    { borderColor: colors.destructive + '66' },
                    pressed && !isSubmittingAuth ? styles.pressed : null,
                    isSubmittingAuth ? styles.disabled : null,
                  ]}
                >
                  <Feather name="trash-2" size={15} color={colors.destructive} />
                  <Text style={[styles.deleteAccountButtonText, { color: colors.destructive }]}>Konto löschen</Text>
                </Pressable>
              )}
            </View>
          ) : !isSupabaseConfigured ? (
            <View style={styles.accountStatus}>
              <View style={[styles.accountIcon, { backgroundColor: colors.secondary }]}>
                <Feather name="cloud-off" size={17} color={colors.mutedForeground} />
              </View>
              <Text
                ref={accountFocusRef}
                accessible
                accessibilityRole="text"
                style={[styles.configurationMessage, { color: colors.mutedForeground }]}
              >
                {supabaseConfigurationMessage}
              </Text>
            </View>
          ) : (
            <>
              <Text
                ref={accountFocusRef}
                accessible
                accessibilityRole="header"
                accessibilityLiveRegion={
                  Platform.OS === 'android' && isSettingsFocused ? 'polite' : 'none'
                }
                testID="account-session-status"
                style={[styles.accountTitle, { color: colors.foreground }]}
              >
                {authMode === 'sign-in'
                  ? 'Bei CupCal anmelden'
                  : authMode === 'sign-up'
                    ? 'Konto erstellen'
                    : 'Passwort zurücksetzen'}
              </Text>
              <Text style={[styles.accountSubtitle, { color: colors.mutedForeground, lineHeight: accountSubtitleLineHeight }]}>
                {authMode === 'sign-in'
                  ? 'Melde dich mit deinem CupCal-Konto an.'
                  : authMode === 'sign-up'
                    ? 'Erstelle ein Konto mit deiner E-Mail-Adresse.'
                    : 'Wir schicken dir einen Link, mit dem du ein neues Passwort festlegen kannst.'}
              </Text>
              <TextInput
                ref={authEmailInputRef}
                accessibilityLabel="E-Mail-Adresse"
                accessibilityHint={
                  authMode === 'forgot-password'
                    ? 'Gib die E-Mail-Adresse für den Wiederherstellungslink ein.'
                    : 'Gib die E-Mail-Adresse für dein CupCal-Konto ein.'
                }
                editable
                testID="auth-email-input"
                autoCapitalize="none"
                autoComplete="email"
                autoCorrect={false}
                keyboardType="email-address"
                placeholder="E-Mail-Adresse"
                placeholderTextColor={colors.mutedForeground}
                returnKeyType="next"
                selectionColor={colors.primary}
                textContentType="emailAddress"
                value={email}
                onChangeText={(nextEmail) => {
                  if (
                    authMode === 'forgot-password'
                    && isRequestingRecoveryRef.current
                  ) {
                    recoveryEmailRevisionRef.current += 1;
                  }
                  setEmail(nextEmail);
                  if (
                    authMode === 'forgot-password'
                    && recoverySuccessEmailRef.current !== null
                    && nextEmail.trim() !== recoverySuccessEmailRef.current
                  ) {
                    setAuthMessage(null);
                  }
                  const failedRecoveryEmail = recoveryErrorEmailRef.current;
                  if (
                    authMode === 'forgot-password'
                    && authError
                    && failedRecoveryEmail !== null
                    && nextEmail.trim() !== failedRecoveryEmail
                  ) {
                    recoveryErrorEmailRef.current = null;
                    setAuthError(null);
                  }
                }}
                style={[
                  styles.input,
                  { backgroundColor: colors.input, borderColor: colors.border, color: colors.foreground },
                ]}
              />
              {authMode !== 'forgot-password' ? (
                <TextInput
                  accessibilityLabel={
                    authMode === 'sign-up' ? 'Passwort für das neue Konto' : 'Passwort'
                  }
                  accessibilityHint={
                    authMode === 'sign-up'
                      ? 'Wähle das Passwort für dein CupCal-Konto.'
                      : 'Gib dein CupCal-Passwort ein.'
                  }
                  testID="auth-password-input"
                  autoCapitalize="none"
                  autoComplete={authMode === 'sign-in' ? 'current-password' : 'new-password'}
                  placeholder="Passwort"
                  placeholderTextColor={colors.mutedForeground}
                  returnKeyType="done"
                  secureTextEntry
                  selectionColor={colors.primary}
                  textContentType={authMode === 'sign-in' ? 'password' : 'newPassword'}
                  value={password}
                  onChangeText={setPassword}
                  onSubmitEditing={() => void submitAuth()}
                  style={[
                    styles.input,
                    { backgroundColor: colors.input, borderColor: colors.border, color: colors.foreground },
                  ]}
                />
              ) : null}
              {authMode === 'sign-up' ? (
                <Text
                  accessible
                  accessibilityRole="text"
                  accessibilityLabel={PASSWORD_LENGTH_POLICY_MESSAGE}
                  testID="auth-password-requirement"
                  style={[styles.accountSubtitle, { color: colors.mutedForeground, lineHeight: accountSubtitleLineHeight }]}
                >
                  {PASSWORD_LENGTH_POLICY_MESSAGE}
                </Text>
              ) : null}
              {registrationRequestEmail ? (
                <Text
                  accessible
                  accessibilityRole="text"
                  accessibilityLiveRegion={Platform.OS === 'android' ? 'polite' : 'none'}
                  testID="registration-request-recipient"
                  style={[styles.accountSubtitle, { color: colors.mutedForeground, lineHeight: accountSubtitleLineHeight }]}
                >
                  Die Registrierung wird für {registrationRequestEmail} angefordert.
                </Text>
              ) : null}
              {authError ? (
                <Text
                  ref={authErrorRef}
                  accessible
                  accessibilityRole="alert"
                  accessibilityLiveRegion="assertive"
                  testID="auth-error-message"
                  style={[
                    styles.authNotice,
                    {
                      color: colors.destructive,
                      ...(authMode === 'forgot-password'
                        ? {}
                        : { lineHeight: Math.max(18, 15 * fontScale) }),
                    },
                  ]}
                >
                  {authError}
                </Text>
              ) : null}
              {authMode === 'forgot-password' && passwordLinkRetryStatus ? (
                <Text
                  accessible
                  accessibilityRole="text"
                  accessibilityLiveRegion={Platform.OS === 'android' ? 'polite' : 'none'}
                  testID="password-link-retry-after-status"
                  style={[styles.authNotice, { color: colors.mutedForeground }]}
                >
                  {passwordLinkRetryStatus}
                </Text>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={authSubmitAccessibilityLabel}
                accessibilityHint={
                  authMode === 'forgot-password'
                    ? 'Sendet einen Link an die angegebene E-Mail-Adresse.'
                    : undefined
                }
                accessibilityState={{
                  disabled: authSubmitButtonDisabled,
                  busy: submittingAction === 'submit',
                }}
                testID="auth-submit-button"
                disabled={authSubmitButtonDisabled}
                onPress={() => void submitAuth()}
                style={({ pressed }) => [
                  styles.primaryButton,
                  { backgroundColor: colors.primary },
                  pressed && !authSubmitButtonDisabled ? styles.pressed : null,
                  authSubmitButtonDisabled ? styles.disabled : null,
                ]}
              >
                <Text style={[styles.primaryButtonText, { color: colors.primaryForeground }]}>
                  {authSubmitVisibleLabel}
                </Text>
              </Pressable>
              {authMode === 'sign-in' ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: isSubmittingAuth }}
                  testID="forgot-password-button"
                  disabled={isSubmittingAuth}
                  onPress={() => {
                    setAuthMode('forgot-password');
                    setAuthError(null);
                    setAuthMessage(null);
                  }}
                  style={styles.modeToggle}
                >
                  <Text style={[styles.modeToggleText, { color: colors.primary }]}>Passwort vergessen?</Text>
                </Pressable>
              ) : null}
              {authMode === 'sign-in'
                && (!showPendingRegistrationConfirmation || authMessage === null) ? (
                <>
                  {confirmationResendEmail ? (
                    <Text
                      testID="confirmation-resend-recipient"
                      style={[styles.accountSubtitle, { color: colors.mutedForeground, lineHeight: accountSubtitleLineHeight }]}
                    >
                      Der Bestätigungslink wird an {confirmationResendDisplayEmail} gesendet.
                    </Text>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={confirmationResendAccessibilityLabel}
                    accessibilityLiveRegion="none"
                    accessibilityState={{
                      disabled: confirmationResendDisabled,
                      busy: submittingAction === 'resend-confirmation',
                    }}
                    testID="resend-confirmation-button"
                    disabled={confirmationResendDisabled}
                    onPress={() => void resendConfirmation()}
                    style={({ pressed }) => [
                      styles.modeToggle,
                      pressed && !confirmationResendDisabled ? styles.pressed : null,
                      confirmationResendDisabled ? styles.disabled : null,
                    ]}
                  >
                    <Text style={[styles.modeToggleText, { color: colors.primary }]}>
                      {isSubmittingAuth
                        ? 'Bestätigungslink wird gesendet'
                        : !confirmationResendCooldownLoaded
                          ? 'Bestätigungswartezeit wird geladen'
                          : !confirmationResendHasEmail
                            ? 'Zuerst E-Mail-Adresse eingeben'
                            : confirmationResendSecondsLeft > 0
                              ? confirmationResendCountdownLabel
                              : 'Bestätigungslink erneut senden'}
                    </Text>
                  </Pressable>
                </>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  authMode === 'forgot-password'
                    ? 'Zurück zur Anmeldung'
                    : authMode === 'sign-up'
                      ? 'Schon ein Konto? Anmelden'
                      : 'Noch kein Konto? Registrieren'
                }
                accessibilityHint={
                  authMode === 'forgot-password'
                    ? 'Kehrt zur Anmeldung zurück.'
                    : undefined
                }
                accessibilityState={{ disabled: isSubmittingAuth }}
                testID="auth-mode-toggle"
                disabled={isSubmittingAuth}
                onPress={() => {
                  if (isSubmittingAuthRef.current) return;
                  setAuthMode(authMode === 'forgot-password' || authMode === 'sign-up' ? 'sign-in' : 'sign-up');
                  setAuthError(null);
                  setAuthMessage(null);
                }}
                style={styles.modeToggle}
              >
                <Text style={[styles.modeToggleText, { color: colors.primary }]}>
                  {authMode === 'sign-in'
                    ? 'Noch kein Konto? Registrieren'
                    : authMode === 'sign-up'
                      ? 'Schon ein Konto? Anmelden'
                      : 'Zurück zur Anmeldung'}
                </Text>
              </Pressable>
            </>
          )}
          {authMessage ? (
            <View>
              <Text
                accessible
                accessibilityRole={
                  isSessionStatusSuccessMessage
                    || isConfirmationResendSuccessMessage
                    || showPendingRegistrationConfirmation
                    ? 'text'
                    : 'alert'
                }
                accessibilityLiveRegion={
                  isSessionStatusSuccessMessage
                    || (isConfirmationResendSuccessMessage && Platform.OS === 'ios')
                    ? 'none'
                    : showPendingRegistrationConfirmation && Platform.OS === 'ios'
                      ? 'none'
                      : 'polite'
                }
                accessibilityLabel={
                  showPendingRegistrationConfirmation
                    ? `${authMessage} Der Bestätigungslink wird an ${registrationConfirmationEmail} gesendet.`
                    : undefined
                }
                testID="auth-success-message"
                style={[styles.authNotice, { color: colors.success }]}
              >
                {authMessage}
              </Text>
              {showPendingRegistrationConfirmation ? (
                <>
                  <Text
                    accessible={Platform.OS === 'android' ? false : undefined}
                    testID="confirmation-resend-recipient"
                    style={[styles.accountSubtitle, { color: colors.mutedForeground, lineHeight: accountSubtitleLineHeight }]}
                  >
                      Der Bestätigungslink wird an {confirmationResendDisplayEmail} gesendet.
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={confirmationResendAccessibilityLabel}
                    accessibilityLiveRegion="none"
                    accessibilityState={{
                      disabled: confirmationResendDisabled,
                      busy: submittingAction === 'resend-confirmation',
                    }}
                    testID="registration-resend-confirmation-button"
                    disabled={confirmationResendDisabled}
                    onPress={() => void resendConfirmation()}
                    style={({ pressed }) => [
                      styles.modeToggle,
                      pressed && !confirmationResendDisabled ? styles.pressed : null,
                      confirmationResendDisabled ? styles.disabled : null,
                    ]}
                  >
                    <Text style={[styles.modeToggleText, { color: colors.primary }]}>
                      {isSubmittingAuth
                        ? 'Bestätigungslink wird gesendet'
                        : !confirmationResendCooldownLoaded
                          ? 'Bestätigungswartezeit wird geladen'
                          : !confirmationResendHasEmail
                            ? 'Zuerst E-Mail-Adresse eingeben'
                            : confirmationResendSecondsLeft > 0
                              ? confirmationResendCountdownLabel
                              : 'Bestätigungslink erneut senden'}
                    </Text>
                  </Pressable>
                </>
              ) : null}
            </View>
          ) : null}
          {confirmationResendCooldownStatus ? (
            <Text
              accessible
              accessibilityRole="text"
              accessibilityLiveRegion={Platform.OS === 'android' ? 'polite' : 'none'}
              testID="confirmation-resend-cooldown-status"
              style={[styles.authNotice, { color: colors.mutedForeground }]}
            >
              {confirmationResendCooldownStatus}
            </Text>
          ) : null}
          {authError && session ? (
            <Text
              ref={authErrorRef}
              accessible
              accessibilityRole="alert"
              accessibilityLiveRegion="assertive"
              testID="auth-error-message"
              style={[
                styles.authNotice,
                {
                  color: colors.destructive,
                  lineHeight: Math.max(18, 18 * fontScale),
                  marginBottom: showDeleteConfirmation ? 12 : undefined,
                },
              ]}
            >
              {authError}
            </Text>
          ) : null}
        </View>

        {session && importAccessQuery.data?.authorized ? (
          <>
            <Text style={[styles.groupLabel, { color: colors.mutedForeground }]}>APP</Text>
            <View style={[styles.group, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <SettingRow
                icon="upload-cloud"
                title="Turniertermine importieren"
                subtitle="MHT-, MHTML- und ICS-Dateien prüfen und Termine importieren."
                onPress={() => router.push('/admin/import')}
              />
              <SettingRow
                icon="bar-chart-2"
                title="Google-Suchdaten"
                subtitle="Indexierung und Suchleistung der CupCal-Website prüfen."
                onPress={() => router.push('/admin/search-console')}
              />
            </View>
          </>
        ) : null}

        {bookmarkStorageError ? (
          <Text style={[styles.error, { color: colors.warning }]}>{bookmarkStorageError}</Text>
        ) : null}

        <Text style={[styles.groupLabel, { color: colors.mutedForeground }]}>RECHTLICHES</Text>
        <View style={[styles.group, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <SettingRow
            icon="shield"
            title="Datenschutzerklärung"
            subtitle="Verarbeitung, Speicherfristen und deine Rechte."
            onPress={() => void Linking.openURL('https://cupcal.af-software.app/datenschutz/')}
          />
          <SettingRow
            icon="trash-2"
            title="Konto löschen"
            subtitle="Öffnet den Web-Löschweg und die Bestätigung per E-Mail."
            destructive
            onPress={() => void Linking.openURL('https://cupcal.af-software.app/konto-loeschen/')}
          />
        </View>
        <Text style={[styles.groupLabel, { color: colors.mutedForeground }]}>ÜBER CUPCAL</Text>
        <View style={[styles.about, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.aboutTitle, { color: colors.foreground }]}>Inoffizielle Begleit-App</Text>
          <Text
            style={[
              styles.aboutCopy,
              {
                color: colors.mutedForeground,
                lineHeight: Math.max(18, 18 * fontScale),
              },
            ]}
          >
            CupCal ist ein unabhängiges Fanprojekt. Fortnite-Wettbewerbe und Turniertermine sind kostenlos zugänglich.
          </Text>
          <Text
            style={[
              styles.disclaimer,
              {
                color: colors.mutedForeground,
                borderTopColor: colors.border,
                lineHeight: Math.max(15, 15 * fontScale),
              },
            ]}
          >
            {DISCLAIMER}
          </Text>
        </View>
        <Text style={[styles.version, { color: colors.mutedForeground }]}>CupCal · Vorschau</Text>
      </KeyboardAwareScrollViewCompat>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scroll: { flex: 1 },
  content: { flexGrow: 1, paddingHorizontal: 20 },
  eyebrow: { fontSize: 10, fontWeight: '800', letterSpacing: 1.8, marginBottom: 8, marginTop: 12 },
  heading: { fontSize: 30, fontWeight: '700', letterSpacing: -0.7 },
  intro: { fontSize: 13, marginTop: 5, marginBottom: 25 },
  groupLabel: { fontSize: 10, fontWeight: '800', letterSpacing: 1.2, marginBottom: 9, marginLeft: 3 },
  group: { borderWidth: 1, borderRadius: 18, paddingHorizontal: 14, marginBottom: 23 },
  accountCard: { borderWidth: 1, borderRadius: 18, padding: 16, marginBottom: 23 },
  accountStatus: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  accountIcon: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  accountCopy: { flex: 1 },
  accountTitle: { fontSize: 14, fontWeight: '700' },
  accountSubtitle: { fontSize: 12, lineHeight: 17, marginTop: 4 },
  configurationMessage: { flex: 1, fontSize: 12, lineHeight: 17 },
  input: { minHeight: 48, borderWidth: 1, borderRadius: 12, paddingHorizontal: 13, fontSize: 14, marginTop: 12 },
  primaryButton: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginTop: 14 },
  primaryButtonText: { width: '100%', flexShrink: 1, textAlign: 'center', fontSize: 14, fontWeight: '700' },
  secondaryButton: { minHeight: 44, borderWidth: 1, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginTop: 15 },
  secondaryButtonText: { fontSize: 13, fontWeight: '700' },
  deleteAccountButton: { minHeight: 44, borderWidth: 1, borderRadius: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 10 },
  deleteAccountButtonText: { fontSize: 13, fontWeight: '700' },
  deleteConfirmation: { borderWidth: 1, borderRadius: 14, padding: 13, marginTop: 12 },
  deleteConfirmationTitle: { fontSize: 14, fontWeight: '700' },
  deleteConfirmationCopy: { fontSize: 12, lineHeight: 18, marginTop: 6 },
  deleteConfirmButton: { minHeight: 46, borderRadius: 11, alignItems: 'center', justifyContent: 'center', marginTop: 12 },
  deleteConfirmButtonText: { width: '100%', flexShrink: 1, textAlign: 'center', fontSize: 13, fontWeight: '700' },
  modeToggle: { minHeight: 40, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  modeToggleText: { width: '100%', flexShrink: 1, textAlign: 'center', fontSize: 12, fontWeight: '700' },
  authNotice: { fontSize: 12, marginTop: 10 },
  row: { minHeight: 72, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, gap: 12 },
  rowIcon: { width: 34, height: 34, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  rowCopy: { flex: 1 },
  rowTitle: { fontSize: 13, fontWeight: '700' },
  rowSubtitle: { fontSize: 11, lineHeight: 16, marginTop: 3 },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.6 },
  about: { borderWidth: 1, borderRadius: 18, padding: 16 },
  aboutTitle: { fontSize: 14, fontWeight: '700', marginBottom: 7 },
  aboutCopy: { fontSize: 12, lineHeight: 18, marginBottom: 13 },
  disclaimer: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, fontSize: 10, lineHeight: 15 },
  error: { fontSize: 12, marginTop: -13, marginBottom: 18 },
  version: { textAlign: 'center', marginTop: 18, fontSize: 10 },
});
