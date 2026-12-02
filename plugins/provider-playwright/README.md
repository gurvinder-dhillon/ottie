# @taskwright/provider-playwright

Default web and Electron driver plugin for Taskwright, built on [Playwright](https://playwright.dev/) (Apache-2.0).

## Capabilities

- Auto-routing (`canHandle`): scores `100` for `web` and `electron` targets, `0` for other surfaces.
- Canonical `UiNode` tree snapshots with generation-scoped refs (`@pw-<gen>:e<n>`) and automatic `STALE_REF` detection on navigation or DOM detachment.
- Blind secret injection (`SecretRef`): resolves secrets inside the driver at typing time and masks password/secret-filled fields out of snapshots, events, and errors (Threat Model T1).
- PNG screenshot capture (`captureScreenshot`).

## Dependencies

Depends only on `@taskwright/protocol` and pinned `playwright`—never on `@taskwright/core` internals (ADR-002, ADR-003).

## Browser tests

```bash
npx playwright install --only-shell chromium
pnpm --filter @taskwright/provider-playwright run test:browser
```
