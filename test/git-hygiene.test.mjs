// Integration tests for skills/git-hygiene/scripts/audit.mjs against real temporary git repos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const AUDIT_SCRIPT = join(ROOT, "skills/git-hygiene/scripts/audit.mjs");
const AUDIT_URL = pathToFileURL(AUDIT_SCRIPT).href;

function git(cwd, args, env = {}) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Dev",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test Dev",
      GIT_COMMITTER_EMAIL: "test@example.com",
      ...env,
    },
  }).trim();
}

function makeRepoWithRemote() {
  const base = mkdtempSync(join(tmpdir(), "git-hygiene-test-"));
  const remote = join(base, "origin.git");
  const repo = join(base, "repo");
  mkdirSync(remote);
  mkdirSync(repo);

  git(remote, ["init", "--bare", "--initial-branch=main"]);
  git(repo, ["init", "--initial-branch=main"]);
  git(repo, ["remote", "add", "origin", remote]);

  const oldDate = "2026-01-01T12:00:00Z";
  writeFileSync(join(repo, "README.md"), "# Demo\n");
  git(repo, ["add", "README.md"]);
  git(repo, ["commit", "-m", "initial"], {
    GIT_AUTHOR_DATE: oldDate,
    GIT_COMMITTER_DATE: oldDate,
  });
  git(repo, ["push", "-u", "origin", "main"]);
  git(repo, ["remote", "set-head", "origin", "main"]);

  return { base, remote, repo };
}

test("auditRepo returns clean result on a non-git directory and a clean repo", async () => {
  const { auditRepo } = await import(AUDIT_URL);
  const nonGit = mkdtempSync(join(tmpdir(), "git-hygiene-nongit-"));
  const { base, repo } = makeRepoWithRemote();
  const cfgPath = join(base, "missing-config.json");

  try {
    const outside = auditRepo({ cwd: nonGit, configPath: cfgPath });
    assert.equal(outside.isGitRepo, false);
    assert.equal(outside.summary.totalFindings, 0);
    assert.equal(outside.hookLine, null);

    const clean = auditRepo({ cwd: repo, configPath: cfgPath });
    assert.equal(clean.isGitRepo, true);
    assert.equal(clean.configured, false);
    assert.equal(clean.defaultBranch, "main");
    assert.equal(clean.currentBranch, "main");
    assert.equal(clean.summary.totalFindings, 0);
    assert.equal(clean.hookLine, null);
  } finally {
    rmSync(nonGit, { recursive: true, force: true });
    rmSync(base, { recursive: true, force: true });
  }
});

