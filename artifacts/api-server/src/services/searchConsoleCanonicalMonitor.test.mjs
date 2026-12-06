import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createSearchConsoleCanonicalMonitor,
  SEARCH_CONSOLE_CANONICAL_MONITOR_INTERVAL_HOURS,
} from "./searchConsoleCanonicalMonitor.ts";

function createMemoryStore() {
  let state = null;
  return {
    async tryAcquireLease(now, eligibleAt, lockedUntil) {
      if (state?.lockedUntil && state.lockedUntil > now) return false;
      if (state?.lastAttemptAt && state.lastAttemptAt > eligibleAt) return false;
      state = {
        lockedUntil,
        lastAttemptAt: now,
        lastSuccessAt: state?.lastSuccessAt ?? null,
        lastError: state?.lastError ?? null,
      };
      return true;
    },
    async recordSuccess(at) {
      state = { ...state, lockedUntil: null, lastSuccessAt: at, lastError: null };
    },
    async recordFailure(error) {
      state = { ...state, lockedUntil: null, lastError: error };
    },
    async readState() {
      return state;
    },
  };
}

test("führt nicht parallel aus und zeigt den letzten erfolgreichen Lauf an", async () => {
  const store = createMemoryStore();
  const now = () => Date.parse("2026-12-07T12:00:00.000Z");
  let finishInspection;
  let inspectionCount = 0;
  const inspection = new Promise((resolve) => {
    finishInspection = resolve;
  });
  const monitor = createSearchConsoleCanonicalMonitor({
    urls: ["https://cupcal.af-software.app/"],
    store,
    now,
    inspectPages: async () => {
      inspectionCount += 1;
      await inspection;
    },
  });

  const firstRun = monitor.runOnce();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await monitor.runOnce(), "skipped");
  finishInspection();
  assert.equal(await firstRun, "success");
  assert.equal(inspectionCount, 1);
  assert.equal(await monitor.runOnce(), "skipped");
  assert.equal(inspectionCount, 1);

  const status = await monitor.getStatus();
  assert.equal(status.intervalHours, SEARCH_CONSOLE_CANONICAL_MONITOR_INTERVAL_HOURS);
  assert.equal(status.isRunning, false);
  assert.equal(status.lastAttemptAt, "2026-12-07T12:00:00.000Z");
  assert.equal(status.lastSuccessAt, "2026-12-07T12:00:00.000Z");
  assert.equal(status.lastError, null);
  assert.equal(status.nextRunAt, "2026-12-07T18:00:00.000Z");
});

test("speichert einen sicheren Fehler und behält den letzten Erfolg", async () => {
  const store = createMemoryStore();
  const now = () => Date.parse("2026-12-07T12:00:00.000Z");
  const monitor = createSearchConsoleCanonicalMonitor({
    urls: ["https://cupcal.af-software.app/"],
    store,
    now,
    intervalMs: 60 * 60 * 1000,
    inspectPages: async () => undefined,
  });
  await monitor.runOnce();

  const failingMonitor = createSearchConsoleCanonicalMonitor({
    urls: ["https://cupcal.af-software.app/"],
    store,
    now: () => Date.parse("2026-12-07T13:00:00.000Z"),
    intervalMs: 60 * 60 * 1000,
    inspectPages: async () => {
      throw { kind: "google_auth_failed", details: "private Google response" };
    },
  });
  assert.equal(await failingMonitor.runOnce(), "failure");

  const status = await failingMonitor.getStatus();
  assert.equal(status.lastSuccessAt, "2026-12-07T12:00:00.000Z");
  assert.equal(
    status.lastError,
    "Die Google-Anmeldung ist fehlgeschlagen. Prüfe die Dienstkonto-Konfiguration.",
  );
  assert.equal(status.lastError.includes("private"), false);
});
