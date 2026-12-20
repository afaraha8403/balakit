---
name: pr-artifacts
description: >-
  Publish, update, inspect, and enforce commit-linked proof artifacts on GitHub
  Pull Requests using the PR Artifacts tab (Markdown with image/video
  attachments or self-contained embedded HTML). Probes whether Pull Request
  Artifacts is enabled on GitHub and enforces attaching proof before a PR is
  marked ready. Apply when opening, updating, or reviewing a GitHub PR,
  publishing visual diffs, walkthrough videos, verification reports, or
  interactive HTML demos, or running gh pr-artifact / GitHub MCP
  pull_request_artifact tools. Use proving-change-safety to prove one safety
  fact locally before opening a PR. Use verify-app to build or refresh a
  repo-local app verification skill. Do not use for GitHub Actions workflow
  artifacts, PR comments, or PR descriptions.
user-invocable: true
disable-model-invocation: false
version: "1.0.0"
author: "Ali Farahat"
tags: ["github", "pull-request", "artifacts", "proof", "verification", "review", "visual-diff"]
---

# Pull Request Artifacts

> **Leading words:** probe before publish, commit-linked proof, stable artifact
> name, artifacts tab not comment walls, read-only check first, no secrets in
> uploads.

Attach verifiable, commit-linked proof directly to a GitHub Pull Request's
**Artifacts tab** instead of burying screenshots, test logs, or demos inside
conversation comments.

## Enforcement contract

When opening, updating, or readying a GitHub Pull Request, run a **read-only
check first**. Check whether Pull Request Artifacts is enabled for the account
and repository:

| Probe result | State | Required action |
| --- | --- | --- |
| `200 OK` (or MCP `pull_request_artifact_read` succeeds) | **Enabled & enforced** | Complete the workflow below and attach commit-linked proof before marking the PR ready. |
| `404 Not Found` or `403 Forbidden` (feature preview off or repo policy blocks it) | **Disabled** | Stop cleanly. Record `skip: PR Artifacts disabled on GitHub (<status>)`. Do not loop or fake an artifact. |
| `401 Unauthorized`, unauthenticated `gh`, non-GitHub remote, or no PR exists yet | **Unavailable** | Record `n/a: <reason>`. If a PR will be opened now, open the PR first, then run the probe. |

Read-only probes never write shared content:
- **GitHub MCP:** call `pull_request_artifact_read` (`list`) for `owner`, `repo`, `pull_number`.
- **GitHub CLI extension:** `gh pr-artifact list <pr> --repo OWNER/REPO`
- **REST fallback (`gh api`):** `gh api repos/OWNER/REPO/pulls/<pr>/artifacts`

## Transport order

Stop at the first transport that supports the payload:

1. **GitHub MCP Server** (`pull_request_artifact_read` / `pull_request_artifact_write` on v2.3.0+ with `pull_request_artifacts`). Use for text Markdown or `embedded_html` when declared.
2. **`gh pr-artifact` CLI extension** (`github/gh-pr-artifact`). Required for `--attach` screenshots or videos, and preferred for CLI publishing, edits, and version restore. Install if missing and authorized: `gh extension install github/gh-pr-artifact`.
3. **`gh api` REST fallback** (`PUT` / `PATCH` / `GET` / `DELETE /repos/OWNER/REPO/pulls/<pr>/artifacts/<name>`). Use for text Markdown or `embedded_html` when MCP and the extension are unavailable.

## Workflow

Copy these steps into the todo list verbatim. Keep any skipped step with
`skip: <reason>` or `n/a: <reason>`.

1. Resolve the target repository (`OWNER/REPO`), pull request number, and full 40-character head commit SHA (`git rev-parse HEAD` or `gh pr view`).
2. Run the **read-only check first** (`pull_request_artifact_read`, `gh pr-artifact list`, or `gh api`). If disabled (`404`/`403`), stop and record `skip: PR Artifacts disabled on GitHub`.
3. List existing PR artifacts first. Update your own **stable artifact name** in place, and do not overwrite another user's artifact by number.
4. Pick the proof format from the diff (see [references/proof-patterns.md](references/proof-patterns.md)):
   - **UI / visual / layout change:** Markdown with `--attach` before/after screenshots or walkthrough video, or self-contained `embedded_html` comparison.
   - **Logic / API / CLI / refactor / perf:** Markdown verification report (exact commands run, real outputs, Mermaid flow + invariants) or interactive `embedded_html` report.
5. Prepare the body file locally. Scan the body and every attachment for secrets, tokens, private URLs, or unintended content. Verify every `--attach` path is a nonempty regular file within size limits.
6. Publish or update the artifact linked to the verified commit SHA (`--commit <full-sha>` or resolved PR head). See [references/cli-and-api.md](references/cli-and-api.md).
7. Verify the saved result by checking exit status, output fields, and `gh pr-artifact view <pr> <number> --json number,name,type,commitOid,url` (or MCP `get`). Handle partial attachment failures honestly — never blindly retry.

## Hard rules

- **Prove real behavior only.** Every output, metric, screenshot, or recording must come from running the code at the linked commit SHA. Never fabricate results.
- **No secrets in uploads.** Uploaded attachments cannot be deleted through `gh-pr-artifact`. Inspect every file before publishing.
- **Keep types immutable.** An artifact's `type` (`generic` Markdown vs `embedded_html`) cannot change after creation. Never emulate a rename by creating and deleting artifacts.
- **Valid artifact names only.** Start and end with a letter or number. Use letters, numbers, spaces, periods, hyphens, or underscores. Never use a purely numeric name (reserved for artifact numbers).
- **Safe deletion and non-TTY behavior.** Never run `--web` in non-interactive sessions. Get explicit user approval before running `delete`, and pass `--yes` only after approval when prompting is unavailable.
- **Self-contained HTML.** Keep `embedded_html` artifacts self-contained (inline CSS and JS, zero external CDN dependencies) so they render safely inside GitHub's preview frame.
- **Do not duplicate proof in comments.** Put detailed evidence in the Artifacts tab when enabled. Keep the PR description concise with a link to the artifact.

## Reply contract

Return a concise summary containing:

- **Enforcement state:** `enabled`, `disabled` (`404`/`403`), or `n/a` with the probe result
- **Target:** `OWNER/REPO#<pr>` and linked commit SHA
- **Artifacts:** artifact number, stable name, type (`generic` or `embedded_html`), status (`created`, `updated`, `restored`, or `skipped`), and GitHub artifact URL
- **Exceptions:** any partial attachment failures or `skip:` / `n/a:` steps

## References

| File | Load when |
| --- | --- |
| [references/cli-and-api.md](references/cli-and-api.md) | Exact `gh pr-artifact` commands, attachment limits, error handling, MCP tool schemas, and REST API endpoints |
| [references/proof-patterns.md](references/proof-patterns.md) | Choosing artifact formats by change type, Markdown/HTML proof templates, naming conventions, and optional CI gate |
