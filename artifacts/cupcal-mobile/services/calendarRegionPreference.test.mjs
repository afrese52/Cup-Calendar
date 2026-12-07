import assert from 'node:assert/strict';
import test from 'node:test';
import {
  loadCalendarRegionPreference,
  saveCalendarRegionPreference,
} from './calendarRegionPreference.ts';

const preferenceKey = 'cupcal.calendar-region-filter.v1';

test('ein fehlgeschlagener Regionsspeicherversuch wird nicht als gespeichert geladen', async () => {
  const values = new Map();
  const storage = {
    getItem: async (key) => values.get(key) ?? null,
    setItem: async () => {
      throw new Error('Local storage unavailable');
    },
  };

  await assert.rejects(
    saveCalendarRegionPreference({ region: 'NAE', source: 'manual' }, storage),
    /Local storage unavailable/,
  );
  assert.equal(values.has(preferenceKey), false);
  assert.equal(await loadCalendarRegionPreference(storage), null);
});

test('ein fehlgeschlagener Ladevorgang wird an den Bildschirm weitergegeben', async () => {
  const storage = {
    getItem: async () => {
      throw new Error('Local storage unavailable');
    },
  };

  await assert.rejects(
    loadCalendarRegionPreference(storage),
    /Local storage unavailable/,
  );
});
