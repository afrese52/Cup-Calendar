import assert from 'node:assert/strict';
import test from 'node:test';
import {
  loadCalendarRegionPreference,
  saveCalendarRegionPreference,
} from './calendarRegionPreference.ts';
import { resolveDeviceRegion } from './deviceRegion.ts';

function permission(status, canAskAgain) {
  return {
    status,
    granted: status === 'granted',
    canAskAgain,
    expires: 'never',
  };
}

function makeLocationApi({
  currentPermission = permission('granted', true),
  requestedPermission = permission('granted', true),
  servicesEnabled = true,
  coordinates = { latitude: 52.52, longitude: 13.405 },
} = {}) {
  const calls = { requests: 0, positionOptions: null };
  const api = {
    Accuracy: { Low: 2 },
    getForegroundPermissionsAsync: async () => currentPermission,
    requestForegroundPermissionsAsync: async () => {
      calls.requests += 1;
      return requestedPermission;
    },
    hasServicesEnabledAsync: async () => servicesEnabled,
    getCurrentPositionAsync: async (options) => {
      calls.positionOptions = options;
      return { coords: coordinates };
    },
  };
  return { api, calls };
}

async function assertSafeLocationApiFailure(operation, coordinates, expectedMessage) {
  const reportedOutput = [];
  const consoleMethods = ['debug', 'error', 'info', 'log', 'trace', 'warn'];
  const originalConsoleMethods = new Map(
    consoleMethods.map((method) => [method, console[method]]),
  );
  const originalEmitWarning = process.emitWarning;
  const serializeOutput = (args) =>
    args
      .map((value) => {
        if (typeof value === 'string') return value;
        return JSON.stringify(value, (_key, nested) =>
          nested instanceof Error
            ? { name: nested.name, message: nested.message, stack: nested.stack }
            : nested,
        ) ?? String(value);
      })
      .join(' ');

  for (const method of consoleMethods) {
    console[method] = (...args) => reportedOutput.push(serializeOutput(args));
  }
  process.emitWarning = (...args) => {
    reportedOutput.push(serializeOutput(args));
    return process;
  };

  let caughtError;
  try {
    await operation();
  } catch (error) {
    caughtError = error;
  } finally {
    for (const [method, original] of originalConsoleMethods) {
      console[method] = original;
    }
    process.emitWarning = originalEmitWarning;
  }

  assert.ok(caughtError instanceof Error);
  assert.equal(caughtError.message, expectedMessage);
  assert.equal(caughtError.cause, undefined);
  reportedOutput.push(serializeOutput([caughtError]));

  const capturedOutput = reportedOutput.join('\n');
  for (const coordinate of [coordinates.latitude, coordinates.longitude]) {
    assert.equal(
      capturedOutput.includes(String(coordinate)),
      false,
      'Standortkoordinate wurde in einer Fehler- oder Diagnoseausgabe gefunden',
    );
  }
}

test('fragt beim ersten automatischen Ermitteln um Erlaubnis und liefert nur den Regionscode', async () => {
  const { api, calls } = makeLocationApi({
    currentPermission: permission('undetermined', true),
  });

  const result = await resolveDeviceRegion('initial', api);

  assert.equal(result.status, 'ready');
  assert.equal(result.region, 'EU');
  assert.equal(calls.requests, 1);
  assert.deepEqual(calls.positionOptions, { accuracy: 2 });
  assert.equal('coords' in result, false);
});

