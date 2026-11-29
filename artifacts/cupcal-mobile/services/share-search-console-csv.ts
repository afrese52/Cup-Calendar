import { Directory, File as ExpoFile, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import type { SearchConsoleReportItem } from '@workspace/api-client-react';
import { buildSearchConsoleCsv, type SearchConsoleCsvPeriods } from './search-console-csv';

const CSV_CACHE_PREFIX = 'cupcal-suchbegriffe-';
const CSV_CACHE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

let exportSequence = 0;
const activeExportUris = new Set<string>();

function cleanupExpiredCsvExports(excludedUri: string) {
  const cutoff = Date.now() - CSV_CACHE_RETENTION_MS;

  try {
    const cachedFiles = new Directory(Paths.cache).list();
    for (const cachedFile of cachedFiles) {
      if (
        !(cachedFile instanceof ExpoFile) ||
        !cachedFile.name.startsWith(CSV_CACHE_PREFIX) ||
        !cachedFile.name.endsWith('.csv') ||
        cachedFile.uri === excludedUri ||
        activeExportUris.has(cachedFile.uri)
      ) {
        continue;
      }

      const lastModified = cachedFile.lastModified;
      if (lastModified === null || !Number.isFinite(lastModified) || lastModified > cutoff) {
        continue;
      }

      try {
        cachedFile.delete();
      } catch (error) {
        console.warn('Ein alter CupCal-CSV-Bericht konnte nicht bereinigt werden.', error);
      }
    }
  } catch (error) {
    console.warn('Alte CupCal-CSV-Berichte konnten nicht geprüft werden.', error);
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
  await file.write(csv);
  activeExportUris.add(file.uri);
  try {
    await Sharing.shareAsync(file.uri, {
      dialogTitle: 'CupCal-Suchbegriffe exportieren',
      mimeType: 'text/csv',
      UTI: 'public.comma-separated-values-text',
    });
  } catch (error) {
    activeExportUris.delete(file.uri);
    throw error;
  }

  activeExportUris.delete(file.uri);
  cleanupExpiredCsvExports(file.uri);

  return { uri: file.uri };
}
