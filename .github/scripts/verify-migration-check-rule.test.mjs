import assert from "node:assert/strict";
import test from "node:test";

import {
  assertMigrationCheckMatchesRuleset,
  getMigrationCheckName,
} from "./verify-migration-check-rule.mjs";

const workflowText = `name: Migration workflow
jobs:
  fresh-supabase-migrations:
    name: Fresh Supabase migrations (PostgreSQL 17)
  require-fresh-supabase-migrations:
    name: Fresh Supabase migrations
    needs: fresh-supabase-migrations
`;

const activeMainRuleset = {
  id: 12,
  name: "Require migration check",
  target: "branch",
  enforcement: "active",
  conditions: {
    ref_name: {
      include: ["refs/heads/main"],
      exclude: [],
    },
  },
  rules: [
    {
      type: "required_status_checks",
      parameters: {
        required_status_checks: [{ context: "Fresh Supabase migrations" }],
      },
    },
  ],
};

test("liest den Namen des Aggregat-Checks aus dem Workflow", () => {
  assert.equal(
    getMigrationCheckName(workflowText),
    "Fresh Supabase migrations",
  );
});

test("akzeptiert den Check, wenn das aktive Main-Regelset ihn verlangt", () => {
  const result = assertMigrationCheckMatchesRuleset({
    workflowText,
    rulesets: [activeMainRuleset],
    defaultBranch: "main",
  });

  assert.deepEqual(result, {
    workflowCheckName: "Fresh Supabase migrations",
    rulesetNames: ["Require migration check"],
  });
});

test("fehlschlägt sichtbar, wenn der Regelset-Name abweicht", () => {
  const renamedRuleset = {
    ...activeMainRuleset,
    rules: [
      {
        type: "required_status_checks",
        parameters: {
          required_status_checks: [{ context: "Renamed migration check" }],
        },
      },
    ],
  };

  assert.throws(
    () =>
      assertMigrationCheckMatchesRuleset({
        workflowText,
        rulesets: [renamedRuleset],
        defaultBranch: "main",
      }),
    /nicht als Pflichtcheck eingetragen/,
  );
});

test("ignoriert inaktive Regelsets und Regelsets für andere Branches", () => {
  const inactive = { ...activeMainRuleset, enforcement: "disabled" };
  const otherBranch = {
    ...activeMainRuleset,
    conditions: {
      ref_name: { include: ["refs/heads/release"], exclude: [] },
    },
  };

  assert.throws(
    () =>
      assertMigrationCheckMatchesRuleset({
        workflowText,
        rulesets: [inactive, otherBranch],
        defaultBranch: "main",
      }),
    /kein aktives Branch-Regelset/,
  );
});

test("erkennt Standardbranch- und Wildcard-Bedingungen", () => {
  const defaultBranchRule = {
    ...activeMainRuleset,
    conditions: {
      ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] },
    },
  };
  const wildcardRule = {
    ...activeMainRuleset,
    conditions: {
      ref_name: { include: ["refs/heads/*"], exclude: [] },
    },
  };

  for (const ruleset of [defaultBranchRule, wildcardRule]) {
    assert.equal(
      assertMigrationCheckMatchesRuleset({
        workflowText,
        rulesets: [ruleset],
        defaultBranch: "main",
      }).workflowCheckName,
      "Fresh Supabase migrations",
    );
  }
});
