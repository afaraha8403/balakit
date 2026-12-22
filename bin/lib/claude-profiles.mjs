/**
 * Multi-profile Claude Code config directory discovery and normalization.
 *
 * Claude Code uses `~/.claude` by default, or `CLAUDE_CONFIG_DIR` when a user
 * runs isolated profiles (for example `~/.claude-profiles/<Name>/claude-code`
 * or `~/.claude-work`). Because profile launchers often set `CLAUDE_CONFIG_DIR`
 * only inside Claude's child process, this module discovers standard profile
 * layouts and merges them with `CLAUDE_CONFIG_DIR`, CLI `--claude-dir`, and
 * profiles persisted in `~/.balakit/installed.json`.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";

/**
 * @typedef {{
 *   abs: string,
 *   display: string,
 *   isDefault: boolean,
 * }} ClaudeProfileDir
 */

const PROFILE_MARKERS = ["CLAUDE.md", "settings.json", ".claude.json", "skills", "rules", "projects"];

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function hasClaudeMarker(dir) {
  return PROFILE_MARKERS.some((m) => existsSync(join(dir, m)));
}

function normKey(abs) {
  const r = resolve(abs);
  return process.platform === "win32" ? r.toLowerCase() : r;
}

/**
 * Expand a leading `~` or `~/` against `home` and resolve to an absolute path.
 * @param {string} input
 * @param {string} [home]
 */
export function expandHomePath(input, home = homedir()) {
  const trimmed = String(input ?? "").trim();
  if (!trimmed) return "";
  if (trimmed === "~") return resolve(home);
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return resolve(home, trimmed.slice(2));
  }
  return resolve(trimmed);
}

/**
 * Format an absolute path using `~/...` with POSIX slashes when it lives under
 * `home`, so manifest keys stay portable across shells and OSes.
 * @param {string} abs
 * @param {string} [home]
 */
export function formatHomePath(abs, home = homedir()) {
  const resolvedAbs = resolve(abs);
  const resolvedHome = resolve(home);
  const sameRoot =
    process.platform === "win32"
      ? resolvedAbs.toLowerCase() === resolvedHome.toLowerCase() ||
        resolvedAbs.toLowerCase().startsWith(resolvedHome.toLowerCase() + sep)
      : resolvedAbs === resolvedHome || resolvedAbs.startsWith(resolvedHome + sep);
  if (sameRoot) {
    const rel = relative(resolvedHome, resolvedAbs).split(sep).join("/");
    return rel ? `~/${rel}` : "~";
  }
  return resolvedAbs.split(sep).join("/");
}

/**
 * Discover non-default Claude Code profile directories under `home`.
 * Supports:
 *   - `~/.claude-profiles/<Name>/claude-code`
 *   - `~/.claude-profiles/<Name>` (when it holds Claude config directly)
 *   - `~/.claude-*` siblings (excluding `.claude-profiles`, `.claude-plugin`)
 *     when they hold Claude config markers.
 * @param {string} [home]
 * @returns {string[]} Absolute paths, sorted deterministically.
 */
export function discoverClaudeProfileDirs(home = homedir()) {
  const found = [];
  const profilesRoot = join(home, ".claude-profiles");
  if (isDir(profilesRoot)) {
    for (const entry of readdirSync(profilesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const base = join(profilesRoot, entry.name);
      const nested = join(base, "claude-code");
      if (isDir(nested)) {
        found.push(resolve(nested));
      } else if (hasClaudeMarker(base)) {
        found.push(resolve(base));
      }
    }
  }

  if (isDir(home)) {
    for (const entry of readdirSync(home, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const name = entry.name;
      if (!name.startsWith(".claude-")) continue;
      if (name === ".claude-profiles" || name === ".claude-plugin") continue;
      const abs = join(home, name);
      if (hasClaudeMarker(abs)) found.push(resolve(abs));
    }
  }

  return found.sort((a, b) => a.localeCompare(b));
}

/**
 * Resolve all Claude Code config directories to manage at user scope:
 * default `~/.claude` first, followed by deduplicated extra profiles from
 * `env.CLAUDE_CONFIG_DIR`, `extraDirs` (CLI `--claude-dir`), persisted
 * `savedDirs` (manifest `claudeProfiles`), and on-disk auto-discovery.
 *
 * When a caller passes a synthetic `home` (e.g. temp dir in tests) without
 * passing `env`, host `process.env.CLAUDE_CONFIG_DIR` is ignored to keep
 * test sandboxes isolated from the host shell.
 *
 * @param {object} [opts]
 * @param {string} [opts.home]
 * @param {NodeJS.ProcessEnv} [opts.env]
 * @param {string[]} [opts.extraDirs] Explicitly requested dirs (`--claude-dir`).
 * @param {string[]} [opts.savedDirs] Persisted dirs from manifest (`claudeProfiles`).
 * @returns {ClaudeProfileDir[]}
 */
export function resolveClaudeConfigDirs({
  home = homedir(),
  env,
  extraDirs = [],
  savedDirs = [],
} = {}) {
  const effectiveEnv = env ?? (normKey(home) === normKey(homedir()) ? process.env : {});
  const defaultAbs = resolve(home, ".claude");
  const seen = new Set();
  const out = [];

  const add = (raw, { isDefault = false, mustExist = false } = {}) => {
    const abs = expandHomePath(raw, home);
    if (!abs) return;
    if (mustExist && !isDir(abs)) return;
    const key = normKey(abs);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ abs, display: formatHomePath(abs, home), isDefault });
  };

  add(defaultAbs, { isDefault: true });

  const envDir = effectiveEnv?.CLAUDE_CONFIG_DIR?.trim();
  if (envDir) add(envDir);

  for (const dir of extraDirs) add(dir);
  for (const dir of savedDirs) add(dir, { mustExist: true });
  for (const dir of discoverClaudeProfileDirs(home)) add(dir, { mustExist: true });

  return out;
}

/**
 * Return portable display paths of non-default Claude profiles to persist in
 * `~/.balakit/installed.json`.
 * @param {ClaudeProfileDir[]} profiles
 * @returns {string[]}
 */
export function extraClaudeProfileDisplays(profiles) {
  return profiles
    .filter((p) => !p.isDefault)
    .map((p) => p.display)
    .sort((a, b) => a.localeCompare(b));
}
