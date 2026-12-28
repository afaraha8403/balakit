/**
 * Compare what a manifest says balakit installed with what is on disk,
 * plus reverse disk → manifest checks for retired/leftover artifacts and
 * cross-scope duplicates.
 * Shared by `doctor` (health, exit code) and `status` (inventory).
 */
import { existsSync, lstatSync, readFileSync, readdirSync, statSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { CMD, RETIRED_RULES, RETIRED_SKILLS, RETIRED_PLUGINS } from "./pkg.mjs";
import { loadRules } from "./catalog.mjs";
import { renderRulesBlock, readManagedBlock } from "./render.mjs";
import {
  rulesByNames,
  sha256,
  userBlockTargets,
  resolveRuleTargets,
  findDuplicateUserClaudeRules,
  removeKitFile,
  retiredRuleGuard,
} from "./rules-install.mjs";
import { readManifest, projectManifestPath, globalManifestPath, isCorruptManifest, emptyManifest, guardFor } from "./manifest.mjs";
import {
  allSkillLinkTargets,
  missingSkillLinksForAgents,
  treeSha256,
  hasLegacySkillsLock,
  removeSkills,
} from "./skills-install.mjs";
import { sameResolvedPath } from "./entry.mjs";
import { verifyUserHarnessConfigs } from "./mcp.mjs";

/**
 * One check result.
 * @typedef {{ level: "issue"|"warn", text: string }} Finding
 *
 * @typedef {{
 *   scope: "project"|"user",
 *   manifest: import("./manifest.mjs").Manifest,
 *   findings: Finding[],
 *   skills: { present: string[], missing: string[] },
 *   brokenLinks: string[],
 *   retiredOnDisk: string[],
 * }} ScopeReport
 */

function isDanglingLink(p) {
  try {
    if (!lstatSync(p).isSymbolicLink()) return false;
  } catch {
    return false;
  }
  try {
    statSync(p);
    return false;
  } catch {
    return true;
  }
}

/**
 * True when a skill resolves in `.agents/skills` AND across every active
 * agent's expected link folder.
 */
function skillHealthy(root, scope, name, agentIds, where) {
  const canonicalOk = existsSync(join(root, ".agents", "skills", name, "SKILL.md"));
  if (!canonicalOk) {
    const anyFallback = allSkillLinkTargets(scope, where).some((t) =>
      existsSync(join(t.abs, name, "SKILL.md")),
    );
    if (!anyFallback) return false;
  }
  if (agentIds?.length) {
    const missingLinks = missingSkillLinksForAgents([name], agentIds, scope, where);
    if (missingLinks.length) return false;
  }
  return true;
}

/**
 * Delete dangling tool-folder links for the given skills (or all entries when
 * `names` is omitted).
 * @param {string[]|null} names
 * @param {"project"|"user"} scope
 * @param {{ cwd?: string, home?: string, env?: NodeJS.ProcessEnv, claudeDirs?: string[], savedClaudeDirs?: string[] }} [where]
 * @returns {string[]} Links removed.
 */
export function pruneDanglingSkillLinks(
  names,
  scope,
  { cwd = process.cwd(), home = homedir(), env, claudeDirs = [], savedClaudeDirs = [] } = {},
) {
  const removed = [];
  for (const target of allSkillLinkTargets(scope, { cwd, home, env, claudeDirs, savedClaudeDirs })) {
    if (!existsSync(target.abs)) continue;
    const candidates = names?.length ? names : readdirSync(target.abs);
    for (const name of candidates) {
      const link = join(target.abs, name);
      if (isDanglingLink(link)) {
        rmSync(link, { force: true });
        removed.push(`${target.key}/${name}`);
      }
    }
  }
  return removed;
}

/**
 * Scan disk for retired kit skills, rules, or plugins that survived an earlier
 * version. Asks the same ownership check that `update` uses, so a file of the
 * user's own under a retired name is never reported.
 */
export function findRetiredArtifacts(
  scope,
  { cwd = process.cwd(), home = homedir(), env, claudeDirs = [], savedClaudeDirs = [] } = {},
) {
  const guard = guardFor(readManifest(scope === "user" ? globalManifestPath(home) : projectManifestPath(cwd)));
  const retired = removeSkills([...RETIRED_SKILLS], {
    scope,
    cwd,
    home,
    env,
    claudeDirs,
    savedClaudeDirs,
    dryRun: true,
    guard,
  }).removed;

  for (const rule of RETIRED_RULES) {
    if (rule === "mental") continue;
    const candidates =
      scope === "user"
        ? [[join(home, ".cursor", "rules", `${rule}.mdc`), `~/.cursor/rules/${rule}.mdc`]]
        : [
            [join(cwd, ".cursor", "rules", `${rule}.mdc`), `.cursor/rules/${rule}.mdc`],
            [join(cwd, ".claude", "rules", `${rule}.md`), `.claude/rules/${rule}.md`],
            [
              join(cwd, ".github", "instructions", `${rule}.instructions.md`),
              `.github/instructions/${rule}.instructions.md`,
            ],
          ];
    for (const [abs, shown] of candidates) {
      if (removeKitFile(abs, shown, retiredRuleGuard(rule, guard), { dryRun: true })) retired.push(shown);
    }
  }

  if (scope === "user") {
    for (const plugin of RETIRED_PLUGINS) {
      const target = join(home, ".cursor", "plugins", "local", plugin);
      if (existsSync(target)) retired.push(`~/.cursor/plugins/local/${plugin}`);
    }
  }

  return [...new Set(retired)];
}

/**
 * Check one scope against disk.
 * @param {"project"|"user"} scope
 * @param {{ cwd?: string, home?: string }} [where]
 * @returns {ScopeReport}
 */
export function verifyScope(
  scope,
  { cwd = process.cwd(), home = homedir(), env, claudeDirs = [] } = {},
) {
  if (scope === "project" && sameResolvedPath(resolve(cwd), resolve(home))) {
    return {
      scope,
      manifest: emptyManifest(),
      findings: [],
      skills: { present: [], missing: [] },
      brokenLinks: [],
      retiredOnDisk: [],
    };
  }

  const root = scope === "user" ? home : cwd;
  const prefix = scope === "user" ? "~/" : "";
  const manifest = readManifest(scope === "user" ? globalManifestPath(home) : projectManifestPath(cwd));
  const findings = [];
  const issue = (text) => findings.push({ level: "issue", text });
  const warn = (text) => findings.push({ level: "warn", text });
  const label = scope === "user" ? "User" : "Project";

  if (isCorruptManifest(manifest)) {
    issue(`${label} manifest is corrupt (${prefix}.balakit/installed.json) — fix or delete it, then run \`npx ${CMD}@latest doctor --fix\`.`);
  }

  const savedClaudeDirs = manifest.claudeProfiles ?? [];
  const claudeOpts = { env, claudeDirs, savedClaudeDirs };
  const ruleNames = manifest.rules.filter((n) => n !== "mental");
  const allBlockCandidates =
    scope === "user"
      ? userBlockTargets(home, claudeOpts).map(([, abs, key]) => [key, abs])
      : [
          ["AGENTS.md", join(cwd, "AGENTS.md")],
          ["CLAUDE.md", join(cwd, "CLAUDE.md")],
        ];

  const liveBlocks = allBlockCandidates
    .map(([key, abs]) => [key, readManagedBlock(abs)])
    .filter(([, b]) => b !== null);
  const editedBlocks = liveBlocks.filter(([, b]) => b.state === "edited").map(([k]) => k);
  const orphanBlocks = liveBlocks.filter(([, b]) => b.state !== "edited").map(([k]) => k);
  if (editedBlocks.length) {
    warn(
      `You edited the balakit block in ${editedBlocks.join(", ")}. balakit keeps your version, and the block gets no rule changes. To get them, move your text outside the markers and run \`npx ${CMD}@latest update --force\` (your file is saved as .bak).`,
    );
  }

  if (orphanBlocks.length && !ruleNames.length && !isCorruptManifest(manifest)) {
    issue(`Live balakit block in ${orphanBlocks.join(", ")} but the ${scope} manifest lists no rules.`);
  }

  if (ruleNames.length) {
    const resolvedTargets = resolveRuleTargets({
      scope,
      agents: manifest.agents.length ? manifest.agents : undefined,
      cwd,
      home,
      ...claudeOpts,
      surfaces: manifest.surfaces,
    });
    const expectedBlockMap = new Map();
    if (manifest.surfaces.length) {
      for (const [key, abs] of allBlockCandidates) {
        if (manifest.surfaces.includes(key)) expectedBlockMap.set(key, abs);
      }
    }
    // Also check any newly discovered Claude Code profiles when claude-code is active.
    if (scope === "user" && (!manifest.agents.length || manifest.agents.includes("claude-code"))) {
      for (const b of resolvedTargets.blocks) {
        if (b.tools.includes("claude-code")) expectedBlockMap.set(b.key, b.abs);
      }
    }
    if (!expectedBlockMap.size) {
      for (const b of resolvedTargets.blocks) expectedBlockMap.set(b.key, b.abs);
    }

    const expectedText = renderRulesBlock(rulesByNames(loadRules(), ruleNames), {
      consumer: true,
      scopedPointer: (r) => `${prefix}.balakit/rules/${r.name}.md`,
    });

    for (const [shown, abs] of expectedBlockMap.entries()) {
      const b = readManagedBlock(abs);
      if (b === null) {
        issue(`${shown} has no balakit block, but the manifest lists rules (${ruleNames.join(", ")}).`);
      } else if (b.state !== "edited" && b.body !== expectedText.trim()) {
        const copy = b.state === "unsealed" ? " It saves a .bak copy of your file first." : "";
        warn(`${shown} block was written by another balakit version. \`npx ${CMD}@latest update\` rewrites it.${copy}`);
      }
    }
  }

  for (const [key, hash] of Object.entries(manifest.files)) {
    // A deselected skill keeps its hash so `remove` still protects the folder, which another tool may own now.
    const skill = key.match(/^(?:~\/)?\.agents\/skills\/([^/]+)$/)?.[1];
    if (skill && !manifest.skills.includes(skill)) continue;
    const target = key.startsWith("~/") ? join(home, key.slice(2)) : join(cwd, key);
    if (!existsSync(target)) {
      issue(`Missing ${key}. \`npx ${CMD}@latest doctor --fix\` or \`update\` restores it.`);
      continue;
    }
    const st = statSync(target);
    const actual = st.isDirectory() ? treeSha256(target) : sha256(readFileSync(target, "utf8"));
    if (actual !== hash) {
      warn(`You changed ${key}; balakit will keep your copy unless you pass --force.`);
    }
  }

  const present = [];
  const missing = [];
  const where = { cwd, home, ...claudeOpts };
  for (const name of manifest.skills.filter((s) => s !== "mental")) {
    (skillHealthy(root, scope, name, manifest.agents, where) ? present : missing).push(name);
  }
  if (missing.length) {
    issue(
      `${missing.length} recorded skill(s) missing or unlinked in ${prefix}.agents/skills: ${missing.join(", ")}. \`npx ${CMD}@latest doctor --fix\` or \`update\` restores them.`,
    );
  }

  const brokenLinks = [];
  for (const target of allSkillLinkTargets(scope, where)) {
    if (!existsSync(target.abs)) continue;
    for (const entry of readdirSync(target.abs)) {
      if (isDanglingLink(join(target.abs, entry))) brokenLinks.push(`${target.key}/${entry}`);
    }
  }
  if (brokenLinks.length) {
    issue(`Broken skill link(s): ${brokenLinks.join(", ")}. \`npx ${CMD}@latest doctor --fix\` cleans and relinks them.`);
  }

  const retiredOnDisk = findRetiredArtifacts(scope, where);
  if (retiredOnDisk.length) {
    issue(
      `Retired kit artifact(s) still on disk: ${retiredOnDisk.join(", ")}. Run \`npx ${CMD}@latest doctor --fix\` or \`update\` to prune them.`,
    );
  }

  if (scope === "user") {
    const dupClaudeRules = findDuplicateUserClaudeRules(home, claudeOpts);
    if (dupClaudeRules.length) {
      warn(
        `Duplicate BalaKit rule file(s) under Claude rules/ alongside CLAUDE.md: ${dupClaudeRules.map((d) => d.key).join(", ")}. Run \`npx ${CMD}@latest doctor --fix\` to remove duplicates.`,
      );
    }
  }

  if (hasLegacySkillsLock(scope, where)) {
    warn(
      `Legacy skills-lock.json in ${scope} scope still contains machine-local balakit paths. Run \`npx ${CMD}@latest doctor --fix\` or \`update\` to scrub it.`,
    );
  }

  if (scope === "user") {
    findings.push(...verifyUserHarnessConfigs({ surfaces: manifest.surfaces, home, cmd: CMD }));
  }

  return { scope, manifest, findings, skills: { present, missing }, brokenLinks, retiredOnDisk };
}
