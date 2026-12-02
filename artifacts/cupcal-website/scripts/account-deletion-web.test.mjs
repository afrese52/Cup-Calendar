import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import react from '@vitejs/plugin-react';
import { createServer } from 'vite';

const websiteRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testSupabaseModuleId = '\0cupcal-account-deletion-test-supabase';
const testSupabasePlugin = {
  name: 'cupcal-account-deletion-test-supabase',
  enforce: 'pre',
  resolveId(source, importer) {
    if (
      source === '../services/supabase-web'
      && importer?.endsWith('/src/components/account-deletion-web.tsx')
    ) {
      return testSupabaseModuleId;
    }
    return null;
  },
  load(id) {
    if (id === testSupabaseModuleId) {
      return `export function getCupCalWebSupabase() {
        return globalThis.__cupcalAccountDeletionTestClient;
      }`;
    }
    return null;
  },
};
let vite;
let accountDeletion;
let AccountDeletionConfirmation;

before(async () => {
  vite = await createServer({
    configFile: false,
    appType: 'custom',
    root: websiteRoot,
    plugins: [react(), testSupabasePlugin],
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    logLevel: 'error',
  });
  accountDeletion = await vite.ssrLoadModule('/src/services/account-deletion-web.ts');
  ({ AccountDeletionConfirmation } = await vite.ssrLoadModule(
    '/src/components/account-deletion-web.tsx',
  ));
});

after(async () => {
  await vite?.close();
});

