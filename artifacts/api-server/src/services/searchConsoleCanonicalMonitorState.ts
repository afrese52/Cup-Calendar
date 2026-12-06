import { and, eq, isNull, lte, or } from "drizzle-orm";
import {
  db,
  searchConsoleCanonicalMonitorStateTable,
} from "@workspace/db";
import type {
  SearchConsoleCanonicalMonitorState,
  SearchConsoleCanonicalMonitorStore,
} from "./searchConsoleCanonicalMonitor";

const MONITOR_JOB_KEY = "canonical";

export const searchConsoleCanonicalMonitorStore: SearchConsoleCanonicalMonitorStore = {
  async tryAcquireLease(now, eligibleAt, lockedUntil): Promise<boolean> {
    const [lease] = await db
      .insert(searchConsoleCanonicalMonitorStateTable)
      .values({
        jobKey: MONITOR_JOB_KEY,
        lastAttemptAt: now,
        lockedUntil,
      })
      .onConflictDoUpdate({
        target: searchConsoleCanonicalMonitorStateTable.jobKey,
        set: { lastAttemptAt: now, lockedUntil },
        setWhere: and(
          or(
            isNull(searchConsoleCanonicalMonitorStateTable.lockedUntil),
            lte(searchConsoleCanonicalMonitorStateTable.lockedUntil, now),
          ),
          or(
            isNull(searchConsoleCanonicalMonitorStateTable.lastAttemptAt),
            lte(searchConsoleCanonicalMonitorStateTable.lastAttemptAt, eligibleAt),
          ),
        ),
      })
      .returning({ jobKey: searchConsoleCanonicalMonitorStateTable.jobKey });
    return Boolean(lease);
  },

  async recordSuccess(at): Promise<void> {
    await db
      .update(searchConsoleCanonicalMonitorStateTable)
      .set({ lastSuccessAt: at, lastError: null, lockedUntil: null })
      .where(eq(searchConsoleCanonicalMonitorStateTable.jobKey, MONITOR_JOB_KEY));
  },

  async recordFailure(error): Promise<void> {
    await db
      .update(searchConsoleCanonicalMonitorStateTable)
      .set({ lastError: error, lockedUntil: null })
      .where(eq(searchConsoleCanonicalMonitorStateTable.jobKey, MONITOR_JOB_KEY));
  },

  async readState(): Promise<SearchConsoleCanonicalMonitorState | null> {
    const [state] = await db
      .select()
      .from(searchConsoleCanonicalMonitorStateTable)
      .where(eq(searchConsoleCanonicalMonitorStateTable.jobKey, MONITOR_JOB_KEY))
      .limit(1);
    return state ?? null;
  },
};
