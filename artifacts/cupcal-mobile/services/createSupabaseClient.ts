import { createClient } from '@supabase/supabase-js';
import { getSupabaseUrlConfigurationError, normalizeSupabaseBaseUrl } from './supabaseUrl.ts';
import {
  getRateLimitRetryAfterSeconds,
  SESSION_PERSISTENCE_ERROR_CODE,
} from './accountAuth.ts';

type SessionStorage = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
};

export function createCupCalSupabaseClient(
  url: string,
  publishableKey: string,
  storage: SessionStorage,
  fetchImpl?: typeof fetch,
) {
  const baseUrl = normalizeSupabaseBaseUrl(url);
  const configurationError = getSupabaseUrlConfigurationError(baseUrl);
  if (configurationError) throw new Error(configurationError);

  const sessionStorage: SessionStorage = {
    ...storage,
    setItem: async (key, value) => {
      try {
        await storage.setItem(key, value);
      } catch (cause) {
        if (!key.endsWith('-auth-token')) throw cause;

        // A storage implementation may fail after writing. Best-effort cleanup
        // prevents a partially persisted session from appearing restorable.
        try {
          await storage.removeItem(key);
        } catch {
          // The failed session is still never reported as a successful login.
        }

        const error = new Error(
          'Die E-Mail-Adresse ist bestätigt, aber die Sitzung konnte auf diesem Gerät nicht dauerhaft gespeichert werden.',
        ) as Error & { code: string };
        error.code = SESSION_PERSISTENCE_ERROR_CODE;
        throw error;
      }
    },
    getItem: async (key) => {
      const value = await storage.getItem(key);
      if (value === null || !key.endsWith('-auth-token')) return value;

      try {
        JSON.parse(value);
        return value;
      } catch {
        // A malformed persisted session must never block startup or be logged.
        // Cleanup is best-effort; this read still fails closed if removal fails.
        try {
          await storage.removeItem(key);
        } catch {
          // Supabase will continue with no session for this read.
        }
        return null;
      }
    },
  };

  const baseFetch = fetchImpl ?? globalThis.fetch;
  const fetchWithRetryAfter: typeof fetch = async (input, init) => {
    const response = await baseFetch(input, init);
    const retryAfterSeconds = response.status === 429
      ? getRateLimitRetryAfterSeconds({ headers: response.headers })
      : null;
    if (retryAfterSeconds !== null) {
      const readJson = response.json.bind(response);
      Object.defineProperty(response, 'json', {
        configurable: true,
        value: async () => {
          const body: unknown = await readJson();
          if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
          const errorBody = body as Record<string, unknown>;
          const messageKey = ['msg', 'message', 'error_description', 'error']
            .find((key) => typeof errorBody[key] === 'string') ?? 'message';
          return {
            ...errorBody,
            [messageKey]: `${typeof errorBody[messageKey] === 'string' ? errorBody[messageKey] : 'Anfrage gedrosselt'} retry after ${retryAfterSeconds} seconds`,
          };
        },
      });
    }
    return response;
  };

  return createClient(baseUrl, publishableKey, {
    auth: {
      storage: sessionStorage,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
      flowType: 'pkce',
      experimental: {
        appendPkceFlowIdToRedirects: true,
      },
    },
    global: { fetch: fetchWithRetryAfter },
  });
}
