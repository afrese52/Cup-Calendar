import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createLocalEventStore } from './localEventStoreCore.ts';
import { createWebEventStore } from './localEventStore.ts';

const WEB_CACHE_KEY = 'cupcal.events.v1';

function createWebStorage(initialValue) {
  const values = new Map();
  if (initialValue !== undefined) values.set(WEB_CACHE_KEY, JSON.stringify(initialValue));

  return {
    values,
    async getItem(key) {
      return values.get(key) ?? null;
    },
    async setItem(key, value) {
      values.set(key, value);
    },
    async removeItem(key) {
      values.delete(key);
    },
  };
}

function makeWebEvent(id, endTime) {
  const startTime = new Date(Date.parse(endTime) - 60 * 60 * 1000).toISOString();
  return {
    id,
    title: `Termin ${id}`,
    description: 'Offline-Testtermin',
    region: 'EU',
    gameMode: 'Battle Royale',
    gameRuleset: null,
    tournamentSeries: null,
    teamFormat: 'Solo',
    tournamentType: 'Cash Cup',
    category: 'Turnier',
    startTime,
    endTime,
    featured: false,
  };
}

test('Web-Cache lädt vergangene Termine für die Archivansicht', async () => {
  const now = Date.parse('2026-12-02T12:00:00.000Z');
  const expiredEvent = makeWebEvent('expired-event', new Date(now - 1).toISOString());
  const currentEvent = makeWebEvent('current-event', new Date(now + 60_000).toISOString());
  const storage = createWebStorage({
    savedAt: now - 1_000,
    events: [expiredEvent, currentEvent],
  });
  const { loadCachedEvents } = createWebEventStore(storage, () => now);

  assert.deepEqual(await loadCachedEvents(), [expiredEvent, currentEvent]);
});

test('Web-Cache speichert vergangene Termine zusammen mit aktuellen Einträgen', async () => {
  const now = Date.parse('2026-12-02T12:00:00.000Z');
  const expiredExisting = makeWebEvent('expired-existing', new Date(now - 1).toISOString());
  const currentExisting = makeWebEvent('current-existing', new Date(now + 60_000).toISOString());
  const expiredIncoming = makeWebEvent('expired-incoming', new Date(now - 2).toISOString());
  const currentIncoming = makeWebEvent('current-incoming', new Date(now + 120_000).toISOString());
  const storage = createWebStorage({
    savedAt: now - 1_000,
    events: [expiredExisting, currentExisting],
  });
  const { saveEventsToCache } = createWebEventStore(storage, () => now);

  await saveEventsToCache([expiredIncoming, currentIncoming]);

  const savedCache = JSON.parse(storage.values.get(WEB_CACHE_KEY));
  assert.deepEqual(
    savedCache.events.map((event) => event.id).sort(),
    ['current-existing', 'current-incoming', 'expired-existing', 'expired-incoming'],
  );
});

