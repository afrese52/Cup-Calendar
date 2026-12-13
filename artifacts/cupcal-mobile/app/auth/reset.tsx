import { Feather } from '@expo/vector-icons';
import * as Linking from 'expo-linking';
import { router, usePreventRemove } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import {
  AppState,
  AccessibilityInfo,
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  type AlertButton,
  type TextInstance,
  type TextInputInstance,
  View,
} from 'react-native';
import * as ReactNative from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { useColors } from '@/hooks/useColors';
import { PASSWORD_LENGTH_POLICY_MESSAGE } from '@/services/passwordRecovery';
import {
  friendlyPasswordResetError,
  getRateLimitRetryAfterSeconds,
  handlePasswordResetUrl,
  isPasswordRecoveryPending,
  markPasswordRecoverySession,
  restorePasswordRecoverySession,
  saveNewPassword,
  supabase,
} from '@/services/supabase';

type PasswordSelection = { start: number; end: number };

const getPasswordValidationError = (password: string, confirmPassword: string) => {
  if (!password && !confirmPassword) {
    return 'Bitte gib dein neues Passwort ein und bestätige es.';
  }
  if (!password) return 'Bitte gib dein neues Passwort ein.';
  if (!confirmPassword) return 'Bitte bestätige dein neues Passwort.';
  if (password !== confirmPassword) return 'Die Passwörter stimmen nicht überein.';
  return null;
};

const isPasswordValidationError = (message: string | null) =>
  message === 'Bitte gib dein neues Passwort ein und bestätige es.' ||
  message === 'Bitte gib dein neues Passwort ein.' ||
  message === 'Bitte bestätige dein neues Passwort.' ||
  message === 'Die Passwörter stimmen nicht überein.';

const isWeakPasswordError = (message: string | null) =>
  message === 'Das Passwort ist zu kurz oder zu unsicher. Bitte wähle ein stärkeres Passwort.';

const getPasswordErrorAfterChange = (
  currentMessage: string | null,
  nextPassword: string,
  nextConfirmPassword: string,
  changedField: 'password' | 'confirmation',
) => {
  if (isPasswordValidationError(currentMessage)) {
    return getPasswordValidationError(nextPassword, nextConfirmPassword);
  }

  if (isWeakPasswordError(currentMessage) && changedField === 'password') {
    return getPasswordValidationError(nextPassword, nextConfirmPassword);
  }

  return currentMessage;
};

const PASSWORD_RESET_SUCCESS_ANNOUNCEMENT =
  'Dein neues Passwort ist gespeichert. Du kannst dich jetzt mit diesem Passwort anmelden.';

const formatRetryWait = (seconds: number) => {
  if (seconds < 60) {
    return `${seconds} ${seconds === 1 ? 'Sekunde' : 'Sekunden'}`;
  }

  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  const minuteLabel = `${minutes} ${minutes === 1 ? 'Minute' : 'Minuten'}`;
  if (remainingSeconds === 0) return minuteLabel;

  const secondLabel = `${remainingSeconds} ${remainingSeconds === 1 ? 'Sekunde' : 'Sekunden'}`;
  return `${minuteLabel} und ${secondLabel}`;
};

const getRecoveryErrorPresentation = (error: unknown) => {
  const details =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown; message?: unknown; status?: unknown })
      : {};
  const code = typeof details.code === 'string' ? details.code.toLowerCase() : '';
  const message =
    error instanceof Error
      ? error.message.toLowerCase()
      : typeof details.message === 'string'
        ? details.message.toLowerCase()
        : '';
  const isRateLimited =
    details.status === 429
    || code === 'over_request_rate_limit'
    || code === 'over_email_send_rate_limit'
    || message.includes('rate limit')
    || message.includes('too many requests');
  const isServerUnavailable =
    typeof details.status === 'number'
    && details.status >= 500
    && details.status < 600;

  return {
    isRateLimited,
    isServerUnavailable,
    retryAfterSeconds: isRateLimited ? getRateLimitRetryAfterSeconds(error) : null,
    message: friendlyPasswordResetError(
      error,
      'Die Wiederherstellung konnte nicht geprüft werden. Bitte öffne den Link erneut oder fordere in den Einstellungen einen neuen Wiederherstellungslink an.',
    ),
  };
};

