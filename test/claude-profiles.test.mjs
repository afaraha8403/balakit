// Integration tests for multi-profile Claude Code discovery, persistence, sync,
// 0-byte skill repair, and duplicate always-on rule pruning.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  resolveClaudeConfigDirs,
  discoverClaudeProfileDirs,
  formatHomePath,
} from "../bin/lib/claude-profiles.mjs";
import { buildInstallPlan, runInstallPlan } from "../bin/lib/install.mjs";
import { loadRules } from "../bin/lib/catalog.mjs";
import { readManifest, globalManifestPath } from "../bin/lib/manifest.mjs";
import { doctorReport, cmdDoctor } from "../bin/commands/status.mjs";
import { removePersonalRules } from "../bin/lib/rules-install.mjs";
import { removeSkills } from "../bin/lib/skills-install.mjs";
import { parseArgv } from "../bin/lib/args.mjs";
import { hasManagedBlock } from "../bin/lib/render.mjs";

let home;
let cwd;
let externalProfile;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "balakit-claude-home-"));
  cwd = mkdtempSync(join(tmpdir(), "balakit-claude-cwd-"));
  externalProfile = mkdtempSync(join(tmpdir(), "balakit-claude-ext-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
  rmSync(externalProfile, { recursive: true, force: true });
});

test("resolveClaudeConfigDirs discovers ~/.claude-profiles/*, ~/.claude-* siblings, CLAUDE_CONFIG_DIR, and dedupes", () => {
  const personalCode = join(home, ".claude-profiles", "Personal", "claude-code");
  const directProfile = join(home, ".claude-profiles", "Direct");
  const workSibling = join(home, ".claude-work");
  const ignoredPlugin = join(home, ".claude-plugin");
  const ignoredEmpty = join(home, ".claude-empty");

  mkdirSync(personalCode, { recursive: true });
  mkdirSync(directProfile, { recursive: true });
  writeFileSync(join(directProfile, "settings.json"), "{}\n");
  mkdirSync(workSibling, { recursive: true });
  writeFileSync(join(workSibling, "CLAUDE.md"), "# work\n");
  mkdirSync(ignoredPlugin, { recursive: true });
  writeFileSync(join(ignoredPlugin, "settings.json"), "{}\n");
  mkdirSync(ignoredEmpty, { recursive: true });

  const discovered = discoverClaudeProfileDirs(home);
  assert.equal(discovered.length, 3);
  assert.ok(discovered.includes(personalCode));
  assert.ok(discovered.includes(directProfile));
  assert.ok(discovered.includes(workSibling));

  const resolved = resolveClaudeConfigDirs({
    home,
    env: { CLAUDE_CONFIG_DIR: externalProfile },
    extraDirs: [join(home, ".claude"), externalProfile],
  });
  const displays = resolved.map((p) => p.display);
  assert.equal(displays[0], "~/.claude");
  assert.ok(displays.includes("~/.claude-profiles/Personal/claude-code"));
  assert.ok(displays.includes("~/.claude-profiles/Direct"));
  assert.ok(displays.includes("~/.claude-work"));
  assert.ok(displays.includes(formatHomePath(externalProfile, home)));
  // Deduped: default + 3 discovered + 1 external = 5 total.
  assert.equal(resolved.length, 5);
});

