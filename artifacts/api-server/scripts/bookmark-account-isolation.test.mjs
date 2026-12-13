import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.SUPABASE_URL;
const anonKey =
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
  process.env.SUPABASE_PUBLISHABLE_KEY ??
  process.env.SUPABASE_ANON_KEY;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

function requireConfiguration() {
  const missing = [
    !supabaseUrl && "SUPABASE_URL",
    !anonKey && "SUPABASE_ANON_KEY",
    !serviceRoleKey && "SUPABASE_SERVICE_ROLE_KEY",
  ].filter(Boolean);

  assert.deepEqual(
    missing,
    [],
    `Für den Isolationstest müssen folgende Variablen gesetzt sein: ${missing.join(", ")}`,
  );
}

async function waitForSignal(signal, message) {
  let timeout;
  try {
    return await Promise.race([
      signal,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(message)), 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function assertNoSignal(signal, message, duration = 2_000) {
  let timeout;
  try {
    const received = await Promise.race([
      signal,
      new Promise((resolve) => {
        timeout = setTimeout(() => resolve(null), duration);
      }),
    ]);
    assert.equal(received, null, message);
  } finally {
    clearTimeout(timeout);
  }
}

async function createTestAccount(admin, label, accounts) {
  const email = `cupcal-isolation-${randomUUID()}@example.com`;
  const password = `${randomUUID()}Aa1!`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { cupcal_isolation_test: label },
  });
  assert.ifError(error);
  assert.ok(data.user, `Testkonto ${label} wurde nicht angelegt.`);

  const account = { id: data.user.id, client: null, email, password, deleted: false };
  accounts.push(account);
  const client = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signIn = await client.auth.signInWithPassword({ email, password });
  assert.ifError(signIn.error);
  assert.equal(signIn.data.user?.id, data.user.id);
  account.client = client;
  return account;
}

async function withTestAccounts(run) {
  requireConfiguration();
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const schema = await admin
    .from("user_event_bookmarks")
    .select("user_id, event_id, is_favorite, updated_at, revision")
    .limit(0);
  if (["42703", "PGRST204", "PGRST205"].includes(schema.error?.code)) {
    throw new Error(
      "Die Bookmark-Tabelle ist nicht aktuell. Führe die Migrationen 0002 und 0003 aus.",
    );
  }
  assert.ifError(schema.error);

  const accounts = [];
  try {
    await createTestAccount(admin, "A", accounts);
    await createTestAccount(admin, "B", accounts);
    await run(accounts[0], accounts[1]);
  } finally {
    const cleanupResults = await Promise.all(
      accounts
        .filter(({ deleted }) => !deleted)
        .map(({ id }) => admin.auth.admin.deleteUser(id)),
    );
    for (const result of cleanupResults) assert.ifError(result.error);
  }
}

test("anonyme RPC-Aufrufe können Favoriten weder anlegen noch ändern", async () => {
  await withTestAccounts(async (account) => {
    const anonymousClient = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const newEventId = `anonymous-rpc-new-${randomUUID()}`;
    const existingEventId = `anonymous-rpc-existing-${randomUUID()}`;
    const updatedAt = new Date(0).toISOString();

    const seed = await account.client.rpc("sync_user_event_bookmark", {
      p_event_id: existingEventId,
      p_is_favorite: true,
      p_updated_at: updatedAt,
    });
    assert.ifError(seed.error);

    for (const eventId of [newEventId, existingEventId]) {
      const result = await anonymousClient.rpc("sync_user_event_bookmark", {
        p_event_id: eventId,
        p_is_favorite: false,
        p_updated_at: updatedAt,
      });
      assert.ok(
        result.error,
        "Ein nicht angemeldeter Client darf die Favoriten-RPC nicht aufrufen.",
      );
    }

    const savedRows = await admin
      .from("user_event_bookmarks")
      .select("event_id, is_favorite, revision")
      .in("event_id", [newEventId, existingEventId]);
    assert.ifError(savedRows.error);
    assert.deepEqual(
      savedRows.data,
      [{ event_id: existingEventId, is_favorite: true, revision: 1 }],
      "Anonyme Aufrufe dürfen keine Favoritenzeile erzeugen oder verändern.",
    );
  });
});

test("anonyme Tabellenzugriffe können Favoriten weder lesen, schreiben noch löschen", async () => {
  await withTestAccounts(async (account) => {
    const anonymousClient = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const existingEventId = `anonymous-table-existing-${randomUUID()}`;
    const newEventId = `anonymous-table-new-${randomUUID()}`;

    const seed = await account.client.from("user_event_bookmarks").insert({
      user_id: account.id,
      event_id: existingEventId,
      is_favorite: true,
    });
    assert.ifError(seed.error);

    const read = await anonymousClient
      .from("user_event_bookmarks")
      .select("user_id, event_id, is_favorite")
      .eq("user_id", account.id)
      .eq("event_id", existingEventId);
    assert.deepEqual(
      read.data ?? [],
      [],
      "Ein anonymer Client darf vorhandene Favoriten nicht lesen.",
    );

    const insert = await anonymousClient.from("user_event_bookmarks").insert({
      user_id: account.id,
      event_id: newEventId,
      is_favorite: true,
    });
    assert.ok(insert.error, "Ein anonymer Client darf keine Favoriten einfügen.");

    const update = await anonymousClient
      .from("user_event_bookmarks")
      .update({ is_favorite: false })
      .eq("user_id", account.id)
      .eq("event_id", existingEventId)
      .select("event_id");
    assert.ok(
      update.error || update.data?.length === 0,
      "Ein anonymer Client darf keine Favoriten ändern.",
    );

    const deletion = await anonymousClient
      .from("user_event_bookmarks")
      .delete()
      .eq("user_id", account.id)
      .eq("event_id", existingEventId)
      .select("event_id");
    assert.ok(
      deletion.error || deletion.data?.length === 0,
      "Ein anonymer Client darf keine Favoriten löschen.",
    );

    const savedRows = await admin
      .from("user_event_bookmarks")
      .select("user_id, event_id, is_favorite, revision")
      .in("event_id", [existingEventId, newEventId])
      .order("event_id");
    assert.ifError(savedRows.error);
    assert.deepEqual(
      savedRows.data,
      [{
        user_id: account.id,
        event_id: existingEventId,
        is_favorite: true,
        revision: 0,
      }],
      "Anonyme Tabellenzugriffe dürfen keine Favoriten lesen, ändern oder löschen.",
    );
  });
});

test("Supabase-RLS trennt Favoriten-Lese- und Schreibzugriffe", async () => {
  await withTestAccounts(async (accountA, accountB) => {
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const eventA = `isolation-a-${randomUUID()}`;
    const eventB = `isolation-b-${randomUUID()}`;

    for (const [account, eventId] of [
      [accountA, eventA],
      [accountB, eventB],
    ]) {
      const { error } = await account.client.from("user_event_bookmarks").insert({
        user_id: account.id,
        event_id: eventId,
        is_favorite: true,
      });
      assert.ifError(error);
    }

    const ownA = await accountA.client
      .from("user_event_bookmarks")
      .select("event_id, is_favorite")
      .eq("user_id", accountA.id);
    const ownB = await accountB.client
      .from("user_event_bookmarks")
      .select("event_id, is_favorite")
      .eq("user_id", accountB.id);
    assert.ifError(ownA.error);
    assert.ifError(ownB.error);
    assert.deepEqual(ownA.data?.map(({ event_id }) => event_id), [eventA]);
    assert.deepEqual(ownB.data?.map(({ event_id }) => event_id), [eventB]);

    const [beforeB, beforeAdmin] = await Promise.all([
      accountB.client
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("user_id", accountB.id)
        .eq("event_id", eventB)
        .single(),
      admin
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("user_id", accountB.id)
        .eq("event_id", eventB)
        .single(),
    ]);
    assert.ifError(beforeB.error);
    assert.ifError(beforeAdmin.error);
    assert.deepEqual(
      beforeB.data,
      beforeAdmin.data,
      "Konto B und der privilegierte Prüfclient müssen denselben Ausgangsstatus sehen.",
    );

    const foreignReadA = await accountA.client
      .from("user_event_bookmarks")
      .select("event_id")
      .eq("user_id", accountB.id);
    const foreignReadB = await accountB.client
      .from("user_event_bookmarks")
      .select("event_id")
      .eq("user_id", accountA.id);
    assert.ifError(foreignReadA.error);
    assert.ifError(foreignReadB.error);
    assert.deepEqual(foreignReadA.data, []);
    assert.deepEqual(foreignReadB.data, []);

    const forgedInsert = await accountA.client
      .from("user_event_bookmarks")
      .insert({
        user_id: accountB.id,
        event_id: `forged-${randomUUID()}`,
        is_favorite: true,
      });
    assert.ok(forgedInsert.error, "Fremde Konto-ID beim Einfügen wurde akzeptiert.");

    const foreignUpdate = await accountA.client
      .from("user_event_bookmarks")
      .update({ is_favorite: false })
      .eq("user_id", accountB.id)
      .eq("event_id", eventB)
      .select("event_id");
    assert.ifError(foreignUpdate.error);
    assert.deepEqual(foreignUpdate.data, []);

    const [afterB, afterAdmin] = await Promise.all([
      accountB.client
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("user_id", accountB.id)
        .eq("event_id", eventB)
        .single(),
      admin
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("user_id", accountB.id)
        .eq("event_id", eventB)
        .single(),
    ]);
    assert.ifError(afterB.error);
    assert.ifError(afterAdmin.error);
    assert.deepEqual(
      afterB.data,
      beforeB.data,
      "Konto B muss nach dem fremden Update denselben Favoritenstatus und dieselbe Revision sehen.",
    );
    assert.deepEqual(
      afterAdmin.data,
      beforeAdmin.data,
      "Der privilegierte Prüfclient muss nach dem fremden Update denselben Favoritenstatus und dieselbe Revision sehen.",
    );
  });
});

test("angemeldete Konten können keine fremden Favoriten löschen", async () => {
  await withTestAccounts(async (accountA, accountB) => {
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const eventId = `foreign-delete-${randomUUID()}`;

    const seed = await accountB.client.from("user_event_bookmarks").insert({
      user_id: accountB.id,
      event_id: eventId,
      is_favorite: true,
    });
    assert.ifError(seed.error);

    const before = await admin
      .from("user_event_bookmarks")
      .select("user_id, event_id, is_favorite, revision, updated_at")
      .eq("user_id", accountB.id)
      .eq("event_id", eventId)
      .single();
    assert.ifError(before.error);

    const deletion = await accountA.client
      .from("user_event_bookmarks")
      .delete()
      .eq("user_id", accountB.id)
      .eq("event_id", eventId)
      .select("event_id");
    assert.ok(
      deletion.error || deletion.data?.length === 0,
      "Konto A darf keinen Favoriten von Konto B löschen.",
    );

    const [visibleToB, after] = await Promise.all([
      accountB.client
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision, updated_at")
        .eq("user_id", accountB.id)
        .eq("event_id", eventId),
      admin
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision, updated_at")
        .eq("user_id", accountB.id)
        .eq("event_id", eventId),
    ]);
    assert.ifError(visibleToB.error);
    assert.ifError(after.error);
    assert.deepEqual(
      visibleToB.data,
      [before.data],
      "Konto B muss seinen unveränderten Favoriten weiterhin sehen.",
    );
    assert.deepEqual(
      after.data,
      [before.data],
      "Der privilegierte Prüfclient muss den unveränderten Favoriten bestätigen.",
    );
  });
});

test("Supabase verweigert angemeldeten Konten direkte Favoritenlöschungen", async () => {
  await withTestAccounts(async (accountA, accountB) => {
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const eventA = `direct-delete-a-${randomUUID()}`;
    const eventB = `direct-delete-b-${randomUUID()}`;

    const [revisionA, revisionB] = await Promise.all([
      accountA.client.rpc("sync_user_event_bookmark", {
        p_event_id: eventA,
        p_is_favorite: true,
        p_updated_at: new Date(0).toISOString(),
      }),
      accountB.client.rpc("sync_user_event_bookmark", {
        p_event_id: eventB,
        p_is_favorite: false,
        p_updated_at: new Date(0).toISOString(),
      }),
    ]);
    assert.ifError(revisionA.error);
    assert.ifError(revisionB.error);

    const readState = () => admin
      .from("user_event_bookmarks")
      .select("user_id, event_id, is_favorite, revision")
      .in("event_id", [eventA, eventB])
      .order("event_id");
    const before = await readState();
    assert.ifError(before.error);
    assert.deepEqual(before.data, [
      { user_id: accountA.id, event_id: eventA, is_favorite: true, revision: 1 },
      { user_id: accountB.id, event_id: eventB, is_favorite: false, revision: 1 },
    ]);

    const [deleteA, deleteB] = await Promise.all([
      accountA.client
        .from("user_event_bookmarks")
        .delete()
        .eq("user_id", accountA.id)
        .eq("event_id", eventA)
        .select("event_id"),
      accountB.client
        .from("user_event_bookmarks")
        .delete()
        .eq("user_id", accountB.id)
        .eq("event_id", eventB)
        .select("event_id"),
    ]);
    assert.ok(
      deleteA.error || deleteA.data?.length === 0,
      "Supabase darf Konto A beim direkten Löschversuch keine Favoritenzeile löschen lassen.",
    );
    assert.ok(
      deleteB.error || deleteB.data?.length === 0,
      "Supabase darf Konto B beim direkten Löschversuch keine Favoritenzeile löschen lassen.",
    );

    const after = await readState();
    assert.ifError(after.error);
    assert.deepEqual(
      after.data,
      before.data,
      "Beide Favoriten müssen mit unverändertem Status und unveränderter Revision erhalten bleiben.",
    );
  });
});

test("Supabase-RLS verhindert die Übertragung eines Favoriten auf ein anderes Konto", async () => {
  await withTestAccounts(async (accountA, accountB) => {
    const eventA = `owner-transfer-a-${randomUUID()}`;
    const eventB = `owner-transfer-b-${randomUUID()}`;

    const [insertA, insertB] = await Promise.all([
      accountA.client.from("user_event_bookmarks").insert({
        user_id: accountA.id,
        event_id: eventA,
        is_favorite: true,
      }),
      accountB.client.from("user_event_bookmarks").insert({
        user_id: accountB.id,
        event_id: eventB,
        is_favorite: false,
      }),
    ]);
    assert.ifError(insertA.error);
    assert.ifError(insertB.error);

    const transfer = await accountA.client
      .from("user_event_bookmarks")
      .update({ user_id: accountB.id })
      .eq("user_id", accountA.id)
      .eq("event_id", eventA)
      .select("user_id, event_id");
    assert.ok(
      transfer.error || transfer.data?.length === 0,
      "Ein angemeldetes Konto darf den Favoriten nicht einem anderen Konto zuordnen.",
    );

    const [rowsA, rowsB] = await Promise.all([
      accountA.client
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("user_id", accountA.id),
      accountB.client
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("user_id", accountB.id),
    ]);
    assert.ifError(rowsA.error);
    assert.ifError(rowsB.error);
    assert.deepEqual(rowsA.data, [{
      user_id: accountA.id,
      event_id: eventA,
      is_favorite: true,
      revision: 0,
    }], "Konto A muss Status und Revision seines Favoriten behalten.");
    assert.deepEqual(rowsB.data, [{
      user_id: accountB.id,
      event_id: eventB,
      is_favorite: false,
      revision: 0,
    }], "Konto B muss Status und Revision seines Favoriten behalten.");
  });
});

test("RPC schützt Konten und synchronisiert eine zweite Gerätesitzung", async () => {
  await withTestAccounts(async (accountA, accountB) => {
    const eventA = `rpc-a-${randomUUID()}`;
    const eventB = `rpc-b-${randomUUID()}`;
    const updatedAt = new Date(0).toISOString();
    const sync = async (client, eventId, isFavorite) => {
      const result = await client.rpc("sync_user_event_bookmark", {
        p_event_id: eventId,
        p_is_favorite: isFavorite,
        p_updated_at: updatedAt,
      });
      if (result.error?.code === "PGRST202") {
        throw new Error(
          "Supabase-RPC fehlt. Führe zuerst die Bookmark-Migrationen 0002 und 0003 aus.",
        );
      }
      return result;
    };

    const secondDevice = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const secondDeviceSignIn = await secondDevice.auth.signInWithPassword({
      email: accountA.email,
      password: accountA.password,
    });
    assert.ifError(secondDeviceSignIn.error);
    assert.equal(secondDeviceSignIn.data.user?.id, accountA.id);
    assert.ok(secondDeviceSignIn.data.session?.access_token);
    const accountASession = await accountA.client.auth.getSession();
    assert.ifError(accountASession.error);
    assert.ok(accountASession.data.session?.access_token);
    await Promise.all([
      secondDevice.realtime.setAuth(secondDeviceSignIn.data.session.access_token),
      accountA.client.realtime.setAuth(accountASession.data.session.access_token),
    ]);

    const anonymousClient = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    let resolveSubscribed;
    let rejectSubscription;
    const subscribed = new Promise((resolve, reject) => {
      resolveSubscribed = resolve;
      rejectSubscription = reject;
    });
    let resolveRealtimeChange;
    const realtimeChange = new Promise((resolve) => {
      resolveRealtimeChange = resolve;
    });
    let resolveAnonymousSubscribed;
    let rejectAnonymousSubscription;
    const anonymousSubscribed = new Promise((resolve, reject) => {
      resolveAnonymousSubscribed = resolve;
      rejectAnonymousSubscription = reject;
    });
    let resolveAnonymousChange;
    const anonymousRealtimeChange = new Promise((resolve) => {
      resolveAnonymousChange = resolve;
    });
    let resolveAnonymousUnfilteredSubscribed;
    let rejectAnonymousUnfilteredSubscription;
    const anonymousUnfilteredSubscribed = new Promise((resolve, reject) => {
      resolveAnonymousUnfilteredSubscribed = resolve;
      rejectAnonymousUnfilteredSubscription = reject;
    });
    let resolveAnonymousUnfilteredAccountAChange;
    const anonymousUnfilteredAccountAChange = new Promise((resolve) => {
      resolveAnonymousUnfilteredAccountAChange = resolve;
    });
    let resolveAnonymousUnfilteredAccountBChange;
    const anonymousUnfilteredAccountBChange = new Promise((resolve) => {
      resolveAnonymousUnfilteredAccountBChange = resolve;
    });
    let resolveForeignAccountChange;
    const foreignAccountRealtimeChange = new Promise((resolve) => {
      resolveForeignAccountChange = resolve;
    });
    let resolveUnfilteredAccountASubscribed;
    let rejectUnfilteredAccountASubscription;
    const unfilteredAccountASubscribed = new Promise((resolve, reject) => {
      resolveUnfilteredAccountASubscribed = resolve;
      rejectUnfilteredAccountASubscription = reject;
    });
    let resolveUnfilteredOwnAccountChange;
    const unfilteredOwnAccountRealtimeChange = new Promise((resolve) => {
      resolveUnfilteredOwnAccountChange = resolve;
    });
    let resolveUnfilteredForeignAccountChange;
    const unfilteredForeignAccountRealtimeChange = new Promise((resolve) => {
      resolveUnfilteredForeignAccountChange = resolve;
    });
    let resolveForeignFilterAccountASubscribed;
    let rejectForeignFilterAccountASubscription;
    const foreignFilterAccountASubscribed = new Promise((resolve, reject) => {
      resolveForeignFilterAccountASubscribed = resolve;
      rejectForeignFilterAccountASubscription = reject;
    });
    let resolveForeignFilterAccountChange;
    const foreignFilterAccountRealtimeChange = new Promise((resolve) => {
      resolveForeignFilterAccountChange = resolve;
    });
    let resolveAccountASubscribed;
    let rejectAccountASubscription;
    const accountASubscribed = new Promise((resolve, reject) => {
      resolveAccountASubscribed = resolve;
      rejectAccountASubscription = reject;
    });
    const realtimeEventId = `same-account-device-${randomUUID()}`;
    const foreignAccountEventId = `other-account-realtime-${randomUUID()}`;
    const realtimeChannel = secondDevice
      .channel(`bookmark-sync-test-${randomUUID()}`, {
        config: { postgres_changes_options: { wait: true } },
      })
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "user_event_bookmarks",
          filter: `user_id=eq.${accountA.id}`,
        },
        (payload) => {
          if (payload.new?.event_id === realtimeEventId) {
            resolveRealtimeChange(payload);
          }
        },
      )
      .subscribe((status, error) => {
        if (status === "SUBSCRIBED") resolveSubscribed();
        if (["CHANNEL_ERROR", "TIMED_OUT"].includes(status)) {
          rejectSubscription(error ?? new Error(`Realtime-Status: ${status}`));
        }
      });
    const anonymousRealtimeChannel = anonymousClient
      .channel(`anonymous-bookmark-test-${randomUUID()}`, {
        config: { postgres_changes_options: { wait: true } },
      })
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "user_event_bookmarks",
          filter: `user_id=eq.${accountA.id}`,
        },
        (payload) => {
          if (payload.new?.event_id === realtimeEventId) {
            resolveAnonymousChange(payload);
          }
        },
      )
      .subscribe((status, error) => {
        if (status === "SUBSCRIBED") resolveAnonymousSubscribed();
        if (["CHANNEL_ERROR", "TIMED_OUT"].includes(status)) {
          rejectAnonymousSubscription(
            error ?? new Error(`Anonymer Realtime-Status: ${status}`),
          );
        }
      });
    const anonymousUnfilteredRealtimeChannel = anonymousClient
      .channel(`anonymous-unfiltered-bookmark-test-${randomUUID()}`, {
        config: { postgres_changes_options: { wait: true } },
      })
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "user_event_bookmarks",
        },
        (payload) => {
          if (payload.new?.event_id === realtimeEventId) {
            resolveAnonymousUnfilteredAccountAChange(payload);
          }
          if (payload.new?.event_id === foreignAccountEventId) {
            resolveAnonymousUnfilteredAccountBChange(payload);
          }
        },
      )
      .subscribe((status, error) => {
        if (status === "SUBSCRIBED") resolveAnonymousUnfilteredSubscribed();
        if (["CHANNEL_ERROR", "TIMED_OUT"].includes(status)) {
          rejectAnonymousUnfilteredSubscription(
            error ?? new Error(`Anonymer ungefilterter Realtime-Status: ${status}`),
          );
        }
      });
    const accountARealtimeChannel = accountA.client
      .channel(`account-a-bookmark-test-${randomUUID()}`, {
        config: { postgres_changes_options: { wait: true } },
      })
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "user_event_bookmarks",
          filter: `user_id=eq.${accountA.id}`,
        },
        (payload) => {
          if (payload.new?.event_id === foreignAccountEventId) {
            resolveForeignAccountChange(payload);
          }
        },
      )
      .subscribe((status, error) => {
        if (status === "SUBSCRIBED") resolveAccountASubscribed();
        if (["CHANNEL_ERROR", "TIMED_OUT"].includes(status)) {
          rejectAccountASubscription(
            error ?? new Error(`Konto-A-Realtime-Status: ${status}`),
          );
        }
      });
    const unfilteredAccountARealtimeChannel = accountA.client
      .channel(`account-a-unfiltered-bookmark-test-${randomUUID()}`, {
        config: { postgres_changes_options: { wait: true } },
      })
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "user_event_bookmarks",
        },
        (payload) => {
          if (payload.new?.event_id === realtimeEventId) {
            resolveUnfilteredOwnAccountChange(payload);
          }
          if (payload.new?.event_id === foreignAccountEventId) {
            resolveUnfilteredForeignAccountChange(payload);
          }
        },
      )
      .subscribe((status, error) => {
        if (status === "SUBSCRIBED") resolveUnfilteredAccountASubscribed();
        if (["CHANNEL_ERROR", "TIMED_OUT"].includes(status)) {
          rejectUnfilteredAccountASubscription(
            error ?? new Error(`Konto-A-Realtime-ohne-Filter-Status: ${status}`),
          );
        }
      });
    const foreignFilterAccountARealtimeChannel = accountA.client
      .channel(`account-a-foreign-filter-bookmark-test-${randomUUID()}`, {
        config: { postgres_changes_options: { wait: true } },
      })
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "user_event_bookmarks",
          filter: `user_id=eq.${accountB.id}`,
        },
        (payload) => {
          if (payload.new?.event_id === foreignAccountEventId) {
            resolveForeignFilterAccountChange(payload);
          }
        },
      )
      .subscribe((status, error) => {
        if (status === "SUBSCRIBED") resolveForeignFilterAccountASubscribed();
        if (["CHANNEL_ERROR", "TIMED_OUT"].includes(status)) {
          rejectForeignFilterAccountASubscription(
            error ?? new Error(`Konto-A-Realtime-mit-Fremdfilter-Status: ${status}`),
          );
        }
      });

    try {
      await Promise.all([
        waitForSignal(
          subscribed,
          "Zweites Gerät konnte Realtime nicht abonnieren. Prüfe Migration 0004.",
        ),
        waitForSignal(
          anonymousSubscribed,
          "Anonymer Client konnte Realtime nicht abonnieren.",
        ),
        waitForSignal(
          anonymousUnfilteredSubscribed,
          "Anonymer Client konnte Realtime ohne Kontofilter nicht abonnieren.",
        ),
        waitForSignal(
          accountASubscribed,
          "Konto A konnte Realtime nicht abonnieren.",
        ),
        waitForSignal(
          unfilteredAccountASubscribed,
          "Konto A konnte Realtime ohne Kontofilter nicht abonnieren.",
        ),
        waitForSignal(
          foreignFilterAccountASubscribed,
          "Konto A konnte Realtime nicht mit dem Filter auf Konto B abonnieren.",
        ),
      ]);
      const realtimeSync = await sync(accountA.client, realtimeEventId, true);
      assert.ifError(realtimeSync.error);
      const received = await waitForSignal(
        realtimeChange,
        "Zweites Gerät erhielt keine Favoritenänderung. Prüfe Migration 0004.",
      );
      assert.equal(received.new.user_id, accountA.id);
      assert.equal(received.new.is_favorite, true);
      const unfilteredOwnChange = await waitForSignal(
        unfilteredOwnAccountRealtimeChange,
        "Konto A erhielt ohne Kontofilter keine eigene Favoritenänderung.",
      );
      assert.equal(unfilteredOwnChange.new.user_id, accountA.id);
      await assertNoSignal(
        anonymousRealtimeChange,
        "Anonymer Client erhielt eine Favoritenänderung.",
      );
      await assertNoSignal(
        anonymousUnfilteredAccountAChange,
        "Anonymer Client erhielt ohne Kontofilter eine Favoritenänderung von Konto A.",
      );

      const foreignAccountSync = await sync(accountB.client, foreignAccountEventId, true);
      assert.ifError(foreignAccountSync.error);
      await assertNoSignal(
        foreignAccountRealtimeChange,
        "Konto A erhielt eine Favoritenänderung von Konto B.",
      );
      await Promise.all([
        assertNoSignal(
          unfilteredForeignAccountRealtimeChange,
          "Konto A erhielt ohne Kontofilter eine Favoritenänderung von Konto B.",
        ),
        assertNoSignal(
          anonymousUnfilteredAccountBChange,
          "Anonymer Client erhielt ohne Kontofilter eine Favoritenänderung von Konto B.",
        ),
        assertNoSignal(
          foreignFilterAccountRealtimeChange,
          "Konto A erhielt mit dem Filter auf Konto B eine Favoritenänderung von Konto B.",
        ),
      ]);

      const fromSecondDevice = await secondDevice
        .from("user_event_bookmarks")
        .select("is_favorite")
        .eq("user_id", accountA.id)
        .eq("event_id", realtimeEventId)
        .single();
      assert.ifError(fromSecondDevice.error);
      assert.equal(fromSecondDevice.data?.is_favorite, true);
    } finally {
      await Promise.all([
        secondDevice.removeChannel(realtimeChannel),
        anonymousClient.removeChannel(anonymousRealtimeChannel),
        anonymousClient.removeChannel(anonymousUnfilteredRealtimeChannel),
        accountA.client.removeChannel(accountARealtimeChannel),
        accountA.client.removeChannel(unfilteredAccountARealtimeChannel),
        accountA.client.removeChannel(foreignFilterAccountARealtimeChannel),
      ]);
    }

    const firstSyncA = await sync(accountA.client, eventA, true);
    const firstSyncB = await sync(accountB.client, eventB, true);
    assert.ifError(firstSyncA.error);
    assert.ifError(firstSyncB.error);

    const crossAccountSync = await sync(accountA.client, eventB, false);
    assert.ifError(crossAccountSync.error);

    const verifyB = await accountB.client
      .from("user_event_bookmarks")
      .select("is_favorite, revision")
      .eq("user_id", accountB.id)
      .eq("event_id", eventB)
      .single();
    assert.ifError(verifyB.error);
    assert.equal(verifyB.data?.is_favorite, true);
    assert.equal(verifyB.data?.revision, 1);

    const secondSyncA = await sync(accountA.client, eventA, false);
    assert.ifError(secondSyncA.error);
    const verifyA = await accountA.client
      .from("user_event_bookmarks")
      .select("is_favorite, revision")
      .eq("user_id", accountA.id)
      .eq("event_id", eventA)
      .single();
    assert.ifError(verifyA.error);
    assert.equal(verifyA.data?.is_favorite, false);
    assert.equal(verifyA.data?.revision, 2);
  });
});

