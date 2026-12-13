export const SEARCH_CONSOLE_CANONICAL_MONITOR_INTERVAL_HOURS = 6;
export const SEARCH_CONSOLE_CANONICAL_MONITOR_INTERVAL_MS =
  SEARCH_CONSOLE_CANONICAL_MONITOR_INTERVAL_HOURS * 60 * 60 * 1000;
export const SEARCH_CONSOLE_CANONICAL_MONITOR_LEASE_MS = 30 * 60 * 1000;

export type SearchConsoleCanonicalMonitorState = {
  lockedUntil: Date | null;
  lastAttemptAt: Date | null;
  lastSuccessAt: Date | null;
  lastError: string | null;
};

export type SearchConsoleCanonicalMonitorStore = {
  tryAcquireLease(now: Date, eligibleAt: Date, lockedUntil: Date): Promise<boolean>;
  recordSuccess(at: Date): Promise<void>;
  recordFailure(error: string): Promise<void>;
  readState(): Promise<SearchConsoleCanonicalMonitorState | null>;
};

export type SearchConsoleCanonicalMonitorStatus = {
  intervalHours: number;
  isRunning: boolean;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  nextRunAt: string | null;
};

export function createSearchConsoleCanonicalMonitor(options: {
  urls: readonly string[];
  store: SearchConsoleCanonicalMonitorStore;
  inspectPages: (urls: readonly string[]) => Promise<void>;
  intervalMs?: number;
  leaseMs?: number;
  now?: () => number;
  onError?: (message: string) => void;
}) {
  const intervalMs = options.intervalMs ?? SEARCH_CONSOLE_CANONICAL_MONITOR_INTERVAL_MS;
  const leaseMs = options.leaseMs ?? SEARCH_CONSOLE_CANONICAL_MONITOR_LEASE_MS;
  const now = options.now ?? Date.now;
  const onError = options.onError ?? (() => undefined);

  async function runOnce(): Promise<"success" | "failure" | "skipped"> {
    const startedAt = new Date(now());
    let acquired: boolean;
    try {
      acquired = await options.store.tryAcquireLease(
        startedAt,
        new Date(startedAt.getTime() - intervalMs),
        new Date(startedAt.getTime() + leaseMs),
      );
    } catch {
      onError("Der Prüfstatus konnte nicht gespeichert werden.");
      return "failure";
    }
    if (!acquired) return "skipped";

    try {
      await options.inspectPages(options.urls);
      await options.store.recordSuccess(new Date(now()));
      return "success";
    } catch (error) {
      const message = getSafeCanonicalMonitorError(error);
      try {
        await options.store.recordFailure(message);
      } catch {
        onError("Der Prüfstatus konnte nicht gespeichert werden.");
      }
      onError(message);
      return "failure";
    }
  }

  function start(): () => void {
    const timer = setInterval(() => {
      void runOnce();
    }, intervalMs);
    timer.unref?.();
    void runOnce();
    return () => clearInterval(timer);
  }

  async function getStatus(): Promise<SearchConsoleCanonicalMonitorStatus> {
    const state = await options.store.readState();
    const lastAttemptAt = state?.lastAttemptAt?.toISOString() ?? null;
    return {
      intervalHours: intervalMs / (60 * 60 * 1000),
      isRunning: Boolean(state?.lockedUntil && state.lockedUntil.getTime() > now()),
      lastAttemptAt,
      lastSuccessAt: state?.lastSuccessAt?.toISOString() ?? null,
      lastError: state?.lastError ?? null,
      nextRunAt: lastAttemptAt
        ? new Date(Date.parse(lastAttemptAt) + intervalMs).toISOString()
        : null,
    };
  }

  return { runOnce, start, getStatus };
}

function getSafeCanonicalMonitorError(error: unknown): string {
  if (
    error
    && typeof error === "object"
    && "kind" in error
    && typeof error.kind === "string"
  ) {
    if (error.kind === "not_configured") {
      return "Search Console ist nicht eingerichtet. Prüfe das Google-Dienstkonto.";
    }
    if (error.kind === "google_auth_failed") {
      return "Die Google-Anmeldung ist fehlgeschlagen. Prüfe die Dienstkonto-Konfiguration.";
    }
  }
  return "Google Search Console ist momentan nicht erreichbar oder der Zugriff fehlt.";
}
