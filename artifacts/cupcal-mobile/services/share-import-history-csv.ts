import { File as ExpoFile, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import {
  buildImportHistoryCsv,
  type ImportHistoryCsvEntry,
} from './import-history-csv';

let exportSequence = 0;

export async function shareImportHistoryCsv(entries: ImportHistoryCsvEntry[]) {
  const csv = buildImportHistoryCsv(entries);
  exportSequence += 1;
  const file = new ExpoFile(
    Paths.cache,
    `cupcal-importverlauf-${Date.now()}-${exportSequence}.csv`,
  );
  file.create();
  await file.write(csv);
  await Sharing.shareAsync(file.uri, {
    dialogTitle: 'CupCal-Importverlauf exportieren',
    mimeType: 'text/csv',
    UTI: 'public.comma-separated-values-text',
  });
}