test("Realtime-Abos wechseln auf demselben Client sicher zu Konto B", async () => {
  await withTestAccounts(async (accountA, accountB) => {
    const device = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const eventA = `session-switch-a-${randomUUID()}`;
    const eventB = `session-switch-b-${randomUUID()}`;
    const sync = (client, eventId) => client.rpc("sync_user_event_bookmark", {
      p_event_id: eventId,
      p_is_favorite: true,
      p_updated_at: new Date(0).toISOString(),
    });

    let oldAccountChannel = null;
    let activeAccountChannel = null;
    let hasSession = false;
    try {
      const signInA = await device.auth.signInWithPassword({
        email: accountA.email,
        password: accountA.password,
      });
      assert.ifError(signInA.error);
      assert.equal(signInA.data.user?.id, accountA.id);
      assert.ok(signInA.data.session?.access_token);
      hasSession = true;
      await device.realtime.setAuth(signInA.data.session.access_token);

      let resolveAccountASubscribed;
      let rejectAccountASubscription;
      const accountASubscribed = new Promise((resolve, reject) => {
        resolveAccountASubscribed = resolve;
        rejectAccountASubscription = reject;
      });
      let resolveOldAccountChange;
      const oldAccountChange = new Promise((resolve) => {
        resolveOldAccountChange = resolve;
      });
      oldAccountChannel = device
        .channel(`session-switch-account-a-${randomUUID()}`, {
          config: { postgres_changes_options: { wait: true } },
        })
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "user_event_bookmarks",
            filter: `user_id=eq.${accountA.id}`,
          },
          (payload) => {
            if (payload.new?.event_id === eventA) resolveOldAccountChange(payload);
          },
        )
        .subscribe((status, error) => {
          if (status === "SUBSCRIBED") resolveAccountASubscribed();
          if (["CHANNEL_ERROR", "TIMED_OUT"].includes(status)) {
            rejectAccountASubscription(
              error ?? new Error(`Konto-A-Realtime-Status: ${status}`),
            );
          }
        });
      await waitForSignal(
        accountASubscribed,
        "Das alte Konto-A-Abo konnte Realtime nicht abonnieren.",
      );

      const signOutA = await device.auth.signOut({ scope: "local" });
      assert.ifError(signOutA.error);
      const removedOldChannel = await device.removeChannel(oldAccountChannel);
      assert.equal(removedOldChannel, "ok");
      oldAccountChannel = null;

      const signInB = await device.auth.signInWithPassword({
        email: accountB.email,
        password: accountB.password,
      });
      assert.ifError(signInB.error);
      assert.equal(signInB.data.user?.id, accountB.id);
      assert.ok(signInB.data.session?.access_token);
      await device.realtime.setAuth(signInB.data.session.access_token);

      let resolveAccountBSubscribed;
      let rejectAccountBSubscription;
      const accountBSubscribed = new Promise((resolve, reject) => {
        resolveAccountBSubscribed = resolve;
        rejectAccountBSubscription = reject;
      });
      let resolveActiveAccountAChange;
      const activeAccountAChange = new Promise((resolve) => {
        resolveActiveAccountAChange = resolve;
      });
      let resolveActiveAccountBChange;
      const activeAccountBChange = new Promise((resolve) => {
        resolveActiveAccountBChange = resolve;
      });
      activeAccountChannel = device
        .channel(`session-switch-account-b-${randomUUID()}`, {
          config: { postgres_changes_options: { wait: true } },
        })
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "user_event_bookmarks",
            filter: `user_id=eq.${accountB.id}`,
          },
          (payload) => {
            if (payload.new?.event_id === eventA) resolveActiveAccountAChange(payload);
            if (payload.new?.event_id === eventB) resolveActiveAccountBChange(payload);
          },
        )
        .subscribe((status, error) => {
          if (status === "SUBSCRIBED") resolveAccountBSubscribed();
          if (["CHANNEL_ERROR", "TIMED_OUT"].includes(status)) {
            rejectAccountBSubscription(
              error ?? new Error(`Konto-B-Realtime-Status: ${status}`),
            );
          }
        });
      await waitForSignal(
        accountBSubscribed,
        "Das neue Konto-B-Abo konnte Realtime nicht abonnieren.",
      );

      const changeA = await sync(accountA.client, eventA);
      assert.ifError(changeA.error);
      await Promise.all([
        assertNoSignal(
          oldAccountChange,
          "Das alte Konto-A-Abo erhielt nach dem Wechsel noch ein Ereignis von Konto A.",
        ),
        assertNoSignal(
          activeAccountAChange,
          "Das neue Konto-B-Abo erhielt ein Ereignis von Konto A.",
        ),
      ]);

      const changeB = await sync(accountB.client, eventB);
      assert.ifError(changeB.error);
      const activeAccountBEvent = await waitForSignal(
        activeAccountBChange,
        "Das aktive Konto-B-Abo erhielt keine eigene Favoritenänderung.",
      );
      assert.equal(activeAccountBEvent.new.user_id, accountB.id);
      assert.equal(activeAccountBEvent.new.event_id, eventB);
      assert.equal(activeAccountBEvent.new.is_favorite, true);
    } finally {
      const channels = [oldAccountChannel, activeAccountChannel].filter(Boolean);
      await Promise.all(channels.map((channel) => device.removeChannel(channel)));
      if (hasSession) {
        const signOut = await device.auth.signOut({ scope: "local" });
        assert.ifError(signOut.error);
      }
    }
  });
});

