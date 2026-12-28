# Git Hygiene Repository Interview

Run this **once per repository**, the first time the user asks for a git cleanup in a
repository that has no `<repo>/.balakit/git-hygiene.json`. Run it again when the user
invokes `/git-hygiene config` or asks to change the rules. Do not run it from a hook,
and do not run it in a repository where the user never asked for a cleanup.

Answers belong to this repository only. `balakit update` never writes this file.

Use the host's native structured question tool (`AskUserQuestion`, `AskQuestion`,
`question`, `request_user_input`, `vscode_askQuestions`, or `ask_user`) for every
choice. Keep options between 2 and 4. Put `(Recommended)` on the first option and
`Say this in plain English` on the last option. Emit brief context prose before each
blocking tool call.

## Before you ask

1. Read `<repo>/.balakit/release.md` if it exists. Reuse its hotfix pattern, long-running
   patterns, and direct-commit answer, and skip those questions.
2. Read `~/.balakit/git-hygiene.json` if it exists. Offer its values as the recommended
   answers. Do not copy them without asking.
3. List the branch names (`git branch -a --format="%(refname:short)"`) and propose the
   naming pattern that the repository already uses.
4. Skip any choice that the user already stated in chat.

## Step 0: Fast-track gate

- **Prompt:** No git cleanup rules are saved for this repository. How do you want to set them?
- **Options:**
  1. `Walk me through 5 short questions (Recommended)`
  2. `Use safe defaults` — saves the config schema below as it is, and continues the audit.
  3. `Audit once, save nothing` — continues with the defaults. The next cleanup asks again.
  4. `Say this in plain English`

## The 5 questions

Ask one question at a time.

### 1. Branch naming

- **Prompt:** How are branches named in this repository?
- **Options:** the pattern that you found (Recommended), `feat/*, fix/*, hotfix/*`, `No fixed pattern`,
  `Say this in plain English`.
- Save the patterns in `branchNaming`. Save `[]` for no fixed pattern.

### 2. Direct commits to the default branch

- **Prompt:** May work go straight to `<default branch>`, or only through a pull request?
- **Options:**
  1. `Pull request only (Recommended)` — `allowDirectCommits: false`. The audit flags local commits on the default branch.
  2. `Direct commits are fine` — `allowDirectCommits: true`. The audit reminds you to push them.
  3. `Say this in plain English`
- Branch protection on the remote always wins. Never bypass it, whatever the answer is.

### 3. Branches to keep

- **Prompt:** Which branches must never be proposed for cleanup?
- **Options:**
  1. `main, master, staging, develop, and wip/* (Recommended)`
  2. `Those, plus others I name` — for example `release/*` or `spike/*`
  3. `Say this in plain English`
- Append permanent branches to `protectedBranches`. Append long-running projects to
  `longRunningBranches`: the audit flags those only when they are dirty or not synced
  with `origin`.

### 4. Cleanup timing

- **Prompt:** When does a merged branch or worktree count as ready to clean?
- **Options:**
  1. `At once, stashes after 7 days (Recommended)` — `ageHours: 0`, `stashAgeDays: 7`
  2. `After 24 hours, stashes after 7 days` — `ageHours: 24`, `stashAgeDays: 7`
  3. `After 72 hours, stashes after 14 days` — `ageHours: 72`, `stashAgeDays: 14`
  4. `Say this in plain English`

### 5. Reminders

- **Prompt:** Should your coding tool remind you about leftover git clutter in this repository?
- **Options:**
  1. `Only when I run /git-hygiene (Recommended)` — `reminders: "manual"`
  2. `At session start via hook` — `reminders: "start"`
  3. `At session start and end via hooks` — `reminders: "both"`
  4. `Say this in plain English`

## Settings to offer only on request

- `action`: `"confirm"` (default), `"auto-prune-dead"` (runs `git worktree prune` for
  directories that are already gone, still confirms every real removal), or `"report-only"`.
- `harnessManaged`: `"flag-only"` (default) or `"allow-confirm-if-stale"` for worktrees that
  AI tools created.
- `reminders`: `"end"` or `"off"`.

## Config schema (`<repo>/.balakit/git-hygiene.json`)

Write valid JSON with 2-space indentation. Never store secrets.

```json
{
  "version": 1,
  "reminders": "manual",
  "action": "confirm",
  "ageHours": 0,
  "stashAgeDays": 7,
  "branchNaming": [],
  "allowDirectCommits": false,
  "protectedBranches": ["main", "master", "staging", "develop"],
  "longRunningBranches": ["wip/*"],
  "harnessManaged": "flag-only",
  "checks": {
    "worktrees": true,
    "branches": true,
    "stashes": true,
    "wedged": true,
    "drift": true
  }
}
```

In a linked worktree, write the file in the main worktree. The audit reads it from there.

`~/.balakit/git-hygiene.json` is optional. It holds personal defaults under the
repository file, and it never replaces the interview.

## After saving config

1. Print the saved file path and a 1-line summary of active settings.
2. Tell the user that the file is new in the working tree. The team can commit it to share
   the rules, or the user can add `.balakit/git-hygiene.json` to `.git/info/exclude`.
3. If `reminders` is `"start"`, `"end"`, or `"both"`, offer to install the native host
   hook using the hook setup guide.
4. If `reminders` changed to `"off"` or `"manual"`, remind the user that any existing
   hook becomes silent in this repository (and offer to remove it cleanly).
5. Continue the audit unless the user asked for config setup only.
