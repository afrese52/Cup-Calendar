import { bigint, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const searchConsoleCrawlStatusHistoryTable = pgTable(
  "search_console_crawl_status_history",
  {
    id: bigint("id", { mode: "number" }).generatedAlwaysAsIdentity().primaryKey(),
    pageUrl: text("page_url").notNull(),
    verdict: text("verdict"),
    coverageState: text("coverage_state"),
    robotsTxtState: text("robots_txt_state"),
    indexingState: text("indexing_state"),
    pageFetchState: text("page_fetch_state"),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    pageObservedIndex: index("search_console_crawl_status_history_page_observed_idx")
      .on(table.pageUrl, table.observedAt, table.id),
  }),
);

export type SearchConsoleCrawlStatusHistory =
  typeof searchConsoleCrawlStatusHistoryTable.$inferSelect;
