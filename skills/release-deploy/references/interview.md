# First-time release interview

Run this **once per repository** the first time the user asks to release (beta or production) and no `.balakit/release.md` exists at the repository root.

Goal: capture how *this* project ships so later releases are mechanical. Keep questions short. Skip anything already obvious from the repo (`.github/workflows/`, `package.json`, `wrangler.toml`, Electron/Tauri configs, default branch via `gh repo view --json defaultBranchRef`) — confirm instead of re-asking.

Invoke the host's native structured question tool (`AskUserQuestion`, `AskQuestion`, `question`, `request_user_input`, `vscode_askQuestions`, or `ask_user`; 2–4 options max) when a choice is real. Prompt in plain English. Last option is always `Say this in plain English` (meta: rephrase + example, do not advance). Numbered text fallback only if zero question tools are declared.

After answers, write `<repo>/.balakit/release.md` using [project.template.md](project.template.md) (never write inside the skill installation folder). Tell the user the path and whether to commit or gitignore it.

## Repo metadata

```bash
gh repo view --json nameWithOwner,defaultBranchRef
```

### Questions (ask conversationally; batch related ones)

If `<repo>/.balakit/git-hygiene.json` exists, reuse its `branchNaming`, `allowDirectCommits`, and `longRunningBranches` answers, and skip those questions.

### 1. Channels & branches

Offer a map that fits the repository's real branches. Never write a map the user did not pick.

1. Which branches ship which channel?
   - `Default branch only` — betas and production releases both come from `main`/`master`.
   - `Beta from staging` — betas come from `staging`; production comes from the default branch.
   - `Staging is for local builds` — betas and production come from the default branch; `staging` is for local dev builds that are never published.
2. What must pass before a merge into a release branch? CI checks only, or also a manual test of a local build (name the operating systems).
3. Do hotfix or long-running branches follow a naming pattern (for example `hotfix/<slug>`, `wip/<name>`)?
4. Probe `gh api repos/<owner>/<repo>/rules/branches/<branch>`. Confirm whether the release branch is PR-only and which checks are required.

### 2. Versioning

1. Confirm tag shape: production `vX.Y.Z`, beta `vX.Y.Z-beta.N`.
2. When cutting a beta that also bumps the base version (e.g. first beta of `1.5.0`), who decides MAJOR/MINOR/PATCH — agent proposes from changelog, or user always states it?
3. Path to changelog (default `CHANGELOG.md`). Keep a Unreleased section? (recommended)

### 3. GitHub Actions / CI

1. Which workflow file(s) run on release tags? (path under `.github/workflows/`)
2. If there are two channels, do they share one workflow with environment filters, or separate workflows?
3. What event triggers deploy — `release: types: [published]`, `push: tags: ['v*']`, or other?
4. Any required secrets/environments (`staging`, `production`) the agent should know exist but never print?

### 4. Deploy targets (pick all that apply)

Ask which apply, then drill into that platform:

| Target | Follow-up |
|--------|-----------|
| Cloudflare Worker / Pages | Staging vs production Worker/Pages names or URLs; env bindings. See [platforms/cloudflare.md](platforms/cloudflare.md). |
| Other web (Vercel, Fly, k8s, …) | Staging vs production URLs; how tag maps to environment. |
| Desktop app | OS targets, artifact names, signing/notarization, beta vs prod update channel. See [platforms/desktop.md](platforms/desktop.md). |
| Mobile (App Store / Play) | Only if relevant: beta track vs production; whether this skill stops at GitHub Release artifacts. |
| Library / npm / other | Registry + how tags map to publish. |

### 5. Release notes & assets

1. Notes always from `CHANGELOG.md` section matching the version?
2. Attach build artifacts from Actions, or leave release body-only?
3. Mark GitHub Releases as prerelease for betas? (default **yes**)

### 6. Guardrails

1. Require clean working tree? (default **yes**)
2. Require CI green on the commit before tagging? (default **yes** if checks exist)
3. Anyone/approval needed before production tags? (record; agent must pause and confirm)

## After the interview

1. Write `<repo>/.balakit/release.md` from the template.
2. Optionally list discovered workflow files the user confirmed.
3. Proceed with the requested release using that config.
4. If the user only wanted setup, stop after writing `.balakit/release.md`.
