# Proof Artifact Patterns and Templates

Load this reference when deciding what proof artifact to build for a pull
request, choosing stable names, or setting up an optional CI gate.

## 1. Pick proof by change type

Choose the smallest artifact that proves the change works for a human reviewer.

| Change type | Artifact type | Stable name | What to include |
| --- | --- | --- | --- |
| UI, CSS, layout, component | `generic` (Markdown + `--attach`) or `embedded_html` | `visual-diff` | Before/after screenshots (desktop + mobile) or short walkthrough video, viewport notes, and route tested |
| Bug fix | `generic` (Markdown) | `verification-report` | Failing reproduction before fix, passing run after fix, exact commands, and exit status |
| API, CLI, backend feature | `generic` (Markdown) | `verification-report` | Real request/response or CLI transcript, test results, and edge cases checked |
| Architecture / multi-module change | `generic` (Markdown) or `embedded_html` | `architecture-walkthrough` | Mermaid sequence/state/flowchart diagram, component invariants table, and key diff entry points |
| Performance / bundle change | `generic` (Markdown) or `embedded_html` | `perf-benchmark` | Before/after table with hardware/env, raw measurements, and commit SHAs compared |

Reuse the same **stable name** on follow-up pushes so `publish` creates a new
version of your existing artifact instead of multiplying tabs.

## 2. Markdown verification report template

Write to a temporary scratch file (outside tracked repo files unless the user
asked to commit it) and publish with `--body-file`.

```markdown
# Verification report

- **Commit:** `<full-40-char-sha>`
- **Scope:** <one-line summary of the verified change>

## Commands run

| Check | Command | Result |
| --- | --- | --- |
| Unit / integration tests | `npm test` | Pass (`48 passed, 0 failed`) |
| Real artifact check | `<exact command or route verified>` | Pass |

## Observed output

```text
<short verbatim excerpt from the real run>
```

## Notes and remaining risks

- <real limitation, skipped check with reason, or "No open risks observed at this commit.">
```

## 3. Markdown visual comparison template

Reference local screenshots with relative paths, then pass each file with
`--attach`:

```markdown
# Visual comparison

- **Commit:** `<full-40-char-sha>`
- **Route / state:** `/checkout` (authenticated, 1440×900 and 390×844)

## Before

![Checkout form before fix](./screenshots/before.png)

## After

![Checkout form after fix](./screenshots/after.png)

## Walkthrough

![](./screenshots/flow.mp4)
```

Publish command:

```bash
gh pr-artifact publish 123 --repo OWNER/REPO \
  --name visual-diff \
  --body-file ./visual-diff.md \
  --attach ./screenshots/before.png \
  --attach ./screenshots/after.png \
  --attach ./screenshots/flow.mp4
```

## 4. Self-contained `embedded_html` guidelines

Use `embedded_html` only when interactivity adds real review clarity (for
example, a before/after slider, filterable benchmark table, or state-machine
stepper).

- Keep CSS and JavaScript inline in one `.html` file.
- Do not load external CDNs, remote fonts, or third-party scripts.
- Print the verified commit SHA and generation timestamp in the header.
- Respect `prefers-color-scheme` or use clear high-contrast light/dark styling.
- Keep payloads lean. Avoid embedding huge uncompressed videos as data URIs, and use Markdown `--attach` for videos instead.

## 5. Optional GitHub Actions CI gate

If a repository wants GitHub CI to enforce PR artifacts, add a workflow step
with `pull-requests: read` permission. It checks that the head commit has at
least one artifact:

```yaml
name: Require PR Artifact
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]

jobs:
  check-artifact:
    if: github.event.pull_request.draft == false
    runs-on: ubuntu-latest
    permissions:
      pull-requests: read
    steps:
      - name: Verify head commit has a PR artifact
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          PR_NUMBER: ${{ github.event.pull_request.number }}
          HEAD_SHA: ${{ github.event.pull_request.head.sha }}
        run: |
          count=$(gh api "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}/artifacts?commit_oid=${HEAD_SHA}" --jq 'length')
          if [ "$count" -lt 1 ]; then
            echo "::error::No PR artifact attached for head commit ${HEAD_SHA}. Run the pr-artifacts skill to publish proof."
            exit 1
          fi
          echo "Found ${count} PR artifact(s) for ${HEAD_SHA}."
```

Only add this workflow when the repository already has GitHub Pull Request
Artifacts enabled for its contributors and `GITHUB_TOKEN` can read the
artifacts endpoint.
