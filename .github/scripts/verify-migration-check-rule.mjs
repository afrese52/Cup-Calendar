import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, "../..");
const workflowPath = path.join(
  repositoryRoot,
  ".github/workflows/fresh-supabase-migrations.yml",
);
const migrationJobId = "require-fresh-supabase-migrations";
const protectedRef = "refs/heads/main";

function parseYamlScalar(value) {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return JSON.parse(trimmed);
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  return trimmed.replace(/\s+#.*$/, "").trim();
}

export function getMigrationCheckName(workflowText) {
  const lines = workflowText.split(/\r?\n/);
  const jobIndex = lines.findIndex((line) => line === `  ${migrationJobId}:`);
  if (jobIndex === -1) {
    throw new Error(
      `Der Workflow enthält den erwarteten Aggregat-Job "${migrationJobId}" nicht.`,
    );
  }

  const nextJobIndex = lines.findIndex(
    (line, index) => index > jobIndex && /^  [A-Za-z0-9_-]+:\s*$/.test(line),
  );
  const jobLines = lines.slice(
    jobIndex + 1,
    nextJobIndex === -1 ? lines.length : nextJobIndex,
  );
  const nameLine = jobLines.find((line) => /^    name:\s*/.test(line));
  if (!nameLine) {
    throw new Error(
      `Der Aggregat-Job "${migrationJobId}" besitzt keinen expliziten Check-Namen.`,
    );
  }

  return parseYamlScalar(nameLine.replace(/^    name:\s*/, ""));
}

function patternMatchesRef(pattern, ref, defaultBranch) {
  if (pattern === "~ALL") return true;
  if (pattern === "~DEFAULT_BRANCH") {
    return ref === `refs/heads/${defaultBranch}`;
  }

  const escapedPattern = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replaceAll("*", ".*")
    .replaceAll("?", ".");
  return new RegExp(`^${escapedPattern}$`).test(ref);
}

function rulesetAppliesToRef(ruleset, ref, defaultBranch) {
  if (ruleset.target !== "branch" || ruleset.enforcement !== "active") {
    return false;
  }

  const include = ruleset.conditions?.ref_name?.include;
  const exclude = ruleset.conditions?.ref_name?.exclude ?? [];
  const included =
    !Array.isArray(include) ||
    include.length === 0 ||
    include.some((pattern) => patternMatchesRef(pattern, ref, defaultBranch));
  const excluded = exclude.some((pattern) =>
    patternMatchesRef(pattern, ref, defaultBranch),
  );
  return included && !excluded;
}

export function assertMigrationCheckMatchesRuleset({
  workflowText,
  rulesets,
  defaultBranch,
}) {
  const workflowCheckName = getMigrationCheckName(workflowText);
  const applicableRulesets = rulesets.filter((ruleset) =>
    rulesetAppliesToRef(ruleset, protectedRef, defaultBranch),
  );

  if (applicableRulesets.length === 0) {
    throw new Error(
      `Für ${protectedRef} wurde kein aktives Branch-Regelset gefunden.`,
    );
  }

  const requiredContexts = applicableRulesets.flatMap((ruleset) =>
    (ruleset.rules ?? [])
      .filter((rule) => rule.type === "required_status_checks")
      .flatMap((rule) => rule.parameters?.required_status_checks ?? [])
      .map((check) => check.context),
  );

  if (!requiredContexts.includes(workflowCheckName)) {
    const rulesetNames = applicableRulesets.map((ruleset) => ruleset.name);
    throw new Error(
      [
        `Der Workflow-Check "${workflowCheckName}" ist im aktiven Regelset für ${protectedRef} nicht als Pflichtcheck eingetragen.`,
        `Regelsets: ${rulesetNames.join(", ") || "(ohne Namen)"}.`,
        `Erforderliche Checks: ${requiredContexts.join(", ") || "(keine)"}.`,
      ].join("\n"),
    );
  }

  return {
    workflowCheckName,
    rulesetNames: applicableRulesets.map((ruleset) => ruleset.name),
  };
}

async function fetchJson(url) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  const response = await fetch(url, { headers });
  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(
      `GitHub API ${response.status} bei ${url}: ${responseText || response.statusText}`,
    );
  }
  return JSON.parse(responseText);
}

async function verifyLiveRuleset() {
  const repository = process.env.GITHUB_REPOSITORY;
  if (!repository || !/^[^/]+\/[^/]+$/.test(repository)) {
    throw new Error("GITHUB_REPOSITORY fehlt oder ist ungültig.");
  }

  const apiBase = (
    process.env.GITHUB_API_URL || "https://api.github.com"
  ).replace(/\/+$/, "");
  const repositoryPath = repository
    .split("/")
    .map(encodeURIComponent)
    .join("/");
  const repositoryUrl = `${apiBase}/repos/${repositoryPath}`;
  const [repositoryInfo, rulesetSummaries, workflowText] = await Promise.all([
    fetchJson(repositoryUrl),
    fetchJson(`${repositoryUrl}/rulesets?per_page=100`),
    readFile(workflowPath, "utf8"),
  ]);

  const activeBranchRulesets = rulesetSummaries.filter(
    (ruleset) =>
      ruleset.target === "branch" && ruleset.enforcement === "active",
  );
  const detailedRulesets = await Promise.all(
    activeBranchRulesets.map((ruleset) =>
      fetchJson(`${repositoryUrl}/rulesets/${encodeURIComponent(ruleset.id)}`),
    ),
  );
  const result = assertMigrationCheckMatchesRuleset({
    workflowText,
    rulesets: detailedRulesets,
    defaultBranch: repositoryInfo.default_branch,
  });

  console.log(
    `Der Workflow-Check "${result.workflowCheckName}" ist im aktiven Regelset für ${protectedRef} als Pflichtcheck eingetragen (${result.rulesetNames.join(", ")}).`,
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  verifyLiveRuleset().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
