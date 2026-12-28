# Optional Host Lifecycle Hooks

Reminders run through native host hooks, not standing prompt rules.
The audit script reads `<repo>/.balakit/git-hygiene.json` on each trigger, over optional defaults in `~/.balakit/git-hygiene.json`:

- Exits silently (no output, no tokens) when the repo is clean.
- Exits silently when `reminders` is `"off"` or `"manual"`, or when `--event` does not match `reminders`.
- Exits silently inside subagents for environment variables `CLAUDE_SUBAGENT`, `CURSOR_SUBAGENT`, `BALAKIT_SUBAGENT`, and `AGENT_DEPTH`.
- Exits silently inside subagents for stdin fields `is_subagent` / `isSubagent`, `agent_id` / `agentId`, `parent_agent_id` / `parentAgentId`, `agent_type` / `agentType`, `subagent_type` / `subagentType`, and `stop_hook_active` / `stopHookActive`.
- Exits silently for Antigravity child conversations where `conversationId` and `rootConversationId` are non-empty strings that differ. Root conversations where both IDs match stay active.
- Never runs `git fetch` in `--hook` mode, so checks stay offline and fast.

Replace `<AUDIT_SCRIPT>` below with the absolute path to the installed `git-hygiene/scripts/audit.mjs`.
For example, use `~/.agents/skills/git-hygiene/scripts/audit.mjs` or `~/.claude/skills/git-hygiene/scripts/audit.mjs`.

## Safety rules for hook edits

1. Read the existing settings file first.
2. Merge your entry into `hooks` and keep unrelated hooks intact.
3. Ask the user with the host's structured question tool before changing `~/.claude/settings.json`, `~/.claude-profiles/<profile>/claude-code/settings.json`, `~/.cursor/hooks.json`, `~/.copilot/hooks/git-hygiene.json`, `~/.gemini/config/hooks.json`, or OpenCode plugin files.
4. Never commit personal hook files into a shared repository unless the user requests repo-scoped hooks.

---

## Claude Code (`~/.claude/settings.json` and profiles)

Claude Code reads plain stdout from `SessionStart` hooks directly into session context.
Use `"matcher": "startup"` so the check runs only on new sessions.

Multi-profile installs (supported since v1.25.1) may store settings in `CLAUDE_CONFIG_DIR` or `~/.claude-profiles/<profile>/claude-code/settings.json` alongside `~/.claude/settings.json`.
Check for active Claude profiles before you edit a file.
Ask the user which profile settings file (or files) to wire instead of assuming `~/.claude/settings.json`.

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

Omit `Stop` if the user wants only `start` reminders.
You can also keep both entries because `audit.mjs` filters by `reminders` in `<repo>/.balakit/git-hygiene.json`.

---

## Cursor (`~/.cursor/hooks.json`)

Cursor sends JSON on stdin (including `workspace_roots`) and expects `{"additional_context": "..."}` on stdout for `sessionStart`.
Pass `--hook-format cursor`.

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

## GitHub Copilot CLI (`~/.copilot/hooks/git-hygiene.json`)

GitHub Copilot CLI loads user hook files from `~/.copilot/hooks/*.json` (or `$COPILOT_HOME/hooks/*.json`).
It sends JSON on stdin (including `cwd`, `sessionId`, and subagent fields `agentId`, `agentType`, and `parentAgentId`) and expects flat `{"additionalContext": "..."}` on stdout.
Pass `--hook-format copilot`.

```json
{
  "version": 1,
  "hooks": {
    "sessionStart": [
      {
        "type": "command",
        "command": "node <AUDIT_SCRIPT> --hook --hook-format copilot --event start",
        "timeoutSec": 10
      }
    ]
  }
}
```

The `command` field runs on both Unix and Windows.
You can replace it with explicit `bash` and `powershell` fields if a shell wrapper is needed.
For PascalCase `SessionStart` payloads (VS Code format), `audit.mjs` also skips subagent inputs carrying `agent_id`, `agent_type`, or `parent_agent_id`.

---

## Antigravity (`~/.gemini/config/hooks.json`)

Google Antigravity loads global hooks from `~/.gemini/config/hooks.json`.
`SessionStart` takes a flat list of command handlers directly under the hook name key. Do not wrap it in `matcher` and `hooks`.
Antigravity sends JSON on stdin with `workspacePaths`, `cwd`, `conversationId`, and `rootConversationId` (App v2.38.0+ and CLI v1.5.22+).
Pass `--hook-format antigravity` so stdout matches `{"injectSteps": [{"systemMessage": {"systemMessage": "..."}}]}`.

```json
{
  "git-hygiene": {
    "SessionStart": [
      {
        "type": "command",
        "command": "node <AUDIT_SCRIPT> --hook --hook-format antigravity --event start"
      }
    ]
  }
}
```

