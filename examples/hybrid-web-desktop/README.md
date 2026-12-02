# Phase 0 exit flow and exit suite (PH0-T18)

`src/flow.ts` is the Phase 0 exit flow. It submits an invoice on the local web fixture, then enters the portal's confirmation in the macOS fixture app. It is durable and makes no model calls. The suite in `src/*.exit.test.ts` is the test whose green run proves Phase 0 is done.

| Exit check | Where it runs | Test |
| --- | --- | --- |
| The hybrid flow (web fixture → macOS fixture app) is green on macOS | locally on a Mac (Accessibility permission) | `desktop.exit.test.ts` |
| The second run records zero model calls in its event log | Linux CI (Chromium) | `web.exit.test.ts` |
| Killed mid-run and restarted, the run resumes from the last completed step, and the side-effect counter proves no step ran twice | Linux CI | `web.exit.test.ts` |
| The reference Python plugin and the in-process mock pass the same TCK | Linux CI | `tck.exit.test.ts` |
| No artifact contains the injected secret | Linux CI and macOS | `web.exit.test.ts`, `desktop.exit.test.ts` |
| Claude Code authors the flow through MCP; `taskwright run` loads the drivers | waiting for PH0-T14 (#14), PH0-T15 (#19) and PH0-T24 (#119) | `pending.exit.test.ts` |

```bash
pnpm --filter hybrid-web-desktop build
pnpm --filter hybrid-web-desktop test:exit                            # everything that can run here
TASKWRIGHT_EXIT_EVIDENCE_DIR=/tmp/exit pnpm --filter hybrid-web-desktop test:exit   # also save evidence
TASKWRIGHT_EXIT_STRICT=1 pnpm --filter hybrid-web-desktop test:exit   # pending checks FAIL: the run that proves Phase 0 done
```

**Evidence** is saved when `TASKWRIGHT_EXIT_EVIDENCE_DIR` is set: event logs, the run outcome and summary, and screenshots. Screenshots are only of the windows Taskwright launched (the headless browser page and the fixture app window), never the screen (AGENTS.md §7). The fixture app's window screenshot needs the macOS Screen Recording permission; without it the screenshot is skipped and the reason recorded. The suite scans the evidence folder for the secret before it passes.