async function renderAccountDeletionConfirmation(url, { auth, fetchImpl }) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url,
  });
  const globalNames = [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'IS_REACT_ACT_ENVIRONMENT',
    '__cupcalAccountDeletionTestClient',
  ];
  const previousGlobals = new Map(
    globalNames.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
  );
  const previousFetch = globalThis.fetch;
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: dom.window },
    document: { configurable: true, value: dom.window.document },
    navigator: { configurable: true, value: dom.window.navigator },
    HTMLElement: { configurable: true, value: dom.window.HTMLElement },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
    __cupcalAccountDeletionTestClient: { configurable: true, value: { auth } },
  });
  globalThis.fetch = fetchImpl;
  const root = createRoot(dom.window.document.getElementById('root'));

  await act(async () => {
    root.render(createElement(AccountDeletionConfirmation));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  return {
    dom,
    async cleanup() {
      await act(async () => root.unmount());
      dom.window.close();
      globalThis.fetch = previousFetch;
      for (const [name, descriptor] of previousGlobals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
    },
  };
}

test('Erstellt einen Website-Rücksprung mit markiertem Löschablauf', () => {
  const url = new URL(
    accountDeletion.createAccountDeletionWebRedirectUrl(
      'https://cupcal.example',
      'signed-token',
    ),
  );

  assert.equal(url.pathname, '/konto-loeschen/bestaetigen/');
  assert.equal(url.searchParams.get('flow'), 'cupcal-account-deletion');
  assert.equal(url.searchParams.get('deletion_token'), 'signed-token');
});

test('Liest Supabase-Code, Flow-ID und Löschkennung aus dem Rücksprung', () => {
  const callback = accountDeletion.parseAccountDeletionWebCallback(
    'https://cupcal.example/konto-loeschen/bestaetigen/?flow=cupcal-account-deletion&deletion_token=token&code=auth-code&sb_flow_id=flow-7',
  );

  assert.equal(callback.flow, 'cupcal-account-deletion');
  assert.equal(callback.deletionToken, 'token');
  assert.equal(callback.code, 'auth-code');
  assert.equal(callback.flowId, 'flow-7');
});

test('Fordert nach Anmeldung den bestehenden Löschlink per E-Mail an', async () => {
  const calls = [];
  const auth = {
    signInWithPassword: async (credentials) => {
      calls.push(['password', credentials]);
      return {
        data: {
          session: {
            access_token: 'account-session-token',
            user: { id: 'account-id', email: 'owner@example.invalid' },
          },
        },
        error: null,
      };
    },
    signInWithOtp: async (request) => {
      calls.push(['otp', request]);
      return { error: null };
    },
  };

  const recipient = await accountDeletion.requestAccountDeletionWebLink(auth, {
    email: ' owner@example.invalid ',
    password: 'not-recorded',
    origin: 'https://cupcal.example',
    fetchImpl: async (url, options) => {
      calls.push(['api', url.pathname, options]);
      return Response.json({ confirmationToken: 'signed-token' });
    },
  });

  assert.equal(recipient, 'owner@example.invalid');
  assert.equal(calls[0][1].email, 'owner@example.invalid');
  assert.equal(calls[1][1], '/api/v1/account/deletion/request');
  assert.equal(calls[1][2].headers.Authorization, 'Bearer account-session-token');
  assert.equal(calls[2][1].options.shouldCreateUser, false);
  const redirect = new URL(calls[2][1].options.emailRedirectTo);
  assert.equal(redirect.pathname, '/konto-loeschen/bestaetigen/');
  assert.equal(redirect.searchParams.get('deletion_token'), 'signed-token');
});

test('Löscht nur nach Auth-Code-Austausch und meldet die lokale Sitzung ab', async () => {
  const calls = [];
  const auth = {
    exchangeCodeForSession: async (code, options) => {
      calls.push(['exchange', code, options]);
      return {
        data: { session: { access_token: 'confirmed-session', user: { id: 'account-id' } } },
        error: null,
      };
    },
    signOut: async (options) => {
      calls.push(['signOut', options]);
      return { error: null };
    },
  };
  const callback = accountDeletion.parseAccountDeletionWebCallback(
    'https://cupcal.example/konto-loeschen/bestaetigen/?flow=cupcal-account-deletion&deletion_token=signed-token&code=auth-code&sb_flow_id=flow-8',
  );

  await accountDeletion.confirmAccountDeletionFromWeb(auth, callback, {
    origin: 'https://cupcal.example',
    fetchImpl: async (url, options) => {
      calls.push(['confirm', url.pathname, options]);
      return new Response(null, { status: 204 });
    },
  });

  assert.deepEqual(calls[0], ['exchange', 'auth-code', { flowId: 'flow-8' }]);
  assert.equal(calls[1][1], '/api/v1/account/deletion/confirm');
  assert.equal(calls[1][2].headers.Authorization, 'Bearer confirmed-session');
  assert.deepEqual(JSON.parse(calls[1][2].body), { confirmationToken: 'signed-token' });
  assert.deepEqual(calls[2], ['signOut', { scope: 'local' }]);
});

test('Lehnt falsche Rücksprungkennung ab, ohne den Löschendpunkt aufzurufen', async () => {
  let requestCount = 0;
  const auth = {
    exchangeCodeForSession: async () => {
      requestCount++;
      return { data: { session: null }, error: null };
    },
    signOut: async () => {
      requestCount++;
      return { error: null };
    },
  };
  const callback = accountDeletion.parseAccountDeletionWebCallback(
    'https://cupcal.example/konto-loeschen/bestaetigen/?flow=other&deletion_token=signed-token&code=auth-code',
  );

  await assert.rejects(
    accountDeletion.confirmAccountDeletionFromWeb(auth, callback, {
      origin: 'https://cupcal.example',
      fetchImpl: async () => {
        requestCount++;
        return new Response(null, { status: 204 });
      },
    }),
    /unvollständig oder ungültig/,
  );
  assert.equal(requestCount, 0);
});

test('Zeigt bei abgelaufenem Löschlink eine verständliche Fehlermeldung', async () => {
  const calls = [];
  const auth = {
    exchangeCodeForSession: async () => ({
      data: { session: { access_token: 'confirmed-session', user: { id: 'account-id' } } },
      error: null,
    }),
    signOut: async () => {
      calls.push('signOut');
      return { error: null };
    },
  };
  const callback = accountDeletion.parseAccountDeletionWebCallback(
    'https://cupcal.example/konto-loeschen/bestaetigen/?flow=cupcal-account-deletion&deletion_token=expired-token&code=auth-code',
  );

  await assert.rejects(
    accountDeletion.confirmAccountDeletionFromWeb(auth, callback, {
      origin: 'https://cupcal.example',
      fetchImpl: async () => {
        calls.push('confirm');
        return Response.json(
          { error: 'Der Bestätigungslink ist ungültig oder abgelaufen. Fordere bitte einen neuen an.' },
          { status: 400 },
        );
      },
    }),
    {
      message: 'Der Bestätigungslink ist ungültig oder abgelaufen. Fordere bitte einen neuen an.',
    },
  );
  assert.deepEqual(calls, ['confirm']);
});

test('Zeigt bei erneut verwendetem Löschlink eine verständliche Fehlermeldung', async () => {
  let confirmCalls = 0;
  const auth = {
    exchangeCodeForSession: async () => ({
      data: { session: null },
      error: new Error('invalid_grant'),
    }),
    signOut: async () => ({ error: null }),
  };
  const callback = accountDeletion.parseAccountDeletionWebCallback(
    'https://cupcal.example/konto-loeschen/bestaetigen/?flow=cupcal-account-deletion&deletion_token=used-token&code=auth-code',
  );

  await assert.rejects(
    accountDeletion.confirmAccountDeletionFromWeb(auth, callback, {
      origin: 'https://cupcal.example',
      fetchImpl: async () => {
        confirmCalls += 1;
        return new Response(null, { status: 204 });
      },
    }),
    {
      message: 'Der Bestätigungslink ist abgelaufen oder wurde bereits verwendet.',
    },
  );
  assert.equal(confirmCalls, 0);
});

test('Zeigt bei fremder Sitzung einen klaren Fehler und legt Linkdaten nicht offen', async () => {
  const deletionToken = 'sensitive-signed-deletion-token';
  const calls = [];
  const auth = {
    exchangeCodeForSession: async (code) => {
      calls.push(['exchange', code]);
      return {
        data: { session: { access_token: 'foreign-session-token', user: { id: 'account-b' } } },
        error: null,
      };
    },
    signOut: async () => {
      calls.push(['signOut']);
      return { error: null };
    },
  };
  const loggedOutput = [];
  const originalConsole = {
    error: console.error,
    info: console.info,
    log: console.log,
    warn: console.warn,
  };
  for (const method of Object.keys(originalConsole)) {
    console[method] = (...values) => loggedOutput.push(values.map(String).join(' '));
  }

  let rendered;
  try {
    rendered = await renderAccountDeletionConfirmation(
      `https://cupcal.example/konto-loeschen/bestaetigen/?flow=cupcal-account-deletion&deletion_token=${deletionToken}&code=auth-code`,
      {
        auth,
        fetchImpl: async (url, options) => {
          calls.push(['api', url.pathname, options]);
          return Response.json(
            { error: 'Der Bestätigungslink gehört zu einem anderen Konto.' },
            { status: 403 },
          );
        },
      },
    );
  } finally {
    for (const method of Object.keys(originalConsole)) console[method] = originalConsole[method];
  }

  try {
    const alert = rendered.dom.window.document.querySelector('[role="alert"]');
    const alertMessage = alert?.querySelector('p')?.textContent?.trim();
    assert.ok(alert);
    assert.equal(alertMessage, 'Der Bestätigungslink gehört zu einem anderen Konto.');
    assert.equal(
      rendered.dom.window.document.querySelector('a')?.textContent,
      'Neuen Löschlink anfordern',
    );
    assert.equal(rendered.dom.window.location.search, '');
    assert.equal(rendered.dom.window.location.hash, '');
    assert.equal(rendered.dom.window.location.href.includes(deletionToken), false);
    assert.equal(alertMessage.includes(deletionToken), false);
    assert.deepEqual(calls[0], ['exchange', 'auth-code']);
    assert.equal(calls[1][2].headers.Authorization, 'Bearer foreign-session-token');
    assert.deepEqual(JSON.parse(calls[1][2].body), { confirmationToken: deletionToken });
    assert.equal(calls.some(([name]) => name === 'signOut'), false);
    assert.equal(
      loggedOutput.some((entry) => entry.includes(deletionToken)),
      false,
      'Bestätigungstoken dürfen nicht in Browsermeldungen protokolliert werden.',
    );
  } finally {
    await rendered.cleanup();
  }
});
