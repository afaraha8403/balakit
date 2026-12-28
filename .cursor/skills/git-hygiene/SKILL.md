---
name: git-hygiene
description: >-
  Audit and safely clean local git workspace clutter: stale or prunable worktrees,
  harness-managed worktrees, merged or squash-merged [gone] local branches, aged
  stashes, wedged git states, and local default-branch drift. Runs a fast offline
  Node audit script, interviews the user once per repository and saves the rules
  in <repo>/.balakit/git-hygiene.json, and optionally wires native host lifecycle
  hooks. Apply when the user asks to clean up worktrees, prune old branches, check
  git hygiene, tidy a repo after agent sessions, or configure git cleanup reminders.
  Use release-deploy for tags and releases.
user-invocable: true
disable-model-invocation: false
version: "1.0.0"
author: "Ali Farahat"
tags: ["git", "worktrees", "branches", "stashes", "hygiene", "cleanup", "hooks"]
---

# Git Hygiene

> **Leading words:** script first; harness ownership; safety floor; interview once;
> offline hooks; confirm before delete.

Audit and clean local git workspace clutter without deleting active agent worktrees
or unmerged work.

**Trigger:** `/git-hygiene`, `/git-hygiene config`, `/git-hygiene --all` (ignores
age floor), or any request to clean stale worktrees, merged branches, forgotten
stashes, or wedged git states.

## Core model

- **Script first:** Run `scripts/audit.mjs --json` before proposing any cleanup.
  Never assemble ad-hoc git loops when the audit script already computes ground truth.
- **Harness ownership:** Worktrees under `.claude/worktrees/`, `.cursor/worktrees/`,
  T3 worktree directories, `.codex/worktrees/`, or `.antigravity/worktrees/` belong
  to an AI harness. Flag them so the user settles them through the host UI or tool
  (for example, archiving a thread) instead of running `git worktree remove` behind
  the harness's back.
- **Safety floor (non-overridable):** Never delete dirty worktrees, unpushed commits,
  locked worktrees, protected branches, or branches with an open pull request without
  explicit human confirmation. Never expire `git reflog` or rewrite shared history.
- **Good habits (every repository, before any interview):**
  - **Never bypass branch protection.** If the remote refuses a direct push, use a pull request.
  - **Sync with the remote often:** Fetch and prune remotes, fast-forward local default and integration branches, and push active and long-running branches, so no work exists on one machine only.
  - **Keep long-running branches:** Leave branches and worktrees that match `longRunningBranches` (default `wip/*`) intact. Flag them only when they are dirty or not synced with `origin`.
  - **Clean up after a merge:** Remove merged local branches and worktrees when the work is complete, then fast-forward the default branch (`git pull --ff-only`).
  - **Classify before you delete:** Decide whether a branch holds **long-running work** (keep, push often) or a **completed change** (clean up after the merge). If it is unclear, ask. Never delete long-running work on a guess.
- **Repository rules come from the user:** Branch naming, direct commits to the default
  branch, protected branches, and cleanup timing live in `<repo>/.balakit/git-hygiene.json`.
  Interview the user once per repository, on the first cleanup request. Do not assume that
  the answers of one repository apply to another.
- **Offline hooks:** Optional host lifecycle hooks run `scripts/audit.mjs --hook`
  offline (`<100ms`, zero `git fetch`, zero output when clean, skipped in subagents).

## Workflow

Copy these numbered steps into the session todo list verbatim before acting. Mark
any skipped step with `skip: <reason>` or `n/a: <reason>`.

