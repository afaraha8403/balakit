# GitHub CLI release workflow

Use `gh` and `git` matching the active OS shell (`bash`/`zsh` on Linux/macOS; PowerShell on Windows).

## Preconditions

From `.balakit/release.md` + user confirmation:

- Channel and branch match `.balakit/release.md`
- Branch protection probed (`gh api repos/<owner>/<repo>/rules/branches/<branch>`); on protected branches, version bump landed via `release/<tag>` PR with required CI green and local `<branch>` fast-forwarded (`git pull --ff-only`)
- Intended commit is HEAD (with `package.json`, `CHANGELOG.md`, and sync/platform manifests already committed and pushed)
- Next tag string confirmed
- Changelog notes verified (`## [vX.Y.Z]`)
- Guardrails satisfied (clean tree, CI green)
- Tag-CI ownership checked (`.github/workflows/release*.yml`): determine whether pushing `v*` already creates the GitHub Release in Actions!

Useful checks:

```bash
git status
git branch --show-current
git log -1 --oneline
gh auth status
gh repo view --json nameWithOwner,defaultBranchRef
gh api repos/<owner>/<repo>/rules/branches/<branch>
gh release list --limit 20
git tag -l "v*" --sort=-v:refname | head -n 20   # PowerShell: | Select-Object -First 20
```

## Protected-branch version bump (PR-first)

When `rules/branches/<branch>` returns a `pull_request` rule or direct pushes are blocked:

```bash
git checkout <branch>
git pull --ff-only
git checkout -b "release/v1.4.0"
# Bump version manifests + CHANGELOG.md, run repo preflight/fmt/tests, then commit
git push -u origin "release/v1.4.0"
gh pr create --base <branch> --title "Release v1.4.0" --body "Version bump and changelog for v1.4.0."
# Wait for required CI checks, merge PR, delete release branch
git checkout <branch>
git pull --ff-only
```

Then proceed to Path A or Path B on the merged commit.

## Path A — Tag-triggered CI owns GitHub Release (`push: tags: ['v*']`)

When a workflow in `.github/workflows/` triggers on `v*` tags and runs `gh release create` / `npm publish`, push the annotated tag ONLY (do **not** run `gh release create` locally):

```bash
git tag -a "v1.4.0" -m "v1.4.0"
git push origin "v1.4.0"
```

## Path B — CLI creates the GitHub Release (`release: [published]` or no tag-release job)

Prefer letting `gh` create the tag and release from the target branch or SHA:

### Beta (branch from project config)

```bash
gh release create "v1.4.0-beta.1" --target <beta-branch> --title "v1.4.0-beta.1" --notes-file notes.md --prerelease
```

### Production (branch from project config)

```bash
gh release create "v1.4.0" --target <production-branch> --title "v1.4.0" --notes-file notes.md
```

Notes:
- Write extracted changelog body to a temporary `notes.md` (and clean it up afterward).
- `--target` must match the release branch or exact commit SHA for that channel.
- Do not push tags or create releases until the user confirms the version.

## Watch deployment

1. Open or watch the workflow named in project config:

```powershell
gh run list --limit 5
gh run watch
```

2. Or link the release:

```powershell
gh release view "v1.4.0" --web
```

3. Verify using the beta/production URL or artifact checks from project config.

## Failure handling

- If the release was created but the workflow failed: report the run URL; do **not** delete the tag unless the user asks.
- If tagging the wrong branch was requested: refuse and explain channel rules.
- If `gh` auth fails: stop and ask the user to authenticate (`gh auth login`).

## Safety

- No `git push --force` on tags
- No rewriting published release notes unless the user asks
- No tag from a branch that project config does not map to that channel, unless the user explicitly overrides
