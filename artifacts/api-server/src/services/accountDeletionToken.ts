import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const ACCOUNT_DELETION_TOKEN_TTL_SECONDS = 30 * 60;
export const ACCOUNT_DELETION_SIGNING_KEY_MIN_BYTES = 32;

type AccountDeletionClaims = {
  sub: string;
  exp: number;
  nonce: string;
};

function signPayload(payload: string, signingKey: string): string {
  return createHmac("sha256", signingKey).update(payload).digest("base64url");
}

function isStrongSigningKey(signingKey: string | undefined): signingKey is string {
  return typeof signingKey === "string"
    && signingKey.trim().length > 0
    && Buffer.byteLength(signingKey, "utf8") >= ACCOUNT_DELETION_SIGNING_KEY_MIN_BYTES;
}

export function getAccountDeletionSigningKey(
  environment: NodeJS.ProcessEnv = process.env,
): string | null {
  const signingKey = environment["CUPCAL_ACCOUNT_DELETION_SIGNING_KEY"];
  return isStrongSigningKey(signingKey)
    && signingKey !== environment["SUPABASE_SERVICE_ROLE_KEY"]
    ? signingKey
    : null;
}

export function warnIfAccountDeletionSigningKeyUnavailable(
  warn: (message: string) => void,
  environment: NodeJS.ProcessEnv = process.env,
): void {
  if (!getAccountDeletionSigningKey(environment)) {
    warn("Account deletion is unavailable because its dedicated signing key is missing or too weak.");
  }
}

export function getPreviousAccountDeletionSigningKey(
  environment: NodeJS.ProcessEnv = process.env,
): string | null {
  const previousSigningKey = environment["CUPCAL_ACCOUNT_DELETION_PREVIOUS_SIGNING_KEY"];
  const currentSigningKey = getAccountDeletionSigningKey(environment);
  return isStrongSigningKey(previousSigningKey)
    && previousSigningKey !== currentSigningKey
    && previousSigningKey !== environment["SUPABASE_SERVICE_ROLE_KEY"]
    ? previousSigningKey
    : null;
}

export function createAccountDeletionToken(
  userId: string,
  signingKey: string,
  now = Date.now(),
): { token: string; expiresAt: string } {
  if (!userId || !isStrongSigningKey(signingKey)) {
    throw new Error("A user and signing key are required.");
  }

  const expiresAtSeconds = Math.floor(now / 1000) + ACCOUNT_DELETION_TOKEN_TTL_SECONDS;
  const payload = Buffer.from(JSON.stringify({
    sub: userId,
    exp: expiresAtSeconds,
    nonce: randomBytes(16).toString("base64url"),
  })).toString("base64url");
  const token = `${payload}.${signPayload(payload, signingKey)}`;

  return {
    token,
    expiresAt: new Date(expiresAtSeconds * 1000).toISOString(),
  };
}

export function verifyAccountDeletionToken(
  token: string,
  signingKey: string,
  now = Date.now(),
  previousSigningKey: string | null = null,
): AccountDeletionClaims | null {
  if (!isStrongSigningKey(signingKey) || token.length > 2048) return null;

  const parts = token.split(".");
  if (parts.length !== 2 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) {
    return null;
  }

  const [payload, signature] = parts;
  if (!payload || !signature) return null;

  const provided = Buffer.from(signature, "base64url");
  const matchingKey = [signingKey, previousSigningKey]
    .filter((key): key is string => key !== null && isStrongSigningKey(key))
    .filter((key, index) => index === 0 || key !== signingKey)
    .some((key) => {
      const expected = Buffer.from(signPayload(payload, key), "base64url");
      return expected.length === provided.length && timingSafeEqual(expected, provided);
    });
  if (!matchingKey) {
    return null;
  }

  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<AccountDeletionClaims>;
    if (
      typeof claims.sub !== "string"
      || !claims.sub
      || typeof claims.exp !== "number"
      || !Number.isInteger(claims.exp)
      || claims.exp <= Math.floor(now / 1000)
      || typeof claims.nonce !== "string"
      || !/^[A-Za-z0-9_-]{20,}$/.test(claims.nonce)
    ) {
      return null;
    }
    return claims as AccountDeletionClaims;
  } catch {
    return null;
  }
}

export function getAccountDeletionTokenStatus(
  token: string,
  signingKey: string,
  authenticatedUserId: string,
  now = Date.now(),
  previousSigningKey: string | null = null,
): "valid" | "invalid" | "foreign-account" {
  if (!authenticatedUserId) return "invalid";
  const claims = verifyAccountDeletionToken(token, signingKey, now, previousSigningKey);
  if (!claims) return "invalid";
  return claims.sub === authenticatedUserId ? "valid" : "foreign-account";
}
