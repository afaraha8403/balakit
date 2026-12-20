# PR Artifacts CLI, MCP, and REST Reference

Load this reference when probing enablement, running `gh pr-artifact`, calling
GitHub MCP artifact tools, or falling back to `gh api`.

## 1. Live enablement probe (read-only)

Run one read-only check against an existing PR before attempting any write.

**With `gh pr-artifact`:**

```bash
gh pr-artifact list 123 --repo OWNER/REPO
```

**With `gh api` (works even without the extension installed):**

```bash
gh api -i repos/OWNER/REPO/pulls/123/artifacts
```

**PowerShell 5.1 / 7:**

```powershell
gh api -i repos/OWNER/REPO/pulls/123/artifacts 2>&1 | Select-Object -First 5
```

| HTTP status / result | Meaning | Action |
| --- | --- | --- |
| `200 OK` (`[]` or JSON array) | Pull Request Artifacts is enabled | Enforce `pr-artifacts` workflow |
| `404 Not Found` | Feature preview is disabled for this account/repo, or PR number does not exist | Verify PR exists (`gh pr view`); if PR exists, treat feature as disabled and skip |
| `403 Forbidden` | Feature blocked by org policy or token lacks `pull_requests` permission | Report exact status and skip (or request proper token scope) |
| `401 Unauthorized` | Not authenticated (`gh auth status`) | Authenticate `gh` or record `n/a: unauthenticated` |

To enable the public preview manually on GitHub.com: **Profile picture →
Feature preview → Pull Request Artifacts → Enable**.

## 2. `gh-pr-artifact` CLI extension

Requires GitHub CLI (`gh`) v2.0+.

```bash
# Check installation and auth
gh pr-artifact --help
gh auth status --hostname github.com

# Install or upgrade
gh extension install github/gh-pr-artifact
gh extension upgrade github/gh-pr-artifact
```

Always pass an explicit `--repo [HOST/]OWNER/REPO` (`-R`) with a PR number, or
pass a full PR URL (`https://github.com/OWNER/REPO/pull/123`), so you never
publish to the wrong checkout.

### `list`

```bash
gh pr-artifact list 123 --repo OWNER/REPO
gh pr-artifact list 123 --repo OWNER/REPO --commit all
gh pr-artifact list 123 --repo OWNER/REPO --type generic --json number,name,type,commitOid,url
```

- Default lists artifacts for the PR head commit plus unassociated fallbacks.
- `--commit all` shows the newest retained version across all commits.
- `--commit current` or a full 40/64-char lowercase hex SHA selects that commit.
- Piped output is headerless tab-separated rows: `number`, `name`, `type`, `commitOid`, `updatedAt`.
- Empty list exits `0` (prints nothing when piped). Nonzero exit is a real error. Never treat an error as an empty PR.

### `view`

```bash
gh pr-artifact view 123 7 --repo OWNER/REPO
gh pr-artifact view 123 7 --repo OWNER/REPO --version 2
gh pr-artifact view 123 7 --repo OWNER/REPO --json number,name,type,commitOid,url,body
gh pr-artifact view 123 7 --repo OWNER/REPO --json versions
```

- Takes artifact **number** (or artifact URL), not name.
- Accepts only one of `--version`, `--json`, or `--web`. Never use `--web` in non-interactive sessions.
- JSON fields: `body`, `commitOid`, `createdAt`, `creator`, `id`, `name`, `number`, `type`, `updatedAt`, `updatedByActor`, `url`, plus `versions` (edit history newest first).

### `publish`

Creates a new artifact or replaces the content of your own existing artifact
with the same name in one atomic request. Other users' artifacts with the same
name are never touched.

```bash
# Markdown report from a file (recommended for multiline content)
gh pr-artifact publish 123 --repo OWNER/REPO \
  --name verification-report \
  --body-file ./report.md

# Embedded HTML report (.html / .htm auto-sets type embedded_html)
gh pr-artifact publish 123 --repo OWNER/REPO \
  --name visual-diff \
  --body-file ./visual-diff.html

# Pin to the exact commit SHA verified (40- or 64-char lowercase hex)
gh pr-artifact publish 123 --repo OWNER/REPO \
  --name verification-report \
  --body-file ./report.md \
  --commit 6dcb09b5b57875f334f61aebed695e2e4193db5e

# Unassociated version that stays in default list across new commits
gh pr-artifact publish 123 --repo OWNER/REPO \
  --name overview \
  --body-file ./overview.md \
  --commit ''
```

Rules and constraints:
- Supply either `--body` or `--body-file` (use `-` for stdin), or positional files (`report.md 'plan.md#Implementation plan'`). Never combine positional files with body flags.
- `--body` and `--body-file -` require `--name`.
- Body must be nonblank UTF-8 text. Binary files are refused.
- Types: `generic` (default Markdown) or `embedded_html` (auto for `.html`/`.htm`, or set with `--type`). Type is immutable once created.
- Names must start and end with a letter or number. They may contain letters, numbers, combining marks, spaces, periods, hyphens, and underscores (max 231 chars). Never use digits-only names.

### `edit`

Updates any artifact by number, or your own artifact by name.