test("auditRepo classifies worktrees (safe, prunable, dirty, harness-managed, recent), merged/gone branches, aged stashes, and drift", async () => {
  const { auditRepo } = await import(AUDIT_URL);
  const { base, repo } = makeRepoWithRemote();
  const cfgPath = join(base, "git-hygiene.json");
  writeFileSync(
    cfgPath,
    JSON.stringify({
      version: 1,
      reminders: "start",
      action: "confirm",
      ageHours: 24,
      stashAgeDays: 7,
      protectedBranches: ["main", "master", "staging", "release/*"],
      harnessManaged: "flag-only",
    }),
  );

  try {
    const oldDate = "2026-01-02T12:00:00Z";
    const nowMs = Date.parse("2026-02-01T12:00:00Z");

    // 1. Merged local branch (should be safe-to-clean with git branch -d)
    git(repo, ["checkout", "-b", "feat/merged"]);
    writeFileSync(join(repo, "merged.txt"), "ok\n");
    git(repo, ["add", "merged.txt"]);
    git(repo, ["commit", "-m", "feat merged"], {
      GIT_AUTHOR_DATE: oldDate,
      GIT_COMMITTER_DATE: oldDate,
    });
    git(repo, ["checkout", "main"]);
    git(repo, ["merge", "--no-ff", "feat/merged", "-m", "merge feat/merged"], {
      GIT_AUTHOR_DATE: oldDate,
      GIT_COMMITTER_DATE: oldDate,
    });
    git(repo, ["push", "origin", "main"]);

    // 2. Squash-merged / remote-deleted [gone] branch (safe-to-clean with git branch -D)
    git(repo, ["checkout", "-b", "feat/squashed"]);
    writeFileSync(join(repo, "squash.txt"), "sq\n");
    git(repo, ["add", "squash.txt"]);
    git(repo, ["commit", "-m", "squash work"], {
      GIT_AUTHOR_DATE: oldDate,
      GIT_COMMITTER_DATE: oldDate,
    });
    git(repo, ["push", "-u", "origin", "feat/squashed"]);
    git(repo, ["checkout", "main"]);
    git(repo, ["push", "origin", "--delete", "feat/squashed"]);
    git(repo, ["fetch", "--prune"]);

    // 3. Protected branch matching glob should never be flagged
    git(repo, ["branch", "release/v1", "main"]);

    // 4. Stale clean merged worktree -> safe-to-clean
    const wtMerged = join(base, "wt-merged");
    git(repo, ["worktree", "add", "-b", "wt/done", wtMerged, "main"]);

    // 5. Dirty unmerged worktree -> needs-decision
    const wtDirty = join(base, "wt-dirty");
    git(repo, ["worktree", "add", "-b", "wt/wip", wtDirty, "main"]);
    writeFileSync(join(wtDirty, "untracked.txt"), "draft\n");

    // 6. Prunable worktree (deleted on disk without git worktree remove) -> safe-to-clean
    const wtPrunable = join(base, "wt-prunable");
    git(repo, ["worktree", "add", "-b", "wt/deleted-dir", wtPrunable, "main"]);
    rmSync(wtPrunable, { recursive: true, force: true });

    // 7. Harness-managed worktree under .claude/worktrees/ -> harness-managed
    const wtHarness = join(base, ".claude", "worktrees", "agent-1");
    mkdirSync(join(base, ".claude", "worktrees"), { recursive: true });
    git(repo, ["worktree", "add", "-b", "wt/claude", wtHarness, "main"]);

    // 7b. Freshly created worktree branched from an old commit -> must stay active-recent
    const wtFresh = join(base, "wt-fresh");
    git(repo, ["worktree", "add", "-b", "wt/fresh", wtFresh, "main"]);

    // 8. Aged stash (timestamp in 2026-01-02 vs nowMs 2026-02-01 = ~30 days)
    writeFileSync(join(repo, "README.md"), "# Demo stash\n");
    git(repo, ["stash", "push", "-m", "old wip stash"], {
      GIT_AUTHOR_DATE: oldDate,
      GIT_COMMITTER_DATE: oldDate,
    });

    // 9. Local main behind origin/main by 1 commit (simulate upstream push from another clone)
    const otherClone = join(base, "other-clone");
    git(base, ["clone", join(base, "origin.git"), otherClone]);
    writeFileSync(join(otherClone, "upstream.txt"), "new\n");
    git(otherClone, ["add", "upstream.txt"]);
    git(otherClone, ["commit", "-m", "upstream commit"], {
      GIT_AUTHOR_DATE: oldDate,
      GIT_COMMITTER_DATE: oldDate,
    });
    git(otherClone, ["push", "origin", "main"]);
    git(repo, ["fetch", "origin"]);

    // Age mtimes of stale worktrees and their git metadata into the past (leave wtFresh untouched)
    const pastSec = Math.floor(Date.parse(oldDate) / 1000);
    for (const [dir, metaName] of [
      [wtMerged, "wt-merged"],
      [wtDirty, "wt-dirty"],
      [wtHarness, "agent-1"],
    ]) {
      utimesSync(dir, pastSec, pastSec);
      const metaDir = join(repo, ".git", "worktrees", metaName);
      for (const p of [metaDir, join(metaDir, "HEAD"), join(metaDir, "index")]) {
        try {
          utimesSync(p, pastSec, pastSec);
        } catch {
          // Optional metadata file.
        }
      }
    }

    const res = auditRepo({ cwd: repo, configPath: cfgPath, nowMs });

    assert.equal(res.configured, true);
    assert.equal(res.defaultBranch, "main");

    // Branches
    const mergedBranch = res.branches.find((b) => b.name === "feat/merged");
    assert.ok(mergedBranch, "feat/merged should be detected");
    assert.equal(mergedBranch.bucket, "safe-to-clean");
    assert.equal(mergedBranch.deleteCommand, "git branch -d feat/merged");

    const squashedBranch = res.branches.find((b) => b.name === "feat/squashed");
    assert.ok(squashedBranch, "feat/squashed [gone] should be detected");
    assert.equal(squashedBranch.bucket, "safe-to-clean");
    assert.equal(squashedBranch.upstreamGone, true);
    assert.equal(squashedBranch.deleteCommand, "git branch -D feat/squashed");

    assert.equal(
      res.branches.find((b) => b.name === "release/v1"),
      undefined,
      "protected glob release/* must be excluded",
    );

    // Worktrees
    const wtMergedEntry = res.worktrees.find((w) => w.branch === "wt/done");
    assert.equal(wtMergedEntry?.bucket, "safe-to-clean");

    const wtFreshEntry = res.worktrees.find((w) => w.branch === "wt/fresh");
    assert.equal(wtFreshEntry?.bucket, "active-recent");

    const wtDirtyEntry = res.worktrees.find((w) => w.branch === "wt/wip");
    assert.equal(wtDirtyEntry?.bucket, "needs-decision");
    assert.equal(wtDirtyEntry?.dirty, true);

    const wtPrunableEntry = res.worktrees.find((w) => w.branch === "wt/deleted-dir");
    assert.equal(wtPrunableEntry?.bucket, "safe-to-clean");
    assert.equal(wtPrunableEntry?.prunable, true);

    const wtHarnessEntry = res.worktrees.find((w) => w.branch === "wt/claude");
    assert.equal(wtHarnessEntry?.bucket, "harness-managed");
    assert.equal(wtHarnessEntry?.harnessOwner, "claude-code");

    // Stash
    assert.equal(res.stashes.length, 1);
    assert.equal(res.stashes[0].bucket, "needs-decision");
    assert.ok(res.stashes[0].ageDays >= 20);

    // Drift
    assert.equal(res.drift?.behind, 1);
    assert.equal(res.summary.driftBehind, 1);

    // Hook line
    assert.match(res.hookLine ?? "", /\[git-hygiene\].*harness-managed.*merged\/gone.*aged stash.*main behind by 1/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("auditRepo detects detached HEAD and interrupted merge wedged states", async () => {
  const { auditRepo } = await import(AUDIT_URL);
  const { base, repo } = makeRepoWithRemote();
  const cfgPath = join(base, "missing.json");

  try {
    const sha = git(repo, ["rev-parse", "HEAD"]);
    git(repo, ["checkout", "--detach", sha]);
    writeFileSync(join(repo, ".git", "MERGE_HEAD"), `${sha}\n`);

    const res = auditRepo({ cwd: repo, configPath: cfgPath });
    const kinds = new Set(res.wedged.map((w) => w.kind));
    assert.ok(kinds.has("detached-head"));
    assert.ok(kinds.has("merge"));
    assert.equal(res.summary.wedged, 2);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("CLI --hook respects reminders mode, subagent stdin/env skip, and stays silent when clean", () => {
  const { base, repo } = makeRepoWithRemote();
  const cfgPath = join(base, "git-hygiene.json");

  try {
    // Create a detached HEAD so there is a deterministic finding regardless of age
    const sha = git(repo, ["rev-parse", "HEAD"]);
    git(repo, ["checkout", "--detach", sha]);

    // 1. reminders: "off" -> silent
    writeFileSync(cfgPath, JSON.stringify({ reminders: "off" }));
    const offRun = spawnSync(
      process.execPath,
      [AUDIT_SCRIPT, "--hook", "--event", "start", "--cwd", repo, "--config", cfgPath],
      { encoding: "utf8" },
    );
    assert.equal(offRun.status, 0);
    assert.equal(offRun.stdout.trim(), "");

    // 2. reminders: "start" with --event end -> silent
    writeFileSync(cfgPath, JSON.stringify({ reminders: "start" }));
    const wrongEvent = spawnSync(
      process.execPath,
      [AUDIT_SCRIPT, "--hook", "--event", "end", "--cwd", repo, "--config", cfgPath],
      { encoding: "utf8" },
    );
    assert.equal(wrongEvent.status, 0);
    assert.equal(wrongEvent.stdout.trim(), "");

    // 3. reminders: "start" with --event start -> emits 1-line notice
    const startRun = spawnSync(
      process.execPath,
      [AUDIT_SCRIPT, "--hook", "--event", "start", "--cwd", repo, "--config", cfgPath],
      { encoding: "utf8" },
    );
    assert.equal(startRun.status, 0);
    assert.match(startRun.stdout.trim(), /^\[git-hygiene\].*detached-head.*\/git-hygiene/);

    // 4. Subagent stdin payload -> silent
    const subagentStdin = spawnSync(
      process.execPath,
      [AUDIT_SCRIPT, "--hook", "--event", "start", "--config", cfgPath],
      {
        encoding: "utf8",
        input: JSON.stringify({ cwd: repo, agent_id: "sub-123" }),
      },
    );
    assert.equal(subagentStdin.status, 0);
    assert.equal(subagentStdin.stdout.trim(), "");

    // 5. Subagent env var -> silent
    const subagentEnv = spawnSync(
      process.execPath,
      [AUDIT_SCRIPT, "--hook", "--event", "start", "--cwd", repo, "--config", cfgPath],
      {
        encoding: "utf8",
        env: { ...process.env, CLAUDE_SUBAGENT: "1" },
      },
    );
    assert.equal(subagentEnv.status, 0);
    assert.equal(subagentEnv.stdout.trim(), "");

    // 6. Cursor hook format reads workspace_roots from stdin and emits additional_context JSON
    const cursorRun = spawnSync(
      process.execPath,
      [AUDIT_SCRIPT, "--hook", "--hook-format", "cursor", "--event", "start", "--config", cfgPath],
      {
        encoding: "utf8",
        input: JSON.stringify({ workspace_roots: [repo] }),
      },
    );
    assert.equal(cursorRun.status, 0);
    const cursorOut = JSON.parse(cursorRun.stdout);
    assert.match(cursorOut.additional_context, /^\[git-hygiene\].*detached-head/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("CLI runs when invoked through a directory symlink or Windows junction", () => {
  const { base, repo } = makeRepoWithRemote();
  const cfgPath = join(base, "missing.json");
  const linkDir = join(base, "linked-git-hygiene-scripts");
  symlinkSync(dirname(AUDIT_SCRIPT), linkDir, process.platform === "win32" ? "junction" : "dir");

  try {
    const run = spawnSync(
      process.execPath,
      [join(linkDir, "audit.mjs"), "--json", "--config", cfgPath],
      { encoding: "utf8", cwd: repo },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.ok(run.stdout.trim().length > 0, "expected JSON output from linked audit.mjs");
    const parsed = JSON.parse(run.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.isGitRepo, true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("CLI --hook suppresses Copilot and Antigravity subagents, keeps Antigravity root, reads workspacePaths, and emits host JSON formats", async () => {
  const { shouldSkipHook } = await import(AUDIT_URL);
  const { base, repo } = makeRepoWithRemote();
  const nonGit = mkdtempSync(join(tmpdir(), "git-hygiene-hook-nongit-"));
  const cfgPath = join(base, "git-hygiene.json");
  writeFileSync(cfgPath, JSON.stringify({ reminders: "start" }));

  try {
    const sha = git(repo, ["rev-parse", "HEAD"]);
    git(repo, ["checkout", "--detach", sha]);

    // Every snake_case and camelCase subagent flag must suppress the hook.
    const cfg = { reminders: "start" };
    for (const key of [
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
    ]) {
      const value = key.startsWith("is") || key.startsWith("stop") ? true : "sub-val";
      assert.equal(shouldSkipHook(cfg, "start", { [key]: value }, {}), true, `${key} should skip`);
    }

    // Subagent stdin payloads via real CLI invocations.
    for (const [label, payload] of [
      [
        "copilot camelCase subagent",
        { cwd: repo, sessionId: "s1", agentId: "sub-1", parentAgentId: "root-1" },
      ],
      [
        "copilot VS Code subagent",
        { cwd: repo, session_id: "s1", agent_type: "explore", parent_agent_id: "root-1" },
      ],
      [
        "antigravity child conversation",
        { workspacePaths: [repo], conversationId: "child-2", rootConversationId: "root-1" },
      ],
    ]) {
      const run = spawnSync(
        process.execPath,
        [AUDIT_SCRIPT, "--hook", "--event", "start", "--config", cfgPath],
        { encoding: "utf8", cwd: nonGit, input: JSON.stringify(payload) },
      );
      assert.equal(run.status, 0, label);
      assert.equal(run.stdout.trim(), "", `${label} must exit silently`);
    }

    // Antigravity root session (conversationId === rootConversationId) with process cwd outside git.
    const rootRun = spawnSync(
      process.execPath,
      [AUDIT_SCRIPT, "--hook", "--event", "start", "--config", cfgPath],
      {
        encoding: "utf8",
        cwd: nonGit,
        input: JSON.stringify({
          workspacePaths: [repo],
          conversationId: "root-1",
          rootConversationId: "root-1",
        }),
      },
    );
    assert.equal(rootRun.status, 0);
    assert.match(rootRun.stdout.trim(), /^\[git-hygiene\].*detached-head/);

    // Antigravity workspacePaths fallback without conversation IDs.
    const wsRun = spawnSync(
      process.execPath,
      [AUDIT_SCRIPT, "--hook", "--event", "start", "--config", cfgPath],
      {
        encoding: "utf8",
        cwd: nonGit,
        input: JSON.stringify({ workspacePaths: [repo] }),
      },
    );
    assert.equal(wsRun.status, 0);
    assert.match(wsRun.stdout.trim(), /^\[git-hygiene\].*detached-head/);

    // Copilot CLI hook format.
    const copilotRun = spawnSync(
      process.execPath,
      [AUDIT_SCRIPT, "--hook", "--hook-format", "copilot", "--event", "start", "--config", cfgPath],
      {
        encoding: "utf8",
        cwd: nonGit,
        input: JSON.stringify({ cwd: repo, sessionId: "s1" }),
      },
    );
    assert.equal(copilotRun.status, 0);
    const copilotOut = JSON.parse(copilotRun.stdout);
    assert.match(copilotOut.additionalContext, /^\[git-hygiene\].*detached-head/);

    // Antigravity hook format.
    const agRun = spawnSync(
      process.execPath,
      [
        AUDIT_SCRIPT,
        "--hook",
        "--hook-format",
        "antigravity",
        "--event",
        "start",
        "--config",
        cfgPath,
      ],
      {
        encoding: "utf8",
        cwd: nonGit,
        input: JSON.stringify({
          workspacePaths: [repo],
          conversationId: "root-1",
          rootConversationId: "root-1",
        }),
      },
    );
    assert.equal(agRun.status, 0);
    const agOut = JSON.parse(agRun.stdout);
    assert.match(
      agOut.injectSteps[0].systemMessage.systemMessage,
      /^\[git-hygiene\].*detached-head/,
    );
  } finally {
    rmSync(nonGit, { recursive: true, force: true });
    rmSync(base, { recursive: true, force: true });
  }
});

function commit(cwd, file, date = "2026-01-02T12:00:00Z") {
  writeFileSync(join(cwd, file), `${file}\n`);
  git(cwd, ["add", file]);
  git(cwd, ["commit", "-m", file], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
}

test("long-running wip/* work stays quiet while synced and is flagged once dirty or unsynced", async () => {
  const { auditRepo } = await import(AUDIT_URL);
  const { base, repo } = makeRepoWithRemote();
  const cfgPath = join(base, "missing-config.json");
  const audit = () => auditRepo({ cwd: repo, configPath: cfgPath, nowMs: Date.parse("2026-02-01T12:00:00Z") });

  try {
    // A synced wip/* branch checked out in a worktree, and a synced one that is not checked out.
    git(repo, ["branch", "wip/idle", "main"]);
    git(repo, ["push", "-u", "origin", "wip/idle"]);
    const wt = join(base, "wt-wip");
    git(repo, ["worktree", "add", "-b", "wip/lab", wt, "main"]);
    git(wt, ["push", "-u", "origin", "wip/lab"]);

    const synced = audit();
    assert.equal(synced.worktrees.find((w) => w.branch === "wip/lab").bucket, "active-long-running");
    assert.equal(synced.branches.some((b) => b.name.startsWith("wip/")), false);
    assert.equal(synced.summary.totalFindings, 0);
    assert.equal(synced.hookLine, null);

    writeFileSync(join(wt, "draft.txt"), "draft\n");
    const dirty = audit();
    const dirtyWt = dirty.worktrees.find((w) => w.branch === "wip/lab");
    assert.equal(dirtyWt.bucket, "needs-decision");
    assert.match(dirtyWt.reasons.join("; "), /uncommitted changes/);

    commit(wt, "draft.txt");
    git(repo, ["branch", "wip/local", "main"]);
    const unsynced = audit();
    assert.match(unsynced.worktrees.find((w) => w.branch === "wip/lab").reasons.join("; "), /1 unpushed commit\(s\) — sync to origin/);
    const local = unsynced.branches.find((b) => b.name === "wip/local");
    assert.equal(local.bucket, "needs-decision");
    assert.match(local.reasons.join("; "), /no remote upstream — push to origin/);
    assert.equal(unsynced.summary.needsDecision, 2);
    assert.match(unsynced.hookLine, /1 worktree/);
    assert.match(unsynced.hookLine, /1 unpushed local branch/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("commits on the local default branch and local-only branches are reported", async () => {
  const { auditRepo } = await import(AUDIT_URL);
  const { base, repo } = makeRepoWithRemote();
  const cfgPath = join(base, "missing-config.json");
  const nowMs = Date.parse("2026-02-01T12:00:00Z");

  try {
    git(repo, ["checkout", "-b", "feat/local-only"]);
    commit(repo, "local.txt");
    git(repo, ["checkout", "main"]);
    commit(repo, "direct.txt");

    const res = auditRepo({ cwd: repo, configPath: cfgPath, nowMs });
    assert.equal(res.summary.driftAhead, 1);
    assert.match(res.hookLine, /main ahead by 1 \(move to PR branch\)/);
    const local = res.branches.find((b) => b.name === "feat/local-only");
    assert.equal(local.bucket, "needs-decision");
    assert.equal(local.unpushedCount, 1);
    assert.equal(local.deleteCommand, null, "unpushed work is never offered for deletion");
    assert.equal(res.summary.totalFindings, 2);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a freshly merged branch and worktree are cleanable at once by default", async () => {
  const { auditRepo } = await import(AUDIT_URL);
  const { base, repo } = makeRepoWithRemote();
  const cfgPath = join(base, "missing-config.json");

  try {
    const now = new Date().toISOString();
    git(repo, ["checkout", "-b", "feat/done"]);
    commit(repo, "done.txt", now);
    git(repo, ["checkout", "main"]);
    git(repo, ["merge", "--no-ff", "feat/done", "-m", "merge feat/done"]);
    git(repo, ["push", "origin", "main"]);
    git(repo, ["worktree", "add", "-b", "feat/done-wt", join(base, "wt-done"), "main"]);

    const res = auditRepo({ cwd: repo, configPath: cfgPath });
    assert.equal(res.branches.find((b) => b.name === "feat/done").bucket, "safe-to-clean");
    assert.equal(res.worktrees.find((w) => w.branch === "feat/done-wt").bucket, "safe-to-clean");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("the current checkout does not hide dirty or unpushed long-running work", async () => {
  const { auditRepo } = await import(AUDIT_URL);
  const { base, repo } = makeRepoWithRemote();
  const cfgPath = join(base, "missing-config.json");
  const audit = () => auditRepo({ cwd: repo, configPath: cfgPath });

  try {
    git(repo, ["checkout", "-b", "wip/main-checkout"]);
    git(repo, ["push", "-u", "origin", "wip/main-checkout"]);
    const synced = audit();
    assert.equal(synced.worktrees[0].bucket, "current");
    assert.equal(synced.hookLine, null);

    commit(repo, "unpushed.txt");
    const unpushed = audit();
    assert.equal(unpushed.worktrees[0].bucket, "needs-decision");
    assert.match(unpushed.worktrees[0].reasons.join("; "), /1 unpushed commit\(s\)/);
    assert.match(unpushed.hookLine, /1 worktree/);

    git(repo, ["push"]);
    writeFileSync(join(repo, "dirty.txt"), "x\n");
    assert.match(audit().worktrees[0].reasons.join("; "), /uncommitted changes/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("each repository needs its own config: user defaults apply but do not count as configured", () => {
  const { base, repo } = makeRepoWithRemote();
  const userConfig = join(base, "user-config.json");
  const repoConfig = join(repo, ".balakit", "git-hygiene.json");
  const linked = join(base, "linked");
  const audit = (cwd) => {
    const env = { ...process.env, BALAKIT_GIT_HYGIENE_CONFIG: userConfig };
    const r = spawnSync(process.execPath, [AUDIT_SCRIPT, "--json"], { cwd, encoding: "utf8", env });
    return JSON.parse(r.stdout);
  };
  try {
    writeFileSync(userConfig, JSON.stringify({ ageHours: 24, stashAgeDays: 30 }));
    const before = audit(repo);
    assert.equal(before.configured, false);
    assert.equal(before.config.ageHours, 24);

    mkdirSync(dirname(repoConfig), { recursive: true });
    writeFileSync(repoConfig, JSON.stringify({ ageHours: 0, branchNaming: ["feat/*"], allowDirectCommits: true }));
    git(repo, ["worktree", "add", "-b", "feat/linked", linked]);
    for (const cwd of [repo, linked]) {
      const res = audit(cwd);
      assert.equal(res.configured, true, cwd);
      assert.equal(res.config.ageHours, 0);
      assert.equal(res.config.stashAgeDays, 30);
      assert.deepEqual(res.config.branchNaming, ["feat/*"]);
    }

    writeFileSync(join(repo, "direct.txt"), "x\n");
    git(repo, ["add", "direct.txt"]);
    git(repo, ["commit", "-m", "direct"]);
    assert.match(audit(repo).hookLine, /main ahead by 1 \(push\)/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