test("Realtime-Löschmeldungen verraten keine fremden Favoritendetails", async () => {
  await withTestAccounts(async (accountA, accountB) => {
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const realtimeSchema = await admin
      .from("user_event_bookmarks")
      .select("realtime_id")
      .limit(0);
    if (["42703", "PGRST204", "PGRST205"].includes(realtimeSchema.error?.code)) {
      throw new Error("Die sichere Realtime-Löschidentität fehlt. Führe zuerst Migration 0015 aus.");
    }
    assert.ifError(realtimeSchema.error);
    const eventId = `foreign-delete-realtime-${randomUUID()}`;
    const seed = await accountA.client.from("user_event_bookmarks").insert({
      user_id: accountA.id,
      event_id: eventId,
      is_favorite: true,
    });
    assert.ifError(seed.error);

    const session = await accountB.client.auth.getSession();
    assert.ifError(session.error);
    assert.ok(session.data.session?.access_token);
    await accountB.client.realtime.setAuth(session.data.session.access_token);

    let resolveSubscribed;
    let rejectSubscription;
    const subscribed = new Promise((resolve, reject) => {
      resolveSubscribed = resolve;
      rejectSubscription = reject;
    });
    let resolveDelete;
    const deleteSignal = new Promise((resolve) => {
      resolveDelete = resolve;
    });
    const statuses = [];
    const channel = accountB.client
      .channel(`foreign-bookmark-delete-${randomUUID()}`, {
        config: { postgres_changes_options: { wait: true } },
      })
      .on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: "user_event_bookmarks",
        },
        resolveDelete,
      )
      .subscribe((status, error) => {
        statuses.push(status);
        if (status === "SUBSCRIBED") resolveSubscribed();
        if (["CHANNEL_ERROR", "TIMED_OUT"].includes(status)) {
          rejectSubscription(error ?? new Error(`Realtime-Status: ${status}`));
        }
      });

    try {
      await waitForSignal(
        subscribed,
        "Das zweite Konto konnte Realtime-Löschmeldungen nicht abonnieren.",
      );
      const deletion = await admin.auth.admin.deleteUser(accountA.id);
      assert.ifError(deletion.error);
      accountA.deleted = true;

      const payload = await waitForSignal(
        deleteSignal,
        `Realtime lieferte keine Kaskaden-Löschmeldung (Status: ${statuses.join(", ")}).`,
      );
      assert.equal(payload.eventType, "DELETE");
      const oldKeys = Object.keys(payload.old ?? {});
      assert.ok(
        oldKeys.every((key) => key === "realtime_id"),
        `Die fremde Löschmeldung enthielt unerlaubte Spalten: ${oldKeys.join(", ")}`,
      );
      if (payload.old?.realtime_id !== undefined) {
        assert.match(payload.old.realtime_id, /^[0-9a-f-]{36}$/i);
        assert.notEqual(payload.old.realtime_id, eventId);
        assert.notEqual(payload.old.realtime_id, accountA.id);
      }

      const remainingBookmark = await admin
        .from("user_event_bookmarks")
        .select("user_id, event_id")
        .eq("user_id", accountA.id)
        .eq("event_id", eventId);
      assert.ifError(remainingBookmark.error);
      assert.deepEqual(
        remainingBookmark.data,
        [],
        "Die sichere Realtime-Payload darf die Kaskadenlöschung nicht verhindern.",
      );
    } finally {
      await accountB.client.removeChannel(channel);
    }
  });
});

