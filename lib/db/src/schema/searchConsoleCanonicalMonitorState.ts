import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const searchConsoleCanonicalMonitorStateTable = pgTable(
  "search_console_canonical_monitor_state",
  {
    jobKey: text("job_key").primaryKey(),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    lastError: text("last_error"),
  },
);

export type SearchConsoleCanonicalMonitorState =
  typeof searchConsoleCanonicalMonitorStateTable.$inferSelect;
