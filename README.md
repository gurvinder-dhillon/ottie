# Taskwright

Open source (Apache-2.0), code-first, AI-native RPA. Coding agents write automations as plain TypeScript or Python, a deterministic durable runtime runs them across web, desktop and APIs, and AI is used only to author, to heal a broken step, or for steps that genuinely need judgement.

**Status: pre-alpha.** We are at the spike-and-decision gate before Phase 0.

## Documentation

The docs are a static HTML portal in [`docs/`](docs/index.html). Open `docs/index.html` in a browser. Good starting points:

- [Product Vision](docs/strategy/product-vision.html)
- [System Architecture](docs/architecture/system-architecture.html) and the ADRs in [`docs/architecture/adr/`](docs/architecture/adr/)
- [Phased Roadmap](docs/sdlc/roadmap.html)
- [Testing & Proof](docs/sdlc/testing-and-proof.html): our Definition of Done

## How we work

- Work is tracked in **GitHub Issues**, with one milestone per phase. Use the issue templates (Task, Spike, Epic, Bug).
- **Everything we build is tested, and every closed issue links its proof** (CI run, test output, trace or recording). See [Testing & Proof](docs/sdlc/testing-and-proof.html).
- Docs changes must pass the docs check:

```bash
node scripts/check-docs.mjs
```