test("spätere RPC-Aufrufe ändern beim gemeinsamen Termin nur das eigene Konto", async () => {
  await withTestAccounts(async (accountA, accountB) => {
    const eventId = `shared-event-${randomUUID()}`;
    const updatedAt = new Date(0).toISOString();
    const [syncA, syncB] = await Promise.all([
      accountA.client.rpc("sync_user_event_bookmark", {
        p_event_id: eventId,
        p_is_favorite: true,
        p_updated_at: updatedAt,
      }),
      accountB.client.rpc("sync_user_event_bookmark", {
        p_event_id: eventId,
        p_is_favorite: false,
        p_updated_at: updatedAt,
      }),
    ]);

    assert.ifError(syncA.error);
    assert.ifError(syncB.error);

    const [savedA, savedB] = await Promise.all([
      accountA.client
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("event_id", eventId)
        .single(),
      accountB.client
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("event_id", eventId)
        .single(),
    ]);

    assert.ifError(savedA.error);
    assert.ifError(savedB.error);
    const initialStateA = {
      user_id: accountA.id,
      event_id: eventId,
      is_favorite: true,
      revision: 1,
    };
    const initialStateB = {
      user_id: accountB.id,
      event_id: eventId,
      is_favorite: false,
      revision: 1,
    };
    assert.deepEqual(savedA.data, initialStateA);
    assert.deepEqual(savedB.data, initialStateB);

    const updateA = await accountA.client.rpc("sync_user_event_bookmark", {
      p_event_id: eventId,
      p_is_favorite: false,
      p_updated_at: updatedAt,
    });
    assert.ifError(updateA.error);

    const [afterUpdateA, unchangedB] = await Promise.all([
      accountA.client
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("event_id", eventId)
        .single(),
      accountB.client
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("event_id", eventId)
        .single(),
    ]);
    assert.ifError(afterUpdateA.error);
    assert.ifError(unchangedB.error);
    assert.deepEqual(afterUpdateA.data, { ...initialStateA, is_favorite: false, revision: 2 });
    assert.deepEqual(unchangedB.data, initialStateB);

    const updateB = await accountB.client.rpc("sync_user_event_bookmark", {
      p_event_id: eventId,
      p_is_favorite: true,
      p_updated_at: updatedAt,
    });
    assert.ifError(updateB.error);

    const [unchangedA, afterUpdateB] = await Promise.all([
      accountA.client
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("event_id", eventId)
        .single(),
      accountB.client
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("event_id", eventId)
        .single(),
    ]);
    assert.ifError(unchangedA.error);
    assert.ifError(afterUpdateB.error);
    assert.deepEqual(unchangedA.data, { ...initialStateA, is_favorite: false, revision: 2 });
    assert.deepEqual(afterUpdateB.data, { ...initialStateB, is_favorite: true, revision: 2 });
  });
});

