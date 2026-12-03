# `@taskwright/lockfile`

Per-flow selector lockfile v0 implementing **ADR-005** (`PH0-T09`).

## Design (ADR-005)

- **One lockfile per flow**: `invoice-entry.flow.ts` → `invoice-entry.lock.json` (plus optional environment overlays such as `invoice-entry.lock.staging.json`).
- **Stable keys**: `<step name> / <target name>` — never line numbers or array positions, so refactoring or moving steps produces zero lockfile diff.
- **Deterministic serialization**: sorted keys, 2-space JSON, trailing newline, no timestamps inside entries — recording twice produces byte-identical files.
- **Threat Model T1 masking**: secret values are masked before writing; sensitive fields never store values or visual crop references.
- **Versioned schema**: `"lockfileVersion": 1`.

## Usage

```ts
import { createLockfileSession, loadLockfile, saveLockfile } from "@taskwright/lockfile";

const session = createLockfileSession({
  flowId: "finance.submit-invoice",
  mask: (text) => kernel.masker.maskString(text),
});

session.record("fill-form", "Invoice Number", {
  root: snapshot.root,
  ref: targetNode.ref,
  selector: "id=invoice-number",
  driver: "playwright",
});

saveLockfile("flows/invoice-entry.flow.ts", session.toLockfile());
```

## Healing rung 1 (PH1-T03)

`findByFingerprint(root, fingerprint)` finds a target whose selector broke. It tries the fingerprint's other clues in order: automation id, accessible name, label, nearby anchors, then structural path. It returns a match only if exactly one node with the same role fits a clue; it stops at the first ambiguous clue and never calls a model. The runtime's rules (post-condition, no writes outside local development) are in ADR-005 §6.

## Healing rung 2 (PH1-T04)

`findByStructure(root, fingerprint)` handles layout changes that break every rung 1 clue. It scores each node with the target's role by how much its surroundings still match the fingerprint's recorded `context` (siblings in order, ancestors, name, id, position). It accepts the best candidate only if the score is high enough and clearly ahead of the runner-up. A candidate must also pass `plausibleTarget`: its name is still close to the recorded one, and it does not look more like another recorded element. Rung 1's anchors and path clues require the same check. Rates from the seeded mutation set are printed by `structural.test.ts`; see ADR-005 §7.
