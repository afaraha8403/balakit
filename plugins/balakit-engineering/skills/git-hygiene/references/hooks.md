# Optional Host Lifecycle Hooks

Reminders run via deterministic native host hooks, **not** standing prompt rules.
The audit script reads `~/.balakit/git-hygiene.json` on every trigger:

- Exits silently (zero output, zero tokens) when the repo is clean.
- Exits silently when `reminders` is `"off"` or `"manual"`, or when `--event` does not
  match `reminders`.
- Exits silently inside subagents (`CLAUDE_SUBAGENT`, `CURSOR_SUBAGENT`, `AGENT_DEPTH`,
  or stdin `agent_id` / `subagent_type` / `is_subagent` / `stop_hook_active`).
- Never runs `git fetch` in `--hook` mode (stays offline and fast).

Replace `<AUDIT_SCRIPT>` below with the absolute path to the installed
`git-hygiene/scripts/audit.mjs` (for example, `~/.agents/skills/git-hygiene/scripts/audit.mjs`
or `~/.claude/skills/git-hygiene/scripts/audit.mjs`).

## Safety rules when editing user hook configs

1. Always read the existing settings file first and merge into `hooks` without
   overwriting unrelated hooks.
2. Ask for confirmation via the host's native structured question tool before modifying
   `~/.claude/settings.json`, `~/.cursor/hooks.json`, or OpenCode plugin files.
3. Never commit personal hook files into a shared repository unless the user
   explicitly asks for repo-scoped hooks.

---

## Claude Code (`~/.claude/settings.json`)

Claude Code reads plain stdout from `SessionStart` hooks directly into session context.
Use `"matcher": "startup"` so the check runs on new sessions (not every compaction).

```json
{
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup",
        "hooks": [
          {
            "type": "command",
            "command": "node <AUDIT_SCRIPT> --hook --event start"
          }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node <AUDIT_SCRIPT> --hook --event end"
          }
        ]
      }
    ]
  }
}
```

Omit `Stop` if the user only wants `start` reminders, or keep both entries because
`audit.mjs` filters by `reminders` in `~/.balakit/git-hygiene.json`.

---

## Cursor (`~/.cursor/hooks.json`)

Cursor passes JSON on stdin (including `workspace_roots`) and expects
`{"additional_context": "..."}` on stdout for `sessionStart`. Pass `--hook-format cursor`.

```json
{
  "version": 1,
  "hooks": {
    "sessionStart": [
      {
        "command": "node <AUDIT_SCRIPT> --hook --hook-format cursor --event start"
      }
    ],
    "stop": [
      {
        "command": "node <AUDIT_SCRIPT> --hook --hook-format cursor --event end"
      }
    ]
  }
}
```

---

## OpenCode (`~/.config/opencode/plugins/git-hygiene.js`)

OpenCode runs lifecycle hooks through lightweight local plugins. Subscribe to
`session.created` (for `start`) or `session.idle` (for `end`) and shell out to
`node <AUDIT_SCRIPT> --hook --event <start|end>` with `cwd` set to the project root,
forwarding non-empty stdout as a concise toast or system notice.

---

## Harnesses without native session hooks

Codex, GitHub Copilot, and Antigravity do not share a single session-start hook file.
Do **not** inject a session-start git command into a shared `AGENTS.md` or
`rules/base.mdc`. Instead, offer the user these clean alternatives:

1. **Manual trigger:** Run `/git-hygiene` when wrapping up or starting a major branch.
2. **Shell alias / prompt check:** Add a shell alias such as
   `alias githygiene="node <AUDIT_SCRIPT>"` in `~/.bashrc` or `~/.zshrc`.
3. **Personal opt-in only:** Only if the user explicitly insists on a reminder inside a
   hookless harness, document it in their private user-level instructions file — never
   in a repository-level rule file.

## Uninstalling hooks

1. Set `"reminders": "off"` in `~/.balakit/git-hygiene.json` to silence all hooks
   immediately.
2. Remove the `audit.mjs --hook` entry from `~/.claude/settings.json`,
   `~/.cursor/hooks.json`, or the OpenCode plugin file.
