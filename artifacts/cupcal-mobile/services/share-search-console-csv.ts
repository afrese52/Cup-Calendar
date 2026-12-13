import { Directory, File as ExpoFile, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import type { SearchConsoleReportItem } from '@workspace/api-client-react';
import { buildSearchConsoleCsv, type SearchConsoleCsvPeriods } from './search-console-csv';

const CSV_CACHE_PREFIX = 'cupcal-suchbegriffe-';
const CSV_CACHE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
// Keep enough recent reports for normal sharing workflows while bounding cache growth.
const CSV_CACHE_MAX_FILES = 20;

let exportSequence = 0;
const activeExportUris = new Set<string>();

function cleanupExpiredCsvExports(excludedUri: string, removeExpired = true) {
  const cutoff = Date.now() - CSV_CACHE_RETENTION_MS;

  try {
    const cachedFiles = new Directory(Paths.cache).list();
    const reportFiles: Array<{ file: ExpoFile; lastModified: number | null }> = [];
    for (const cachedFile of cachedFiles) {
      if (
        !(cachedFile instanceof ExpoFile) ||
        !cachedFile.name.startsWith(CSV_CACHE_PREFIX) ||
        !cachedFile.name.endsWith('.csv')
      ) {
        continue;
      }

      const lastModified = cachedFile.lastModified;
      const isProtected =
        cachedFile.uri === excludedUri || activeExportUris.has(cachedFile.uri);
      const isExpired = removeExpired &&
        lastModified !== null && Number.isFinite(lastModified) && lastModified <= cutoff;

      if (isExpired && !isProtected) {
        try {
          cachedFile.delete();
          continue;
        } catch (error) {
          console.warn('Ein alter CupCal-CSV-Bericht konnte nicht bereinigt werden.', error);
        }
      }

      reportFiles.push({
        file: cachedFile,
        lastModified: lastModified !== null && Number.isFinite(lastModified) ? lastModified : null,
      });
    }

    const removableFiles = reportFiles
      .filter(({ file }) => file.uri !== excludedUri && !activeExportUris.has(file.uri))
      .sort((left, right) => {
        // Unknown timestamps are removed first so malformed cache entries cannot evade the cap.
        return (left.lastModified ?? Number.NEGATIVE_INFINITY) -
          (right.lastModified ?? Number.NEGATIVE_INFINITY);
      });

    let remainingCount = reportFiles.length;
    for (const { file } of removableFiles) {
      if (remainingCount <= CSV_CACHE_MAX_FILES) break;

      try {
        file.delete();
        remainingCount -= 1;
      } catch (error) {
        console.warn('Ein CupCal-CSV-Bericht konnte zur Begrenzung des Caches nicht bereinigt werden.', error);
      }
    }
  } catch (error) {
    console.warn('CupCal-CSV-Berichte konnten nicht geprüft oder bereinigt werden.', error);
  }
}

export async function shareSearchConsoleCsv(
  items: SearchConsoleReportItem[],
  periods: SearchConsoleCsvPeriods,
) {
  const csv = buildSearchConsoleCsv(items, periods);
  exportSequence += 1;
  const filename = `${CSV_CACHE_PREFIX}${periods.startDate}-${periods.endDate}-${Date.now()}-${exportSequence}.csv`;
  const file = new ExpoFile(Paths.cache, filename);
  file.create();
  activeExportUris.add(file.uri);
  try {
    await file.write(csv);
    await Sharing.shareAsync(file.uri, {
      dialogTitle: 'CupCal-Suchbegriffe exportieren',
      mimeType: 'text/csv',
      UTI: 'public.comma-separated-values-text',
    });
  } catch (error) {
    activeExportUris.delete(file.uri);
    cleanupExpiredCsvExports(file.uri, false);
    throw error;
  }

  activeExportUris.delete(file.uri);
  cleanupExpiredCsvExports(file.uri);

  return { uri: file.uri };
}