test("gleichzeitige RPC-Aufrufe ändern bestehende gemeinsame Favoriten getrennt", async () => {
  await withTestAccounts(async (accountA, accountB) => {
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const eventId = `parallel-shared-update-${randomUUID()}`;
    const updatedAt = new Date(0).toISOString();
    const sync = (account, isFavorite) => account.client.rpc(
      "sync_user_event_bookmark",
      {
        p_event_id: eventId,
        p_is_favorite: isFavorite,
        p_updated_at: updatedAt,
      },
    );

    const [initialA, initialB] = await Promise.all([
      sync(accountA, true),
      sync(accountB, false),
    ]);
    assert.ifError(initialA.error);
    assert.ifError(initialB.error);

    const [updateA, updateB] = await Promise.all([
      sync(accountA, false),
      sync(accountB, true),
    ]);
    assert.ifError(updateA.error);
    assert.ifError(updateB.error);

    const savedRows = await admin
      .from("user_event_bookmarks")
      .select("user_id, event_id, is_favorite, revision")
      .eq("event_id", eventId)
      .order("user_id");
    assert.ifError(savedRows.error);
    assert.equal(savedRows.data?.length, 2, "Für den Termin müssen zwei Kontenzeilen bestehen bleiben.");
    const savedByAccount = new Map(
      savedRows.data?.map((row) => [row.user_id, row]) ?? [],
    );
    assert.deepEqual(
      savedByAccount.get(accountA.id),
      {
        user_id: accountA.id,
        event_id: eventId,
        is_favorite: false,
        revision: 2,
      },
      "Konto A muss seinen zuletzt gesetzten Status und eine eigene neue Revision behalten.",
    );
    assert.deepEqual(
      savedByAccount.get(accountB.id),
      {
        user_id: accountB.id,
        event_id: eventId,
        is_favorite: true,
        revision: 2,
      },
      "Beide Konten müssen ihren zuletzt gesetzten Status und eine eigene neue Revision behalten.",
    );
  });
});

