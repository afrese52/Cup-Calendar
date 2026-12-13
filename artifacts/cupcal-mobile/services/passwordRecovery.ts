import type { SupabaseClient } from '@supabase/supabase-js';
import type { KeyValueStorage } from './secureSessionStorage';

type PasswordRecoveryAuth = Pick<
  SupabaseClient['auth'],
  'exchangeCodeForSession' | 'setSession' | 'getSession' | 'updateUser' | 'verifyOtp'
>;

export const PASSWORD_MIN_LENGTH = 6;
export const PASSWORD_RECOVERY_LINK_ERROR_CODES = {
  expired: 'cupcal_password_recovery_link_expired',
  invalid: 'cupcal_password_recovery_link_invalid',
  rejected: 'cupcal_password_recovery_link_rejected',
} as const;

export const PASSWORD_LENGTH_POLICY_NOTE =
  'CupCal zählt einzelne Unicode-Zeichen. Ein zusammengesetztes Emoji kann aus mehreren Unicode-Zeichen bestehen. Ein Akzentbuchstabe kann je nach Schreibweise aus einem oder zwei Unicode-Zeichen bestehen.';
export const PASSWORD_LENGTH_POLICY_MESSAGE =
  `Mindestens ${PASSWORD_MIN_LENGTH} Zeichen. ${PASSWORD_LENGTH_POLICY_NOTE}`;

const passwordResetFlowMarker = 'cupcal-password-reset';
const recoverySessionStorageKey = 'cupcal.password-recovery-user-id';

export function passwordLengthRequirementError(password: string): string | null {
  return [...password].length < PASSWORD_MIN_LENGTH
    ? `Das Passwort muss mindestens ${PASSWORD_MIN_LENGTH} Zeichen lang sein. ${PASSWORD_LENGTH_POLICY_NOTE}`
    : null;
}

function getResetUrlParams(url: string): {
  query: URLSearchParams;
  hash: URLSearchParams;
} {
  const [beforeHash, hash = ''] = url.split('#', 2);
  const queryString = beforeHash.includes('?')
    ? beforeHash.slice(beforeHash.indexOf('?') + 1)
    : '';

  return {
    query: new URLSearchParams(queryString),
    hash: new URLSearchParams(hash.replace(/^\?/, '')),
  };
}

function hasOAuthErrorParams(query: URLSearchParams, hash: URLSearchParams): boolean {
  return ['error', 'error_description', 'error_code']
    .some((parameter) => query.has(parameter) || hash.has(parameter));
}

function getKnownPasswordRecoveryErrorCode(
  errorCodeValue: unknown,
  oauthErrorValue: unknown,
  descriptionValue: unknown,
): string | null {
  const errorCode = typeof errorCodeValue === 'string' ? errorCodeValue.toLowerCase() : '';
  const oauthError = typeof oauthErrorValue === 'string' ? oauthErrorValue.toLowerCase() : '';
  const description = typeof descriptionValue === 'string' ? descriptionValue.toLowerCase() : '';

  if (errorCode === 'otp_expired' || errorCode === 'flow_state_expired') {
    return PASSWORD_RECOVERY_LINK_ERROR_CODES.expired;
  } else if (
    description.includes('has expired')
    || description.includes('flow state expired')
    || description.includes('otp expired')
  ) {
    return PASSWORD_RECOVERY_LINK_ERROR_CODES.expired;
  } else if (
    errorCode === 'email_link_invalid'
    || description.includes('email link is invalid')
    || description.includes('already been used')
    || description.includes('already used')
  ) {
    return PASSWORD_RECOVERY_LINK_ERROR_CODES.invalid;
  } else if (errorCode === 'access_denied' || oauthError === 'access_denied') {
    return PASSWORD_RECOVERY_LINK_ERROR_CODES.rejected;
  }

  return null;
}

function createKnownPasswordRecoveryError(code: string): Error {
  return Object.assign(
    new Error('Die Wiederherstellung konnte nicht abgeschlossen werden.'),
    { code },
  );
}

