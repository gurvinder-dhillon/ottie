---
title: "SDLC Hub & Governance"
---

<Badge type="info" text="Tier 3 · Internal SDLC Workspace" /> <Badge type="info" text="Audience: Core Team, PMs, QA, AI Coding Agents" /> <Badge type="warning" text="Work tracked in GitHub Issues" />

# SDLC Hub & Governance

How Taskwright's strategy, capabilities and architecture turn into tracked, tested, proven work. The docs hold the *why* and the contracts; **GitHub Issues hold the work**.

## 1. Traceability Chain

```mermaid
flowchart LR
  S["Strategy\n(docs/strategy/)"] --> C["Capabilities\nCAP-xx\n(docs/product/)"]
  C --> R["Roadmap tasks\nPHx-Txx\n(docs/sdlc/roadmap.html)"]
  A["ADRs & Threat Model\n(docs/architecture/)"] --> I
  R --> I["GitHub Issues\nmilestone per phase\nlabels phase/type/area"]
  I --> PR["Pull Requests\ncode + tests + proof"]
  PR --> E["Evidence\nCI run, traces, recordings"]
      
```

*Every issue names its roadmap task and capability; every pull request links its issue and its proof.*

## 2. Where Things Live

| Artifact | Lives in | Rule |
| --- | --- | --- |
| Vision, positioning, capabilities | `docs/strategy/`, `docs/product/` | Change rarely; no file paths, versions or sprint plans. |
| Architecture, ADRs, threat model | `docs/architecture/` | ADRs are append-only: supersede or amend, never rewrite history. |
| Roadmap (phases, task IDs, exit tests) | `docs/sdlc/roadmap.html` | No time or effort estimates. Status mirrors the GitHub milestone. |
| PRDs for larger features | `docs/sdlc/requirements/` | Only when a feature needs agreed requirements first. Once implemented, tests and code are the truth. |
| **Tasks, epics, spikes, bugs** | **GitHub Issues** | Created from the issue templates; closed only with linked proof. |

## 3. GitHub Conventions

- **Milestones:** one per phase (*Gate*, *Phase 0* … *Phase 4*). The phase exit test is an issue in its milestone.
- **Issue types** (templates in `.github/ISSUE_TEMPLATE/`): *Task* (sized for one engineer or agent), *Spike* (time-boxed investigation ending in findings and a decision), *Epic* (later-phase work, split into tasks when its phase starts), *Bug*.
- **Labels:** `phase: gate`, `phase: 0`…`phase: 4`; `type: task | spike | epic | bug`; `area: *` for the part of the system.
- **Titles** start with the roadmap ID: `PH0-T05: Step journal (SQLite)`.
- **Pull requests** use the PR template, link their issue (`Closes #n`) and fill in the *Proof* section.

## 4. Definition of Done

Summarised from [Testing & Proof](testing-and-proof.md): acceptance checks written up front; automated tests added; CI green on every claimed OS; proof linked in the issue; docs updated and `node scripts/check-docs.mjs` passing.

## 5. Working With AI Coding Agents

- An agent picks up one issue at a time; the issue's acceptance checks are its brief.
- The agent writes or extends the failing test first, then the code, then attaches the passing CI run to the PR.
- Agents do not mark ADRs Accepted or close phase exit issues; a maintainer does, after reviewing the evidence.

## 6. Quick Links

- **[Phased Roadmap](roadmap.md)** — Gate and Phases 0–4, task IDs and exit tests.
- **[Testing & Proof](testing-and-proof.md)** — Definition of Done, test layers, CI matrix.
- **[PRD Template](requirements/_template-prd.md)** — For larger features that need agreed requirements.
- **[Threat Model](../architecture/threat-model.md)** — Security controls every feature must respect.