test("viele gleichzeitige RPC-Aufrufe erhöhen jede Konto-Revision genau einmal", async () => {
  await withTestAccounts(async (accountA, accountB) => {
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const eventId = `parallel-bookmark-burst-${randomUUID()}`;
    const updatedAt = new Date(0).toISOString();
    const sync = (account, isFavorite) => account.client.rpc(
      "sync_user_event_bookmark",
      {
        p_event_id: eventId,
        p_is_favorite: isFavorite,
        p_updated_at: updatedAt,
      },
    );

    const initialResults = await Promise.all([
      sync(accountA, true),
      sync(accountB, false),
    ]);
    for (const result of initialResults) assert.ifError(result.error);

    const parallelWrites = [
      ...[false, true, false, true].map((isFavorite) => ({
        account: accountA,
        isFavorite,
      })),
      ...[true, false, true, false].map((isFavorite) => ({
        account: accountB,
        isFavorite,
      })),
    ];
    const parallelResults = await Promise.all(
      parallelWrites.map(({ account, isFavorite }) => sync(account, isFavorite)),
    );
    for (const result of parallelResults) assert.ifError(result.error);

    const afterParallelWrites = await admin
      .from("user_event_bookmarks")
      .select("user_id, event_id, is_favorite, revision")
      .eq("event_id", eventId)
      .order("user_id");
    assert.ifError(afterParallelWrites.error);
    assert.equal(
      afterParallelWrites.data?.length,
      2,
      "Beide Kontozeilen müssen nach den parallelen Aufrufen vorhanden sein.",
    );
    const rowsByAccount = new Map(
      afterParallelWrites.data?.map((row) => [row.user_id, row]) ?? [],
    );
    for (const account of [accountA, accountB]) {
      assert.equal(
        rowsByAccount.get(account.id)?.revision,
        5,
        "Vier angenommene parallele Änderungen müssen die Startrevision 1 auf 5 erhöhen.",
      );
      assert.equal(typeof rowsByAccount.get(account.id)?.is_favorite, "boolean");
    }

    const finalResults = await Promise.all([
      sync(accountA, false),
      sync(accountB, true),
    ]);
    for (const result of finalResults) assert.ifError(result.error);

    const finalRows = await admin
      .from("user_event_bookmarks")
      .select("user_id, event_id, is_favorite, revision")
      .eq("event_id", eventId)
      .order("user_id");
    assert.ifError(finalRows.error);
    assert.deepEqual(
      finalRows.data,
      [
        {
          user_id: accountA.id,
          event_id: eventId,
          is_favorite: false,
          revision: 6,
        },
        {
          user_id: accountB.id,
          event_id: eventId,
          is_favorite: true,
          revision: 6,
        },
      ].sort((left, right) => left.user_id.localeCompare(right.user_id)),
      "Nach der parallelen Last muss jede Kontozeile ihre Revision behalten und die abschließende Änderung zeigen.",
    );
  });
});

test("gleichzeitige RPC-Aufrufe halten mehrere gemeinsame Termine pro Konto getrennt", async () => {
  await withTestAccounts(async (accountA, accountB) => {
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const eventIds = [
      `parallel-shared-event-a-${randomUUID()}`,
      `parallel-shared-event-b-${randomUUID()}`,
    ];
    const updatedAt = new Date(0).toISOString();
    const sync = (account, eventId, isFavorite) => account.client.rpc(
      "sync_user_event_bookmark",
      {
        p_event_id: eventId,
        p_is_favorite: isFavorite,
        p_updated_at: updatedAt,
      },
    );
    const expectedRowOrder = (left, right) =>
      left.event_id.localeCompare(right.event_id) ||
      left.user_id.localeCompare(right.user_id);

    const initialStates = [
      { account: accountA, eventId: eventIds[0], isFavorite: false },
      { account: accountB, eventId: eventIds[0], isFavorite: true },
      { account: accountA, eventId: eventIds[1], isFavorite: true },
      { account: accountB, eventId: eventIds[1], isFavorite: false },
    ];
    const initialResults = await Promise.all(
      initialStates.map(({ account, eventId, isFavorite }) =>
        sync(account, eventId, isFavorite),
      ),
    );
    for (const result of initialResults) assert.ifError(result.error);

    const expectedInitialRows = initialStates
      .map(({ account, eventId, isFavorite }) => ({
        user_id: account.id,
        event_id: eventId,
        is_favorite: isFavorite,
        revision: 1,
      }))
      .sort(expectedRowOrder);
    const beforeUpdates = await admin
      .from("user_event_bookmarks")
      .select("user_id, event_id, is_favorite, revision")
      .in("event_id", eventIds)
      .order("event_id")
      .order("user_id");
    assert.ifError(beforeUpdates.error);
    assert.deepEqual(
      beforeUpdates.data,
      expectedInitialRows,
      "Beide Konten müssen beide Termine mit getrennten Ausgangswerten gespeichert haben.",
    );

    const concurrentUpdates = [
      { account: accountA, eventId: eventIds[0], isFavorite: true },
      { account: accountB, eventId: eventIds[0], isFavorite: false },
      { account: accountA, eventId: eventIds[1], isFavorite: false },
      { account: accountB, eventId: eventIds[1], isFavorite: true },
    ];
    const updateResults = await Promise.all(
      concurrentUpdates.map(({ account, eventId, isFavorite }) =>
        sync(account, eventId, isFavorite),
      ),
    );
    for (const result of updateResults) assert.ifError(result.error);

    const expectedUpdatedRows = concurrentUpdates
      .map(({ account, eventId, isFavorite }) => ({
        user_id: account.id,
        event_id: eventId,
        is_favorite: isFavorite,
        revision: 2,
      }))
      .sort(expectedRowOrder);
    const afterUpdates = await admin
      .from("user_event_bookmarks")
      .select("user_id, event_id, is_favorite, revision")
      .in("event_id", eventIds)
      .order("event_id")
      .order("user_id");
    assert.ifError(afterUpdates.error);
    assert.deepEqual(
      afterUpdates.data,
      expectedUpdatedRows,
      "Jede Konto-Termin-Zeile muss ihren eigenen Status und ihre eigene Revision behalten.",
    );
  });
});

test("Kontolöschung entfernt bei mehreren gemeinsamen Terminen nur die eigenen Favoritenzeilen", async () => {
  await withTestAccounts(async (accountA, accountB) => {
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const eventIds = [
      `shared-delete-event-a-${randomUUID()}`,
      `shared-delete-event-b-${randomUUID()}`,
    ];
    const updatedAt = new Date(0).toISOString();
    const expectedRows = eventIds
      .flatMap((eventId, index) => [
        {
          user_id: accountA.id,
          event_id: eventId,
          is_favorite: index === 0,
          revision: 1,
        },
        {
          user_id: accountB.id,
          event_id: eventId,
          is_favorite: index === 1,
          revision: 1,
        },
      ])
      .sort((left, right) =>
        left.event_id.localeCompare(right.event_id) ||
        left.user_id.localeCompare(right.user_id),
      );
    const syncResults = await Promise.all(
      eventIds.flatMap((eventId, index) => [
        accountA.client.rpc("sync_user_event_bookmark", {
          p_event_id: eventId,
          p_is_favorite: index === 0,
          p_updated_at: updatedAt,
        }),
        accountB.client.rpc("sync_user_event_bookmark", {
          p_event_id: eventId,
          p_is_favorite: index === 1,
          p_updated_at: updatedAt,
        }),
      ]),
    );
    for (const result of syncResults) assert.ifError(result.error);

    const beforeDeletion = await admin
      .from("user_event_bookmarks")
      .select("user_id, event_id, is_favorite, revision")
      .in("event_id", eventIds)
      .order("event_id")
      .order("user_id");
    assert.ifError(beforeDeletion.error);
    assert.deepEqual(
      beforeDeletion.data,
      expectedRows,
      "Beide Konten müssen vor der Löschung beide gemeinsamen Termine per RPC gespeichert haben.",
    );
    const expectedRemainingRows = beforeDeletion.data.filter(
      (row) => row.user_id === accountB.id,
    );

    const deletion = await admin.auth.admin.deleteUser(accountA.id);
    assert.ifError(deletion.error);
    accountA.deleted = true;

    const remainingRows = await admin
      .from("user_event_bookmarks")
      .select("user_id, event_id, is_favorite, revision")
      .in("event_id", eventIds)
      .order("event_id")
      .order("user_id");
    assert.ifError(remainingRows.error);
    assert.deepEqual(
      remainingRows.data,
      expectedRemainingRows,
      "Die Zeilen des gelöschten Kontos müssen fehlen und Status sowie Revision des anderen Kontos unverändert bleiben.",
    );
    assert.equal(
      remainingRows.data?.length,
      eventIds.length,
      "Für jeden gemeinsamen Termin muss genau die Zeile des verbleibenden Kontos existieren.",
    );
    assert.equal(
      remainingRows.data?.some((row) => row.user_id === accountA.id),
      false,
      "Keine Zeile des gelöschten Kontos darf übrig bleiben.",
    );
  });
});

