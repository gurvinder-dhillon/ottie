## What and why

Closes #

## Reuse (wrap before build)

<!-- Required when the PR adds code for a service ADR-006 marks "wrap" (web, desktop, vision, documents, executor, secrets, llm, trace, mcp, recorder, triggers, queues). See AGENTS.md rule 5. -->

- Upstream project(s) and version this wraps or depends on:
- If new code replaces something an upstream project already does, why none fits:

## Proof

<!-- Required. A PR without evidence is not ready for review. See docs/sdlc/testing-and-proof.html -->

- Tests added or changed:
- CI run (all claimed OSes):
- Artifacts (trace, screenshot, recording, benchmark), if behaviour is visible or measured:

## Checklist

- [ ] Acceptance checks from the issue are covered by automated tests
- [ ] CI is green on every OS this change claims to support
- [ ] Docs, ADRs or capabilities updated if a contract changed, and `node scripts/check-docs.mjs` passes
- [ ] No secrets in code, fixtures, traces or lockfiles