test("user-scope install fans out CLAUDE.md + skills across profiles, repairs 0-byte stubs, prunes rule dupes, and persists profiles", async () => {
  const personalCode = join(home, ".claude-profiles", "Personal", "claude-code");
  mkdirSync(join(personalCode, "skills"), { recursive: true });
  mkdirSync(join(personalCode, "rules"), { recursive: true });
  mkdirSync(join(home, ".claude", "rules"), { recursive: true });

  // Seed broken 0-byte skill stub + retired 0-byte stub + stale always-on rule dupes + custom user rule.
  writeFileSync(join(personalCode, "skills", "dissect"), "");
  writeFileSync(join(personalCode, "skills", "nlm-skill"), "");
  writeFileSync(
    join(personalCode, "rules", "base.md"),
    "# Base Rules\n\n## The Meta-Principle\nStale old copy.\n",
  );
  writeFileSync(
    join(home, ".claude", "rules", "testing.md"),
    "# Testing\n\nEvery test must earn its place by preventing a bug.\n",
  );
  writeFileSync(
    join(personalCode, "rules", "my-custom.md"),
    "# My Custom Personal Rule\nKeep me.\n",
  );

  const allRules = loadRules();
  const plan = buildInstallPlan({
    ruleNames: ["base", "testing"],
    skillNames: ["dissect", "pr-artifacts"],
    allRules,
    agents: ["claude-code"],
    cwd,
    home,
    env: { CLAUDE_CONFIG_DIR: externalProfile },
    scope: "user",
    replaceSelection: true,
    replaceAgents: true,
  });

  const res = await runInstallPlan(plan, { yes: true, review: false });
  assert.equal(res.ok, true);

  // All 3 Claude profiles received CLAUDE.md managed blocks and valid skill links.
  for (const dir of [join(home, ".claude"), personalCode, externalProfile]) {
    assert.ok(hasManagedBlock(join(dir, "CLAUDE.md")), `Missing CLAUDE.md block in ${dir}`);
    assert.match(readFileSync(join(dir, "CLAUDE.md"), "utf8"), /GitHub PR Artifacts/);
    assert.ok(existsSync(join(dir, "skills", "dissect", "SKILL.md")), `Missing dissect skill in ${dir}`);
    assert.ok(existsSync(join(dir, "skills", "pr-artifacts", "SKILL.md")), `Missing pr-artifacts skill in ${dir}`);
  }

  // Retired 0-byte stub and stale duplicate kit rules were pruned; custom user rule stayed.
  assert.equal(existsSync(join(personalCode, "skills", "nlm-skill")), false);
  assert.equal(existsSync(join(personalCode, "rules", "base.md")), false);
  assert.equal(existsSync(join(home, ".claude", "rules", "testing.md")), false);
  assert.equal(existsSync(join(personalCode, "rules", "my-custom.md")), true);

  // Persisted extra profiles in ~/.balakit/installed.json so later runs without CLAUDE_CONFIG_DIR keep them synced.
  const manifest = readManifest(globalManifestPath(home));
  assert.ok(manifest.claudeProfiles?.includes("~/.claude-profiles/Personal/claude-code"));
  assert.ok(manifest.claudeProfiles?.includes(formatHomePath(externalProfile, home)));

  // Doctor reports healthy even with empty env (uses persisted claudeProfiles + auto-discovery).
  const healthy = doctorReport({ cwd, home, env: {} });
  assert.deepEqual(healthy.issues, []);

  // Break the external profile's skill + add a brand-new profile -> doctor catches both, doctor --fix repairs both.
  rmSync(join(externalProfile, "skills", "pr-artifacts"), { recursive: true, force: true });
  const thirdProfile = join(home, ".claude-profiles", "Work", "claude-code");
  mkdirSync(thirdProfile, { recursive: true });
  const drifted = doctorReport({ cwd, home, env: {} });
  assert.ok(drifted.issues.length >= 2, `Expected missing block & skill issues, got: ${drifted.issues.join("; ")}`);

  const code = await cmdDoctor({ cwd, home, env: {}, fix: true, json: true, scope: "user" });
  assert.equal(code, 0);
  assert.ok(hasManagedBlock(join(thirdProfile, "CLAUDE.md")));
  assert.ok(existsSync(join(thirdProfile, "skills", "pr-artifacts", "SKILL.md")));
  assert.ok(existsSync(join(externalProfile, "skills", "pr-artifacts", "SKILL.md")));

  // Clean removal clears all profiles.
  removePersonalRules(allRules.filter((r) => ["base", "testing"].includes(r.name)), [], {
    home,
    env: {},
    savedClaudeDirs: readManifest(globalManifestPath(home)).claudeProfiles ?? [],
  });
  removeSkills(["dissect", "pr-artifacts"], {
    scope: "user",
    cwd,
    home,
    env: {},
    savedClaudeDirs: readManifest(globalManifestPath(home)).claudeProfiles ?? [],
  });
  for (const dir of [join(home, ".claude"), personalCode, externalProfile, thirdProfile]) {
    assert.equal(hasManagedBlock(join(dir, "CLAUDE.md")), false, `Block left in ${dir}`);
    assert.equal(existsSync(join(dir, "skills", "pr-artifacts")), false, `Skill left in ${dir}`);
  }
});

test("parseArgv accepts repeatable and comma-separated --claude-dir", () => {
  const a = parseArgv([
    "init",
    "--scope",
    "user",
    "--claude-dir",
    "~/.claude-work",
    "--claude-dir",
    "/tmp/a,/tmp/b",
    "-y",
  ]);
  assert.deepEqual(a.claudeDirs, ["~/.claude-work", "/tmp/a", "/tmp/b"]);
  assert.throws(() => parseArgv(["init", "--claude-dir"]), /requires a path/);
});
