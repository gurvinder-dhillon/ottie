---
title: "ADR-005: Selector Lockfile Format"
---

<Badge type="info" text="ADR-005" /> <Badge type="tip" text="Status: Accepted (2026-12-01)" /> <Badge type="info" text="Tier 2 · Append-Only Decision Record" /> <Badge type="info" text="Linked: CAP-11, CAP-12" />

# ADR-005: Selector Lockfile Format, Keys and Healing Rules

::: info Renamed
Taskwright is now **Ottie** (ADR-008, 2026-12-04). This record keeps the names of its time.
:::

Fixes the parts of the lockfile that are expensive to change once users have them in git: file layout, entry keys, what a fingerprint contains, and when a healed entry may be written. Healing algorithms can evolve freely behind these rules.

## 1. Context

Code keeps a readable locator (`role=button[name='Post']`). The lockfile stores a richer fingerprint for each target so the runtime can still find it when the UI changes, and so heals are reviewable diffs. If entries are keyed badly (for example by line number), every refactor rewrites the lockfile and every branch conflicts.

## 2. Decision

1. **One lockfile per flow**, next to the flow: `invoice-entry.flow.ts` → `invoice-entry.lock.json`. This limits merge conflicts to people editing the same flow.
2. **Stable keys**: `<step name> / <target name>`. Target names default to the locator's accessible name and can be set explicitly (`target("post-button")`). Never line numbers or array positions.
3. **Deterministic serialization**: sorted keys, two-space JSON, one entry per key, no timestamps inside entries. Running a flow twice against an unchanged app produces no diff.
4. **Fingerprint contents**: role, name, label, automation id, key attributes, structural path, nearby anchor text, sibling position, the driver that resolved it, and optionally a small visual crop stored as a separate file. Crops are taken after secret masking and never from fields marked sensitive (see Threat Model).
5. **Environment overlays**: optional `invoice-entry.lock.staging.json` overrides entries for one environment, so staging and production UI differences do not fight in one file.
6. **App version stamp**: each file records the target app identity and version or URL it was captured against, so drift is visible.
7. **Healing rules**:
  - A heal counts only if the step's `postCondition` passes (ADR-004). Without a post-condition, a heal is reported but not saved.
  - Production runs never rewrite a committed lockfile. Heals go to the run's trace and, from Phase 2, to a pull request.
  - In local development (`taskwright dev`), heals may update the working copy, shown as a normal git diff.
8. **Versioned schema**: every file carries `"lockfileVersion": 1`; the CLI migrates old versions explicitly.

## 3. Healing Ladder (cheapest first)

| Rung | Strategy | LLM cost | Phase |
| --- | --- | --- | --- |
| 1 | Alternate fingerprint strategies (id, label, anchors, path) | None | PH1 |
| 2 | Structural diff against the last good snapshot | None | PH1 |
| 3 | Small-model element match on the accessibility tree | Small | PH2 |
| 4 | Self-hosted vision grounding | Local compute | PH2 |
| 5 | Frontier computer-use model on a redacted screenshot, with a per-run budget | Bounded | PH2 |
| 6 | Ask a person | None | PH2 |

## 4. Consequences

- Renaming a step or target is a deliberate lockfile change; the CLI offers `taskwright lock rename`.
- Lockfiles are safe to review in pull requests and safe to keep in public repos, provided crops respect masking rules.

## 5. Proof Required (Tracked in Phase 0)