`audit.mjs` reads `workspacePaths[0]` when `cwd` and `workspace_roots` are absent.
It skips child conversations when `conversationId` and `rootConversationId` differ, and keeps root conversations where both match.

---

## OpenCode (`~/.config/opencode/plugins/git-hygiene.js`)

OpenCode runs lifecycle hooks through local JavaScript plugins.
This dual-compatible snippet works with both OpenCode v2 (`setup(ctx)`) and OpenCode v1 (`server({ directory })`).
It resolves `audit.mjs` with `os.homedir()` so no username is hardcoded.
In v2, it pushes a clean `{ type: "text", text: line }` `AI.SystemPart` onto `event.system` without spreading `system[0]`, so prompt `cache` and `metadata` fields stay separate from the reminder.

```js
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const AUDIT_SCRIPT = [
  join(homedir(), ".agents", "skills", "git-hygiene", "scripts", "audit.mjs"),
  join(homedir(), ".config", "opencode", "skills", "git-hygiene", "scripts", "audit.mjs"),
].find((candidate) => existsSync(candidate));

function runAudit(cwd, eventName = "start") {
  if (!AUDIT_SCRIPT || !cwd) return "";
  try {
    return execFileSync("node", [AUDIT_SCRIPT, "--hook", "--event", eventName], {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      timeout: 5000,
    }).trim();
  } catch {
    return "";
  }
}

export default {
  id: "git-hygiene",

  // OpenCode v2 plugin API.
  async setup(ctx) {
    if (!ctx?.session?.hook || !ctx?.event?.subscribe) return;

    const childSessions = new Set();
    const sessionDirs = new Map();
    const reportedSessions = new Set();
    const controller = new AbortController();

    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["session.created"],
          signal: controller.signal,
        })) {
          const data = event?.data ?? {};
          const sessionID = data.sessionID ?? data.id;
          if (!sessionID) continue;
          if (data.parentID) childSessions.add(sessionID);
          const dir = data.directory ?? event?.location?.directory;
          if (typeof dir === "string" && dir) sessionDirs.set(sessionID, dir);
        }
      } catch {
        // Ignore abort errors during plugin unload.
      }
    })();

    const hookRegistration = await ctx.session.hook("context", (event) => {
      const sessionID = event?.sessionID;
      if (!sessionID || childSessions.has(sessionID) || reportedSessions.has(sessionID)) return;
      reportedSessions.add(sessionID);
      const cwd = sessionDirs.get(sessionID) || ctx.location?.directory || process.cwd();
      const line = runAudit(cwd, "start");
      if (!line) return;
      // Push a clean AI.SystemPart; never spread system[0] (avoids copying cache/metadata).
      event.system.push({ type: "text", text: line });
    });

    return async () => {
      controller.abort();
      await hookRegistration?.dispose?.();
    };
  },

  // OpenCode v1 plugin API.
  async server({ directory }) {
    const childSessions = new Set();
    const reportedSessions = new Set();

    return {
      event: async ({ event }) => {
        if (event?.type !== "session.created") return;
        const info = event?.properties?.info ?? event?.data ?? {};
        const sessionID = info.id ?? info.sessionID;
        if (sessionID && info.parentID) childSessions.add(sessionID);
      },
      "experimental.chat.system.transform": async (input, output) => {
        const sessionID = input?.sessionID ?? "__default__";
        if (childSessions.has(sessionID) || reportedSessions.has(sessionID)) return;
        reportedSessions.add(sessionID);
        const line = runAudit(directory || process.cwd(), "start");
        if (line) output.system.push(line);
      },
    };
  },
};
```

---

## Harnesses without native session hooks

Codex does not have a single standard session-start hook file.
Do not add a session-start git command to a shared `AGENTS.md` or `rules/base.mdc`.
Offer these alternatives instead:

1. **Manual trigger:** Run `/git-hygiene` before a major branch or after work ends.
2. **Shell alias:** Add `alias githygiene="node <AUDIT_SCRIPT>"` to your shell profile.
3. **Personal opt-in only:** If the user insists on a reminder, put it in their private user-level instructions file. Never place it in a repository rule file.

## Uninstalling hooks

1. Set `"reminders": "off"` in `<repo>/.balakit/git-hygiene.json` to silence the hooks in that repository right away.
2. Remove the `audit.mjs --hook` entry or plugin file from any configured harness:
   - `~/.claude/settings.json` (and any wired `CLAUDE_CONFIG_DIR` or `~/.claude-profiles/<profile>/claude-code/settings.json`)
   - `~/.cursor/hooks.json`
   - `~/.copilot/hooks/git-hygiene.json`
   - `~/.gemini/config/hooks.json`
   - `~/.config/opencode/plugins/git-hygiene.js`
