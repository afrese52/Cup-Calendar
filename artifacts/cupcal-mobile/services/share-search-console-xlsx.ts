import { Directory, File as ExpoFile, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import type { SearchConsoleReportItem } from '@workspace/api-client-react';
import type { SearchConsoleCsvPeriods } from './search-console-csv';
import {
  buildSearchConsoleXlsx,
  SEARCH_CONSOLE_XLSX_MIME_TYPE,
  SEARCH_CONSOLE_XLSX_UTI,
} from './search-console-xlsx';

const XLSX_CACHE_PREFIX = 'cupcal-suchbegriffe-';
const XLSX_CACHE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const XLSX_CACHE_MAX_FILES = 20;

let exportSequence = 0;
const activeExportUris = new Set<string>();

function cleanupExpiredXlsxExports(excludedUri: string, removeExpired = true) {
  const cutoff = Date.now() - XLSX_CACHE_RETENTION_MS;

  try {
    const cachedFiles = new Directory(Paths.cache).list();
    const reportFiles: Array<{ file: ExpoFile; lastModified: number | null }> = [];
    for (const cachedFile of cachedFiles) {
      if (
        !(cachedFile instanceof ExpoFile) ||
        !cachedFile.name.startsWith(XLSX_CACHE_PREFIX) ||
        !cachedFile.name.endsWith('.xlsx')
      ) {
        continue;
      }

      const lastModified = cachedFile.lastModified;
      const isProtected = cachedFile.uri === excludedUri || activeExportUris.has(cachedFile.uri);
      const isExpired = removeExpired &&
        lastModified !== null && Number.isFinite(lastModified) && lastModified <= cutoff;

      if (isExpired && !isProtected) {
        try {
          cachedFile.delete();
          continue;
        } catch (error) {
          console.warn('Ein alter CupCal-Excel-Bericht konnte nicht bereinigt werden.', error);
        }
      }

      reportFiles.push({
        file: cachedFile,
        lastModified: lastModified !== null && Number.isFinite(lastModified) ? lastModified : null,
      });
    }

    const removableFiles = reportFiles
      .filter(({ file }) => file.uri !== excludedUri && !activeExportUris.has(file.uri))
      .sort((left, right) => (
        (left.lastModified ?? Number.NEGATIVE_INFINITY) -
        (right.lastModified ?? Number.NEGATIVE_INFINITY)
      ));

    let remainingCount = reportFiles.length;
    for (const { file } of removableFiles) {
      if (remainingCount <= XLSX_CACHE_MAX_FILES) break;

      try {
        file.delete();
        remainingCount -= 1;
      } catch (error) {
        console.warn('Ein CupCal-Excel-Bericht konnte zur Begrenzung des Caches nicht bereinigt werden.', error);
      }
    }
  } catch (error) {
    console.warn('CupCal-Excel-Berichte konnten nicht geprüft oder bereinigt werden.', error);
  }
}

export async function shareSearchConsoleXlsx(
  items: SearchConsoleReportItem[],
  periods: SearchConsoleCsvPeriods,
) {
  const xlsx = buildSearchConsoleXlsx(items, periods);
  exportSequence += 1;
  const filename =
    `${XLSX_CACHE_PREFIX}${periods.startDate}-${periods.endDate}-${Date.now()}-${exportSequence}.xlsx`;
  const file = new ExpoFile(Paths.cache, filename);
  file.create();
  activeExportUris.add(file.uri);
  try {
    await file.write(xlsx);
    await Sharing.shareAsync(file.uri, {
      dialogTitle: 'CupCal-Suchbegriffe als Excel exportieren',
      mimeType: SEARCH_CONSOLE_XLSX_MIME_TYPE,
      UTI: SEARCH_CONSOLE_XLSX_UTI,
    });
  } catch (error) {
    activeExportUris.delete(file.uri);
    cleanupExpiredXlsxExports(file.uri, false);
    throw error;
  }

  activeExportUris.delete(file.uri);
  cleanupExpiredXlsxExports(file.uri);
  return { uri: file.uri };
}
