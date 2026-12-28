// Integration tests for InstallPlan reconcile, safe remove, argv, capability matrix.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  buildInstallPlan,
  parseArgv,
  installTeamRules,
  partitionRules,
  recordInstall,
  readManifest,
  projectManifestPath,
  migrateManifest,
  MANIFEST_SCHEMA,
  detectAgents,
  DEFAULT_AGENT_IDS,
  getCapability,
  BEGIN,
  MENTAL_MOVED,
  defaultInitSkills,
  TEAM_INIT_SKILLS,
  isHomeCwd,
} from "../bin/cli.mjs";
import { detectedAgents } from "../bin/lib/agents.mjs";
import { loadRules } from "../bin/lib/catalog.mjs";
import { hasManagedBlock } from "../bin/lib/render.mjs";

let cwd;
let home;
let prevCwd;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "balakit-plan-"));
  home = mkdtempSync(join(tmpdir(), "balakit-plan-home-"));
  prevCwd = process.cwd();
  process.chdir(cwd);
  process.env.GIT_CONFIG_GLOBAL = join(home, ".gitconfig");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  delete process.env.XDG_CONFIG_HOME;
  spawnSync("git", ["init"], { cwd, encoding: "utf8" });
});

afterEach(() => {
  process.chdir(prevCwd);
  rmSync(cwd, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

const sampleAlways = {
  name: "base",
  always: true,
  globs: "",
  description: "meta",
  body: "# Base\n\nDo the right thing.",
  raw: "---\nalwaysApply: true\n---\n# Base\n\nDo the right thing.\n",
};

const sampleScoped = {
  name: "seo-ai-search",
  always: false,
  globs: "**/*.{astro,ts}",
  description: "SEO",
  body: "# SEO\n\nShip meta tags.",
  raw: "---\nglobs: \"**/*.{astro,ts}\"\nalwaysApply: false\n---\n# SEO\n\nShip meta tags.\n",
};

const sampleTesting = {
  name: "testing",
  always: true,
  globs: "",
  description: "tests",
  body: "# Testing\n\nWrite real tests.",
  raw: "---\nalwaysApply: true\n---\n# Testing\n\nWrite real tests.\n",
};

test("buildInstallPlan user+copilot records ~/.copilot/skills surface", () => {
  const plan = buildInstallPlan({
    ruleNames: [],
    skillNames: ["dissect"],
    allRules: [sampleAlways],
    agents: ["copilot"],
    reconcile: false,
    scope: "user",
    cwd,
    home,
  });
  assert.equal(plan.scope, "user");
  assert.ok(plan.surfaces.includes("~/.copilot/skills"));
});

test("buildInstallPlan user+antigravity links skills into the shared Antigravity config folder", () => {
  const plan = buildInstallPlan({
    ruleNames: ["base"],
    skillNames: ["dissect"],
    allRules: [sampleAlways],
    agents: ["antigravity"],
    reconcile: false,
    scope: "user",
    cwd,
    home,
  });
  assert.ok(plan.surfaces.includes("~/.gemini/config/skills"));
  assert.ok(plan.surfaces.includes("~/.gemini/GEMINI.md"));
  assert.equal(plan.surfaces.includes("~/.gemini/skills"), false);
  assert.equal(plan.surfaces.includes("~/.gemini/settings.json"), false);
});

test("detectedAgents reports Antigravity only when its own folders exist under ~/.gemini", () => {
  mkdirSync(join(home, ".gemini"), { recursive: true });
  assert.equal(detectedAgents(cwd, home).includes("antigravity"), false);
  mkdirSync(join(home, ".gemini", "config"), { recursive: true });
  assert.ok(detectedAgents(cwd, home).includes("antigravity"));
});

test("buildInstallPlan user+cursor skills omit Copilot dest", () => {
  const plan = buildInstallPlan({
    ruleNames: [],
    skillNames: ["dissect"],
    allRules: [sampleAlways],
    agents: ["cursor"],
    reconcile: false,
    scope: "user",
    cwd,
    home,
  });
  assert.equal(plan.surfaces.includes("~/.copilot/skills"), false);
});

test("buildInstallPlan user scope reconciles against global manifest", () => {
  recordInstall("global", { rules: ["base"] }, { cwd, home });
  const plan = buildInstallPlan({
    ruleNames: ["testing"],
    skillNames: [],
    allRules: [sampleAlways, sampleTesting, sampleScoped],
    agents: ["cursor"],
    reconcile: true,
    scope: "user",
    cwd,
    home,
  });
  assert.equal(plan.scope, "user");
  assert.equal(plan.team.length, 0);
  assert.ok(plan.personal.some((r) => r.name === "base"));
  assert.ok(plan.personal.some((r) => r.name === "testing"));
});

test("buildInstallPlan reconciles add with existing manifest (no AGENTS shrink)", () => {
  installTeamRules([sampleAlways, sampleTesting], { cwd });
  recordInstall("project", { rules: ["base", "testing"] }, { cwd });

  const plan = buildInstallPlan({
    ruleNames: ["seo-ai-search"],
    skillNames: [],
    allRules: [sampleAlways, sampleTesting, sampleScoped],
    agents: ["cursor"],
    reconcile: true,
    cwd,
  });

  assert.ok(plan.team.some((r) => r.name === "base"));
  assert.ok(plan.team.some((r) => r.name === "testing"));
  assert.ok(plan.team.some((r) => r.name === "seo-ai-search"));

  installTeamRules(plan.team, { cwd });
  const body = readFileSync(join(cwd, "AGENTS.md"), "utf8");
  assert.match(body, /Do the right thing/);
  assert.match(body, /Write real tests/);
  assert.match(body, /\.balakit\/rules\/seo-ai-search\.md/);
  assert.match(readFileSync(join(cwd, ".balakit", "rules", "seo-ai-search.md"), "utf8"), /Ship meta tags/);
});

test("migrateManifest renames legacy rules and consolidated skills to schema v4", () => {
  const m = migrateManifest({
    schema: 3,
    rules: ["global", "testing", "release", "global"],
    skills: [
      "nlm-skill",
      "opinion",
      "unmatched-workflow",
      "generating-app-verify",
      "refreshing-app-verify",
    ],
  });
  assert.equal(m.schema, 4);
  assert.deepEqual(m.rules, ["base", "testing"]);
  assert.deepEqual(m.skills, ["notebooklm", "execute", "kit-workflows", "verify-app"]);
});

test("parseArgv rejects leftover Mental flags with moved message", () => {
  assert.throws(() => parseArgv(["init", "--personal"]), /Mental has moved/);
  assert.throws(() => parseArgv(["add", "mental"]), /Mental has moved/);
  assert.throws(() => parseArgv(["init", "--mental-tooling", "user"]), /Mental has moved/);
});

test("parseArgv treats doctor as kit health, not Mental-moved", () => {
  const a = parseArgv(["doctor"]);
  assert.equal(a.command, "doctor");
});

test("parseArgv accepts --rules-only", () => {
  const a = parseArgv(["init", "--rules-only", "-y"]);
  assert.equal(a.rulesOnly, true);
  assert.equal(a.command, "init");
});

test("parseArgv still parses add of remaining rules", () => {
  const a = parseArgv(["add", "base", "testing", "-y"]);
  assert.equal(a.command, "add");
  assert.deepEqual(a.names, ["base", "testing"]);
  assert.equal(a.yes, true);
  assert.equal(a.scope, undefined);
});

test("parseArgv rejects an unknown command with a suggestion", () => {
  assert.throws(() => parseArgv(["stauts"]), /Unknown command: stauts — did you mean `balakit status`\?/);
  assert.throws(() => parseArgv(["frobnicate"]), (e) => e.message === "Unknown command: frobnicate");
});

test("parseArgv accepts --scope user", () => {
  const a = parseArgv(["add", "base", "--scope", "user"]);
  assert.equal(a.scope, "user");
  assert.throws(() => parseArgv(["init", "--scope", "galaxy"]), /project or user/);
});

test("detectAgents falls back to default trio", () => {
  const empty = mkdtempSync(join(tmpdir(), "balakit-empty-"));
  const emptyHome = mkdtempSync(join(tmpdir(), "balakit-empty-home-"));
  try {
    const found = detectAgents(empty, emptyHome);
    assert.deepEqual(found, DEFAULT_AGENT_IDS);
  } finally {
    rmSync(empty, { recursive: true, force: true });
    rmSync(emptyHome, { recursive: true, force: true });
  }
});

test("capability records separate rules confidence from skillsShId", () => {
  const cursor = getCapability("cursor");
  assert.equal(cursor.rulesConfidence, "verified");
  assert.equal(cursor.skillsShId, "cursor");
  const aider = getCapability("aider");
  assert.equal(aider.skillsShId, null);
  assert.equal(aider.agentSkills, "unsupported");
});

test("partitionRules treats every current rule as team (no personal kit)", () => {
  const { personal, team } = partitionRules([sampleAlways, sampleScoped]);
  assert.equal(personal.length, 0);
  assert.equal(team.length, 2);
});

test("safe remove refuses wipe when manifest empty but block live", async () => {
  installTeamRules([sampleAlways], { cwd });
  assert.ok(hasManagedBlock(join(cwd, "AGENTS.md")));
  const { cmdRemove } = await import("../bin/commands/remove.mjs");
  const code = await cmdRemove({ names: ["base"], yes: true, dryRun: false });
  assert.equal(code, 1);
  assert.ok(hasManagedBlock(join(cwd, "AGENTS.md")), "block preserved");
  assert.ok(readFileSync(join(cwd, "AGENTS.md"), "utf8").includes(BEGIN));
});

test("manifest round-trip without Mental policy machinery", () => {
  recordInstall(
    "project",
    {
      rules: ["base"],
      skills: ["dissect"],
      agents: ["cursor"],
      surfaces: ["AGENTS.md"],
    },
    { cwd, home },
  );
  const m = readManifest(projectManifestPath(cwd));
  assert.equal(m.schema, MANIFEST_SCHEMA);
  assert.deepEqual(m.rules, ["base"]);
  assert.deepEqual(m.skills, ["dissect"]);
  assert.equal(m.mentalTooling ?? null, null);
  assert.equal(m.mentalDataPolicy ?? null, null);
});

test("loadRules no longer includes mental", () => {
  const rules = loadRules();
  assert.ok(rules.some((r) => r.name === "base"));
  assert.ok(!rules.some((r) => r.name === "mental"));
  assert.ok(projectManifestPath(cwd).includes(".balakit"));
});

test("MENTAL_MOVED is exported for leftover CLI surfaces", () => {
  assert.match(MENTAL_MOVED, /github\.com\/.*\/mental/);
});

test("defaultInitSkills honors --rules-only and packaged catalog", () => {
  assert.deepEqual(defaultInitSkills([{ name: "dissect" }], { rulesOnly: true }), []);
  assert.deepEqual(defaultInitSkills([{ name: "dissect" }]), ["dissect"]);
  assert.ok(TEAM_INIT_SKILLS.includes("dissect"));
  assert.ok(TEAM_INIT_SKILLS.includes("kit-workflows"));
  assert.equal(TEAM_INIT_SKILLS.includes("opinion"), false);
  assert.ok(TEAM_INIT_SKILLS.includes("verify-app"));
  assert.ok(TEAM_INIT_SKILLS.includes("pr-artifacts"));
  assert.ok(TEAM_INIT_SKILLS.includes("execute"));
  assert.ok(TEAM_INIT_SKILLS.includes("inception"));
  assert.ok(TEAM_INIT_SKILLS.includes("trl"));
});

test("isHomeCwd is true only when cwd is the home directory", () => {
  assert.equal(isHomeCwd("/home/ali", "/home/ali"), true);
  assert.equal(isHomeCwd("/tmp/project", "/home/ali"), false);
});

test("project init refuses in the home directory when HOME is a symlinked path", () => {
  const cli = fileURLToPath(new URL("../bin/cli.mjs", import.meta.url));
  const link = `${home}-link`;
  symlinkSync(home, link, "junction");
  try {
    const env = { ...process.env, HOME: link, USERPROFILE: link };
    const r = spawnSync(process.execPath, [cli, "init", "-y"], { cwd: home, env, encoding: "utf8" });
    assert.equal(r.status, 1, r.stdout);
    assert.equal(existsSync(join(home, "AGENTS.md")), false);
  } finally {
    unlinkSync(link);
  }
});

test("project init/add/remove refuse when cwd is homedir; status/doctor treat cwd=HOME as user-only", () => {
  const cli = fileURLToPath(new URL("../bin/cli.mjs", import.meta.url));
  for (const args of [
    ["init", "-y"],
    ["add", "dissect", "-y"],
    ["remove", "base", "-y"],
  ]) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: home,
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, args.join(" "));
    assert.match(`${result.stdout}${result.stderr}`, /home directory/);
  }
  assert.equal(existsSync(join(home, "AGENTS.md")), false);

  // Seed user manifest in ~/.balakit/installed.json and confirm status --json from HOME reports only user scope!
  recordInstall("global", { rules: ["base"], agents: ["codex"] }, { cwd: home, home });
  const st = spawnSync(process.execPath, [cli, "status", "--json"], {
    cwd: home,
    env: { ...process.env, HOME: home, USERPROFILE: home },
    encoding: "utf8",
  });
  assert.equal(st.status, 0);
  const parsed = JSON.parse(st.stdout);
  assert.deepEqual(parsed.scopes.map((s) => s.scope), ["user"]);
});