function getPasswordResetLinkError(query: URLSearchParams, hash: URLSearchParams): Error {
  const getParameter = (key: string) => query.get(key) || hash.get(key) || '';
  const code = getKnownPasswordRecoveryErrorCode(
    getParameter('error_code'),
    getParameter('error'),
    getParameter('error_description'),
  );
  if (!code) {
    return new Error(
      'Der Wiederherstellungslink ist ungültig, abgelaufen oder wurde bereits verwendet.',
    );
  }

  return createKnownPasswordRecoveryError(code);
}

function isPasswordResetRoute(url: string): boolean {
  try {
    const parsed = new URL(url);
    const routePath = parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? parsed.pathname
      : `/${parsed.hostname}${parsed.pathname}`;
    return routePath.replace(/\/+$/, '').endsWith('/auth/reset');
  } catch {
    return false;
  }
}

function isUnusableRecoveryError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase();
  return (
    message.includes('expired')
    || message.includes('invalid token')
    || message.includes('invalid grant')
    || message.includes('already been used')
    || message.includes('already used')
    || message.includes('email link is invalid')
    || message.includes('otp')
  );
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return '';
}

function getHttpStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;

  const errorDetails = error as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown } | null;
  };
  if (typeof errorDetails.status === 'number') return errorDetails.status;
  if (typeof errorDetails.statusCode === 'number') return errorDetails.statusCode;
  if (
    typeof errorDetails.response === 'object'
    && errorDetails.response !== null
    && typeof errorDetails.response.status === 'number'
  ) {
    return errorDetails.response.status;
  }
  return null;
}

function isTransientConnectionError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase();
  const status = getHttpStatus(error);
  const name =
    typeof error === 'object' && error !== null && 'name' in error
      ? (error as { name?: unknown }).name
      : null;
  return (
    status === 408
    || status === 425
    || status === 429
    || (status !== null && status >= 500 && status < 600)
    || name === 'AuthRetryableFetchError'
    || message.includes('network')
    || message.includes('fetch failed')
    || message.includes('failed to fetch')
    || message.includes('connection')
    || message.includes('timed out')
    || message.includes('timeout')
  );
}

function normalizePasswordRecoveryProviderError(error: unknown): unknown {
  if (isTransientConnectionError(error)) return error;
  const details =
    typeof error === 'object' && error !== null
      ? (error as {
          code?: unknown;
          error_code?: unknown;
          error?: unknown;
          message?: unknown;
        })
      : {};
  const knownCode =
    getKnownPasswordRecoveryErrorCode(details.code, details.error, details.message)
    ?? getKnownPasswordRecoveryErrorCode(details.error_code, details.error, details.message);
  return knownCode ? createKnownPasswordRecoveryError(knownCode) : error;
}