```bash
gh pr-artifact edit 123 7 --repo OWNER/REPO --body-file ./report.md
gh pr-artifact edit 123 7 --repo OWNER/REPO --attach ./screenshots/after.png
gh pr-artifact edit 123 7 --repo OWNER/REPO --commit FULL_OID
gh pr-artifact edit 123 7 --repo OWNER/REPO --restore-version 2
```

- Editing by number can change another user's artifact — verify ownership with `list` or `view` first.
- Cannot rename artifacts and cannot remove a commit association (`--commit ''` is refused on `edit`).
- `--restore-version N` restores version `N` as a new version (`skipped` if unchanged).

### `delete`

```bash
gh pr-artifact delete 123 7 --repo OWNER/REPO --yes
gh pr-artifact delete 123 verification-report --repo OWNER/REPO --yes
```

- Deletion is permanent. Deleted artifacts cannot be restored.
- Always get explicit user confirmation first. In non-TTY sessions, `--yes` is required. Declining a prompt exits with status `2`.

### Attachments (`--attach`, generic Markdown only)

Reference local files in Markdown normally, then pass one `--attach` per file
(never comma-separated):

```bash
gh pr-artifact publish 123 --repo OWNER/REPO \
  --name visual-report \
  --body-file ./report.md \
  --attach ./screenshots/before.png \
  --attach ./screenshots/after.png
```

- Matching local Markdown destinations are rewritten to native GitHub user-attachment URLs. Paths inside code fences and inline code are not rewritten.
- Unreferenced attachments are appended to the body. Supply alt text for an appended image with `'./after.png#Updated checkout layout'`. Videos do not accept `#alt text`.
- A standalone inline image reference to a video (`![](./demo.mp4)` in its own paragraph) becomes a bare player URL. Reference-style image syntax for videos is rejected.

| Constraint | Limit |
| --- | --- |
| Attachments per command | 50 distinct files |
| Images | PNG, JPG, JPEG, GIF, WebP, SVG; max 10 MiB each |
| Videos | MP4, MOV, WebM; max 100 MiB each (server plan limit may be lower) |
| Local files | Nonempty regular files; no directories or stdin |
| Permissions | Write access to repo; GitHub Actions needs `contents: write` + `pull-requests: write`; Enterprise Server uploads unsupported |

### Write output and partial-failure handling

When piped (non-TTY), `publish` and `edit` emit five tab-separated fields:

```text
status	artifact-number	name	source	reason
```

- Full success: exit code `0`, empty `reason`, status `created`, `updated`, `restored`, or `skipped`.
- Partial failure: uploads stop at the first failing file. If earlier files uploaded, the extension still saves the body with those URLs, emits `created`/`updated` with a nonempty `reason`, and exits nonzero.
- **Never blindly retry a failed or partial publish.** Uploaded assets cannot be undone and retrying can orphan duplicate uploads. Inspect the error and saved artifact first, fix the cause, and update cleanly.

## 3. GitHub MCP Server (`pull_request_artifacts`)

Available in GitHub MCP Server v2.3.0+ when enabled via
`--features=pull_request_artifacts` or `GITHUB_FEATURES=pull_request_artifacts`.

| Tool | Actions | Required fields | Notes |
| --- | --- | --- | --- |
| `pull_request_artifact_read` | `list`, `get` | `owner`, `repo`, `pull_number` | Read-only probe and inspection |
| `pull_request_artifact_write` | `publish`, `update`, `delete` | `owner`, `repo`, `pull_number` | Text Markdown and `embedded_html`; use `gh pr-artifact --attach` for local image/video uploads |

## 4. REST API fallback (`gh api`)

Use when neither GitHub MCP nor `gh-pr-artifact` is available (text Markdown or
`embedded_html` only).

| Operation | Method & Path | Payload / Query |
| --- | --- | --- |
| List | `GET /repos/{owner}/{repo}/pulls/{pull_number}/artifacts` | Optional `?commit_oid=current\|all\|<sha>&per_page=100` |
| Get | `GET /repos/{owner}/{repo}/pulls/{pull_number}/artifacts/{number}` | Returns `{ artifact, versions, has_next_page }` |
| Publish (create/replace) | `PUT /repos/{owner}/{repo}/pulls/{pull_number}/artifacts/{name}` | `{ "type": "generic" \| "embedded_html", "body": "...", "commit_oid": "<full-sha>" }` |
| Update | `PATCH /repos/{owner}/{repo}/pulls/{pull_number}/artifacts/{identifier}` | `{ "body": "...", "commit_oid": "<full-sha>" }` (omit unchanged fields) |
| Delete | `DELETE /repos/{owner}/{repo}/pulls/{pull_number}/artifacts/{identifier}` | None (irreversible) |

Example via `gh api`:

```bash
gh api --method PUT repos/OWNER/REPO/pulls/123/artifacts/verification-report \
  -f type=generic \
  -F body=@report.md \
  -f commit_oid="$(git rev-parse HEAD)"
```

Artifact page URL format (the API does not return it):
`https://github.com/OWNER/REPO/pull/<pull_number>/artifacts/<artifact_number>`
