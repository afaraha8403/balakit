#!/usr/bin/env node
/**
 * Offline-first deterministic git workspace audit for the `git-hygiene` skill.
 *
 * Inspects worktrees, local branches, stashes, wedged git states, and local
 * default-branch drift. Never deletes, prunes, or modifies git state.
 *
 * Usage:
 *   node audit.mjs [--json] [--hook] [--hook-format plain|cursor|copilot|antigravity] [--event start|end]
 *                  [--cwd <dir>] [--config <path>] [--age-hours <n>] [--fetch]
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Default configuration when no user or repository config file exists. */
export const DEFAULT_CONFIG = Object.freeze({
  version: 1,
  reminders: "manual",
  action: "confirm",
  ageHours: 0,
  stashAgeDays: 7,
  protectedBranches: ["main", "master", "staging", "develop"],
  longRunningBranches: ["wip/*"],
  branchNaming: [],
  allowDirectCommits: false,
  harnessManaged: "flag-only",
  harnessPathMarkers: [
    "/.claude/worktrees/",
    "/.cursor/worktrees/",
    "/.t3/worktrees/",
    "/.t3-worktrees/",
    "/t3-worktrees/",
    "/.codex/worktrees/",
    "/.antigravity/worktrees/",
  ],
  checks: {
    worktrees: true,
    branches: true,
    stashes: true,
    wedged: true,
    drift: true,
  },
});

const VALID_REMINDERS = new Set(["off", "manual", "start", "end", "both"]);
const VALID_ACTIONS = new Set(["report-only", "confirm", "auto-prune-dead"]);
const VALID_HARNESS_MODES = new Set(["flag-only", "allow-confirm-if-stale"]);
const STALE_LOCK_MS = 10 * 60 * 1000;

/**
 * Run a git command safely without invoking a shell.
 * @param {string} cwd
 * @param {string[]} args
 * @returns {{ ok: boolean, stdout: string, stderr: string }}
 */
function runGit(cwd, args) {
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    return { ok: true, stdout, stderr: "" };
  } catch (err) {
    return {
      ok: false,
      stdout: typeof err?.stdout === "string" ? err.stdout : "",
      stderr: typeof err?.stderr === "string" ? err.stderr : "",
    };
  }
}

/**
 * Resolve a filesystem path to a canonical forward-slash form for matching.
 * @param {string} targetPath
 */
function canonicalPath(targetPath) {
  try {
    return realpathSync(targetPath);
  } catch {
    return resolve(targetPath);
  }
}

/**
 * Convert path separators to forward slashes and ensure trailing slash for marker checks.
 * @param {string} targetPath
 */
function normalizeSlashes(targetPath) {
  const normalized = targetPath.replace(/\\/g, "/");
  return normalized.endsWith("/") ? normalized : `${normalized}/`;
}

/**
 * Safely parse a JSON file, returning null on missing or invalid JSON.
 * @param {string} filePath
 * @returns {{ data: Record<string, unknown> | null, error: string | null }}
 */
function readJsonConfig(filePath) {
  if (!filePath || !existsSync(filePath)) return { data: null, error: null };
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { data: null, error: `${filePath}: config root must be a JSON object` };
    }
    return { data: raw, error: null };
  } catch (err) {
    return { data: null, error: `${filePath}: ${err.message}` };
  }
}

/**
 * Merge one partial config layer onto a base config.
 * @param {typeof DEFAULT_CONFIG} base
 * @param {Record<string, unknown>} layer
 */
function mergeConfigLayer(base, layer) {
  const next = {
    ...base,
    protectedBranches: [...base.protectedBranches],
    longRunningBranches: [...base.longRunningBranches],
    branchNaming: [...base.branchNaming],
    harnessPathMarkers: [...base.harnessPathMarkers],
    checks: { ...base.checks },
  };
  if (typeof layer.reminders === "string" && VALID_REMINDERS.has(layer.reminders)) {
    next.reminders = layer.reminders;
  }
  if (typeof layer.action === "string" && VALID_ACTIONS.has(layer.action)) {
    next.action = layer.action;
  }
  if (typeof layer.ageHours === "number" && Number.isFinite(layer.ageHours) && layer.ageHours >= 0) {
    next.ageHours = layer.ageHours;
  }
  if (
    typeof layer.stashAgeDays === "number" &&
    Number.isFinite(layer.stashAgeDays) &&
    layer.stashAgeDays >= 0
  ) {
    next.stashAgeDays = layer.stashAgeDays;
  }
  if (typeof layer.harnessManaged === "string" && VALID_HARNESS_MODES.has(layer.harnessManaged)) {
    next.harnessManaged = layer.harnessManaged;
  }
  if (Array.isArray(layer.protectedBranches)) {
    const valid = layer.protectedBranches.filter((b) => typeof b === "string" && b.trim().length > 0);
    next.protectedBranches = [...new Set([...next.protectedBranches, ...valid])];
  }
  if (Array.isArray(layer.longRunningBranches)) {
    const valid = layer.longRunningBranches.filter((b) => typeof b === "string" && b.trim().length > 0);
    next.longRunningBranches = [...new Set([...next.longRunningBranches, ...valid])];
  }
  if (Array.isArray(layer.branchNaming)) {
    next.branchNaming = layer.branchNaming.filter((b) => typeof b === "string" && b.trim().length > 0);
  }
  if (typeof layer.allowDirectCommits === "boolean") {
    next.allowDirectCommits = layer.allowDirectCommits;
  }
  if (Array.isArray(layer.harnessPathMarkers)) {
    const valid = layer.harnessPathMarkers.filter((m) => typeof m === "string" && m.trim().length > 0);
    next.harnessPathMarkers = [...new Set([...next.harnessPathMarkers, ...valid])];
  }
  if (layer.checks && typeof layer.checks === "object" && !Array.isArray(layer.checks)) {
    for (const key of Object.keys(next.checks)) {
      if (typeof layer.checks[key] === "boolean") {
        next.checks[key] = layer.checks[key];
      }
    }
  }
  return next;
}

