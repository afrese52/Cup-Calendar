import { desc, eq, sql } from "drizzle-orm";
import { db, searchConsoleCrawlStatusHistoryTable } from "@workspace/db";
import {
  shouldRecordCrawlStatusSnapshot,
  summarizeSearchConsoleCrawlStatusHistory,
  type SearchConsoleCrawlStatusHistorySummary,
  type SearchConsoleCrawlStatusSnapshot,
} from "./searchConsole";

export async function recordSearchConsoleCrawlStatusHistory(
  snapshot: SearchConsoleCrawlStatusSnapshot & { url: string },
): Promise<SearchConsoleCrawlStatusHistorySummary> {
  return await db.transaction(async (transaction) => {
    await transaction.execute(sql`
      select pg_advisory_xact_lock(hashtextextended(${snapshot.url}, 0))
    `);

    const historyQuery = await transaction
      .select({
        verdict: searchConsoleCrawlStatusHistoryTable.verdict,
        coverageState: searchConsoleCrawlStatusHistoryTable.coverageState,
        robotsTxtState: searchConsoleCrawlStatusHistoryTable.robotsTxtState,
        indexingState: searchConsoleCrawlStatusHistoryTable.indexingState,
        pageFetchState: searchConsoleCrawlStatusHistoryTable.pageFetchState,
        observedAt: searchConsoleCrawlStatusHistoryTable.observedAt,
      })
      .from(searchConsoleCrawlStatusHistoryTable)
      .where(eq(searchConsoleCrawlStatusHistoryTable.pageUrl, snapshot.url))
      .orderBy(
        desc(searchConsoleCrawlStatusHistoryTable.observedAt),
        desc(searchConsoleCrawlStatusHistoryTable.id),
      );

    const latest = historyQuery[0];
    if (shouldRecordCrawlStatusSnapshot(latest ?? null, snapshot)) {
      await transaction.insert(searchConsoleCrawlStatusHistoryTable).values({
        pageUrl: snapshot.url,
        verdict: snapshot.verdict,
        coverageState: snapshot.coverageState,
        robotsTxtState: snapshot.robotsTxtState,
        indexingState: snapshot.indexingState,
        pageFetchState: snapshot.pageFetchState,
      });
      const [inserted] = await transaction
        .select({
          verdict: searchConsoleCrawlStatusHistoryTable.verdict,
          coverageState: searchConsoleCrawlStatusHistoryTable.coverageState,
          robotsTxtState: searchConsoleCrawlStatusHistoryTable.robotsTxtState,
          indexingState: searchConsoleCrawlStatusHistoryTable.indexingState,
          pageFetchState: searchConsoleCrawlStatusHistoryTable.pageFetchState,
          observedAt: searchConsoleCrawlStatusHistoryTable.observedAt,
        })
        .from(searchConsoleCrawlStatusHistoryTable)
        .where(eq(searchConsoleCrawlStatusHistoryTable.pageUrl, snapshot.url))
        .orderBy(
          desc(searchConsoleCrawlStatusHistoryTable.observedAt),
          desc(searchConsoleCrawlStatusHistoryTable.id),
        )
        .limit(1);
      if (inserted) {
        historyQuery.unshift(inserted);
      }
    }

    const history = historyQuery.map((entry) => ({
      ...entry,
      observedAt: entry.observedAt.toISOString(),
    }));
    return summarizeSearchConsoleCrawlStatusHistory(history);
  });
}
