# Phase 1 exit suite (PH1-T22)

The test whose green **strict** run proves Phase 1, the developer alpha, is done. It is in CI while Phase 1 is being built: checks that cannot run yet are reported as **pending** and skipped, so each run prints a scoreboard of what is left. `TASKWRIGHT_EXIT_STRICT=1` turns every pending check into a failure.

The exit criterion, from the roadmap:

> All ten reference automations pass on their target OS in both TypeScript and Python (Linux in CI, macOS locally with attached evidence, Windows in one budgeted batched run); mutated fixture UIs are recovered by rungs 1–2 with post-conditions passing; packages install cleanly from npm and PyPI on all three OSes.

| Criterion | Test | Today |
| --- | --- | --- |
| **E1** Ten reference automations, TypeScript and Python, on their target OS | `src/reference.exit.test.ts` | **Passes in both SDKs (PH1-T19).** All 10 automations in `examples/reference/` run in TypeScript and Python (`20/20` checks) |
| **E2** Mutated fixture UIs recovered by healing rungs 1–2, post-conditions passing; ambiguous and removed elements never healed | `src/healing.exit.test.ts`, with the Python flow in `python/invoice_flow.py` | **Passes in both SDKs.** The six mutations of `fixtures/web` run through TypeScript and Python, and each Python result must match TypeScript's (parity: same outcome, same heal strategy) |
| **E3** Clean installs from npm and PyPI, on Linux, macOS and Windows | `src/install.exit.test.ts` | pending: release PH1-T21 (#37), name PH1-T26 (#97) |

```bash
pnpm --filter phase1-exit build
pnpm --filter phase1-exit test:exit                                  # scoreboard; pending checks skipped
TASKWRIGHT_EXIT_EVIDENCE_DIR=/tmp/ph1 pnpm --filter phase1-exit test:exit   # also writes scoreboard.jsonl
TASKWRIGHT_EXIT_STRICT=1 pnpm --filter phase1-exit test:exit         # the run that proves Phase 1 done
pnpm --filter phase1-exit test                                       # the suite's own unit tests (fast)
```

## Reference automations: the contract (E1)

Each of the ten automations (PH1-T19) lives in `examples/reference/<id>/` with an `automation.json`:

```json
{
  "id": "invoice-entry",
  "title": "Enter an invoice in the web portal and the ERP",
  "targets": ["web", "macos"],
  "tests": {
    "ts": ["pnpm", "--filter", "reference-invoice-entry", "test"],
    "py": ["uv", "run", "--all-packages", "pytest", "examples/reference/invoice-entry/python"]
  }
}
```

- `id` matches the folder name. `targets` are `web`, `macos`, `windows` and `linux`.
- `tests` holds one command per SDK, as an argument array. It runs from the repository root, never through a shell.
- Python commands use `uv run --all-packages`, which installs the workspace's Python packages (the SDK) first. They pass in a fresh checkout without a prior `uv sync`.
- An invalid `automation.json` fails the suite; it is never skipped.

Where each target is checked:

- **`web` and `linux`:** in Linux CI, or on any machine.
- **`macos`:** on a Mac, locally, with the evidence attached.
- **`windows`:** in the one budgeted Windows run. Its results are committed as `evidence/windows.json`, in the form `{ "run": "<workflow run URL>", "results": [{ "id", "sdk", "status" }] }`.

## Clean installs (E3)

The release is named in the environment, because the package names are still being chosen (PH1-T26). See `src/install.ts`:

| Variable | What it holds |
| --- | --- |
| `TASKWRIGHT_ALPHA_NPM` | npm install specs |
| `TASKWRIGHT_ALPHA_NPM_IMPORT` | the SDK's import name |
| `TASKWRIGHT_ALPHA_PYPI` | pip requirements |
| `TASKWRIGHT_ALPHA_PY_IMPORT` | the Python SDK's module |

Each install goes into an empty folder or a fresh virtual environment, and runs a smoke flow (one durable step) through the installed SDK. The same check passes today against the SDK packed into local tarballs.