export function createPasswordRecovery(
  auth: PasswordRecoveryAuth,
  recoveryStorage?: KeyValueStorage,
) {
  let recoverySessionPending = false;
  let recoverySessionUserId: string | null = null;
  let passwordSavePending = false;
  let lastPasswordResetUrl: string | null = null;
  let lastPasswordResetPromise: Promise<boolean> | null = null;
  let latestPasswordResetRequest = 0;
  let passwordResetQueue: Promise<void> = Promise.resolve();
  let recoveryStorageQueue: Promise<void> = Promise.resolve();

  async function setRecoverySession(hasSession: boolean, userId?: string | null): Promise<void> {
    recoverySessionPending = hasSession;
    recoverySessionUserId = hasSession ? userId ?? null : null;
    if (!recoveryStorage) return;

    const write = recoveryStorageQueue.then(async () => {
      if (hasSession && userId) {
        await recoveryStorage.setItem(recoverySessionStorageKey, userId);
      } else {
        await recoveryStorage.removeItem(recoverySessionStorageKey);
      }
    });
    recoveryStorageQueue = write.catch(() => {
      console.warn('[CupCal] Der Wiederherstellungsstatus konnte nicht gespeichert werden.');
    });
    await recoveryStorageQueue;
  }

  async function restoreRecoverySession(): Promise<boolean> {
    const { data, error } = await auth.getSession();
    if (error) throw error;

    const session = data.session;
    const userId = session?.user?.id;
    if (!userId) {
      await setRecoverySession(false);
      return false;
    }

    if (recoverySessionPending && recoverySessionUserId === userId) return true;
    if (!recoveryStorage) {
      recoverySessionPending = false;
      recoverySessionUserId = null;
      return false;
    }

    await recoveryStorageQueue;
    const storedUserId = await recoveryStorage.getItem(recoverySessionStorageKey);
    if (storedUserId !== userId) {
      await setRecoverySession(false);
      return false;
    }

    recoverySessionPending = true;
    recoverySessionUserId = userId;
    return true;
  }

  function getPasswordResetParams(url: string): {
    query: URLSearchParams;
    hash: URLSearchParams;
    isResetLink: boolean;
  } {
    const { query, hash } = getResetUrlParams(url);
    const getParameter = (key: string) => query.get(key) ?? hash.get(key);
    const isRecoveryType = getParameter('type') === 'recovery';
    const code = getParameter('code');
    const isCupCalReset = getParameter('flow') === passwordResetFlowMarker;
    const hasLinkError = hasOAuthErrorParams(query, hash);
    return {
      query,
      hash,
      isResetLink: isCupCalReset
        || isRecoveryType
        || Boolean(code && isPasswordResetRoute(url))
        || Boolean(hasLinkError && isPasswordResetRoute(url)),
    };
  }

  async function processPasswordResetUrl(
    url: string,
    requestId: number,
  ): Promise<boolean> {
    const { query, hash } = getPasswordResetParams(url);
    const getParameter = (key: string) => query.get(key) ?? hash.get(key);
    const isRecoveryType = getParameter('type') === 'recovery';
    const code = getParameter('code');
    const isCupCalReset = getParameter('flow') === passwordResetFlowMarker;
    const isResetRoute = isPasswordResetRoute(url);
    const hasLinkError = hasOAuthErrorParams(query, hash);
    if (
      !isCupCalReset
      && !isRecoveryType
      && !(code && isResetRoute)
      && !(hasLinkError && isResetRoute)
    ) {
      return false;
    }

    if (hasLinkError) {
      throw getPasswordResetLinkError(query, hash);
    }

    if (!isRecoveryType && !code) {
      throw new Error('Dieser Link ist kein gültiger Wiederherstellungslink.');
    }

    const { data: previousSessionData, error: previousSessionError } = await auth.getSession();
    if (previousSessionError) throw previousSessionError;
    const previousSession = previousSessionData.session;

    async function resolveRecoverySession(
      session: typeof previousSession,
    ): Promise<typeof previousSession> {
      if (session?.user?.id) return session;
      const { data, error } = await auth.getSession();
      if (error) throw error;
      return data.session;
    }

    async function requireMatchingAccount(
      recoveredSession: typeof previousSession,
    ): Promise<void> {
      const previousUserId = previousSession?.user?.id;
      const recoveredUserId = recoveredSession?.user?.id;
      if (!previousUserId || previousUserId === recoveredUserId) return;

      if (previousSession.access_token && previousSession.refresh_token) {
        const { error } = await auth.setSession({
          access_token: previousSession.access_token,
          refresh_token: previousSession.refresh_token,
        });
        if (error) throw error;
      }
      throw new Error(
        'Dieser Wiederherstellungslink gehört zu einem anderen Konto. Bitte öffne den passenden Link.',
      );
    }

    if (code) {
      const flowId = getParameter('sb_flow_id') ?? getParameter('flow_id');
      const { data, error } = await auth.exchangeCodeForSession(
        code,
        flowId ? { flowId } : undefined,
      );
      if (error) throw error;
      const recoveredSession = await resolveRecoverySession(data?.session ?? null);
      await requireMatchingAccount(recoveredSession);
      if (requestId === latestPasswordResetRequest) {
        await setRecoverySession(true, recoveredSession?.user?.id);
      }
      return true;
    }

    const tokenHash = getParameter('token_hash');
    if (tokenHash && isRecoveryType) {
      const { data, error } = await auth.verifyOtp({
        token_hash: tokenHash,
        type: 'recovery',
      });
      if (error) throw error;
      const recoveredSession = await resolveRecoverySession(data?.session ?? null);
      await requireMatchingAccount(recoveredSession);
      if (requestId === latestPasswordResetRequest) {
        await setRecoverySession(true, recoveredSession?.user?.id);
      }
      return true;
    }

    const accessToken = getParameter('access_token');
    const refreshToken = getParameter('refresh_token');
    if (!accessToken || !refreshToken) {
      throw new Error('Der Wiederherstellungslink enthält keine gültige Sitzung.');
    }

    const { data, error } = await auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    if (error) throw error;
    const recoveredSession = await resolveRecoverySession(data?.session ?? null);
    await requireMatchingAccount(recoveredSession);
    if (requestId === latestPasswordResetRequest) {
      await setRecoverySession(true, recoveredSession?.user?.id);
    }
    return true;
  }

  function handlePasswordResetUrl(url: string): Promise<boolean> {
    const { isResetLink } = getPasswordResetParams(url);
    if (!isResetLink) return Promise.resolve(false);

    if (lastPasswordResetUrl === url && lastPasswordResetPromise) {
      return lastPasswordResetPromise;
    }

    const requestId = ++latestPasswordResetRequest;
    const clearPreviousRecovery = setRecoverySession(false);
    const requestPromise = passwordResetQueue.then(async () => {
      try {
        await clearPreviousRecovery;
        return await processPasswordResetUrl(url, requestId);
      } catch (error) {
        const normalizedError = normalizePasswordRecoveryProviderError(error);
        if (requestId === latestPasswordResetRequest) await setRecoverySession(false);
        if (
          isTransientConnectionError(normalizedError)
          && lastPasswordResetUrl === url
          && lastPasswordResetPromise === requestPromise
        ) {
          lastPasswordResetUrl = null;
          lastPasswordResetPromise = null;
        }
        throw normalizedError;
      }
    });
    lastPasswordResetUrl = url;
    lastPasswordResetPromise = requestPromise;
    passwordResetQueue = requestPromise.then(
      () => undefined,
      () => undefined,
    );
    return requestPromise;
  }

  return {
    isPending: () => recoverySessionPending,
    markRecoverySession: setRecoverySession,
    restoreRecoverySession,
    handlePasswordResetUrl,
    async saveNewPassword(password: string): Promise<void> {
      const passwordError = passwordLengthRequirementError(password);
      if (passwordError) throw new Error(passwordError);
      if (passwordSavePending) {
        throw new Error('Der Passwortwechsel läuft bereits. Bitte warte, bis er abgeschlossen ist.');
      }
      passwordSavePending = true;

      try {
        if (!recoverySessionPending) {
          throw new Error('Bitte öffne zuerst einen gültigen Wiederherstellungslink.');
        }

        let sessionResult: Awaited<ReturnType<PasswordRecoveryAuth['getSession']>>;
        try {
          sessionResult = await auth.getSession();
        } catch (error) {
          if (!isTransientConnectionError(error)) await setRecoverySession(false);
          throw error;
        }
        if (sessionResult.error) {
          if (!isTransientConnectionError(sessionResult.error)) await setRecoverySession(false);
          throw sessionResult.error;
        }
        if (!sessionResult.data.session) {
          await setRecoverySession(false);
          throw new Error('Die Wiederherstellungssitzung ist abgelaufen oder ungültig. Fordere bitte einen neuen Link an.');
        }
        if (
          recoverySessionUserId
          && sessionResult.data.session.user?.id !== recoverySessionUserId
        ) {
          await setRecoverySession(false);
          throw new Error(
            'Die Wiederherstellungssitzung gehört zu einem anderen Konto. Bitte öffne den passenden Link.',
          );
        }

        let error: Awaited<ReturnType<PasswordRecoveryAuth['updateUser']>>['error'];
        try {
          ({ error } = await auth.updateUser({ password }));
        } catch (caughtError) {
          if (isUnusableRecoveryError(caughtError)) await setRecoverySession(false);
          throw caughtError;
        }
        if (error) {
          if (isUnusableRecoveryError(error)) await setRecoverySession(false);
          throw error;
        }
        await setRecoverySession(false);
      } finally {
        passwordSavePending = false;
      }
    },
  };
}