function createSQLiteAdapter(database, { afterRunAsync } = {}) {
  const bindings = (params) => params === undefined
    ? []
    : Array.isArray(params) ? params : [params];

  return {
    async execAsync(sql) {
      database.exec(sql);
    },
    async getAllAsync(sql, params) {
      return database.prepare(sql).all(...bindings(params));
    },
    async getFirstAsync(sql, params) {
      return database.prepare(sql).get(...bindings(params));
    },
    async runAsync(sql, params) {
      const result = database.prepare(sql).run(...bindings(params));
      await afterRunAsync?.(sql, params);
      return result;
    },
    async withTransactionAsync(callback) {
      database.exec('BEGIN');
      try {
        await callback();
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

function createLegacyDatabase() {
  const database = new DatabaseSync(':memory:');
  database.exec(`
    CREATE TABLE events (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      region TEXT NOT NULL,
      game_mode TEXT NOT NULL,
      team_format TEXT NOT NULL,
      tournament_type TEXT NOT NULL,
      category TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      featured INTEGER NOT NULL DEFAULT 0,
      cached_at INTEGER NOT NULL
    );
    CREATE TABLE cache_metadata (
      id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
      updated_at INTEGER NOT NULL
    );
  `);

  const now = Date.now();
  const futureStart = new Date(now + 8 * 24 * 60 * 60 * 1000).toISOString();
  const futureEnd = new Date(now + 8 * 24 * 60 * 60 * 1000 + 3 * 60 * 60 * 1000).toISOString();
  const pastStart = new Date(now - 4 * 60 * 60 * 1000).toISOString();
  const pastEnd = new Date(now - 2 * 60 * 60 * 1000).toISOString();
  database.prepare(`
    INSERT INTO events (
      id, title, description, region, game_mode, team_format, tournament_type,
      category, start_time, end_time, featured, cached_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'legacy-event',
    'Alter Offline-Termin',
    'Vor der Spaltenmigration gespeichert',
    'EU',
    'Battle Royale',
    'Duos',
    'FNCS',
    'Turnier',
    futureStart,
    futureEnd,
    1,
    now,
  );
  database.prepare(`
    INSERT INTO events (
      id, title, description, region, game_mode, team_format, tournament_type,
      category, start_time, end_time, featured, cached_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'expired-event',
    'Abgelaufener Offline-Termin',
    'Ist nicht mehr verfügbar',
    'EU',
    'Battle Royale',
    'Solo',
    'Cash Cup',
    'Turnier',
    pastStart,
    pastEnd,
    0,
    now,
  );
  database.prepare('INSERT INTO cache_metadata (id, updated_at) VALUES (1, ?)').run(now);

  return { database, futureStart, futureEnd, now };
}

async function createPartiallyMigratedDatabase(existingColumn) {
  const directory = await mkdtemp(join(tmpdir(), 'cupcal-local-event-store-'));
  const databasePath = join(directory, 'events.sqlite');
  const database = new DatabaseSync(databasePath);
  const existingColumnDefinition = existingColumn === 'game_ruleset'
    ? 'game_ruleset TEXT,'
    : 'tournament_series TEXT,';
  const now = Date.now();
  const futureStart = new Date(now + 8 * 24 * 60 * 60 * 1000).toISOString();
  const futureEnd = new Date(now + 8 * 24 * 60 * 60 * 1000 + 3 * 60 * 60 * 1000).toISOString();

  database.exec(`
    CREATE TABLE events (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      region TEXT NOT NULL,
      game_mode TEXT NOT NULL,
      ${existingColumnDefinition}
      team_format TEXT NOT NULL,
      tournament_type TEXT NOT NULL,
      category TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      featured INTEGER NOT NULL DEFAULT 0,
      cached_at INTEGER NOT NULL
    );
    CREATE TABLE cache_metadata (
      id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
      updated_at INTEGER NOT NULL
    );
  `);

  const existingValue = existingColumn === 'game_ruleset' ? 'Battle Royale' : 'Reload';
  const event = {
    id: 'partial-migration-event',
    title: 'Teilweise migrierter Offline-Termin',
    description: 'Muss nach der Spaltenmigration erhalten bleiben',
    region: 'EU',
    game_mode: 'Reload',
    [existingColumn]: existingValue,
    team_format: 'Duos',
    tournament_type: 'Cash Cup',
    category: 'Turnier',
    start_time: futureStart,
    end_time: futureEnd,
    featured: 1,
    cached_at: now,
  };
  const eventColumns = Object.keys(event);
  database.prepare(`
    INSERT INTO events (${eventColumns.join(', ')})
    VALUES (${eventColumns.map(() => '?').join(', ')})
  `).run(...Object.values(event));
  database.prepare('INSERT INTO cache_metadata (id, updated_at) VALUES (1, ?)').run(now);

  return { database, databasePath, directory, existingValue, futureStart, futureEnd };
}

test('migriert alte Offline-Kalender ohne Datenverlust und speichert neue Werte', async () => {
  const { database, futureStart, futureEnd, now } = createLegacyDatabase();
  const { loadCachedEvents, saveEventsToCache } = createLocalEventStore(
    async () => createSQLiteAdapter(database),
  );

  const legacyEvents = await loadCachedEvents();
  assert.deepEqual(legacyEvents, [{
    id: 'expired-event',
    title: 'Abgelaufener Offline-Termin',
    description: 'Ist nicht mehr verfügbar',
    region: 'EU',
    gameMode: 'Battle Royale',
    gameRuleset: null,
    tournamentSeries: null,
    teamFormat: 'Solo',
    tournamentType: 'Cash Cup',
    category: 'Turnier',
    startTime: new Date(now - 4 * 60 * 60 * 1000).toISOString(),
    endTime: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
    featured: false,
  }, {
    id: 'legacy-event',
    title: 'Alter Offline-Termin',
    description: 'Vor der Spaltenmigration gespeichert',
    region: 'EU',
    gameMode: 'Battle Royale',
    gameRuleset: null,
    tournamentSeries: null,
    teamFormat: 'Duos',
    tournamentType: 'FNCS',
    category: 'Turnier',
    startTime: futureStart,
    endTime: futureEnd,
    featured: true,
  }]);
  assert.deepEqual(
    database.prepare('PRAGMA table_info(events)').all().map((column) => column.name)
      .filter((name) => ['game_ruleset', 'tournament_series'].includes(name)).sort(),
    ['game_ruleset', 'tournament_series'],
  );
  assert.equal(database.prepare('SELECT id FROM events WHERE id = ?').get('expired-event').id, 'expired-event');

  await saveEventsToCache([{
    id: 'reload-event',
    title: 'Reload-Cup',
    description: 'Neuer Termin mit getrennten Regelwerkswerten',
    region: 'NAE',
    gameMode: 'Reload',
    gameRuleset: 'Battle Royale',
    tournamentSeries: 'Reload',
    teamFormat: 'Duos',
    tournamentType: 'Cash Cup',
    category: 'Turnier',
    startTime: new Date(now + 9 * 24 * 60 * 60 * 1000).toISOString(),
    endTime: new Date(now + 9 * 24 * 60 * 60 * 1000 + 3 * 60 * 60 * 1000).toISOString(),
    featured: false,
  }]);

  const reloadedEvents = await loadCachedEvents();
  assert.equal(reloadedEvents.length, 3);
  assert.equal(reloadedEvents[0].id, 'expired-event');
  assert.equal(reloadedEvents[1].id, 'legacy-event');
  assert.equal(reloadedEvents[2].id, 'reload-event');
  assert.equal(reloadedEvents[2].gameRuleset, 'Battle Royale');
  assert.equal(reloadedEvents[2].tournamentSeries, 'Reload');

  database.close();
});

for (const existingColumn of ['game_ruleset', 'tournament_series']) {
  test(`migriert ein Schema mit nur ${existingColumn} und öffnet es erneut`, async () => {
    const {
      database,
      databasePath,
      directory,
      existingValue,
      futureStart,
      futureEnd,
    } = await createPartiallyMigratedDatabase(existingColumn);
    let initialDatabaseOpen = true;
    let reopenedDatabase;

    const expectedEvent = {
      id: 'partial-migration-event',
      title: 'Teilweise migrierter Offline-Termin',
      description: 'Muss nach der Spaltenmigration erhalten bleiben',
      region: 'EU',
      gameMode: 'Reload',
      gameRuleset: existingColumn === 'game_ruleset' ? existingValue : null,
      tournamentSeries: existingColumn === 'tournament_series' ? existingValue : null,
      teamFormat: 'Duos',
      tournamentType: 'Cash Cup',
      category: 'Turnier',
      startTime: futureStart,
      endTime: futureEnd,
      featured: true,
    };

    try {
      const store = createLocalEventStore(async () => createSQLiteAdapter(database));
      assert.deepEqual(await store.loadCachedEvents(), [expectedEvent]);
      assert.deepEqual(
        database.prepare('PRAGMA table_info(events)').all().map((column) => column.name)
          .filter((name) => ['game_ruleset', 'tournament_series'].includes(name)).sort(),
        ['game_ruleset', 'tournament_series'],
      );

      database.close();
      initialDatabaseOpen = false;
      reopenedDatabase = new DatabaseSync(databasePath);
      const reopenedStore = createLocalEventStore(
        async () => createSQLiteAdapter(reopenedDatabase),
      );
      assert.deepEqual(await reopenedStore.loadCachedEvents(), [expectedEvent]);
    } finally {
      if (initialDatabaseOpen) database.close();
      reopenedDatabase?.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test('rollt Terminänderungen und Cache-Metadaten bei fehlgeschlagener Speicherung zurück', async () => {
  const { database, futureStart, futureEnd } = createLegacyDatabase();
  let failAfterCacheMetadataWrite = false;
  const adapter = createSQLiteAdapter(database, {
    afterRunAsync(sql) {
      if (
        failAfterCacheMetadataWrite
        && sql.trimStart().startsWith('INSERT INTO cache_metadata')
      ) {
        failAfterCacheMetadataWrite = false;
        throw new Error('Simulierter Fehler nach dem Schreiben der Cache-Metadaten');
      }
    },
  });
  const store = createLocalEventStore(async () => adapter);

  const preservedEvent = {
    id: 'legacy-event',
    title: 'Alter Offline-Termin',
    description: 'Vor der abgebrochenen Speicherung unverändert',
    region: 'EU',
    gameMode: 'Battle Royale',
    gameRuleset: null,
    tournamentSeries: null,
    teamFormat: 'Duos',
    tournamentType: 'FNCS',
    category: 'Turnier',
    startTime: futureStart,
    endTime: futureEnd,
    featured: true,
  };
  const changedEvent = {
    ...preservedEvent,
    title: 'Nicht gespeicherte Änderung',
    description: 'Darf nach dem Rollback nicht sichtbar bleiben',
  };
  const newEvent = {
    ...preservedEvent,
    id: 'new-event',
    title: 'Nicht gespeicherter neuer Termin',
  };

  try {
    await store.loadCachedEvents();
    await store.saveEventsToCache([preservedEvent]);
    const eventsBefore = database.prepare('SELECT * FROM events ORDER BY id').all();
    const metadataBefore = database.prepare('SELECT * FROM cache_metadata WHERE id = 1').get();

    while (Date.now() <= metadataBefore.updated_at) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    failAfterCacheMetadataWrite = true;

    await assert.rejects(
      store.saveEventsToCache([changedEvent, newEvent]),
      /Simulierter Fehler nach dem Schreiben der Cache-Metadaten/,
    );

    assert.deepEqual(
      database.prepare('SELECT * FROM events ORDER BY id').all(),
      eventsBefore,
      'Vorhandene Terminzeilen müssen unverändert bleiben und der neue Termin darf nicht erscheinen.',
    );
    assert.deepEqual(
      database.prepare('SELECT * FROM cache_metadata WHERE id = 1').get(),
      metadataBefore,
      'Die Cache-Metadaten müssen trotz bereits ausgeführtem Upsert zurückgerollt werden.',
    );
    const eventsAfterFailedSave = await store.loadCachedEvents();
    assert.equal(eventsAfterFailedSave[0].id, 'expired-event');
    assert.deepEqual(
      eventsAfterFailedSave[1],
      preservedEvent,
      'Der vorherige Offline-Termin muss nach dem Rollback weiterhin vollständig lesbar sein.',
    );

    await store.saveEventsToCache([changedEvent, newEvent]);

    const eventsAfterRetry = (await store.loadCachedEvents())
      .sort((left, right) => left.id.localeCompare(right.id));
    assert.equal(eventsAfterRetry.find((event) => event.id === 'expired-event')?.id, 'expired-event');
    const expectedEventsAfterRetry = [changedEvent, newEvent]
      .sort((left, right) => left.id.localeCompare(right.id));
    assert.deepEqual(
      eventsAfterRetry.filter((event) => event.id !== 'expired-event'),
      expectedEventsAfterRetry,
      'Derselbe Store muss nach dem Rollback beide Termine vollständig speichern können.',
    );

    const metadataAfterRetry = database
      .prepare('SELECT * FROM cache_metadata WHERE id = 1')
      .get();
    assert.ok(
      metadataAfterRetry.updated_at > metadataBefore.updated_at,
      'Der erfolgreiche Wiederholungsversuch muss die Cache-Metadaten aktualisieren.',
    );
    assert.deepEqual(
      database.prepare('SELECT id, cached_at FROM events ORDER BY id').all()
        .map((row) => ({ id: row.id, cached_at: row.cached_at })),
      [
        { id: 'expired-event', cached_at: metadataAfterRetry.updated_at },
        { id: 'legacy-event', cached_at: metadataAfterRetry.updated_at },
        { id: 'new-event', cached_at: metadataAfterRetry.updated_at },
      ],
      'Alle gespeicherten Termine müssen die neuen Cache-Metadaten vollständig übernehmen.',
    );
  } finally {
    database.close();
  }
});

test('serialisiert überlappende Speicherungen und hält Termin- und Cache-Zeitstempel zusammen', async () => {
  const database = new DatabaseSync(':memory:');
  let signalFirstDelete;
  let releaseFirstDelete;
  let pausedFirstDelete = false;
  const firstDeleteStarted = new Promise((resolve) => {
    signalFirstDelete = resolve;
  });
  const firstDeleteCanContinue = new Promise((resolve) => {
    releaseFirstDelete = resolve;
  });
  const adapter = createSQLiteAdapter(database, {
    async afterRunAsync(sql) {
      if (!pausedFirstDelete && sql.trimStart().startsWith('DELETE FROM events')) {
        pausedFirstDelete = true;
        signalFirstDelete();
        await firstDeleteCanContinue;
      }
    },
  });
  const store = createLocalEventStore(async () => adapter);
  const makeEvent = (id, title) => {
    const startTime = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000).toISOString();
    return {
      id,
      title,
      description: `${title} Beschreibung`,
      region: 'EU',
      gameMode: 'Battle Royale',
      gameRuleset: null,
      tournamentSeries: null,
      teamFormat: 'Duos',
      tournamentType: 'Cash Cup',
      category: 'Turnier',
      startTime,
      endTime: new Date(Date.parse(startTime) + 3 * 60 * 60 * 1000).toISOString(),
      featured: false,
    };
  };
  const firstVersion = makeEvent('shared-event', 'Erste Version');
  const secondVersion = makeEvent('shared-event', 'Zweite Version');
  const firstOnly = makeEvent('first-only', 'Erster zusätzlicher Termin');
  const secondOnly = makeEvent('second-only', 'Zweiter zusätzlicher Termin');

  try {
    const firstSave = store.saveEventsToCache([firstVersion, firstOnly]);
    await firstDeleteStarted;
    const secondSave = store.saveEventsToCache([secondVersion, secondOnly]);
    releaseFirstDelete();

    await Promise.all([firstSave, secondSave]);

    const savedEvents = (await store.loadCachedEvents())
      .sort((left, right) => left.id.localeCompare(right.id));
    assert.deepEqual(
      savedEvents.map(({ id, title }) => ({ id, title })),
      [
        { id: 'first-only', title: 'Erster zusätzlicher Termin' },
        { id: 'second-only', title: 'Zweiter zusätzlicher Termin' },
        { id: 'shared-event', title: 'Zweite Version' },
      ],
      'Beide atomar abgeschlossenen Speicherungen müssen vollständig erhalten bleiben; die spätere Version gewinnt bei gleicher ID.',
    );

    const metadata = database
      .prepare('SELECT updated_at FROM cache_metadata WHERE id = 1')
      .get();
    const cachedTimestamps = database
      .prepare('SELECT DISTINCT cached_at FROM events')
      .all()
      .map((row) => row.cached_at);
    assert.deepEqual(
      cachedTimestamps,
      [metadata.updated_at],
      'Alle erhaltenen Termine müssen denselben Zeitstempel wie die Cache-Metadaten tragen.',
    );
  } finally {
    releaseFirstDelete();
    database.close();
  }
});
