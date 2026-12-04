# @taskwright/provider-playwright

Default web and Electron driver plugin for Taskwright, built on [Playwright](https://playwright.dev/) (Apache-2.0).

## Capabilities

- Auto-routing (`canHandle`): scores `100` for `web` and `electron` targets, `0` for other surfaces.
- Canonical `UiNode` tree snapshots with generation-scoped refs (`@pw-<gen>:e<n>`) and automatic `STALE_REF` detection on navigation or DOM detachment.
- Blind secret injection (`SecretRef`): resolves secrets inside the driver at typing time and masks password/secret-filled fields out of snapshots, events, and errors (Threat Model T1).
- PNG screenshots (`captureScreenshot`): the page or a region of it, at one pixel per CSS pixel, with fields that received a secret hidden (`redactSensitive`) and any `mask` regions painted over before the image leaves the driver (PH1-T07).
- Coordinate actions (`performAt`, `coordinateActions: true`): click and type at a point of the page, in its headless browser. Typing a secret marks the field it lands in, so redacted screenshots hide it (PH1-T07).

## Dependencies

Depends only on `@taskwright/protocol` and pinned `playwright`—never on `@taskwright/core` internals (ADR-002, ADR-003).

## Browser tests

```bash
npx playwright install --only-shell chromium
pnpm --filter @taskwright/provider-playwright run test:browser
```

## Locator pushdown

Selectors resolve through Playwright's own locator engine (`getByRole`, `getByText`, test ids), so a web target gets:

- Playwright's accessible-name computation (including `aria-labelledby`);
- its ARIA role mapping;
- its hidden-element rules.

This follows ADR-006 §3 and PH1-T30. Selectors Playwright has no equivalent for (the roles `text`, `window` and `custom`) fall back to Taskwright's snapshot matching, so the selector syntax stays the same for web and desktop.

On a page of about 900 nodes, each action took about 17 ms with pushdown against about 44 ms with snapshot matching (`pushdown.integration.test.ts` benchmark). Pass `pushdown: false` to `createPlaywrightProvider` to match against snapshots only.
