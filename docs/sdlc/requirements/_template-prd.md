---
title: "PRD Template"
---

<Badge type="info" text="PRD-XXX" /> <Badge type="warning" text="Status: Draft | Review | Approved | Implemented" /> <Badge type="info" text="Tier 3 · Requirement Template" />

# PRD-XXX: [Feature / Initiative Title]

Clone this file to `docs/sdlc/requirements/PRD-001-<slug>.html` for larger roadmap tasks that need agreed requirements before work is split into GitHub issues. Small tasks go straight to an issue.

## 1. Traceability Header

| **PRD ID** | `PRD-XXX` |
| --- | --- |
| **Linked Capabilities** | `CAP-XX` (from [Features & Capabilities](../../product/features-and-capabilities.md)) |
| **Linked Roadmap Tasks** | `PHX-TXX` (from [Phased Roadmap](../roadmap.md)) |
| **Linked ADRs / Architecture** | `ADR-00X` |
| **Target Personas** | [e.g., RPA Developers, QA Engineers, AI Coding Agents, Enterprise Architects] |
| **GitHub Issues** | Epic issue and the task issues it is split into |

## 2. Problem Statement & Goal

Briefly describe the exact user/system problem being solved and what success looks like once shipped.

## 3. Functional Requirements (FR)

| ID | Requirement | Priority | Verification Method |
| --- | --- | --- | --- |
| `FR-01` | The system MUST [concrete, testable behavior]. | <Badge type="danger" text="Must" /> | Unit / TCK / E2E Test |
| `FR-02` | The system SHOULD [secondary behavior]. | <Badge type="info" text="Should" /> | Integration Test |

## 4. Non-Functional Requirements (NFR)

- **`NFR-01` (Performance):** [e.g., Locator match completes within X ms on a 2,000-node snapshot.]
- **`NFR-02` (Security / Privacy):** [e.g., Secrets never logged; PII masked before external calls.]
- **`NFR-03` (Cross-OS Compatibility):** [e.g., Verified on macOS, Windows, and Linux Xvfb.]
- **`NFR-04` (Lifecycle & Cleanup):** [e.g., All OS handles and subprocesses released via the run's disposal stack (ADR-003), verified by the disposal test.]

## 5. Public API / Schema / Protocol Contract

```
// Define exact TypeScript / Python / JSON-RPC interfaces required by this PRD
export interface ExampleContract {
  // ...
}
```

## 6. Edge Cases & Failure Modes

- **Failure Mode 1:** [e.g., Provider returns `STALE_REF` mid-action] → *Expected behavior:* [re-snapshot and retry within timeout].
- **Failure Mode 2:** [e.g., Target process hangs] → *Expected behavior:* [hard timeout + clean disposal + structured error].

## 7. Proof Plan

How completion will be proven (see [Testing & Proof](../testing-and-proof.md)): the named test suites, the fixture apps used, the CI jobs and OSes, and the artifacts that will be linked in the closing issue (CI run, trace, recording, benchmark).

## 8. Explicit Out of Scope

- List capabilities deliberately deferred to a future PRD to keep scope tight.
