---
title: "ADR-008: Rename the Project to Ottie"
---

<Badge type="info" text="ADR-008" /> <Badge type="warning" text="Status: Proposed (2026-12-04)" /> <Badge type="info" text="Tier 2 · Append-Only Decision Record" /> <Badge type="info" text="Linked: PH1-T26" />

# ADR-008: Rename the Project to Ottie

## 1. Context

The project was called Taskwright. Before the first public release (PH1-T21) we found that those names are taken:

- **npm:** the unscoped `taskwright` package (a task DAG tool) and the whole `@taskwright` scope (another company's AI-agent orchestrator).
- **PyPI:** `taskwright` (a productivity app).

We cannot publish under them, and the overlap is a branding and trademark risk.

## 2. Decision

The project is renamed **Ottie**, chosen by the maintainer on 2026-12-04.

| What | Was | Is |
| --- | --- | --- |
| Product name | Taskwright | Ottie |
| CLI package and command | `@taskwright/cli`, `taskwright` | `ottie` (`npm i -g ottie`), `ottie` |
| Other npm packages | `@taskwright/*` | `@ottie-ai/*` (the `@ottie` scope is taken) |
| Project templates | `create-taskwright` | `create-ottie` (`npm create ottie`) |
| Python packages | `taskwright`, `taskwright-plugin` | `ottie`, `ottie-plugin` |
| Project config | `taskwright.config.json` | `ottie.config.json` |
| Environment variables | `TASKWRIGHT_*` | `OTTIE_*` |
| Project and user folders | `.taskwright/`, `~/.taskwright` | `.ottie/`, `~/.ottie` |
| Protocol schema ids | `https://taskwright.dev/schemas/…` | `https://gurvinder-dhillon.github.io/ottie/schemas/…`: an address under the maintainer's own account, since `ottie.dev` belongs to someone else |
| GitHub repository | `gurvinder-dhillon/taskwright` | `gurvinder-dhillon/ottie` (GitHub redirects the old address) |

All of these names were free on 2026-12-04: npm `ottie`, `create-ottie` and the `@ottie-ai` scope; PyPI `ottie` and `ottie-plugin`.

**Not renamed:**

- internal test identifiers: the macOS fixture app (`TaskwrightFixture`, `dev.taskwright.fixture.macos`) and `tw-` temp-folder prefixes;
- recorded evidence, such as the Phase 0 agent-eval transcript. It is a record of what happened; its test reads it with the old names;
- ADR-001 to ADR-007, which are append-only. They keep the names of their time, under a note pointing here.

## 3. Consequences

- **Breaking, at no cost:** the project is pre-alpha, and nothing has been published, so nobody depends on the old names.
- **Before publishing:** a trademark search for "Ottie" in the software classes (USPTO and EUIPO, classes 9 and 42) is still to be done. Similar names exist in other markets: an iPhone app "Ottie AI – Couples Counseling", and robots and assistants called Otto.
- **Domains:** `ottie.io`, `ottie.sh` and `ottie.run` were unregistered on 2026-12-04, and `ottie.ai` and `ottie.dev` are taken. A domain for the docs is a separate decision.
