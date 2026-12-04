# @taskwright/llm-agent-cli

A model provider for Taskwright AI steps (`ctx.ai.extract`, `ctx.ai.classify`; PH1-T17) that runs a coding-agent CLI you are already logged in to, so you can try AI steps without an API key. **For local development only:** use `@taskwright/llm-ai-sdk` for scheduled and production runs.

**Agents:** Claude Code, OpenAI Codex, Gemini CLI, Google Antigravity, opencode, pi, GitHub Copilot CLI, Cursor, or any other through `"agent": "custom"`.

```bash
npm install @taskwright/llm-agent-cli
```

```json
{
  "plugins": [{ "package": "@taskwright/llm-agent-cli", "options": { "agent": "claude-code", "model": "haiku" } }]
}
```

- **Answering only:** each agent runs headless with its tools off, or read-only where it cannot turn them off, no session saved, in a new empty folder, and never through a shell.
- **Not in CI:** it refuses to run when `CI` is set, unless `"allowInCI": true`. These plans are for personal use: check your agent's terms.
- **No cost reported:** your agent's plan pays. Calls (and Claude Code's tokens) are still counted in the run.

The exact flags for each agent, and which were checked against the installed CLI, are in the guide [AI steps and model providers](../../docs/guides/ai-steps.md).

## Tests

The tests run fake agent executables that record how they were called and answer in each agent's real output format: no agent runs and nothing is spent. `node scripts/smoke.mjs [agent …]` (after `pnpm build`) makes one tiny live call through each agent installed on your machine, on your own login.

Licence: Apache-2.0.