/**
 * Return the default user-level config path (`~/.balakit/git-hygiene.json`).
 */
export function defaultUserConfigPath() {
  return process.env.BALAKIT_GIT_HYGIENE_CONFIG || join(homedir(), ".balakit", "git-hygiene.json");
}

/**
 * Load the repository config over optional user-level defaults.
 * `configured` is true only when this repository has its own file: answers for
 * one repository never stand in for the interview of another.
 * @param {string | null} repoRoot
 * @param {string | null} [explicitConfigPath]
 * @param {string | null} [mainRoot] Main worktree, read when a linked worktree has no config of its own.
 */
export function loadConfig(repoRoot, explicitConfigPath = null, mainRoot = null) {
  let config = mergeConfigLayer(DEFAULT_CONFIG, {});
  const configSources = [];
  const configErrors = [];
  let configured = false;

  const userPath = explicitConfigPath || defaultUserConfigPath();
  const userLoaded = readJsonConfig(userPath);
  if (userLoaded.error) configErrors.push(userLoaded.error);
  if (userLoaded.data) {
    config = mergeConfigLayer(config, userLoaded.data);
    configSources.push(userPath);
    configured = Boolean(explicitConfigPath);
  }

  if (repoRoot && !explicitConfigPath) {
    const candidates = [repoRoot, mainRoot].filter(Boolean).map((root) => join(root, ".balakit", "git-hygiene.json"));
    const repoPath = candidates.find((file) => existsSync(file)) ?? candidates[0];
    const repoLoaded = readJsonConfig(repoPath);
    if (repoLoaded.error) configErrors.push(repoLoaded.error);
    if (repoLoaded.data) {
      config = mergeConfigLayer(config, repoLoaded.data);
      configSources.push(repoPath);
      configured = true;
    }
  }

  return {
    config,
    configured,
    configSources,
    configErrors,
  };
}

/**
 * Detect whether a branch name matches a protected exact name or `*` glob pattern.
 * @param {string} branchName
 * @param {string[]} patterns
 */
export function isProtectedBranch(branchName, patterns) {
  for (const pattern of patterns) {
    if (pattern === branchName) return true;
    if (pattern.includes("*")) {
      const escaped = pattern
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*");
      if (new RegExp(`^${escaped}$`).test(branchName)) return true;
    }
  }
  return false;
}

/**
 * Identify whether a worktree path belongs to a known AI harness worktree directory.
 * @param {string} worktreePath
 * @param {string[]} [markers]
 * @returns {string | null}
 */
export function detectHarnessOwner(worktreePath, markers = DEFAULT_CONFIG.harnessPathMarkers) {
  const norm = normalizeSlashes(worktreePath).toLowerCase();
  if (norm.includes("/.claude/worktrees/")) return "claude-code";
  if (norm.includes("/.cursor/worktrees/")) return "cursor";
  if (
    norm.includes("/.t3/worktrees/") ||
    norm.includes("/.t3-worktrees/") ||
    norm.includes("/t3-worktrees/")
  ) {
    return "t3-code";
  }
  if (norm.includes("/.codex/worktrees/")) return "codex";
  if (norm.includes("/.antigravity/worktrees/")) return "antigravity";

  for (const marker of markers) {
    const normalizedMarker = marker.replace(/\\/g, "/").toLowerCase();
    if (normalizedMarker && norm.includes(normalizedMarker)) return "harness";
  }
  return null;
}

/**
 * Parse output of `git worktree list --porcelain` into structured records.
 * @param {string} stdout
 */
export function parseWorktreePorcelain(stdout) {
  const records = [];
  const blocks = stdout.trim().split(/\r?\n\r?\n+/);
  for (const block of blocks) {
    if (!block.trim()) continue;
    const rec = {
      path: "",
      head: null,
      branch: null,
      detached: false,
      bare: false,
      locked: false,
      prunable: false,
      prunableReason: null,
    };
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) rec.path = line.slice("worktree ".length).trim();
      else if (line.startsWith("HEAD ")) rec.head = line.slice("HEAD ".length).trim();
      else if (line.startsWith("branch ")) {
        rec.branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
      } else if (line === "detached") rec.detached = true;
      else if (line === "bare") rec.bare = true;
      else if (line === "locked" || line.startsWith("locked ")) rec.locked = true;
      else if (line === "prunable" || line.startsWith("prunable ")) {
        rec.prunable = true;
        rec.prunableReason = line.slice("prunable".length).trim() || "directory missing";
      }
    }
    if (rec.path) records.push(rec);
  }
  return records;
}

