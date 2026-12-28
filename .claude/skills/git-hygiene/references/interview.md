# Git Hygiene Preference Interview

Run this **once per user** when `~/.balakit/git-hygiene.json` does not exist, or when
the user invokes `/git-hygiene config` (or asks to change cleanup preferences).

Use the host's native structured question tool (`AskUserQuestion`, `AskQuestion`,
`question`, `request_user_input`, `vscode_askQuestions`, or `ask_user`) for every
choice. Keep options between 2 and 4. Put `(Recommended)` on the first option and
`Say this in plain English` on the last option. Emit brief context prose before each
blocking tool call.

## Step 0: Fast-track gate

Ask one upfront question so users with no strong preference or users who want
reminders off finish in one click:

- **Prompt:** How should git hygiene work for you across repositories?
- **Options:**
  1. `Use safe defaults (Recommended)` — saves defaults (`reminders: "manual"`,
     `action: "confirm"`, `ageHours: 0`, `stashAgeDays: 7`, `harnessManaged: "flag-only"`),
     skips remaining questions, and continues the audit.
  2. `Walk me through preferences` — asks the 4 short questions below.
  3. `Keep reminders off, audit once now` — saves `reminders: "off"`, installs no
     hooks, and continues the one-shot audit.
  4. `Say this in plain English`

## The 4 preference questions (only when customizing)

Ask one question at a time. Skip any choice the user already stated in chat.

### 1. Reminder timing

- **Prompt:** When should your coding harness remind you about leftover git clutter?
- **Options:**
  1. `At session start via hook (Recommended)` — `reminders: "start"`
  2. `At session start and end via hooks` — `reminders: "both"`
  3. `Only when I run /git-hygiene` — `reminders: "manual"`
  4. `Say this in plain English`

*(Note: If the user asks for `end` only or `off` via free text, save `"end"` or `"off"`.)*

### 2. Cleanup action posture

- **Prompt:** When clutter is found, how hands-on should cleanup be?
- **Options:**
  1. `Ask before deleting anything (Recommended)` — `action: "confirm"`
  2. `Auto-prune missing dirs, ask on rest` — `action: "auto-prune-dead"` (allows quiet
     `git worktree prune` for already-deleted directories; still confirms every real
     worktree or branch removal)
  3. `Report only, never run git delete` — `action: "report-only"`
  4. `Say this in plain English`

### 3. Age floor and protected branches

- **Prompt:** How old must a worktree or branch be before it counts as stale?
- **Options:**
  1. `Flag at once, stashes after 7 days (Recommended)` — `ageHours: 0`, `stashAgeDays: 7`
  2. `Wait 24 hours, stashes after 7 days` — `ageHours: 24`, `stashAgeDays: 7`
  3. `Wait 72 hours, stashes after 14 days` — `ageHours: 72`, `stashAgeDays: 14`
  4. `Say this in plain English`

Always protect `main`, `master`, `staging`, and `develop`. If the user names extra
protected branches or patterns (such as `release/*` or `prod`), append them to
`protectedBranches`.

Branches that match `wip/*` are long-running projects. The audit keeps them and flags them only when
they are dirty or not synced with `origin`. If the user names other long-running patterns (such as
`spike/*`), append them to `longRunningBranches`.

### 4. Harness-managed worktrees

- **Prompt:** How should worktrees created by AI tools (Claude Code, Cursor, T3 Code) be handled?
- **Options:**
  1. `Flag only, settle in host UI (Recommended)` — `harnessManaged: "flag-only"`
  2. `Allow confirmed removal when stale` — `harnessManaged: "allow-confirm-if-stale"`
  3. `Say this in plain English`

## Config schema (`~/.balakit/git-hygiene.json`)

Write valid JSON with 2-space indentation. Never store secrets or repo-specific paths
in the global file.

```json
{
  "version": 1,
  "reminders": "start",
  "action": "confirm",
  "ageHours": 0,
  "stashAgeDays": 7,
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

### Optional repository override

Only create `<repo>/.balakit/git-hygiene.json` when the user explicitly asks for a
project-specific override (for example, protecting `release/*` or disabling `stashes`
in one repo). Recommend adding `.balakit/git-hygiene.json` to `.git/info/exclude` or
`.gitignore` unless the team agreed to share protected branch rules.

## After saving config

1. Print the saved file path and a 1-line summary of active settings.
2. If `reminders` is `"start"`, `"end"`, or `"both"`, offer to install the native host
   hook using the hook setup guide.
3. If `reminders` changed to `"off"` or `"manual"`, remind the user that any existing
   hook becomes silent automatically (and offer to remove it cleanly).
4. Continue the audit unless the user asked for config setup only.
