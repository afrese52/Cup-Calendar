import assert from 'node:assert/strict';
import test from 'node:test';
import { createCupCalSupabaseClient } from './createSupabaseClient.ts';
import { getSupabaseUrlConfigurationError } from './supabaseUrl.ts';

const unsafeUrls = [
  'http://cupcal-example.supabase.co',
  '  HTTP://cupcal-example.supabase.co/auth/v1/  ',
  'http://localhost:54321',
  'ftp://cupcal-example.supabase.co',
  'ws://cupcal-example.supabase.co',
  'wss://cupcal-example.supabase.co',
  'file:///supabase',
  'javascript:alert(1)',
  'data:text/plain,supabase',
  '//cupcal-example.supabase.co',
  'cupcal-example.supabase.co',
  'https:',
  'https:cupcal-example.supabase.co',
  'https://',
  'https://user:private-password@cupcal-example.supabase.co',
  '',
];

test('weist unsichere Adressen vor Fetch und vor dem Lesen gespeicherter Tokens ab', async (t) => {
  for (const url of unsafeUrls) {
    await t.test(url || 'leere Adresse', async () => {
      let fetchCalls = 0;
      let storageCalls = 0;
      const storage = {
        getItem: async () => {
          storageCalls++;
          return JSON.stringify({ refresh_token: 'stored-private-token', expires_at: 0 });
        },
        setItem: async () => { storageCalls++; },
        removeItem: async () => { storageCalls++; },
      };
      const simulatedFetch = async () => {
        fetchCalls++;
        throw new Error('Es darf keine Anfrage geben.');
      };

      assert.throws(
        () => createCupCalSupabaseClient(url, 'private-api-key', storage, simulatedFetch),
        (error) => {
          assert.equal(error.message, getSupabaseUrlConfigurationError(url));
          assert.match(error.message, /EXPO_PUBLIC_SUPABASE_URL.*HTTPS/);
          assert.doesNotMatch(error.message, /private-password|private-api-key|stored-private-token/);
          return true;
        },
      );
      // Allow any mistakenly scheduled SDK initialization to run.
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(fetchCalls, 0);
      assert.equal(storageCalls, 0);
    });
  }
});

test('initialisiert HTTPS unverändert und erhält die API-Pfadnormalisierung', async (t) => {
  for (const suffix of ['', '/', '/auth/v1/', '/rest/v1/', '/storage/v1/', '/functions/v1/']) {
    await t.test(suffix || 'Projektbasis', async () => {
      const requests = [];
      const client = createCupCalSupabaseClient(
        `  https://cupcal-example.supabase.co${suffix}  `,
        'test-publishable-key',
        {
          getItem: async () => null,
          setItem: async () => {},
          removeItem: async () => {},
        },
        async (input, init) => {
          requests.push({ url: String(input), init });
          return new Response(JSON.stringify({
            error: 'invalid_grant',
            error_description: 'Invalid login credentials',
          }), { status: 400, headers: { 'Content-Type': 'application/json' } });
        },
      );
      try {
        assert.equal(getSupabaseUrlConfigurationError(client.supabaseUrl), null);
        assert.equal(client.supabaseUrl, 'https://cupcal-example.supabase.co');
        assert.equal(client.auth.flowType, 'pkce');
        assert.equal(client.auth.persistSession, true);
        assert.equal(client.auth.autoRefreshToken, true);
        assert.equal(client.auth.detectSessionInUrl, false);
        assert.equal(client.auth.experimental.appendPkceFlowIdToRedirects, true);

        const { error } = await client.auth.signInWithPassword({
          email: 'https-test@example.invalid',
          password: 'test-password',
        });
        assert.ok(error);
        assert.equal(requests.length, 1);
        assert.equal(requests[0].url, 'https://cupcal-example.supabase.co/auth/v1/token?grant_type=password');
        assert.equal(requests[0].init.headers.apikey, 'test-publishable-key');
        assert.equal(JSON.parse(requests[0].init.body).password, 'test-password');
      } finally {
        await client.auth.dispose();
      }
    });
  }
});
