import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearCalendarFilterPreference,
  loadCalendarFilterPreference,
  saveCalendarFilterPreference,
} from './calendarFilterPreference.ts';

const preferenceKey = 'cupcal.calendar-event-filters.v1';

function makeStorage(initialValue = null) {
  const values = new Map(initialValue === null ? [] : [[preferenceKey, initialValue]]);
  return {
    values,
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => values.set(key, value),
    removeItem: async (key) => values.delete(key),
  };
}

test('speichert und lädt beide Kalenderfilter lokal', async () => {
  const storage = makeStorage();
  const preference = { category: 'Liga', gameFeature: 'Reload' };

  await saveCalendarFilterPreference(preference, storage);

  assert.deepEqual(await loadCalendarFilterPreference(storage), preference);
});

test('ignoriert beschädigte oder ungültige gespeicherte Kalenderfilter', async () => {
  for (const value of [
    '{',
    JSON.stringify({ category: 'Ungültig', gameFeature: 'Reload' }),
    JSON.stringify({ category: 'Liga', gameFeature: 'Ungültig' }),
    JSON.stringify({ category: 'Liga' }),
  ]) {
    assert.equal(await loadCalendarFilterPreference(makeStorage(value)), null);
  }
});

test('löscht beide gespeicherten Filter gemeinsam', async () => {
  const storage = makeStorage();
  await saveCalendarFilterPreference(
    { category: 'Qualifikation', gameFeature: 'Zero Build' },
    storage,
  );

  await clearCalendarFilterPreference(storage);

  assert.equal(storage.values.has(preferenceKey), false);
  assert.equal(await loadCalendarFilterPreference(storage), null);
});