test("verbleibendes Konto synchronisiert den gemeinsamen Termin nach Kontolöschung weiter", async () => {
  await withTestAccounts(async (accountA, accountB) => {
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const eventId = `shared-delete-follow-up-${randomUUID()}`;
    const updatedAt = new Date(0).toISOString();
    const [syncA, syncB] = await Promise.all([
      accountA.client.rpc("sync_user_event_bookmark", {
        p_event_id: eventId,
        p_is_favorite: true,
        p_updated_at: updatedAt,
      }),
      accountB.client.rpc("sync_user_event_bookmark", {
        p_event_id: eventId,
        p_is_favorite: false,
        p_updated_at: updatedAt,
      }),
    ]);
    assert.ifError(syncA.error);
    assert.ifError(syncB.error);

    const beforeDeletion = await admin
      .from("user_event_bookmarks")
      .select("user_id, event_id, is_favorite, revision")
      .eq("event_id", eventId)
      .order("user_id");
    assert.ifError(beforeDeletion.error);
    assert.deepEqual(
      beforeDeletion.data,
      [
        {
          user_id: accountA.id,
          event_id: eventId,
          is_favorite: true,
          revision: 1,
        },
        {
          user_id: accountB.id,
          event_id: eventId,
          is_favorite: false,
          revision: 1,
        },
      ].sort((left, right) => left.user_id.localeCompare(right.user_id)),
      "Beide Konten müssen den gemeinsamen Termin vor der Löschung per RPC gespeichert haben.",
    );

    const deletion = await admin.auth.admin.deleteUser(accountA.id);
    assert.ifError(deletion.error);
    accountA.deleted = true;

    const updateB = await accountB.client.rpc("sync_user_event_bookmark", {
      p_event_id: eventId,
      p_is_favorite: true,
      p_updated_at: updatedAt,
    });
    assert.ifError(updateB.error);

    const afterUpdate = await admin
      .from("user_event_bookmarks")
      .select("user_id, event_id, is_favorite, revision")
      .eq("event_id", eventId)
      .order("user_id");
    assert.ifError(afterUpdate.error);
    assert.deepEqual(
      afterUpdate.data,
      [{
        user_id: accountB.id,
        event_id: eventId,
        is_favorite: true,
        revision: 2,
      }],
      "Konto B muss nach der Löschung per RPC weiter synchronisieren und seine Revision genau einmal erhöhen.",
    );
  });
});

test("RLS blockiert direkte fremde Änderungen bei gleicher Termin-ID", async () => {
  await withTestAccounts(async (accountA, accountB) => {
    const eventId = `shared-direct-event-${randomUUID()}`;
    const updatedAt = new Date(0).toISOString();
    const [seedA, seedB] = await Promise.all([
      accountA.client.rpc("sync_user_event_bookmark", {
        p_event_id: eventId,
        p_is_favorite: true,
        p_updated_at: updatedAt,
      }),
      accountB.client.rpc("sync_user_event_bookmark", {
        p_event_id: eventId,
        p_is_favorite: false,
        p_updated_at: updatedAt,
      }),
    ]);
    assert.ifError(seedA.error);
    assert.ifError(seedB.error);

    const [updateA, updateB] = await Promise.all([
      accountA.client
        .from("user_event_bookmarks")
        .update({ is_favorite: false })
        .eq("user_id", accountB.id)
        .eq("event_id", eventId)
        .select("event_id"),
      accountB.client
        .from("user_event_bookmarks")
        .update({ is_favorite: true })
        .eq("user_id", accountA.id)
        .eq("event_id", eventId)
        .select("event_id"),
    ]);
    assert.ifError(updateA.error);
    assert.ifError(updateB.error);
    assert.deepEqual(updateA.data, [], "Konto A darf die Zeile von Konto B nicht ändern.");
    assert.deepEqual(updateB.data, [], "Konto B darf die Zeile von Konto A nicht ändern.");

    const [insertA, insertB] = await Promise.all([
      accountA.client.from("user_event_bookmarks").insert({
        user_id: accountB.id,
        event_id: eventId,
        is_favorite: true,
      }),
      accountB.client.from("user_event_bookmarks").insert({
        user_id: accountA.id,
        event_id: eventId,
        is_favorite: false,
      }),
    ]);
    assert.ok(insertA.error, "Konto A darf keine fremde Zeile für den gemeinsamen Termin einfügen.");
    assert.ok(insertB.error, "Konto B darf keine fremde Zeile für den gemeinsamen Termin einfügen.");

    const [savedA, savedB] = await Promise.all([
      accountA.client
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("event_id", eventId)
        .single(),
      accountB.client
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("event_id", eventId)
        .single(),
    ]);
    assert.ifError(savedA.error);
    assert.ifError(savedB.error);
    assert.deepEqual(savedA.data, {
      user_id: accountA.id,
      event_id: eventId,
      is_favorite: true,
      revision: 1,
    });
    assert.deepEqual(savedB.data, {
      user_id: accountB.id,
      event_id: eventId,
      is_favorite: false,
      revision: 1,
    });
  });
});

test("RLS blockiert Upserts auf vorhandene Favoriten eines fremden Kontos", async () => {
  await withTestAccounts(async (accountA, accountB) => {
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const eventId = `shared-upsert-event-${randomUUID()}`;
    const originalState = {
      user_id: accountB.id,
      event_id: eventId,
      is_favorite: true,
    };

    const seed = await accountB.client
      .from("user_event_bookmarks")
      .insert(originalState);
    assert.ifError(seed.error);

    const [beforeB, beforeAdmin] = await Promise.all([
      accountB.client
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("user_id", accountB.id)
        .order("event_id"),
      admin
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("user_id", accountB.id)
        .order("event_id"),
    ]);
    assert.ifError(beforeB.error);
    assert.ifError(beforeAdmin.error);
    assert.deepEqual(
      beforeB.data?.map(({ revision, ...row }) => row),
      [originalState],
      "Konto B muss vor dem Angriff genau seinen ursprünglichen Favoriten sehen.",
    );
    assert.ok(Number.isInteger(beforeB.data?.[0]?.revision));
    assert.deepEqual(
      beforeB.data,
      beforeAdmin.data,
      "Konto B und der privilegierte Prüfclient müssen denselben Ausgangsbestand sehen.",
    );

    const attemptedUpsert = await accountA.client
      .from("user_event_bookmarks")
      .upsert(
        {
          user_id: accountB.id,
          event_id: eventId,
          is_favorite: false,
          revision: 99,
        },
        { onConflict: "user_id,event_id" },
      )
      .select("user_id, event_id, is_favorite, revision");
    assert.ok(
      attemptedUpsert.error,
      "Konto A darf einen vorhandenen Favoriten von Konto B nicht per Upsert ändern.",
    );

    const [visibleToB, visibleToAdmin] = await Promise.all([
      accountB.client
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("user_id", accountB.id)
        .order("event_id"),
      admin
        .from("user_event_bookmarks")
        .select("user_id, event_id, is_favorite, revision")
        .eq("user_id", accountB.id)
        .order("event_id"),
    ]);
    assert.ifError(visibleToB.error);
    assert.ifError(visibleToAdmin.error);
    assert.deepEqual(
      visibleToB.data,
      beforeB.data,
      "Konto B muss seinen ursprünglichen Favoritenbestand ohne zusätzliche Zeilen behalten.",
    );
    assert.deepEqual(
      visibleToAdmin.data,
      beforeAdmin.data,
      "Der privilegierte Prüfclient muss den ursprünglichen Favoritenbestand ohne zusätzliche Zeilen bestätigen.",
    );
  });
});