1. **Run deterministic audit (script first)**
   - Resolve the `scripts/audit.mjs` path next to this `SKILL.md`.
   - Run `node <skill-dir>/scripts/audit.mjs --json` (pass `--age-hours 0` if the
     user asked for `--all` or wants today's merged branches included).
   - If `isGitRepo` is `false`, report that the current folder is not a git repo and
     stop.

2. **First-time setup or `/git-hygiene config` (interview once)**
   - If `configured` is `false` (this repository has no `.balakit/git-hygiene.json`) or
     the user asked to change the rules, load [references/interview.md](references/interview.md).
   - Emit a short status summary first, then invoke the host's native structured
     question tool (`AskUserQuestion`, `AskQuestion`, `question`, `request_user_input`,
     `vscode_askQuestions`, or `ask_user`; max 4 options, `(Recommended)` first,
     `Say this in plain English` last; plain numbered fallback only if zero question
     tools exist).
   - Write `<repo>/.balakit/git-hygiene.json` (never write configs inside this skill's
     installation directory). `balakit update` never touches this file.
   - If the user chose `start`, `end`, or `both` reminders, load
     [references/hooks.md](references/hooks.md) and offer to wire the native hook for
     their active harness.

3. **Optional remote prune refresh**
   - Only when the user runs interactive cleanup and a remote exists, offer to run
     `node <skill-dir>/scripts/audit.mjs --fetch --json` (runs `git fetch --prune`)
     so squash-merged `[gone]` branches and default-branch drift are current.
   - Skip if offline, if the user already fetched, or if the audit is `--report-only`.

4. **Check open pull requests on candidates**
   - If `gh` is authenticated and any non-merged or `[gone]` branch/worktree appears in
     the candidates, run `gh pr list --state open --json headRefName,number,url` to
     verify no candidate has an open PR. Move any open-PR branch to **Needs decision**.

5. **Present the classified report**
   - Show one concise table grouped into these buckets (omit empty buckets):
     - **Safe to clean:** prunable worktree registrations, clean merged worktrees past
       age floor, merged (`git branch -d`) and `[gone]` (`git branch -D`) branches
       (clean up immediately once merged and complete).
     - **Long-running projects (preserved):** clean, remote-synced branches/worktrees
       matching `longRunningBranches` (for example `wip/*`) are
       preserved as `active-long-running` — never proposed for deletion. If dirty or
       unsynced with `origin`, move to **Needs decision** and nudge to sync.
     - **Harness-managed (harness ownership):** list owner, path, branch, and age;
       recommend settling in the host UI/tool.
     - **Needs decision (safety floor):** dirty or unpushed worktrees, unsynced
       long-running projects, locked worktrees, local-only unpushed branches (no
       remote upstream), open-PR branches, aged stashes (`stash@{N}` with age and
       subject), and wedged states (merge/rebase/cherry-pick/bisect, detached `HEAD`,
       stale `index.lock`). For unmerged non-WIP branches/worktrees, explicitly assess
       whether it is a long-running project (keep + sync) or finished work (clean up).
     - **Local drift:** default branch behind `origin/<default>` (suggest
       `git pull --ff-only`) or ahead of `origin/<default>` (suggest a push
       when `allowDirectCommits` is `true`; otherwise suggest a move to a PR branch, and
       confirm with the user before you reset the local default branch).
   - If zero findings exist, state that the workspace is clean and stop.

6. **Confirm before delete and execute**
   - If `action` is `report-only`, print exact commands and stop without modifying git.
   - If `action` is `auto-prune-dead`, you may run `git worktree prune` for prunable
     registrations whose directory is already missing; still confirm every real
     worktree or branch removal.
   - Emit the exact command list first, then invoke the host's native structured
     question tool to confirm which safe actions to run (for example: clean all safe
     items, pick items one by one, report only, or `Say this in plain English`).
   - For `[gone]` branches that require `git branch -D`, show each branch's last
     commit subject before deleting so the user confirms it landed as a squash merge.
   - Run only approved commands, then re-run `scripts/audit.mjs --json` to prove the
     cleaned state on the real repository.

## Hard rules

- Never add a standing session-start git rule to a team's `AGENTS.md`, `CLAUDE.md`,
  or `rules/base.mdc`. Reminders belong in opt-in host hooks or explicit invocation.
- Never run `git worktree remove --force` or `git branch -D` without explicit user
  confirmation for that specific item.
- Never delete harness-managed worktrees unless the user explicitly overrides the
  `flag-only` warning for that path.
- Never write user or repo configs inside `.agents/skills/`, `.claude/skills/`,
  `.cursor/skills/`, or `skills/git-hygiene/`.

## Reply contract

End every run with:
- Repo, current branch, and active config source (or `defaults`).
- Classified findings table (or `Clean`).
- Exact commands executed and post-cleanup verification count (when edits ran).
- Hook status if hooks were installed, updated, or skipped.

## References

| File | Load when |
| --- | --- |
| [references/interview.md](references/interview.md) | First run (`configured: false`) or `/git-hygiene config` |
| [references/hooks.md](references/hooks.md) | User enables or removes reminder hooks (`start`, `end`, `both`, `off`) |
| `scripts/audit.mjs` | Every run (execute via `node`, do not paste into context) |