test('überträgt bei automatischer Regionsbestimmung keine Standortkoordinaten', async () => {
  const coordinates = { latitude: 47.123456, longitude: 8.654321 };
  const { api } = makeLocationApi({
    currentPermission: permission('undetermined', true),
    coordinates,
  });
  const networkRequests = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (input, init) => {
    const details = [
      input instanceof Request ? input.url : String(input),
      init?.method,
      init?.headers,
      init?.body,
    ];
    if (input instanceof Request) {
      details.push(await input.clone().text());
    }
    networkRequests.push(details);
    return new Response(null, { status: 204 });
  };

  try {
    const result = await resolveDeviceRegion('initial', api);

    assert.equal(result.region, 'EU');
    const requestContents = decodeURIComponent(JSON.stringify(networkRequests));
    assert.equal(
      requestContents.includes(String(coordinates.latitude)),
      false,
      'Breitengrad wurde in einer Netzwerkanfrage gefunden',
    );
    assert.equal(
      requestContents.includes(String(coordinates.longitude)),
      false,
      'Längengrad wurde in einer Netzwerkanfrage gefunden',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('gibt bei automatischer Regionsbestimmung keine Standortkoordinaten in Fehler- oder Diagnoseausgaben aus', async () => {
  const coordinates = { latitude: 47.126543, longitude: 8.987654 };
  const { api } = makeLocationApi({
    currentPermission: permission('undetermined', true),
    coordinates,
  });
  const reportedOutput = [];
  const consoleMethods = [
    'debug',
    'error',
    'info',
    'log',
    'trace',
    'warn',
  ];
  const originalConsoleMethods = new Map(
    consoleMethods.map((method) => [method, console[method]]),
  );
  const originalEmitWarning = process.emitWarning;
  const serializeOutput = (args) =>
    args
      .map((value) => {
        if (typeof value === 'string') return value;
        return JSON.stringify(value, (_key, nested) =>
          nested instanceof Error
            ? { name: nested.name, message: nested.message, stack: nested.stack }
            : nested,
        ) ?? String(value);
      })
      .join(' ');

  for (const method of consoleMethods) {
    console[method] = (...args) => reportedOutput.push(serializeOutput(args));
  }
  process.emitWarning = (...args) => {
    reportedOutput.push(serializeOutput(args));
    return process;
  };

  try {
    const result = await resolveDeviceRegion('initial', api);

    assert.equal(result.status, 'ready');
    assert.equal(result.region, 'EU');

    const capturedOutput = reportedOutput.join('\n');
    assert.equal(
      capturedOutput.includes(String(coordinates.latitude)),
      false,
      'Breitengrad wurde in einer Fehler- oder Diagnoseausgabe gefunden',
    );
    assert.equal(
      capturedOutput.includes(String(coordinates.longitude)),
      false,
      'Längengrad wurde in einer Fehler- oder Diagnoseausgabe gefunden',
    );
  } finally {
    for (const [method, original] of originalConsoleMethods) {
      console[method] = original;
    }
    process.emitWarning = originalEmitWarning;
  }
});

test('gibt bei einem Standortanbieterfehler keine Koordinaten in Fehler- oder Diagnoseausgaben aus', async () => {
  const coordinates = { latitude: 46.918273, longitude: 7.564839 };
  const providerError = new Error(
    `Standortanbieterfehler bei ${coordinates.latitude}, ${coordinates.longitude}`,
  );
  const { api } = makeLocationApi({
    currentPermission: permission('granted', true),
    coordinates,
  });
  api.getCurrentPositionAsync = async () => {
    throw providerError;
  };

  assert.ok(providerError.message.includes(String(coordinates.latitude)));
  assert.ok(providerError.message.includes(String(coordinates.longitude)));

  await assertSafeLocationApiFailure(
    () => resolveDeviceRegion('initial', api),
    coordinates,
    'Standort konnte nicht ermittelt werden.',
  );
});

test('gibt bei einem Fehler der Berechtigungsabfrage keine Standortdetails aus', async () => {
  const coordinates = { latitude: 45.987654, longitude: 6.123456 };
  const { api } = makeLocationApi();
  api.getForegroundPermissionsAsync = async () => {
    throw new Error(`Berechtigungsabfrage bei ${coordinates.latitude}, ${coordinates.longitude}`);
  };

  await assertSafeLocationApiFailure(
    () => resolveDeviceRegion('initial', api),
    coordinates,
    'Standortberechtigung konnte nicht geprüft werden.',
  );
});

test('gibt bei einem Fehler der Berechtigungsanfrage keine Standortdetails aus', async () => {
  const coordinates = { latitude: 44.876543, longitude: 5.234567 };
  const { api } = makeLocationApi({
    currentPermission: permission('undetermined', true),
  });
  api.requestForegroundPermissionsAsync = async () => {
    throw new Error(`Berechtigungsanfrage bei ${coordinates.latitude}, ${coordinates.longitude}`);
  };

  await assertSafeLocationApiFailure(
    () => resolveDeviceRegion('initial', api),
    coordinates,
    'Standortberechtigung konnte nicht angefordert werden.',
  );
});

test('gibt bei einem Fehler des Standortdienst-Status vor der Anfrage keine Standortdetails aus', async () => {
  const coordinates = { latitude: 43.765432, longitude: 4.345678 };
  const { api } = makeLocationApi();
  api.hasServicesEnabledAsync = async () => {
    throw new Error(`Statusabfrage bei ${coordinates.latitude}, ${coordinates.longitude}`);
  };

  await assertSafeLocationApiFailure(
    () => resolveDeviceRegion('initial', api),
    coordinates,
    'Standortdienste konnten nicht überprüft werden.',
  );
});

test('gibt bei einem Fehler des Standortdienst-Status nach der Anfrage keine Standortdetails aus', async () => {
  const coordinates = { latitude: 42.654321, longitude: 3.456789 };
  const { api, calls } = makeLocationApi({
    currentPermission: permission('undetermined', true),
  });
  let checks = 0;
  api.hasServicesEnabledAsync = async () => {
    checks += 1;
    if (checks === 2) {
      throw new Error(`Statusabfrage bei ${coordinates.latitude}, ${coordinates.longitude}`);
    }
    return true;
  };

  await assertSafeLocationApiFailure(
    () => resolveDeviceRegion('initial', api),
    coordinates,
    'Standortdienste konnten nicht überprüft werden.',
  );
  assert.equal(calls.requests, 1);
});

test('speichert bei Standortpräferenzen ausschließlich Region und Auswahlart', async () => {
  const writes = [];
  const storageApi = {
    async setItem(key, value) {
      writes.push({ key, value });
    },
  };

  await saveCalendarRegionPreference(
    {
      region: 'EU',
      source: 'automatic',
      latitude: 47.123456,
      longitude: 8.654321,
    },
    storageApi,
  );

  assert.equal(writes.length, 1);
  const persisted = JSON.parse(writes[0].value);
  assert.deepEqual(persisted, { region: 'EU', source: 'automatic' });
  assert.deepEqual(Object.keys(persisted).sort(), ['region', 'source']);
});

test('lädt eine manuelle Region nach erneutem Öffnen wieder', async () => {
  const storedValues = new Map();
  const storageApi = {
    async getItem(key) {
      return storedValues.get(key) ?? null;
    },
    async setItem(key, value) {
      storedValues.set(key, value);
    },
  };

  await saveCalendarRegionPreference(
    { region: 'NAE', source: 'manual' },
    storageApi,
  );

  assert.deepEqual(await loadCalendarRegionPreference(storageApi), {
    region: 'NAE',
    source: 'manual',
  });
});

test('fragt nach einer zuvor abgelehnten Freigabe nicht automatisch erneut', async () => {
  const { api, calls } = makeLocationApi({
    currentPermission: permission('denied', true),
  });

  const result = await resolveDeviceRegion('initial', api);

  assert.equal(result.status, 'permission-required');
  assert.equal(calls.requests, 0);
});

test('erlaubt einen neuen Freigabeversuch nach ausdrücklichem Antippen', async () => {
  const { api, calls } = makeLocationApi({
    currentPermission: permission('denied', true),
  });

  const result = await resolveDeviceRegion('explicit', api);

  assert.equal(result.status, 'ready');
  assert.equal(calls.requests, 1);
});

test('fordert bei dauerhaft abgelehnter Freigabe zum Öffnen der Einstellungen auf', async () => {
  const { api, calls } = makeLocationApi({
    currentPermission: permission('denied', false),
  });

  const result = await resolveDeviceRegion('explicit', api);

  assert.equal(result.status, 'settings-required');
  assert.equal(calls.requests, 0);
});

test('fragt nach einer Ablehnung ohne weitere Systemfreigabe nicht nochmals an', async () => {
  let currentPermission = permission('denied', true);
  let requests = 0;
  const api = {
    Accuracy: { Low: 2 },
    getForegroundPermissionsAsync: async () => currentPermission,
    requestForegroundPermissionsAsync: async () => {
      requests += 1;
      currentPermission = permission('denied', false);
      return currentPermission;
    },
    hasServicesEnabledAsync: async () => true,
    getCurrentPositionAsync: async () => ({ coords: { latitude: 52.52, longitude: 13.405 } }),
  };

  const firstAttempt = await resolveDeviceRegion('explicit', api);
  const secondAttempt = await resolveDeviceRegion('explicit', api);

  assert.equal(firstAttempt.status, 'settings-required');
  assert.equal(secondAttempt.status, 'settings-required');
  assert.equal(requests, 1);
});

test('meldet deaktivierte Standortdienste ohne Koordinaten weiterzuverarbeiten', async () => {
  const { api } = makeLocationApi({ servicesEnabled: false });

  const result = await resolveDeviceRegion('initial', api);

  assert.equal(result.status, 'services-disabled');
  assert.equal(result.region, undefined);
});

test('fragt bei ausgeschalteten Standortdiensten nicht nach Berechtigung', async () => {
  const { api, calls } = makeLocationApi({
    currentPermission: permission('undetermined', true),
    servicesEnabled: false,
  });

  const result = await resolveDeviceRegion('initial', api);

  assert.equal(result.status, 'services-disabled');
  assert.equal(calls.requests, 0);
  assert.equal(calls.positionOptions, null);
});

test('ermittelt die Region nach dem erneuten Aktivieren der Standortdienste', async () => {
  let servicesEnabled = false;
  const { api, calls } = makeLocationApi();
  api.hasServicesEnabledAsync = async () => servicesEnabled;

  const disabledResult = await resolveDeviceRegion('initial', api);
  servicesEnabled = true;
  const enabledResult = await resolveDeviceRegion('initial', api);

  assert.equal(disabledResult.status, 'services-disabled');
  assert.equal(disabledResult.region, undefined);
  assert.equal(enabledResult.status, 'ready');
  assert.equal(enabledResult.region, 'EU');
  assert.deepEqual(calls.positionOptions, { accuracy: 2 });
});

test('ermittelt keine Region, wenn Standortdienste während der Freigabe ausgeschaltet werden', async () => {
  const { api, calls } = makeLocationApi({
    currentPermission: permission('undetermined', true),
  });
  let checks = 0;
  api.hasServicesEnabledAsync = async () => {
    checks += 1;
    return checks === 1;
  };

  const result = await resolveDeviceRegion('initial', api);

  assert.equal(result.status, 'services-disabled');
  assert.equal(calls.requests, 1);
  assert.equal(calls.positionOptions, null);
});
