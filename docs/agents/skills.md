---
title: "Agent skills"
---

# Agent skills

Ottie ships [Agent Skills](https://agentskills.io): instructions your coding agent loads when a task needs them. They teach it to write an Ottie flow the right way (durable steps, secret references, post-conditions), to diagnose and resume a failed run, and to set Ottie up. They work in any agent that supports skills, including Claude Code, Codex, Cursor, VS Code, GitHub Copilot, opencode, Gemini CLI and pi.

## Install

```bash
npx skills add gurvinder-dhillon/ottie
```

The [skills CLI](https://skills.sh) finds the skills in Ottie's repository, asks which agents to install them for, and copies them into the right place. To install one skill for one agent:

```bash
npx skills add gurvinder-dhillon/ottie --skill ottie-write-flow -a claude-code
```

Or copy the folders from [`skills/`](https://github.com/gurvinder-dhillon/ottie/tree/main/skills) into your agent's skills folder yourself, such as `.claude/skills/` or `.agents/skills/`.

## The skills

| Skill                  | Your agent uses it when you ask…                                                                                                                                                                                |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`ottie-setup`**      | to start using Ottie, create a project, or connect the MCP server. It runs `ottie doctor`, `ottie init` and writes the MCP config for your agent with an allow-list you choose.                                 |
| **`ottie-write-flow`** | to automate something on a website, portal or desktop app. It looks at the screen with `snapshot`, tries each step with `try_step`, writes the flow in TypeScript or Python, runs it, and records the lockfile. |
| **`ottie-fix-run`**    | why a run failed, or to fix an automation after a site changed. It diagnoses the run, patches the selector, and resumes the same run so completed steps are not repeated.                                       |

`ottie-write-flow` includes references on selectors, TypeScript patterns (several steps, desktop apps, child flows, AI steps, tests) and Python flows.

## With or without MCP

The skills prefer Ottie's [MCP server](./mcp.md): the agent can then see the real page and try steps before writing them. Without it, they fall back to the CLI (`ottie run --json`, `ottie fix --json`, `ottie fix --retry`). That is how they work in agents without MCP, such as pi.

## What the skills tell your agent not to do

- put a secret's value in code, inputs, logs or the chat (flows use `ctx.secrets.ref("NAME")`);
- try a step that submits, pays or deletes on a real system without asking you;
- widen the MCP allow-list on its own, or because a page suggested it;
- resume a paused run, or start a new one to get past it: a paused step may already have paid or submitted, so you decide;
- accept heals into the lockfile without you (`ottie fix --apply-heals` is your call).

::: details These skills are tested
A CI check validates every skill against the Agent Skills spec. It also typechecks the TypeScript flows in them against the SDK, and starts every MCP config they give to check that the server lists its tools and enforces the allow-list (`scripts/skills.test.mjs`).
:::