test("direkte Favoritenupdates können Revision und Serverzeit nicht vortäuschen", async () => {
  await withTestAccounts(async (account) => {
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const eventId = `server-managed-revision-${randomUUID()}`;
    const forgedTimestamp = new Date(0).toISOString();
    const readState = () => admin
      .from("user_event_bookmarks")
      .select("is_favorite, revision, updated_at")
      .eq("user_id", account.id)
      .eq("event_id", eventId)
      .single();

    const seeded = await account.client.rpc("sync_user_event_bookmark", {
      p_event_id: eventId,
      p_is_favorite: true,
      p_updated_at: forgedTimestamp,
    });
    assert.ifError(seeded.error);

    const beforeDirectUpdate = await readState();
    assert.ifError(beforeDirectUpdate.error);
    assert.equal(Number(beforeDirectUpdate.data?.revision), 1);
    assert.equal(beforeDirectUpdate.data?.is_favorite, true);
    assert.ok(
      Date.parse(beforeDirectUpdate.data?.updated_at ?? "") > Date.parse(forgedTimestamp),
      "Der RPC muss bereits beim Anlegen den serverseitigen Zeitstempel verwenden.",
    );

    const directUpdate = await account.client
      .from("user_event_bookmarks")
      .update({
        is_favorite: false,
        updated_at: forgedTimestamp,
        revision: 900,
      })
      .eq("user_id", account.id)
      .eq("event_id", eventId);
    assert.ifError(directUpdate.error);

    const afterDirectUpdate = await readState();
    assert.ifError(afterDirectUpdate.error);
    const updateWasApplied =
      afterDirectUpdate.data?.is_favorite === false;
    if (updateWasApplied) {
      assert.equal(
        Number(afterDirectUpdate.data?.revision),
        Number(beforeDirectUpdate.data?.revision) + 1,
        "Ein angenommener direkter UPDATE muss genau eine serverseitige Revision erhalten.",
      );
      assert.ok(
        Date.parse(afterDirectUpdate.data?.updated_at ?? "") > Date.parse(forgedTimestamp),
        "Ein direkter UPDATE muss den gefälschten Zeitstempel überschreiben.",
      );
    } else {
      assert.deepEqual(
        afterDirectUpdate.data,
        beforeDirectUpdate.data,
        "Ein abgelehnter oder ignorierter direkter UPDATE darf den Zustand nicht verändern.",
      );
    }

    const nextStatus = !afterDirectUpdate.data.is_favorite;
    const synced = await account.client.rpc("sync_user_event_bookmark", {
      p_event_id: eventId,
      p_is_favorite: nextStatus,
      p_updated_at: forgedTimestamp,
    });
    assert.ifError(synced.error);

    const afterRpc = await readState();
    assert.ifError(afterRpc.error);
    assert.equal(
      Number(afterRpc.data?.revision),
      Number(afterDirectUpdate.data?.revision) + 1,
      "Der RPC muss die nächste Revision auf dem tatsächlich gespeicherten Zustand aufbauen.",
    );
    assert.equal(afterRpc.data?.is_favorite, nextStatus);
    assert.ok(
      Date.parse(afterRpc.data?.updated_at ?? "") > Date.parse(forgedTimestamp),
      "Der unterstützte RPC muss ebenfalls den serverseitigen Zeitstempel nutzen.",
    );
  });
});

test("direkte Favoriteneinfügungen können Revision und Serverzeit nicht vortäuschen", async () => {
  await withTestAccounts(async (account) => {
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const eventId = `server-managed-insert-${randomUUID()}`;
    const forgedTimestamp = new Date(0).toISOString();
    const readState = () => admin
      .from("user_event_bookmarks")
      .select("is_favorite, revision, updated_at")
      .eq("user_id", account.id)
      .eq("event_id", eventId)
      .maybeSingle();

    const inserted = await account.client
      .from("user_event_bookmarks")
      .insert({
        user_id: account.id,
        event_id: eventId,
        is_favorite: true,
        updated_at: forgedTimestamp,
        revision: 900,
      });

    let afterInsert;
    if (inserted.error) {
      afterInsert = await readState();
      assert.ifError(afterInsert.error);
      assert.equal(
        afterInsert.data,
        null,
        "Ein abgelehnter direkter INSERT darf keine Favoritenzeile hinterlassen.",
      );
      const seededByRpc = await account.client.rpc("sync_user_event_bookmark", {
        p_event_id: eventId,
        p_is_favorite: true,
        p_updated_at: forgedTimestamp,
      });
      assert.ifError(seededByRpc.error);
      afterInsert = await readState();
      assert.ifError(afterInsert.error);
    } else {
      afterInsert = await readState();
      assert.ifError(afterInsert.error);
    }

    assert.equal(Number(afterInsert.data?.revision), 1);
    assert.equal(afterInsert.data?.is_favorite, true);
    assert.ok(
      Date.parse(afterInsert.data?.updated_at ?? "") > Date.parse(forgedTimestamp),
      "Ein angenommener INSERT oder der sichere RPC-Ersatz muss den serverseitigen Zeitstempel verwenden.",
    );

    const synced = await account.client.rpc("sync_user_event_bookmark", {
      p_event_id: eventId,
      p_is_favorite: false,
      p_updated_at: forgedTimestamp,
    });
    assert.ifError(synced.error);

    const afterSync = await readState();
    assert.ifError(afterSync.error);
    assert.equal(
      Number(afterSync.data?.revision),
      2,
      "Die nächste Synchronisierung muss mit Revision 1 beginnen und genau auf Revision 2 steigen.",
    );
    assert.equal(afterSync.data?.is_favorite, false);
    assert.ok(
      Date.parse(afterSync.data?.updated_at ?? "") > Date.parse(forgedTimestamp),
      "Die anschließende Synchronisierung muss ebenfalls den serverseitigen Zeitstempel verwenden.",
    );
  });
});

test("gleichzeitige RPC-Aufrufe erhöhen die Revision atomar und behalten den zuletzt angenommenen Status", async () => {
  await withTestAccounts(async (accountA) => {
    const secondDevice = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const secondDeviceSignIn = await secondDevice.auth.signInWithPassword({
      email: accountA.email,
      password: accountA.password,
    });
    assert.ifError(secondDeviceSignIn.error);
    assert.equal(secondDeviceSignIn.data.user?.id, accountA.id);

    const eventId = `parallel-rpc-${randomUUID()}`;
    const operationCount = 12;
    const sync = async (client, isFavorite) => client.rpc(
      "sync_user_event_bookmark",
      {
        p_event_id: eventId,
        p_is_favorite: isFavorite,
        // Identische, absichtlich alte Gerätezeitstempel dürfen die
        // serverseitige Reihenfolge nicht beeinflussen.
        p_updated_at: new Date(0).toISOString(),
      },
    );
    const requests = Array.from({ length: operationCount }, (_, index) => {
      const client = index % 2 === 0 ? accountA.client : secondDevice;
      return sync(client, index % 2 === 0);
    });
    const results = await Promise.all(requests);
    for (const result of results) assert.ifError(result.error);

    const parallelState = await accountA.client
      .from("user_event_bookmarks")
      .select("is_favorite, revision")
      .eq("user_id", accountA.id)
      .eq("event_id", eventId)
      .single();
    assert.ifError(parallelState.error);
    assert.equal(
      Number(parallelState.data?.revision),
      operationCount,
      "Jeder parallele Schreibvorgang muss genau eine neue Revision erzeugen.",
    );

    // Der explizite letzte Schreibvorgang definiert eine feste Reihenfolge
    // nach dem parallelen Block und muss dessen Status zuverlässig ersetzen.
    const finalSync = await sync(secondDevice, false);
    assert.ifError(finalSync.error);
    const saved = await accountA.client
      .from("user_event_bookmarks")
      .select("is_favorite, revision")
      .eq("user_id", accountA.id)
      .eq("event_id", eventId)
      .single();
    assert.ifError(saved.error);
    assert.equal(Number(saved.data?.revision), operationCount + 1);
    assert.equal(
      saved.data?.is_favorite,
      false,
      "Der Status muss dem zuletzt angenommenen Schreibvorgang entsprechen.",
    );
  });
});