/**
 * Detect the repository's default branch without making network calls.
 * @param {string} repoRoot
 * @param {string | null} currentBranch
 */
function detectDefaultBranch(repoRoot, currentBranch) {
  const sym = runGit(repoRoot, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (sym.ok && sym.stdout.trim()) {
    return sym.stdout.trim().replace(/^refs\/remotes\/origin\//, "");
  }
  for (const candidate of ["main", "master"]) {
    if (runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${candidate}`]).ok) {
      return candidate;
    }
  }
  return currentBranch;
}

/**
 * Return the best merge target ref (`origin/<default>` when available, else `<default>`).
 * @param {string} repoRoot
 * @param {string | null} defaultBranch
 */
function resolveMergeBaseRef(repoRoot, defaultBranch) {
  if (!defaultBranch) return null;
  const remoteRef = `refs/remotes/origin/${defaultBranch}`;
  if (runGit(repoRoot, ["show-ref", "--verify", "--quiet", remoteRef]).ok) {
    return `origin/${defaultBranch}`;
  }
  const localRef = `refs/heads/${defaultBranch}`;
  if (runGit(repoRoot, ["show-ref", "--verify", "--quiet", localRef]).ok) {
    return defaultBranch;
  }
  return null;
}

/**
 * Resolve the exact metadata directory for a linked worktree from its `.git` file.
 * @param {string} wtPath
 * @param {string} gitCommonDir
 */
function resolveWorktreeMetaDir(wtPath, gitCommonDir) {
  const dotGit = join(wtPath, ".git");
  try {
    const st = statSync(dotGit);
    if (st.isFile()) {
      const content = readFileSync(dotGit, "utf8");
      const match = content.match(/^gitdir:\s*(.+)$/m);
      if (match) return resolve(wtPath, match[1].trim());
    }
  } catch {
    // Fall back to basename heuristic below.
  }
  return join(gitCommonDir, "worktrees", basename(wtPath));
}

/**
 * Compute worktree activity age in hours using the newest timestamp across commit,
 * worktree directory, and git worktree metadata so freshly created checkouts are
 * not misclassified as stale when branched from an older commit.
 * @param {string} wtPath
 * @param {string} gitCommonDir
 * @param {number} nowMs
 */
function computeWorktreeAgeHours(wtPath, gitCommonDir, nowMs) {
  const timestamps = [];
  const logRes = runGit(wtPath, ["log", "-1", "--format=%ct"]);
  if (logRes.ok && /^\d+$/.test(logRes.stdout.trim())) {
    timestamps.push(Number(logRes.stdout.trim()) * 1000);
  }
  try {
    timestamps.push(statSync(wtPath).mtimeMs);
  } catch {
    // Ignore missing directory; handled by prunable check.
  }
  const metaDir = resolveWorktreeMetaDir(wtPath, gitCommonDir);
  // Check HEAD and metadata dir, not `index` (git status refreshes index stat cache).
  for (const candidate of [metaDir, join(metaDir, "HEAD")]) {
    try {
      timestamps.push(statSync(candidate).mtimeMs);
    } catch {
      // Optional metadata file.
    }
  }
  if (timestamps.length === 0) return null;
  const newestMs = Math.max(...timestamps);
  return Math.max(0, (nowMs - newestMs) / (60 * 60 * 1000));
}

/**
 * Read local branch metadata from `git for-each-ref`.
 * @param {string} repoRoot
 * @param {string | null} mergeRef
 */
function readBranchMetadata(repoRoot, mergeRef) {
  const mergedSet = new Set();
  if (mergeRef) {
    const mergedRes = runGit(repoRoot, ["branch", "--format=%(refname:short)", "--merged", mergeRef]);
    if (mergedRes.ok) {
      for (const line of mergedRes.stdout.split(/\r?\n/)) {
        const name = line.trim();
        if (name) mergedSet.add(name);
      }
    }
  }

  const refRes = runGit(repoRoot, [
    "for-each-ref",
    "--format=%(refname:short)\t%(HEAD)\t%(upstream:short)\t%(upstream:track)\t%(committerdate:unix)",
    "refs/heads",
  ]);
  const map = new Map();
  if (!refRes.ok) return map;

  for (const line of refRes.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [name, headMark, upstream, track, unixStr] = line.split("\t");
    const commitMs = /^\d+$/.test(unixStr || "") ? Number(unixStr) * 1000 : null;
    const upstreamGone = (track || "").includes("[gone]");
    map.set(name, {
      name,
      isHead: headMark === "*",
      upstream: upstream || null,
      track: track || "",
      upstreamGone,
      mergedIntoDefault: mergedSet.has(name),
      commitMs,
    });
  }
  return map;
}

/**
 * Count commits reachable from a branch/HEAD that are not on its upstream or default ref.
 * @param {string} cwd
 * @param {string} ref
 * @param {string | null} upstream
 * @param {boolean} upstreamGone
 * @param {string | null} mergeRef
 */
function countUnpushedCommits(cwd, ref, upstream, upstreamGone, mergeRef) {
  if (upstream && !upstreamGone) {
    const res = runGit(cwd, ["rev-list", "--count", `${upstream}..${ref}`]);
    if (res.ok && /^\d+$/.test(res.stdout.trim())) return Number(res.stdout.trim());
  }
  if (mergeRef && ref !== mergeRef) {
    const res = runGit(cwd, ["rev-list", "--count", `${mergeRef}..${ref}`]);
    if (res.ok && /^\d+$/.test(res.stdout.trim())) return Number(res.stdout.trim());
  }
  return 0;
}

/**
 * Inspect the current worktree git dir for interrupted operations or stale lock files.
 * @param {string} gitDir
 * @param {string | null} currentBranch
 * @param {boolean} hasHeadCommit
 * @param {number} nowMs
 */
function detectWedgedStates(gitDir, currentBranch, hasHeadCommit, nowMs) {
  const wedged = [];
  if (existsSync(join(gitDir, "MERGE_HEAD"))) {
    wedged.push({ kind: "merge", detail: "Interrupted merge in progress (MERGE_HEAD present)", path: gitDir });
  }
  if (existsSync(join(gitDir, "rebase-merge")) || existsSync(join(gitDir, "rebase-apply"))) {
    wedged.push({ kind: "rebase", detail: "Interrupted rebase in progress", path: gitDir });
  }
  if (existsSync(join(gitDir, "CHERRY_PICK_HEAD"))) {
    wedged.push({
      kind: "cherry-pick",
      detail: "Interrupted cherry-pick in progress (CHERRY_PICK_HEAD present)",
      path: gitDir,
    });
  }
  if (existsSync(join(gitDir, "BISECT_LOG"))) {
    wedged.push({ kind: "bisect", detail: "Active git bisect session (BISECT_LOG present)", path: gitDir });
  }
  if (currentBranch === null && hasHeadCommit) {
    wedged.push({ kind: "detached-head", detail: "Current checkout is on a detached HEAD", path: gitDir });
  }
  const lockPath = join(gitDir, "index.lock");
  if (existsSync(lockPath)) {
    try {
      const ageMs = nowMs - statSync(lockPath).mtimeMs;
      if (ageMs >= STALE_LOCK_MS) {
        wedged.push({
          kind: "stale-lock",
          detail: `index.lock is ${Math.round(ageMs / 60000)}m old — verify no git process is running before removing`,
          path: lockPath,
        });
      }
    } catch {
      // Lock cleared concurrently.
    }
  }
  return wedged;
}

/**
 * Build a single compact reminder line for hook output, or null when silent.
 * @param {{ summary: Record<string, number>, worktrees: any[], branches: any[], stashes: any[], wedged: any[], drift: any }} result
 */
export function formatHookLine(result) {
  const parts = [];
  const staleWorktrees = result.worktrees.filter(
    (w) => w.bucket === "safe-to-clean" || w.bucket === "harness-managed" || w.bucket === "needs-decision",
  );
  if (staleWorktrees.length > 0) {
    const harnessCount = staleWorktrees.filter((w) => w.bucket === "harness-managed").length;
    const suffix = harnessCount > 0 ? ` (${harnessCount} harness-managed)` : "";
    parts.push(`${staleWorktrees.length} worktree${staleWorktrees.length === 1 ? "" : "s"}${suffix}`);
  }

  const cleanableBranches = result.branches.filter((b) => b.bucket === "safe-to-clean");
  if (cleanableBranches.length > 0) {
    parts.push(
      `${cleanableBranches.length} merged/gone branch${cleanableBranches.length === 1 ? "" : "es"}`,
    );
  }

  const unpushedBranches = result.branches.filter((b) => b.bucket === "needs-decision");
  if (unpushedBranches.length > 0) {
    parts.push(
      `${unpushedBranches.length} unpushed local branch${unpushedBranches.length === 1 ? "" : "es"}`,
    );
  }

  const agedStashes = result.stashes.filter((s) => s.bucket === "needs-decision");
  if (agedStashes.length > 0) {
    parts.push(`${agedStashes.length} aged stash${agedStashes.length === 1 ? "" : "es"}`);
  }

  if (result.wedged.length > 0) {
    parts.push(
      `${result.wedged.length} wedged state${result.wedged.length === 1 ? "" : "s"} (${result.wedged
        .map((w) => w.kind)
        .join(", ")})`,
    );
  }

  if (result.drift && result.drift.behind > 0) {
    parts.push(`${result.drift.defaultBranch} behind by ${result.drift.behind}`);
  }
  if (result.drift && result.drift.ahead > 0) {
    parts.push(
      `${result.drift.defaultBranch} ahead by ${result.drift.ahead} (${result.config?.allowDirectCommits ? "push" : "move to PR branch"})`,
    );
  }

  if (parts.length === 0) return null;
  return `[git-hygiene] ${parts.join(", ")} — run /git-hygiene to review`;
}

const SUBAGENT_PAYLOAD_KEYS = [
  "is_subagent",
  "isSubagent",
  "agent_id",
  "agentId",
  "parent_agent_id",
  "parentAgentId",
  "agent_type",
  "agentType",
  "subagent_type",
  "subagentType",
  "stop_hook_active",
  "stopHookActive",
];

/**
 * Determine whether a hook invocation should be skipped for subagents or config mode.
 * @param {typeof DEFAULT_CONFIG} config
 * @param {"start" | "end" | null} event
 * @param {Record<string, unknown> | null} stdinPayload
 * @param {NodeJS.ProcessEnv} [env]
 */
export function shouldSkipHook(config, event, stdinPayload = null, env = process.env) {
  if (config.reminders === "off" || config.reminders === "manual") return true;
  if (event === "start" && config.reminders !== "start" && config.reminders !== "both") return true;
  if (event === "end" && config.reminders !== "end" && config.reminders !== "both") return true;

  if (
    env.CLAUDE_SUBAGENT === "1" ||
    env.CLAUDE_SUBAGENT === "true" ||
    env.CURSOR_SUBAGENT === "1" ||
    env.BALAKIT_SUBAGENT === "1" ||
    (env.AGENT_DEPTH && Number(env.AGENT_DEPTH) > 0)
  ) {
    return true;
  }

  if (stdinPayload && typeof stdinPayload === "object") {
    if (SUBAGENT_PAYLOAD_KEYS.some((key) => Boolean(stdinPayload[key]))) {
      return true;
    }
    const conversationId =
      typeof stdinPayload.conversationId === "string" ? stdinPayload.conversationId.trim() : "";
    const rootConversationId =
      typeof stdinPayload.rootConversationId === "string"
        ? stdinPayload.rootConversationId.trim()
        : "";
    if (conversationId && rootConversationId && rootConversationId !== conversationId) {
      return true;
    }
  }
  return false;
}

/**
 * Audit a git repository for local clutter and drift without modifying git state.
 * @param {{
 *   cwd?: string,
 *   configPath?: string | null,
 *   ageHoursOverride?: number | null,
 *   fetch?: boolean,
 *   nowMs?: number,
 * }} [options]
 */
export function auditRepo(options = {}) {
  const cwd = options.cwd || process.cwd();
  const nowMs = typeof options.nowMs === "number" ? options.nowMs : Date.now();

  const topRes = runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (!topRes.ok || !topRes.stdout.trim()) {
    const { config, configured, configSources, configErrors } = loadConfig(null, options.configPath);
    return {
      ok: true,
      isGitRepo: false,
      repoRoot: null,
      gitCommonDir: null,
      defaultBranch: null,
      currentBranch: null,
      currentWorktree: null,
      configured,
      configSources,
      configErrors,
      config,
      summary: {
        totalFindings: 0,
        safeToClean: 0,
        harnessManaged: 0,
        needsDecision: 0,
        wedged: 0,
        driftBehind: 0,
        driftAhead: 0,
      },
      worktrees: [],
      branches: [],
      stashes: [],
      wedged: [],
      drift: null,
      hookLine: null,
    };
  }

  const repoRoot = canonicalPath(topRes.stdout.trim());
  const gitDirRes = runGit(repoRoot, ["rev-parse", "--absolute-git-dir"]);
  const commonDirRes = runGit(repoRoot, ["rev-parse", "--git-common-dir"]);
  const gitDir = gitDirRes.ok ? canonicalPath(gitDirRes.stdout.trim()) : join(repoRoot, ".git");
  const gitCommonDir = commonDirRes.ok
    ? canonicalPath(resolve(repoRoot, commonDirRes.stdout.trim()))
    : gitDir;
  const mainRoot = basename(gitCommonDir) === ".git" ? dirname(gitCommonDir) : null;

  const { config, configured, configSources, configErrors } = loadConfig(repoRoot, options.configPath, mainRoot);
  if (typeof options.ageHoursOverride === "number" && Number.isFinite(options.ageHoursOverride)) {
    config.ageHours = Math.max(0, options.ageHoursOverride);
  }

  let fetchError = null;
  if (options.fetch) {
    const fetchRes = runGit(repoRoot, ["fetch", "--prune", "--quiet"]);
    if (!fetchRes.ok) fetchError = fetchRes.stderr.trim() || "git fetch --prune failed";
  }

  const headBranchRes = runGit(repoRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const currentBranch = headBranchRes.ok ? headBranchRes.stdout.trim() : null;
  const hasHeadCommit = runGit(repoRoot, ["rev-parse", "--verify", "--quiet", "HEAD"]).ok;

  const defaultBranch = detectDefaultBranch(repoRoot, currentBranch);
  const mergeRef = resolveMergeBaseRef(repoRoot, defaultBranch);
  const branchMeta = readBranchMetadata(repoRoot, mergeRef);

  const worktrees = [];
  const checkedOutBranches = new Map();

  const wtRes = runGit(repoRoot, ["worktree", "list", "--porcelain"]);
  const rawWorktrees = wtRes.ok ? parseWorktreePorcelain(wtRes.stdout) : [];

  for (let i = 0; i < rawWorktrees.length; i++) {
    const raw = rawWorktrees[i];
    const wtCanon = canonicalPath(raw.path);
    const isCurrent = wtCanon === repoRoot;
    const isMainWorktree = i === 0;
    if (raw.branch) checkedOutBranches.set(raw.branch, wtCanon);

    if (!config.checks.worktrees) continue;

    const harnessOwner = detectHarnessOwner(wtCanon, config.harnessPathMarkers);
    const bMeta = raw.branch ? branchMeta.get(raw.branch) : null;
    const isProtected = raw.branch ? isProtectedBranch(raw.branch, config.protectedBranches) : false;
    const isLongRunning = raw.branch
      ? isProtectedBranch(raw.branch, config.longRunningBranches)
      : false;

    const missingOnDisk = !raw.prunable && !existsSync(raw.path);
    const prunable = raw.prunable || missingOnDisk;
    const prunableReason = raw.prunableReason || (missingOnDisk ? "directory missing" : null);

    let dirty = false;
    let unpushedCount = 0;
    let ageHours = null;
    const mergedIntoDefault = Boolean(bMeta?.mergedIntoDefault);
    const upstreamGone = Boolean(bMeta?.upstreamGone);

    if (!prunable && !raw.bare) {
      ageHours = computeWorktreeAgeHours(raw.path, gitCommonDir, nowMs);
      // --no-optional-locks avoids refreshing index or contending on index.lock in background hooks.
      const statusRes = runGit(raw.path, ["--no-optional-locks", "status", "--porcelain"]);
      dirty = statusRes.ok && statusRes.stdout.trim().length > 0;
      if (raw.branch) {
        unpushedCount = countUnpushedCommits(
          raw.path,
          raw.branch,
          bMeta?.upstream || null,
          upstreamGone,
          mergeRef,
        );
      } else if (raw.head && mergeRef) {
        unpushedCount = countUnpushedCommits(raw.path, "HEAD", null, false, mergeRef);
      }
    }

    const reasons = [];
    let bucket = "active-recent";
    let staleAndClean = false;

    const hasUpstream = Boolean(bMeta?.upstream && !upstreamGone);
    const longRunningRisks = [];
    if (isLongRunning && !prunable) {
      if (dirty) longRunningRisks.push(`long-running project (${raw.branch}) has uncommitted changes`);
      if (!hasUpstream) {
        longRunningRisks.push(`long-running project (${raw.branch}) has no remote upstream — push to origin`);
      } else if (unpushedCount > 0) {
        longRunningRisks.push(
          `long-running project (${raw.branch}) has ${unpushedCount} unpushed commit(s) — sync to origin`,
        );
      }
    }

    // Checked first: the current checkout must not hide unsynced long-running work.
    if (longRunningRisks.length && !harnessOwner && !raw.locked) {
      bucket = "needs-decision";
      reasons.push(...longRunningRisks);
    } else if (isCurrent) {
      bucket = "current";
      reasons.push("current checkout");
    } else if (prunable) {
      bucket = "safe-to-clean";
      reasons.push(`prunable registration (${prunableReason})`);
    } else if (isMainWorktree) {
      bucket = "active-recent";
      reasons.push("main worktree");
    } else {
      const pastAgeFloor = ageHours === null || ageHours >= config.ageHours;
      const mergedOrGone = mergedIntoDefault || upstreamGone;
      staleAndClean =
        !dirty &&
        !raw.locked &&
        !isProtected &&
        !isLongRunning &&
        mergedOrGone &&
        pastAgeFloor &&
        (mergedIntoDefault || unpushedCount === 0 || upstreamGone);

      if (harnessOwner) {
        bucket = "harness-managed";
        reasons.push(`owned by ${harnessOwner} — settle via host UI/tool`);
        if (dirty) reasons.push("dirty working tree");
        if (mergedIntoDefault) reasons.push(`merged into ${defaultBranch}`);
        else if (upstreamGone) reasons.push("remote branch gone (likely squash-merged)");
        else if (unpushedCount > 0) reasons.push(`${unpushedCount} unpushed commit(s)`);
        if (ageHours !== null) reasons.push(`age ${Math.round(ageHours)}h`);
      } else if (raw.locked) {
        bucket = "needs-decision";
        reasons.push("worktree is locked");
      } else if (isLongRunning) {
        bucket = "active-long-running";
        reasons.push(`long-running project (${raw.branch}) — preserved and synced with remote`);
      } else if (dirty) {
        bucket = "needs-decision";
        reasons.push("dirty working tree");
      } else if (isProtected) {
        bucket = "active-recent";
        reasons.push(`protected branch (${raw.branch})`);
      } else if (!pastAgeFloor) {
        bucket = "active-recent";
        reasons.push(`recent (${Math.round(ageHours)}h < ${config.ageHours}h floor)`);
      } else if (mergedIntoDefault) {
        bucket = "safe-to-clean";
        reasons.push(`clean and merged into ${defaultBranch}`);
      } else if (upstreamGone) {
        bucket = "safe-to-clean";
        reasons.push("clean and remote tracking branch gone (likely squash-merged)");
      } else {
        bucket = "needs-decision";
        if (unpushedCount > 0) reasons.push(`${unpushedCount} unpushed/unmerged commit(s)`);
        else reasons.push("not merged into default branch");
        if (ageHours !== null) reasons.push(`age ${Math.round(ageHours)}h`);
      }
    }

    worktrees.push({
      path: wtCanon,
      branch: raw.branch,
      head: raw.head,
      isCurrent,
      isMainWorktree,
      isLongRunning,
      prunable,
      prunableReason,
      locked: raw.locked,
      dirty,
      unpushedCount,
      mergedIntoDefault,
      upstreamGone,
      ageHours: ageHours === null ? null : Number(ageHours.toFixed(1)),
      harnessOwner,
      staleAndClean,
      bucket,
      reasons,
    });
  }

  const branches = [];
  if (config.checks.branches) {
    for (const b of branchMeta.values()) {
      const checkedOutAt = checkedOutBranches.get(b.name) || null;
      const isCurrent = b.name === currentBranch;
      const isProtected = isProtectedBranch(b.name, config.protectedBranches);
      const isLongRunning = isProtectedBranch(b.name, config.longRunningBranches);
      const ageHours =
        b.commitMs === null ? null : Math.max(0, (nowMs - b.commitMs) / (60 * 60 * 1000));
      const pastAgeFloor = ageHours === null || ageHours >= config.ageHours;

      if (isCurrent || isProtected || checkedOutAt) continue;

      const reasons = [];
      let bucket = "active";
      let deleteCommand = null;
      let unpushedCount = 0;

      if (isLongRunning) {
        const hasUpstream = Boolean(b.upstream && !b.upstreamGone);
        unpushedCount = countUnpushedCommits(
          repoRoot,
          b.name,
          b.upstream,
          b.upstreamGone,
          mergeRef,
        );
        if (!hasUpstream) {
          bucket = "needs-decision";
          reasons.push("long-running project has no remote upstream — push to origin");
        } else if (unpushedCount > 0) {
          bucket = "needs-decision";
          reasons.push(`long-running project has ${unpushedCount} unpushed commit(s) — sync to origin`);
        }
      } else if (b.mergedIntoDefault && pastAgeFloor) {
        bucket = "safe-to-clean";
        reasons.push(`merged into ${defaultBranch}`);
        deleteCommand = `git branch -d ${b.name}`;
      } else if (b.upstreamGone && pastAgeFloor) {
        bucket = "safe-to-clean";
        reasons.push("remote tracking branch gone (likely squash-merged)");
        deleteCommand = `git branch -D ${b.name}`;
      } else if (!b.upstream && !b.mergedIntoDefault && pastAgeFloor) {
        unpushedCount = countUnpushedCommits(repoRoot, b.name, null, false, mergeRef);
        if (unpushedCount > 0) {
          bucket = "needs-decision";
          reasons.push(
            `${unpushedCount} local-only commit(s) with no remote upstream (push to origin or clean up)`,
          );
        }
      }

      if (bucket !== "active") {
        branches.push({
          name: b.name,
          isCurrent,
          isProtected,
          isLongRunning,
          checkedOutAt,
          upstream: b.upstream,
          upstreamGone: b.upstreamGone,
          mergedIntoDefault: b.mergedIntoDefault,
          unpushedCount,
          ageHours: ageHours === null ? null : Number(ageHours.toFixed(1)),
          deleteCommand,
          bucket,
          reasons,
        });
      }
    }
  }

  const stashes = [];
  if (config.checks.stashes) {
    const stashRes = runGit(repoRoot, ["stash", "list", "--format=%gd\t%ct\t%gs"]);
    if (stashRes.ok) {
      for (const line of stashRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [ref, unixStr, ...rest] = line.split("\t");
        const subject = rest.join("\t");
        const ageDays = /^\d+$/.test(unixStr || "")
          ? Math.max(0, (nowMs - Number(unixStr) * 1000) / (24 * 60 * 60 * 1000))
          : 0;
        const bucket = ageDays >= config.stashAgeDays ? "needs-decision" : "recent";
        stashes.push({
          ref,
          ageDays: Number(ageDays.toFixed(1)),
          subject,
          bucket,
        });
      }
    }
  }

  const wedged = config.checks.wedged
    ? detectWedgedStates(gitDir, currentBranch, hasHeadCommit, nowMs)
    : [];

  let drift = null;
  if (config.checks.drift && defaultBranch) {
    const remoteRef = `origin/${defaultBranch}`;
    const hasLocal = runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${defaultBranch}`]).ok;
    const hasRemote = runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/remotes/${remoteRef}`]).ok;
    if (hasLocal && hasRemote) {
      const lrRes = runGit(repoRoot, [
        "rev-list",
        "--left-right",
        "--count",
        `${defaultBranch}...${remoteRef}`,
      ]);
      if (lrRes.ok) {
        const [aheadStr, behindStr] = lrRes.stdout.trim().split(/\s+/);
        drift = {
          defaultBranch,
          remoteRef,
          ahead: Number(aheadStr || 0),
          behind: Number(behindStr || 0),
        };
      }
    }
  }

  const safeToClean =
    worktrees.filter((w) => w.bucket === "safe-to-clean").length +
    branches.filter((b) => b.bucket === "safe-to-clean").length;
  const harnessManaged = worktrees.filter((w) => w.bucket === "harness-managed").length;
  const needsDecision =
    worktrees.filter((w) => w.bucket === "needs-decision").length +
    branches.filter((b) => b.bucket === "needs-decision").length +
    stashes.filter((s) => s.bucket === "needs-decision").length;
  const driftBehind = drift?.behind || 0;
  const driftAhead = drift?.ahead || 0;
  const totalFindings =
    safeToClean +
    harnessManaged +
    needsDecision +
    wedged.length +
    (driftBehind > 0 ? 1 : 0) +
    (driftAhead > 0 ? 1 : 0);

  const result = {
    ok: true,
    isGitRepo: true,
    repoRoot,
    gitCommonDir,
    defaultBranch,
    currentBranch,
    currentWorktree: repoRoot,
    configured,
    configSources,
    configErrors,
    fetchError,
    config,
    summary: {
      totalFindings,
      safeToClean,
      harnessManaged,
      needsDecision,
      wedged: wedged.length,
      driftBehind,
      driftAhead,
    },
    worktrees,
    branches,
    stashes,
    wedged,
    drift,
    hookLine: null,
  };
  result.hookLine = formatHookLine(result);
  return result;
}

/**
 * Parse CLI arguments into an options object.
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const opts = {
    json: false,
    hook: false,
    hookFormat: "plain",
    event: null,
    cwd: process.cwd(),
    configPath: null,
    ageHoursOverride: null,
    fetch: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") opts.json = true;
    else if (arg === "--hook") opts.hook = true;
    else if (arg === "--fetch") opts.fetch = true;
    else if (arg === "--hook-format" && argv[i + 1]) opts.hookFormat = argv[++i];
    else if (arg === "--event" && argv[i + 1]) opts.event = argv[++i];
    else if (arg === "--cwd" && argv[i + 1]) opts.cwd = argv[++i];
    else if (arg === "--config" && argv[i + 1]) opts.configPath = argv[++i];
    else if (arg === "--age-hours" && argv[i + 1]) opts.ageHoursOverride = Number(argv[++i]);
  }
  return opts;
}

/**
 * Read optional JSON payload piped to stdin by a host hook without blocking interactive terminals.
 * @returns {Promise<Record<string, unknown> | null>}
 */
function readHookStdin() {
  if (process.stdin.isTTY) return Promise.resolve(null);
  return new Promise((resolveStdin) => {
    let data = "";
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.pause();
      if (!data.trim()) return resolveStdin(null);
      try {
        resolveStdin(JSON.parse(data));
      } catch {
        resolveStdin(null);
      }
    };
    const timer = setTimeout(finish, 75);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
      if (data.length > 65536) finish();
    });
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
    process.stdin.resume();
  });
}

/**
 * Render a human-readable plain-text summary for direct terminal execution.
 * @param {ReturnType<typeof auditRepo>} res
 */
function renderHumanSummary(res) {
  if (!res.isGitRepo) return "Not inside a git repository.";
  const lines = [
    `Repo: ${res.repoRoot} (branch: ${res.currentBranch ?? "detached"}, default: ${res.defaultBranch ?? "unknown"})`,
    `Config: ${res.configured ? res.configSources.join(", ") : "defaults (this repository is not configured yet)"}`,
  ];
  if (res.summary.totalFindings === 0) {
    lines.push("Clean — no stale worktrees, merged/gone branches, aged stashes, wedged states, or drift.");
    return lines.join("\n");
  }
  if (res.hookLine) lines.push(res.hookLine);
  return lines.join("\n");
}

/**
 * Check whether this standalone module is the Node process entry point.
 * Resolves symlinks and Windows junctions so linked skill folders execute normally.
 * @param {string} importMetaUrl
 * @param {string | undefined} [argv1]
 */
function isCliEntry(importMetaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  let left = argv1;
  let right = fileURLToPath(importMetaUrl);
  try {
    left = realpathSync(argv1);
  } catch {
    // Keep the raw argv path when realpath fails.
  }
  try {
    right = realpathSync(right);
  } catch {
    // Keep the raw module path when realpath fails.
  }
  if (process.platform === "win32") {
    return left.toLowerCase() === right.toLowerCase();
  }
  return left === right;
}

if (isCliEntry(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.hook) {
    const stdinPayload = await readHookStdin();
    const workspaceRoot =
      Array.isArray(stdinPayload?.workspace_roots) &&
      typeof stdinPayload.workspace_roots[0] === "string" &&
      stdinPayload.workspace_roots[0].trim()
        ? stdinPayload.workspace_roots[0].trim()
        : null;
    const workspacePath =
      Array.isArray(stdinPayload?.workspacePaths) &&
      typeof stdinPayload.workspacePaths[0] === "string" &&
      stdinPayload.workspacePaths[0].trim()
        ? stdinPayload.workspacePaths[0].trim()
        : null;
    const hookCwd =
      (typeof stdinPayload?.cwd === "string" && stdinPayload.cwd.trim()) ||
      workspaceRoot ||
      workspacePath ||
      opts.cwd;
    // Hooks stay 100% offline; ignore --fetch in hook mode.
    const res = auditRepo({
      cwd: hookCwd,
      configPath: opts.configPath,
      ageHoursOverride: opts.ageHoursOverride,
      fetch: false,
    });
    if (res.isGitRepo && !shouldSkipHook(res.config, opts.event, stdinPayload) && res.hookLine) {
      if (opts.hookFormat === "cursor") {
        process.stdout.write(`${JSON.stringify({ additional_context: res.hookLine })}\n`);
      } else if (opts.hookFormat === "copilot") {
        process.stdout.write(`${JSON.stringify({ additionalContext: res.hookLine })}\n`);
      } else if (opts.hookFormat === "antigravity") {
        process.stdout.write(
          `${JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: res.hookLine } }] })}\n`,
        );
      } else {
        process.stdout.write(`${res.hookLine}\n`);
      }
    }
  } else {
    const res = auditRepo(opts);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    } else {
      process.stdout.write(`${renderHumanSummary(res)}\n`);
    }
  }
}