Decision accepted by maintainer in G-D01 (#63); the proofs below are enforced as acceptance checks on PH0-T09 (#26):

- Round-trip test: recording a fixture flow twice produces byte-identical lockfiles.
- Refactor test: moving a step to a different line or file section produces no lockfile diff.
- Masking test: no crop or attribute in any lockfile contains a value injected as a secret (scanned by the test).

## 6. Healing Rung 1 Implemented (PH1-T03, 2026-12-03)

::: tip Alternate fingerprint strategies, no model
- **When it runs:** a selector has matched nothing for a quarter of its timeout (at most one second). The runtime then looks up `<step> / <target>` in the flow's lockfile and tries the fingerprint's other clues against a fresh snapshot, in this order:
  - automation id;
  - accessible name;
  - label;
  - nearby anchor text (every recorded anchor must still be near the node);
  - structural path.
- **What counts as a match:** only a single node with the fingerprint's role. If a clue matches several nodes the search stops, because ambiguity is never settled by a weaker clue.
- **Rule 7, as implemented:** a heal is **used only inside a step that declares `postCondition`**. Without one, the heal is reported as `heal.skipped`, and the locator fails as it would without a lockfile.
  - This is stricter than "reported but not saved": acting on an unverified element could submit the wrong data.
  - After the step, the heal is `heal.accepted` if the post-condition passed and `heal.rejected` otherwise.
- **Where heals go:** heals are run events, so they reach the trace bundle and OpenTelemetry. A run never writes the lockfile. Only local development writes it (`taskwright run --update-lockfile`, or `lockfile: { update: true }`): that mode records fingerprints, and writes accepted heals to the working copy as a normal git diff.
- **Derived locators** (`.locator()`, `.nth()`) do not heal in this rung, because their lockfile key would be the parent's.

Proof:

- `packages/sdk-ts/src/healing.browser.test.ts` runs in CI against `fixtures/web` mutations: a renamed id, a changed label, and a moved field. Each recovers and is accepted, with the lockfile byte-identical and the heal in the trace.
- The same file covers the negative cases: an ambiguous page does not heal, a step with no post-condition is skipped, and a false post-condition is rejected.
- Removing the post-condition guard, or the stop on ambiguity, makes those tests fail.
:::

## 7. Healing Rung 2 Implemented, and Rung 1 Tightened (PH1-T04, 2026-12-03)

::: tip Structural diff against the last good layout
- **What is recorded:** fingerprints gain an optional `context`, the target's ancestors and its parent's children in order (`role` or `role:name`, masked, `*` for the target). Unnamed single-child containers (layout `div`s) are transparent, so wrapping a field changes nothing.
- **When it runs:** only when rung 1 found nothing, never when rung 1 was ambiguous. Every node with the target's role is scored:
  - sibling sequence, 0.35;
  - ancestors, 0.2;
  - name, 0.25 (bigram similarity);
  - id, 0.1;
  - relative position, 0.1.
- **What counts as a match:** the best candidate is used only if it scores at least 0.55 and leads the runner-up by 0.12.
- **Plausibility gate:** a candidate must keep a name close to the recorded one (similarity 0.45 or more), and the two names must **share a real word**. Short labels share letter pairs by accident: "Amount" and "Discount" share "ount". It must also not look more like one of the target's recorded siblings or anchors, because then it *is* that element, and the target is gone. A name that changed beyond recognition is left to rung 3, the model.
- **Same rules as rung 1:** the `postCondition`, events, trace and no-writes rules of §6 apply. The strategy is reported as `structural-diff`, with `heal_score`.

**Rung 1 tightened.** The mutation set below showed that rung 1's two weak clues picked the wrong element:

- **Anchors:** "every recorded anchor is still nearby", which any field in the same section satisfies.
- **Structural path:** "the same position", which the next field satisfies once the target is removed.

Before the fix that was 47 wrong heals in 503 redesigned cases, and 124 "heals" of removed targets. Both clues now require the plausibility gate, with a **stricter name similarity (0.6)**, because they have no structural score behind them. On the final set, rung 1 makes 0 wrong heals and 0 heals of removed targets, and the test asserts both. The `postCondition` was always the backstop, but a heal should not rely on it alone.

**Proof:** `packages/lockfile/src/structural.test.ts` builds a seeded mutation set and prints its rates in CI:

- 40 generated forms, every field a target, 565 cases. The set is seeded and shuffled with Fisher-Yates, so it is identical on every engine. An earlier `sort(() => random - 0.5)` gave 503 cases on Node 26 and 509 on Node 22;
- each case applies two or three layout mutations (wrap, reorder, insert, move section, rename heading) and also renames the target's id and rewords its label;
- every case is repeated with the target removed.

Results:

- **Rung 2 alone:** 80.4% healed, **0 wrong**, and **0 heals of the 565 removed targets**. Without the plausibility gate (measured on the 503-case set) it made 8 wrong heals, plus 87 on removed targets.
- **Rung 1 on the same cases:** 232 matched, 0 wrong, and 0 on removed targets.
- **The web fixture** (`?variant=redesigned`: wrapped, renamed and reworded) heals by `structural-diff` with a score of 0.843. `?variant=removed` is never healed.
:::
