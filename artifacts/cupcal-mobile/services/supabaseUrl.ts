const SUPABASE_API_PATH_SUFFIX = /\/(?:auth|rest|storage|functions)\/v1$/i;

export function normalizeSupabaseBaseUrl(value: string): string {
  const withoutTrailingSlashes = value.trim().replace(/\/+$/, '');
  return withoutTrailingSlashes.replace(SUPABASE_API_PATH_SUFFIX, '');
}

export function getSupabaseUrlConfigurationError(value: string): string | null {
  const normalized = normalizeSupabaseBaseUrl(value);
  try {
    const url = new URL(normalized);
    if (
      /^https:\/\//i.test(normalized)
      && url.protocol === 'https:'
      && url.hostname
      && !url.username
      && !url.password
    ) {
      return null;
    }
  } catch {
    // Return the same safe configuration message without echoing the URL.
  }
  return 'Die Supabase-Adresse ist ungültig oder unsicher. Bitte setze EXPO_PUBLIC_SUPABASE_URL auf eine gültige HTTPS-Projektadresse ohne Zugangsdaten.';
}