export default function ResetPasswordScreen() {
  const { fontScale } = useWindowDimensions();
  const colors = useColors();
  const [isCheckingLink, setIsCheckingLink] = useState(true);
  const [isRecoveryReady, setIsRecoveryReady] = useState(isPasswordRecoveryPending());
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isPasswordVisible, setIsPasswordVisible] = useState(false);
  const [isConfirmPasswordVisible, setIsConfirmPasswordVisible] = useState(false);
  const passwordInputRef = useRef<TextInputInstance>(null);
  const confirmPasswordInputRef = useRef<TextInputInstance>(null);
  const passwordSelectionRef = useRef<PasswordSelection>({ start: 0, end: 0 });
  const confirmPasswordSelectionRef = useRef<PasswordSelection>({ start: 0, end: 0 });
  const [passwordSelection, setPasswordSelection] = useState<PasswordSelection>({ start: 0, end: 0 });
  const [confirmPasswordSelection, setConfirmPasswordSelection] = useState<PasswordSelection>({ start: 0, end: 0 });
  const passwordInputFocusedRef = useRef(false);
  const confirmPasswordInputFocusedRef = useRef(false);
  const restorePasswordFocusRef = useRef(false);
  const restoreConfirmPasswordFocusRef = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const isSavingRef = useRef(false);
  const [isSaved, setIsSaved] = useState(false);
  const [isReturningToSignIn, setIsReturningToSignIn] = useState(false);
  const isReturningToSignInRef = useRef(false);
  const [isRecoveryRateLimited, setIsRecoveryRateLimited] = useState(false);
  const [isRecoveryServerUnavailable, setIsRecoveryServerUnavailable] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSaveErrorAnnounced, setIsSaveErrorAnnounced] = useState(false);
  const [retryAvailableAt, setRetryAvailableAt] = useState<number | null>(null);
  const [retryWaitSeconds, setRetryWaitSeconds] = useState(0);
  const [retryWaitFinished, setRetryWaitFinished] = useState(false);
  const successMessageRef = useRef<TextInstance>(null);

  const hasUnsavedPassword = !isSaved && Boolean(password || confirmPassword);

  useEffect(() => {
    if (Platform.OS !== 'web' || (!isSaving && !hasUnsavedPassword)) return;

    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [hasUnsavedPassword, isSaving]);

  useEffect(() => {
    if (!isSaved || Platform.OS !== 'ios') return;

    const reactTag = ReactNative.findNodeHandle(successMessageRef.current);
    if (typeof reactTag === 'number') {
      AccessibilityInfo.setAccessibilityFocus(reactTag);
    } else if (Platform.OS === 'ios') {
      AccessibilityInfo.announceForAccessibility(PASSWORD_RESET_SUCCESS_ANNOUNCEMENT);
    }
  }, [isSaved]);

  useEffect(() => {
    if (retryAvailableAt === null) return;

    const updateWait = () => {
      const secondsRemaining = Math.max(0, Math.ceil((retryAvailableAt - Date.now()) / 1_000));
      setRetryWaitSeconds(secondsRemaining);
      if (secondsRemaining === 0) {
        setRetryAvailableAt(null);
        setErrorMessage(null);
        setRetryWaitFinished(true);
      }
    };
    updateWait();
    const interval = setInterval(updateWait, 1_000);
    const appStateSubscription = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState === 'active') updateWait();
    });
    return () => {
      clearInterval(interval);
      appStateSubscription?.remove();
    };
  }, [retryAvailableAt]);

  useEffect(() => {
    if (retryWaitFinished && Platform.OS === 'ios') {
      AccessibilityInfo.announceForAccessibility(
        'Die Wartezeit ist abgelaufen. Du kannst es jetzt erneut versuchen.',
      );
    }
  }, [retryWaitFinished]);

  usePreventRemove(isSaving || hasUnsavedPassword, ({ repeat }) => {
    if (isSaving) return;

    const title = 'Passwort nicht gespeichert';
    const message = 'Wenn du jetzt gehst, gehen deine Eingaben verloren.';
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm(`${title}\n\n${message}`)) {
        repeat();
      }
      return;
    }

    const buttons: AlertButton[] = [
      { text: 'Abbrechen', style: 'cancel' },
      { text: 'Verwerfen', style: 'destructive', onPress: repeat },
    ];
    if (Platform.OS === 'android') {
      Alert.alert(title, message, buttons, { cancelable: true });
    } else {
      Alert.alert(title, message, buttons);
    }
  });

  useEffect(() => {
    if (!supabase) {
      setErrorMessage('Die Konto-Funktion ist derzeit nicht verfügbar.');
      setIsCheckingLink(false);
      return;
    }

    let isMounted = true;
    const client = supabase;
    const refreshRecoverySession = async () => {
      const isReady = await restorePasswordRecoverySession();
      if (!isMounted) return;

      setIsRecoveryReady(isReady);
      setIsRecoveryServerUnavailable(false);
      setErrorMessage(
        isReady
          ? null
          : 'Der Wiederherstellungslink ist ungültig, abgelaufen oder wurde bereits verwendet. Fordere bitte einen neuen Link an.',
      );
    };
    const processRecoveryUrl = async (url: string): Promise<boolean> => {
      try {
        const wasRecoveryUrl = await handlePasswordResetUrl(url);
        if (wasRecoveryUrl) {
          setIsRecoveryRateLimited(false);
          setIsRecoveryServerUnavailable(false);
          setRetryAvailableAt(null);
          setRetryWaitSeconds(0);
          setRetryWaitFinished(false);
          await refreshRecoverySession();
        }
        return wasRecoveryUrl;
      } catch (error) {
        if (!isMounted) return true;
        setIsRecoveryReady(false);
        const presentation = getRecoveryErrorPresentation(error);
        setIsRecoveryRateLimited(presentation.isRateLimited);
        setIsRecoveryServerUnavailable(presentation.isServerUnavailable);
        if (presentation.retryAfterSeconds !== null) {
          setRetryAvailableAt(Date.now() + presentation.retryAfterSeconds * 1_000);
          setRetryWaitSeconds(presentation.retryAfterSeconds);
          setRetryWaitFinished(false);
        }
        setErrorMessage(presentation.message);
        return true;
      }
    };
    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((event, session) => {
      if (!isMounted || event !== 'PASSWORD_RECOVERY') return;
      const hasRecoverySession = Boolean(session);
      markPasswordRecoverySession(hasRecoverySession, session?.user.id);
      setIsRecoveryReady(hasRecoverySession);
      setIsCheckingLink(false);
      setErrorMessage(
        hasRecoverySession
          ? null
          : 'Die Wiederherstellungssitzung ist abgelaufen oder ungültig. Fordere bitte einen neuen Link an.',
      );
      setIsRecoveryRateLimited(false);
      setIsRecoveryServerUnavailable(false);
    });

    const linkSubscription = Linking.addEventListener('url', ({ url }) => {
      void processRecoveryUrl(url);
    });

    void (async () => {
      try {
        const initialUrl = await Linking.getInitialURL();
        const recoveryUrlHandled = initialUrl
          ? await processRecoveryUrl(initialUrl)
          : false;
        if (!recoveryUrlHandled) await refreshRecoverySession();
      } catch (error) {
        if (isMounted) {
          setIsRecoveryReady(false);
          const presentation = getRecoveryErrorPresentation(error);
          setIsRecoveryRateLimited(presentation.isRateLimited);
          setIsRecoveryServerUnavailable(presentation.isServerUnavailable);
          if (presentation.retryAfterSeconds !== null) {
            setRetryAvailableAt(Date.now() + presentation.retryAfterSeconds * 1_000);
            setRetryWaitSeconds(presentation.retryAfterSeconds);
            setRetryWaitFinished(false);
          }
          setErrorMessage(presentation.message);
        }
      } finally {
        if (isMounted) setIsCheckingLink(false);
      }
    })();

    return () => {
      isMounted = false;
      subscription.unsubscribe();
      linkSubscription.remove();
    };
  }, []);

  const submitNewPassword = async () => {
    if (isSavingRef.current) return;
    if (
      retryWaitSeconds > 0 ||
      (retryAvailableAt !== null && retryAvailableAt > Date.now())
    ) {
      return;
    }

    const validationError = getPasswordValidationError(password, confirmPassword);
    if (validationError) {
      setIsSaveErrorAnnounced(false);
      setErrorMessage(validationError);
      return;
    }

    isSavingRef.current = true;
    setIsSaving(true);
    setIsSaveErrorAnnounced(false);
    setErrorMessage(null);
    setRetryAvailableAt(null);
    setRetryWaitSeconds(0);
    setRetryWaitFinished(false);
    if (Platform.OS === 'ios') {
      AccessibilityInfo.announceForAccessibility('Passwort wird gespeichert …');
    }
    try {
      await saveNewPassword(password);
      setIsSaved(true);
      setPassword('');
      setConfirmPassword('');
    } catch (error) {
      const hasRecoverySession = isPasswordRecoveryPending();
      setIsRecoveryReady(hasRecoverySession);
      if (!hasRecoverySession) {
        setPassword('');
        setConfirmPassword('');
      }
      const retryAfterSeconds = hasRecoverySession ? getRateLimitRetryAfterSeconds(error) : null;
      const message = !hasRecoverySession
        ? 'Die Wiederherstellungssitzung ist abgelaufen oder ungültig. Bitte fordere in den Einstellungen einen neuen Wiederherstellungslink an.'
        : retryAfterSeconds !== null
          ? `Zu viele Versuche in kurzer Zeit. Bitte warte noch ${formatRetryWait(retryAfterSeconds)} und versuche es dann erneut.`
          : friendlyPasswordResetError(error, 'Das Passwort konnte nicht gespeichert werden. Bitte versuche es erneut.');
      if (retryAfterSeconds !== null) {
        setRetryAvailableAt(Date.now() + retryAfterSeconds * 1_000);
        setRetryWaitSeconds(retryAfterSeconds);
        setRetryWaitFinished(false);
      }
      if (Platform.OS === 'ios') {
        setIsSaveErrorAnnounced(true);
        AccessibilityInfo.announceForAccessibility(message);
      }
      setErrorMessage(message);
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  const updatePassword = (nextPassword: string) => {
    if (isSavingRef.current) return;
    setPassword(nextPassword);
    setErrorMessage((currentMessage) =>
      getPasswordErrorAfterChange(currentMessage, nextPassword, confirmPassword, 'password'),
    );
  };

  const updateConfirmPassword = (nextConfirmPassword: string) => {
    if (isSavingRef.current) return;
    setConfirmPassword(nextConfirmPassword);
    setErrorMessage((currentMessage) =>
      getPasswordErrorAfterChange(currentMessage, password, nextConfirmPassword, 'confirmation'),
    );
  };

  const togglePasswordVisibility = () => {
    setIsPasswordVisible((visible) => !visible);
    if (!restorePasswordFocusRef.current) return;
    restorePasswordFocusRef.current = false;
    requestAnimationFrame(() => {
      const input = passwordInputRef.current;
      if (!input) return;
      TextInput.State.focusTextInput(input.getNativeRef());
      input.setSelection?.(passwordSelectionRef.current.start, passwordSelectionRef.current.end);
    });
  };

  const toggleConfirmPasswordVisibility = () => {
    setIsConfirmPasswordVisible((visible) => !visible);
    if (!restoreConfirmPasswordFocusRef.current) return;
    restoreConfirmPasswordFocusRef.current = false;
    requestAnimationFrame(() => {
      const input = confirmPasswordInputRef.current;
      if (!input) return;
      TextInput.State.focusTextInput(input.getNativeRef());
      input.setSelection?.(confirmPasswordSelectionRef.current.start, confirmPasswordSelectionRef.current.end);
    });
  };

  const returnFromReset = async () => {
    if (!isSaved) {
      router.replace('/(tabs)/settings?authMode=forgot-password&focusAccount=true');
      return;
    }
    if (isReturningToSignInRef.current) return;

    isReturningToSignInRef.current = true;
    setIsReturningToSignIn(true);
    setErrorMessage(null);
    try {
      if (!supabase) throw new Error('Supabase ist nicht verfügbar.');
      const { error } = await supabase.auth.signOut({ scope: 'local' });
      if (error) throw error;
      router.replace('/(tabs)/settings?authMode=sign-in&focusAccount=true');
    } catch {
      setErrorMessage(
        'Dein Passwort ist geändert, aber die Anmeldung konnte nicht geöffnet werden. Bitte versuche es erneut.',
      );
    } finally {
      isReturningToSignInRef.current = false;
      setIsReturningToSignIn(false);
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <KeyboardAwareScrollViewCompat
        testID="reset-password-scroll-view"
        style={styles.scroll}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: Platform.OS === 'web' ? 67 : 24,
            paddingBottom: Platform.OS === 'web' ? 34 : 32,
          },
        ]}
        scrollEnabled
        showsVerticalScrollIndicator={false}
        bottomOffset={20}
      >
        <View style={[styles.icon, { backgroundColor: colors.accent }]}>
          <Feather name={isSaved ? 'check' : 'lock'} size={21} color={colors.primary} />
        </View>
        <Text style={[styles.eyebrow, { color: colors.primary }]}>CUPCAL</Text>
        <Text style={[styles.heading, { color: colors.foreground }]}>
          {isSaved ? 'Passwort geändert' : 'Neues Passwort'}
        </Text>
        <Text
          testID={isSaved ? 'reset-password-success-message' : undefined}
          ref={isSaved ? successMessageRef : undefined}
          accessible={isSaved}
          accessibilityRole={isSaved ? 'status' : undefined}
          accessibilityLiveRegion={isSaved ? 'polite' : undefined}
          style={[
            styles.description,
            { color: colors.mutedForeground, lineHeight: Math.max(21, 21 * fontScale) },
          ]}
        >
          {isSaved
            ? PASSWORD_RESET_SUCCESS_ANNOUNCEMENT
            : isCheckingLink
              ? 'Der Wiederherstellungslink wird geprüft …'
              : isRecoveryReady
                ? 'Lege ein neues Passwort für dein CupCal-Konto fest.'
                : isRecoveryServerUnavailable
                  ? 'Der Wiederherstellungslink konnte noch nicht geprüft werden. Bitte versuche es in Kürze erneut.'
                : isRecoveryRateLimited
                  ? retryWaitFinished
                    ? 'Die Wartezeit ist abgelaufen. Öffne den Wiederherstellungslink aus deiner E-Mail erneut.'
                    : 'Die Anfrage wurde vorübergehend begrenzt. Beachte den Hinweis und öffne den Wiederherstellungslink nach Ablauf der Wartezeit erneut.'
                : 'Der Link ist ungültig, abgelaufen oder wurde bereits verwendet. Fordere in den Einstellungen einen neuen an.'}
        </Text>

        {!isCheckingLink && isRecoveryReady && !isSaved ? (
          <>
            <Text
              accessible
              accessibilityRole="text"
              accessibilityLabel={PASSWORD_LENGTH_POLICY_MESSAGE}
              testID="reset-password-policy"
              style={[
                styles.passwordPolicy,
                { color: colors.mutedForeground, lineHeight: Math.max(18, 18 * fontScale) },
              ]}
            >
              {PASSWORD_LENGTH_POLICY_MESSAGE}
            </Text>
            <View style={[styles.inputRow, { backgroundColor: colors.input, borderColor: colors.border }]}>
              <TextInput
                ref={passwordInputRef}
                accessibilityLabel="Neues Passwort"
                testID="reset-password-input"
                autoCapitalize="none"
                autoComplete="new-password"
                placeholder="Neues Passwort"
                placeholderTextColor={colors.mutedForeground}
                returnKeyType="next"
                blurOnSubmit={false}
                focusable
                secureTextEntry={!isPasswordVisible}
                selectionColor={colors.primary}
                selection={passwordSelection}
                onSelectionChange={({ nativeEvent }) => {
                  passwordSelectionRef.current = nativeEvent.selection;
                  setPasswordSelection(nativeEvent.selection);
                }}
                textContentType="newPassword"
                value={password}
                editable={!isSaving}
                onChangeText={updatePassword}
                onSubmitEditing={() => confirmPasswordInputRef.current?.focus()}
                onFocus={() => {
                  passwordInputFocusedRef.current = true;
                }}
                onBlur={() => {
                  passwordInputFocusedRef.current = false;
                }}
                style={[styles.input, { color: colors.foreground }]}
              />
              <Pressable
                accessibilityRole="switch"
                accessibilityLabel={isPasswordVisible ? 'Neues Passwort verbergen' : 'Neues Passwort anzeigen'}
                accessibilityState={{ checked: isPasswordVisible }}
                focusable
                testID="reset-password-visibility-toggle"
                onPressIn={() => {
                  restorePasswordFocusRef.current = passwordInputFocusedRef.current;
                }}
                onPress={togglePasswordVisibility}
                style={styles.visibilityToggle}
              >
                <Feather name={isPasswordVisible ? 'eye-off' : 'eye'} size={20} color={colors.mutedForeground} />
              </Pressable>
            </View>
            <View style={[styles.inputRow, { backgroundColor: colors.input, borderColor: colors.border }]}>
              <TextInput
                ref={confirmPasswordInputRef}
                accessibilityLabel="Neues Passwort bestätigen"
                testID="reset-password-confirm-input"
                autoCapitalize="none"
                autoComplete="new-password"
                placeholder="Passwort wiederholen"
                placeholderTextColor={colors.mutedForeground}
                returnKeyType="done"
                focusable
                secureTextEntry={!isConfirmPasswordVisible}
                selectionColor={colors.primary}
                selection={confirmPasswordSelection}
                onSelectionChange={({ nativeEvent }) => {
                  confirmPasswordSelectionRef.current = nativeEvent.selection;
                  setConfirmPasswordSelection(nativeEvent.selection);
                }}
                textContentType="newPassword"
                value={confirmPassword}
                editable={!isSaving}
                onChangeText={updateConfirmPassword}
                onSubmitEditing={() => void submitNewPassword()}
                onFocus={() => {
                  confirmPasswordInputFocusedRef.current = true;
                }}
                onBlur={() => {
                  confirmPasswordInputFocusedRef.current = false;
                }}
                style={[styles.input, { color: colors.foreground }]}
              />
              <Pressable
                accessibilityRole="switch"
                accessibilityLabel={
                  isConfirmPasswordVisible ? 'Passwortbestätigung verbergen' : 'Passwortbestätigung anzeigen'
                }
                accessibilityState={{ checked: isConfirmPasswordVisible }}
                focusable
                testID="reset-password-confirm-visibility-toggle"
                onPressIn={() => {
                  restoreConfirmPasswordFocusRef.current = confirmPasswordInputFocusedRef.current;
                }}
                onPress={toggleConfirmPasswordVisibility}
                style={styles.visibilityToggle}
              >
                <Feather name={isConfirmPasswordVisible ? 'eye-off' : 'eye'} size={20} color={colors.mutedForeground} />
              </Pressable>
            </View>
          </>
        ) : null}

        {errorMessage ? (
          <Text
            accessible
            accessibilityRole={Platform.OS === 'ios' && !isSaveErrorAnnounced ? 'alert' : 'text'}
            accessibilityLiveRegion={Platform.OS === 'android' ? 'assertive' : undefined}
            style={[
              styles.notice,
              {
                color: colors.destructive,
                lineHeight: Math.max(18, 18 * fontScale),
              },
            ]}
          >
            {errorMessage}
          </Text>
        ) : null}

        {retryWaitSeconds > 0 ? (
          <Text
            accessible
            accessibilityRole="text"
            accessibilityLabel={`Wartezeit: Du kannst es in ${formatRetryWait(retryWaitSeconds)} erneut versuchen.`}
            testID="reset-password-retry-countdown"
            style={[
              styles.retryCountdown,
              {
                color: colors.mutedForeground,
                lineHeight: Math.max(18, 18 * fontScale),
              },
            ]}
          >
            Du kannst es in {formatRetryWait(retryWaitSeconds)} erneut versuchen.
          </Text>
        ) : null}

        {retryWaitFinished ? (
          <Text
            accessible
            accessibilityRole="status"
            accessibilityLiveRegion={Platform.OS === 'android' ? 'polite' : undefined}
            testID="reset-password-retry-ready"
            style={[
              styles.retryCountdown,
              {
                color: colors.mutedForeground,
                lineHeight: Math.max(18, 18 * fontScale),
              },
            ]}
          >
            Die Wartezeit ist abgelaufen. Du kannst es jetzt erneut versuchen.
          </Text>
        ) : null}

        {!isCheckingLink && isRecoveryReady && !isSaved ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isSaving ? 'Passwort wird gespeichert' : 'Passwort speichern'}
            accessibilityLiveRegion={Platform.OS === 'android' && isSaving ? 'polite' : undefined}
            accessibilityState={{
              disabled: isSaving || retryWaitSeconds > 0,
              busy: isSaving,
            }}
            focusable
            testID="reset-password-submit-button"
            disabled={isSaving || retryWaitSeconds > 0}
            onPress={() => void submitNewPassword()}
            style={({ pressed }) => [
              styles.primaryButton,
              { backgroundColor: colors.primary },
              pressed && !isSaving && retryWaitSeconds === 0 ? styles.pressed : null,
              isSaving || retryWaitSeconds > 0 ? styles.disabled : null,
            ]}
          >
            <Text style={[styles.primaryButtonText, { color: colors.primaryForeground }]}>
              {isSaving
                ? 'Wird gespeichert …'
                : retryWaitSeconds > 0
                  ? `Bitte warten (${formatRetryWait(retryWaitSeconds)})`
                  : 'Passwort speichern'}
            </Text>
          </Pressable>
        ) : null}

        {!isCheckingLink && (!isRecoveryReady || isSaved) ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isReturningToSignIn ? 'Anmeldung wird geöffnet' : 'Zur Anmeldung'}
            accessibilityState={{
              disabled: isReturningToSignIn,
              busy: isReturningToSignIn,
            }}
            focusable
            testID="reset-password-return-button"
            disabled={isReturningToSignIn}
            onPress={() => void returnFromReset()}
            style={[styles.secondaryButton, { borderColor: colors.border }]}
          >
            <Text style={[styles.secondaryButtonText, { color: colors.foreground }]}>
              {isReturningToSignIn ? 'Anmeldung wird geöffnet …' : 'Zur Anmeldung'}
            </Text>
          </Pressable>
        ) : null}
      </KeyboardAwareScrollViewCompat>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scroll: { flex: 1 },
  content: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 24 },
  icon: {
    width: 48,
    height: 48,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 22,
  },
  eyebrow: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.8,
    marginBottom: 8,
  },
  heading: { fontSize: 28, fontWeight: '700', letterSpacing: -0.6 },
  description: { fontSize: 14, lineHeight: 21, marginTop: 8, marginBottom: 18 },
  passwordPolicy: { fontSize: 13, lineHeight: 18, marginBottom: 2 },
  inputRow: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingLeft: 14,
    paddingRight: 4,
    marginTop: 12,
  },
  input: { minHeight: 48, flex: 1, paddingVertical: 0, fontSize: 14 },
  visibilityToggle: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notice: { fontSize: 12, lineHeight: 18, marginTop: 13 },
  retryCountdown: { fontSize: 12, lineHeight: 18, marginTop: 8 },
  primaryButton: {
    minHeight: 50,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 18,
  },
  primaryButtonText: { fontSize: 14, fontWeight: '700' },
  secondaryButton: {
    minHeight: 46,
    borderWidth: 1,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 18,
  },
  secondaryButtonText: { fontSize: 13, fontWeight: '700' },
  pressed: { opacity: 0.75 },
  disabled: { opacity: 0.6 },
});
