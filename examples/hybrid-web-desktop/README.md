# Phase 0 exit flow and exit suite (PH0-T18)

`src/flow.ts` is the Phase 0 exit flow. It submits an invoice on the local web fixture, then enters the portal's confirmation in the macOS fixture app. It is durable and makes no model calls. The suite in `src/*.exit.test.ts` is the test whose green run proves Phase 0 is done.

| Exit check | Where it runs | Test |
| --- | --- | --- |
| The hybrid flow (web fixture → macOS fixture app) is green on macOS, via the SDK and via `ottie run` | locally on a Mac (Accessibility permission) | `desktop.exit.test.ts` |
| The second run records zero model calls in its event log | Linux CI (Chromium) | `web.exit.test.ts` |
| Killed mid-run and restarted, the run resumes from the last completed step, and the side-effect counter proves no step ran twice | Linux CI | `web.exit.test.ts` |
| The reference Python plugin and the in-process mock pass the same TCK | Linux CI | `tck.exit.test.ts` |
| No artifact contains the injected secret | Linux CI and macOS | `web.exit.test.ts`, `desktop.exit.test.ts` |
| Claude Code authors the hybrid flow through MCP from a one-paragraph prompt; transcript, code and trace attached | evidence checked everywhere; the eval and the re-run of the agent's flow run on a Mac | `agent-eval.exit.test.ts`, `agent-eval/` |

```bash
pnpm --filter hybrid-web-desktop build
pnpm --filter hybrid-web-desktop test:exit                            # everything that can run here
OTTIE_EXIT_EVIDENCE_DIR=/tmp/exit pnpm --filter hybrid-web-desktop test:exit   # also save evidence
OTTIE_EXIT_STRICT=1 pnpm --filter hybrid-web-desktop test:exit   # missing evidence FAILS: the run that proves Phase 0 done
node examples/hybrid-web-desktop/agent-eval/run-eval.mjs              # the agent eval (macOS, your Claude Code login)
```

**Evidence** is saved when `OTTIE_EXIT_EVIDENCE_DIR` is set: event logs, the run outcome and summary, and screenshots. Screenshots are only of the windows Ottie launched (the headless browser page and the fixture app window), never the screen (AGENTS.md §7). The fixture app's window screenshot needs the macOS Screen Recording permission; without it the screenshot is skipped and the reason recorded. The suite scans the evidence folder for the secret before it passes.

## The agent eval

`agent-eval/run-eval.mjs` gives a fresh Claude Code session the one-paragraph prompt in `agent-eval/prompt.md`, with Ottie's authoring MCP server as its only MCP server and the `ottie-write-flow` skill as its only skill (ADR-009 §7: the skill is what teaches the flow's shape). It holds the desktop lock while it runs. It is isolated:

- it runs in a new folder outside this repository, so no CLAUDE.md or AGENTS.md reaches it;
- its tools are the MCP tools plus reading and writing files; Bash, web access and subagents are denied;
- the MCP server's allow-list holds only the local web fixture and the fixture app.

The script then runs the flow the agent wrote twice through `ottie run`, and saves the evidence in `agent-eval/evidence/`:

- the agent's flow;
- the full transcript (stream JSON);
- `result.json` with each check, the run outcomes, the tool calls, the model and the Claude Code version.

The evidence is sanitized before it is committed: machine paths and the portal URL become placeholders, and the secret, which the agent never saw, is checked absent.
