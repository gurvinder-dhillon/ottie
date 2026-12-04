import { performance } from "node:perf_hooks";
import { chromium } from "playwright";
import type { Browser, BrowserContext, Download, Page } from "playwright";
import type {
  ActionErrorCode,
  ActionRequest,
  ActionResult,
  CoordinateAction,
  DriverProvider,
  DriverWaitForOptions,
  Rect,
  ScreenshotOptions,
  SecretStoreProvider,
  SnapshotOptions,
  SnapshotResult,
  TargetDescriptor,
  UiNode,
  ParsedSelector,
} from "@taskwright/protocol";
import { isSecretRef, redactActionForEvent, scoreWebTarget } from "./normalise.js";
import { describeMatches, toPlaywrightLocator } from "./pushdown.js";
import { editPng } from "@taskwright/imaging";

/** Elements hidden in redacted screenshots: fields a secret was typed into, and password inputs. */
const SENSITIVE_SELECTOR = '[data-tw-sensitive="true"], input[type="password"]';
/** The colour of the boxes painted over sensitive fields in redacted screenshots. */
export const REDACTION_COLOR = "#000000";

export interface PlaywrightDriverEvent {
  readonly timestamp: string;
  readonly targetId: string;
  readonly ref: string;
  readonly action: Record<string, unknown>;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly errorCode?: ActionErrorCode;
}

export interface PlaywrightProviderOptions {
  /** Use an existing Playwright Browser instead of launching one lazily. */
  browser?: Browser;
  /** Launch Chromium headless (default: true). */
  headless?: boolean;
  /** Secret store for blind injection of `SecretRef` values (Threat Model T1). */
  secretResolver?: SecretStoreProvider;
  /** Optional observer receiving redacted action events. */
  onEvent?: (event: PlaywrightDriverEvent) => void;
  /**
   * Resolve selectors through Playwright's own locator engine (default true, ADR-006 §3). Selectors without a
   * Playwright equivalent fall back to snapshot matching either way.
   */
  pushdown?: boolean;
}

interface PageEntry {
  readonly id: string;
  readonly page: Page;
  generation: number;
  readonly sensitiveRefs: Set<string>;
}

export interface PlaywrightDriverProvider extends DriverProvider {
  openPage(url?: string): Promise<TargetDescriptor>;
  attachPage(page: Page, id?: string): TargetDescriptor;
  closePage(targetId: string): Promise<void>;
  getPage(targetId: string): Page | undefined;
  navigate(targetId: string, url: string): Promise<void>;
  waitForDownload(targetId: string, trigger: () => Promise<unknown>): Promise<Download>;
  readonly events: readonly PlaywrightDriverEvent[];
}

/** A page.evaluate that lost its document to a navigation committing mid-call (a click submitted a form, say). */
const NAVIGATION_RACE = /Execution context was destroyed|most likely because of a navigation|Frame was detached/i;

/**
 * Runs `read` (a page.evaluate), and if a navigation destroyed the page's context mid-call, waits for the new page to
 * load and runs it again. Playwright's own locators retry across navigations; a raw evaluate does not.
 */
async function retryAcrossNavigation<T>(page: Page, read: () => Promise<T>, attempts = 5): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (attempt >= attempts || !NAVIGATION_RACE.test(error instanceof Error ? error.message : String(error))) {
        throw error;
      }
      await page.waitForLoadState("domcontentloaded").catch(() => undefined);
    }
  }
}

function fail(
  code: ActionErrorCode,
  message: string,
  durationMs: number,
  retryable = code === "STALE_REF",
): ActionResult {
  return {
    ok: false,
    error: { code, message, retryable },
    durationMs,
  };
}

/**
 * Creates the default Playwright web & Electron DriverProvider.
 */
export function createPlaywrightProvider(opts: PlaywrightProviderOptions = {}): PlaywrightDriverProvider {
  let ownedBrowser: Browser | undefined;
  let sharedContext: BrowserContext | undefined;
  let pageCounter = 0;
  let queryRefCounter = 0;
  let disposed = false;

  const pages = new Map<string, PageEntry>();
  const events: PlaywrightDriverEvent[] = [];

  async function ensureContext(): Promise<BrowserContext> {
    if (sharedContext) {
      return sharedContext;
    }
    const browser =
      opts.browser ??
      (ownedBrowser ??= await chromium.launch({
        headless: opts.headless ?? true,
      }));
    sharedContext = await browser.newContext({ acceptDownloads: true });
    return sharedContext;
  }

  function registerPage(page: Page, customId?: string): PageEntry {
    const id = customId ?? `web-${++pageCounter}`;
    const entry: PageEntry = {
      id,
      page,
      generation: 0,
      sensitiveRefs: new Set<string>(),
    };

    // Main-frame navigation invalidates all previously snapshotted refs.
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) {
        entry.generation += 1;
        entry.sensitiveRefs.clear();
      }
    });

    page.on("close", () => {
      pages.delete(id);
    });

    pages.set(id, entry);
    return entry;
  }

  function emitEvent(ev: PlaywrightDriverEvent): void {
    events.push(ev);
    opts.onEvent?.(ev);
  }

  const provider: PlaywrightDriverProvider = {
    id: "playwright",
    capabilities: {
      backgroundActions: true,
      skeletonDrill: false,
      nativeQueryPushdown: opts.pushdown ?? true,
      screenshots: true,
      redactedScreenshots: true,
      coordinateActions: true,
    },

    get events(): readonly PlaywrightDriverEvent[] {
      return events;
    },

    canHandle(target: TargetDescriptor): number {
      return scoreWebTarget(target);
    },

    async query(targetId: string, parsedSelector: ParsedSelector): Promise<UiNode[] | undefined> {
      const entry = pages.get(targetId);
      if (!entry || entry.page.isClosed()) {
        throw new Error(`Unknown Playwright target "${targetId}"`);
      }
      const locator = toPlaywrightLocator(entry.page, parsedSelector);
      if (!locator) return undefined; // no Playwright equivalent: the locator engine uses the snapshot instead
      const generation = entry.generation;
      const matches = await describeMatches(locator, () => `@pw-${generation}:q${++queryRefCounter}`);
      for (const { node, sensitive } of matches) if (sensitive) entry.sensitiveRefs.add(node.ref);
      return matches.map((m) => m.node);
    },

    async waitFor(targetId: string, parsedSelector: ParsedSelector, waitOpts?: DriverWaitForOptions): Promise<boolean> {
      const entry = pages.get(targetId);
      if (!entry || entry.page.isClosed()) {
        throw new Error(`Unknown Playwright target "${targetId}"`);
      }
      const base = toPlaywrightLocator(entry.page, parsedSelector);
      if (!base) return false;
      const locator = waitOpts?.hasText !== undefined ? base.filter({ hasText: waitOpts.hasText }) : base;
      const state = waitOpts?.state ?? "visible";
      const timeout = waitOpts?.timeoutMs ?? 5_000;
      await locator.waitFor({ state, timeout });
      return true;
    },

    async openPage(url?: string): Promise<TargetDescriptor> {
      const ctx = await ensureContext();
      const page = await ctx.newPage();
      const entry = registerPage(page);
      if (url) {
        await page.goto(url, { waitUntil: "domcontentloaded" });
      }
      const title = await page.title();
      return {
        id: entry.id,
        kind: "web",
        title,
        url: page.url(),
      };
    },

    attachPage(page: Page, id?: string): TargetDescriptor {
      const entry = registerPage(page, id);
      return {
        id: entry.id,
        kind: "web",
        url: page.url(),
      };
    },

    async closePage(targetId: string): Promise<void> {
      const entry = pages.get(targetId);
      if (!entry) return;
      pages.delete(targetId);
      if (!entry.page.isClosed()) {
        await entry.page.close();
      }
    },

    getPage(targetId: string): Page | undefined {
      return pages.get(targetId)?.page;
    },

    async navigate(targetId: string, url: string): Promise<void> {
      const entry = pages.get(targetId);
      if (!entry) {
        throw new Error(`Unknown Playwright target "${targetId}"`);
      }
      await entry.page.goto(url, { waitUntil: "domcontentloaded" });
      entry.generation += 1;
      entry.sensitiveRefs.clear();
    },

    async waitForDownload(targetId: string, trigger: () => Promise<unknown>): Promise<Download> {
      const entry = pages.get(targetId);
      if (!entry) {
        throw new Error(`Unknown Playwright target "${targetId}"`);
      }
      const [download] = await Promise.all([entry.page.waitForEvent("download"), trigger()]);
      return download;
    },

    async listTargets(): Promise<TargetDescriptor[]> {
      const out: TargetDescriptor[] = [];
      for (const entry of pages.values()) {
        if (entry.page.isClosed()) continue;
        const title = await entry.page.title();
        out.push({
          id: entry.id,
          kind: "web",
          title,
          url: entry.page.url(),
        });
      }
      return out;
    },

    async snapshot(targetId: string, snapshotOpts?: SnapshotOptions): Promise<SnapshotResult> {
      const entry = pages.get(targetId);
      if (!entry || entry.page.isClosed()) {
        throw new Error(`Unknown Playwright target "${targetId}"`);
      }

      let gen = entry.generation;
      const maxDepth = snapshotOpts?.maxDepth ?? 32;
      const rootRef = snapshotOpts?.rootRef;

      // A navigation may commit while the tree is read (a click just submitted a form): read the new page instead,
      // under its new generation of refs (PH1-T07: seen on slower CI runners).
      const root = await retryAcrossNavigation(entry.page, () =>
        entry.page.evaluate(
          ({ generation, maxDepthLimit, startRef }) => {
            const roleMap: Record<string, string> = {
              window: "window",
              dialog: "dialog",
              alertdialog: "dialog",
              button: "button",
              textbox: "textbox",
              searchbox: "textbox",
              spinbutton: "textbox",
              checkbox: "checkbox",
              switch: "checkbox",
              radio: "radio",
              combobox: "combobox",
              listbox: "combobox",
              menu: "menu",
              menubar: "menu",
              menuitem: "menuitem",
              menuitemcheckbox: "menuitem",
              menuitemradio: "menuitem",
              tab: "tab",
              table: "table",
              grid: "table",
              row: "row",
              cell: "cell",
              gridcell: "cell",
              columnheader: "cell",
              rowheader: "cell",
              link: "link",
              img: "image",
              tree: "tree",
              treeitem: "treeitem",
              toolbar: "toolbar",
              heading: "text",
              status: "text",
              alert: "text",
            };

            const resolveRole = (el: Element): string => {
              const aria = el.getAttribute("role");
              if (aria) {
                const mapped = roleMap[aria.trim().toLowerCase()];
                if (mapped) return mapped;
              }
              const tag = el.tagName.toLowerCase();
              if (tag === "a") return "link";
              if (tag === "button") return "button";
              if (tag === "textarea") return "textbox";
              if (tag === "select") return "combobox";
              if (tag === "dialog") return "dialog";
              if (tag === "table") return "table";
              if (tag === "tr") return "row";
              if (tag === "td" || tag === "th") return "cell";
              if (tag === "img") return "image";
              if (tag === "menu") return "menu";
              if (/^h[1-6]$/.test(tag) || tag === "p" || tag === "label") {
                return "text";
              }
              if (tag === "input") {
                const type = (el.getAttribute("type") ?? "text").toLowerCase();
                if (type === "checkbox") return "checkbox";
                if (type === "radio") return "radio";
                if (type === "button" || type === "submit" || type === "reset") {
                  return "button";
                }
                return "textbox";
              }
              return "custom";
            };

            const getAccessibleName = (el: Element): string | undefined => {
              const ariaLabel = el.getAttribute("aria-label");
              if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();

              const id = el.getAttribute("id");
              if (id) {
                const label = document.querySelector(`label[for="${CSS.escape(id)}"]`);
                if (label && label.textContent && label.textContent.trim()) {
                  return label.textContent.trim();
                }
              }

              const parentLabel = el.closest("label");
              if (
                parentLabel &&
                (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA") &&
                parentLabel.textContent &&
                parentLabel.textContent.trim()
              ) {
                return parentLabel.textContent.trim();
              }

              if (el.tagName === "IMG") {
                const alt = el.getAttribute("alt");
                if (alt && alt.trim()) return alt.trim();
              }

              const tag = el.tagName.toLowerCase();
              if (
                tag === "button" ||
                tag === "a" ||
                /^h[1-6]$/.test(tag) ||
                tag === "p" ||
                tag === "td" ||
                tag === "th"
              ) {
                const txt = el.textContent?.trim();
                if (txt) return txt;
              }

              const placeholder = el.getAttribute("placeholder");
              if (placeholder && placeholder.trim()) return placeholder.trim();
              return undefined;
            };

            const isVisible = (el: Element): boolean => {
              const style = window.getComputedStyle(el);
              if (style.display === "none" || style.visibility === "hidden") {
                return false;
              }
              const rect = el.getBoundingClientRect();
              return rect.width > 0 || rect.height > 0 || el === document.body;
            };

            let seq = 1;
            const buildNode = (el: Element, depth: number): UiNode => {
              const ref = `@pw-${generation}:e${seq++}`;
              el.setAttribute("data-tw-ref", ref);

              const role = resolveRole(el) as UiNode["role"];
              const name = getAccessibleName(el);
              const automationId = el.getAttribute("data-testid") ?? el.getAttribute("id") ?? undefined;
              const rect = el.getBoundingClientRect();

              const isDisabled =
                "disabled" in el && Boolean((el as HTMLButtonElement).disabled)
                  ? true
                  : el.getAttribute("aria-disabled") === "true";

              const isSensitive =
                el.getAttribute("data-tw-sensitive") === "true" ||
                (el.tagName === "INPUT" && (el.getAttribute("type") ?? "").toLowerCase() === "password");

              let value: string | undefined;
              let checked: boolean | undefined;

              if (el.tagName === "INPUT") {
                const input = el as HTMLInputElement;
                const type = (input.type ?? "text").toLowerCase();
                if (type === "checkbox" || type === "radio") {
                  checked = input.checked;
                } else if (!isSensitive && input.value.length > 0) {
                  // Threat Model T1: password and secret-filled inputs never expose values.
                  value = input.value;
                }
              } else if (el.tagName === "TEXTAREA") {
                const ta = el as HTMLTextAreaElement;
                if (!isSensitive && ta.value.length > 0) {
                  value = ta.value;
                }
              } else if (el.tagName === "SELECT") {
                const sel = el as HTMLSelectElement;
                if (sel.value.length > 0) {
                  value = sel.value;
                }
              }

              const childElements = Array.from(el.children).filter(
                (c) => c.tagName !== "SCRIPT" && c.tagName !== "STYLE" && c.tagName !== "NOSCRIPT",
              );

              const children: UiNode[] =
                depth < maxDepthLimit ? childElements.map((child) => buildNode(child, depth + 1)) : [];

              return {
                ref,
                role,
                ...(name !== undefined ? { name } : {}),
                ...(value !== undefined ? { value } : {}),
                ...(automationId !== undefined ? { automationId } : {}),
                bounds: {
                  x: Math.round(rect.x),
                  y: Math.round(rect.y),
                  w: Math.max(0, Math.round(rect.width)),
                  h: Math.max(0, Math.round(rect.height)),
                },
                states: {
                  enabled: !isDisabled,
                  visible: isVisible(el),
                  focused: document.activeElement === el,
                  ...(checked !== undefined ? { checked } : {}),
                },
                hasChildren: childElements.length > 0,
                ...(children.length > 0 ? { children } : {}),
              };
            };

            if (startRef) {
              const sub = document.querySelector(`[data-tw-ref="${CSS.escape(startRef)}"]`);
              if (!sub) {
                throw new Error(`rootRef "${startRef}" not found`);
              }
              return buildNode(sub, 0);
            }

            const body = document.body;
            const bodyChildren = Array.from(body.children)
              .filter((c) => c.tagName !== "SCRIPT" && c.tagName !== "STYLE")
              .map((child) => buildNode(child, 1));

            const rootRefStr = `@pw-${generation}:e0`;
            body.setAttribute("data-tw-ref", rootRefStr);
            return {
              ref: rootRefStr,
              role: "window" as const,
              name: document.title || window.location.href,
              bounds: {
                x: 0,
                y: 0,
                w: Math.max(0, window.innerWidth),
                h: Math.max(0, window.innerHeight),
              },
              states: {
                enabled: true,
                visible: true,
                focused: document.hasFocus(),
              },
              hasChildren: bodyChildren.length > 0,
              ...(bodyChildren.length > 0 ? { children: bodyChildren } : {}),
            } satisfies UiNode;
          },
          { generation: (gen = entry.generation), maxDepthLimit: maxDepth, startRef: rootRef },
        ),
      );

      return {
        snapshotId: `pw-${targetId}-g${gen}`,
        root,
      };
    },

    async perform(targetId: string, ref: string, action: ActionRequest): Promise<ActionResult> {
      const started = performance.now();
      const recordAndReturn = (result: ActionResult): ActionResult => {
        emitEvent({
          timestamp: new Date().toISOString(),
          targetId,
          ref,
          action: redactActionForEvent(action),
          ok: result.ok,
          durationMs: result.durationMs ?? Number((performance.now() - started).toFixed(2)),
          ...(result.ok ? {} : { errorCode: result.error.code }),
        });
        return result;
      };

      const entry = pages.get(targetId);
      if (!entry || entry.page.isClosed()) {
        return recordAndReturn(
          fail(
            "TARGET_NOT_FOUND",
            `Unknown Playwright target "${targetId}"`,
            Number((performance.now() - started).toFixed(2)),
          ),
        );
      }

      const expectedPrefix = `@pw-${entry.generation}:`;
      if (!ref.startsWith(expectedPrefix)) {
        return recordAndReturn(
          fail(
            "STALE_REF",
            `Ref "${ref}" is from an old snapshot (current generation: ${entry.generation})`,
            Number((performance.now() - started).toFixed(2)),
            true,
          ),
        );
      }

      const locator = entry.page.locator(`[data-tw-ref="${ref.replace(/"/g, '\\"')}"]`);
      const count = await locator.count();
      if (count === 0) {
        return recordAndReturn(
          fail(
            "STALE_REF",
            `Element for ref "${ref}" is no longer attached to the DOM`,
            Number((performance.now() - started).toFixed(2)),
            true,
          ),
        );
      }

      try {
        switch (action.kind) {
          case "click": {
            await locator.click({
              ...(action.button !== undefined ? { button: action.button } : {}),
              ...(action.clickCount !== undefined ? { clickCount: action.clickCount } : {}),
            });
            return recordAndReturn({
              ok: true,
              durationMs: Number((performance.now() - started).toFixed(2)),
            });
          }

          case "fill": {
            let textToFill: string;
            if (isSecretRef(action.value)) {
              if (!opts.secretResolver) {
                return recordAndReturn(
                  fail(
                    "SECRET_RESOLUTION_FAILED",
                    `No secret resolver configured to resolve secret "${action.value.$secret}"`,
                    Number((performance.now() - started).toFixed(2)),
                    false,
                  ),
                );
              }
              try {
                textToFill = await opts.secretResolver.resolve(action.value.$secret);
              } catch {
                return recordAndReturn(
                  fail(
                    "SECRET_RESOLUTION_FAILED",
                    `Failed to resolve secret "${action.value.$secret}"`,
                    Number((performance.now() - started).toFixed(2)),
                    false,
                  ),
                );
              }
              entry.sensitiveRefs.add(ref);
              await locator.evaluate((el) => {
                el.setAttribute("data-tw-sensitive", "true");
              });
            } else {
              textToFill = action.value;
            }

            if (action.clear === false) {
              await locator.pressSequentially(textToFill);
            } else {
              await locator.fill(textToFill);
            }
            return recordAndReturn({
              ok: true,
              durationMs: Number((performance.now() - started).toFixed(2)),
            });
          }

          case "type": {
            let textToType: string;
            if (isSecretRef(action.text)) {
              if (!opts.secretResolver) {
                return recordAndReturn(
                  fail(
                    "SECRET_RESOLUTION_FAILED",
                    `No secret resolver configured to resolve secret "${action.text.$secret}"`,
                    Number((performance.now() - started).toFixed(2)),
                    false,
                  ),
                );
              }
              try {
                textToType = await opts.secretResolver.resolve(action.text.$secret);
              } catch {
                return recordAndReturn(
                  fail(
                    "SECRET_RESOLUTION_FAILED",
                    `Failed to resolve secret "${action.text.$secret}"`,
                    Number((performance.now() - started).toFixed(2)),
                    false,
                  ),
                );
              }
              entry.sensitiveRefs.add(ref);
              await locator.evaluate((el) => {
                el.setAttribute("data-tw-sensitive", "true");
              });
            } else {
              textToType = action.text;
            }

            await locator.pressSequentially(textToType, {
              ...(action.delayMs !== undefined ? { delay: action.delayMs } : {}),
            });
            return recordAndReturn({
              ok: true,
              durationMs: Number((performance.now() - started).toFixed(2)),
            });
          }

          case "press": {
            await locator.press(action.key);
            return recordAndReturn({
              ok: true,
              durationMs: Number((performance.now() - started).toFixed(2)),
            });
          }

          case "select": {
            await locator.selectOption(action.value);
            return recordAndReturn({
              ok: true,
              durationMs: Number((performance.now() - started).toFixed(2)),
            });
          }

          case "check": {
            if (action.checked) {
              await locator.check();
            } else {
              await locator.uncheck();
            }
            return recordAndReturn({
              ok: true,
              durationMs: Number((performance.now() - started).toFixed(2)),
            });
          }

          case "hover": {
            await locator.hover();
            return recordAndReturn({
              ok: true,
              durationMs: Number((performance.now() - started).toFixed(2)),
            });
          }

          case "focus": {
            await locator.focus();
            return recordAndReturn({
              ok: true,
              durationMs: Number((performance.now() - started).toFixed(2)),
            });
          }

          case "scroll": {
            await locator.evaluate(
              (el, { dx, dy }) => {
                el.scrollBy(dx, dy);
              },
              { dx: action.deltaX ?? 0, dy: action.deltaY ?? 0 },
            );
            return recordAndReturn({
              ok: true,
              durationMs: Number((performance.now() - started).toFixed(2)),
            });
          }

          case "read": {
            const prop = action.property ?? "text";
            const isSensitive =
              entry.sensitiveRefs.has(ref) ||
              (await locator.evaluate(
                (el) =>
                  el.getAttribute("data-tw-sensitive") === "true" ||
                  (el.tagName === "INPUT" && (el.getAttribute("type") ?? "").toLowerCase() === "password"),
              ));

            if (isSensitive && prop === "value") {
              return recordAndReturn({
                ok: true,
                value: "[REDACTED]",
                durationMs: Number((performance.now() - started).toFixed(2)),
              });
            }

            let val: unknown;
            if (prop === "value") {
              val = await locator.inputValue();
            } else if (prop === "checked") {
              val = await locator.isChecked();
            } else if (prop === "name") {
              val = await locator.getAttribute("aria-label");
            } else {
              val = (await locator.textContent())?.trim() ?? "";
            }
            return recordAndReturn({
              ok: true,
              value: val,
              durationMs: Number((performance.now() - started).toFixed(2)),
            });
          }

          default:
            return recordAndReturn(
              fail(
                "UNSUPPORTED_ACTION",
                `Unsupported Playwright action kind "${action.kind}"`,
                Number((performance.now() - started).toFixed(2)),
                false,
              ),
            );
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const isTimeout = message.toLowerCase().includes("timeout");
        return recordAndReturn(
          fail(
            isTimeout ? "TIMEOUT" : "INTERNAL_ERROR",
            message,
            Number((performance.now() - started).toFixed(2)),
            isTimeout,
          ),
        );
      }
    },

    async captureScreenshot(targetId: string, region?: Rect, options?: ScreenshotOptions): Promise<Uint8Array> {
      const entry = pages.get(targetId);
      if (!entry || entry.page.isClosed()) {
        throw new Error(`Unknown Playwright target "${targetId}"`);
      }
      const buffer = await entry.page.screenshot({
        type: "png",
        // One image pixel per CSS pixel, so regions and masks in page coordinates map 1:1 (PH1-T07).
        scale: "css",
        // Threat Model T1: Playwright paints a box over fields that received a secret, and over password inputs.
        ...(options?.redactSensitive
          ? { mask: [entry.page.locator(SENSITIVE_SELECTOR)], maskColor: REDACTION_COLOR }
          : {}),
        ...(region
          ? {
              clip: {
                x: region.x,
                y: region.y,
                width: region.w,
                height: region.h,
              },
            }
          : {}),
      });
      const png = new Uint8Array(buffer);
      if (!options?.mask?.length) return png;
      // Masks are in page coordinates; the image starts at the region's corner.
      const dx = region?.x ?? 0;
      const dy = region?.y ?? 0;
      return editPng(png, {
        mask: options.mask.map((m) => ({ x: m.x - dx, y: m.y - dy, w: m.w, h: m.h })),
        color: REDACTION_COLOR,
      });
    },

    async performAt(targetId: string, action: CoordinateAction): Promise<ActionResult> {
      const started = performance.now();
      const ms = () => Number((performance.now() - started).toFixed(2));
      const done = (result: ActionResult): ActionResult => {
        emitEvent({
          timestamp: new Date().toISOString(),
          targetId,
          ref: `@(${action.x},${action.y})`,
          action:
            action.kind === "type"
              ? {
                  kind: "type",
                  x: action.x,
                  y: action.y,
                  text: isSecretRef(action.text) ? `[REDACTED:$secret:${action.text.$secret}]` : action.text,
                }
              : { ...action },
          ok: result.ok,
          durationMs: result.durationMs ?? ms(),
          ...(result.ok ? {} : { errorCode: result.error.code }),
        });
        return result;
      };
      const entry = pages.get(targetId);
      if (!entry || entry.page.isClosed()) {
        return done(fail("TARGET_NOT_FOUND", `Unknown Playwright target "${targetId}"`, ms()));
      }
      const page = entry.page;
      try {
        if (action.kind === "click") {
          const keys = (action.modifiers ?? []).map(
            (m) => ({ alt: "Alt", control: "Control", meta: "Meta", shift: "Shift" })[m],
          );
          for (const key of keys) await page.keyboard.down(key);
          try {
            await page.mouse.click(action.x, action.y, {
              ...(action.button !== undefined ? { button: action.button } : {}),
              ...(action.clickCount !== undefined ? { clickCount: action.clickCount } : {}),
            });
          } finally {
            for (const key of keys.reverse()) await page.keyboard.up(key);
          }
          return done({ ok: true, durationMs: ms() });
        }
        let text: string;
        if (isSecretRef(action.text)) {
          if (!opts.secretResolver) {
            return done(
              fail(
                "SECRET_RESOLUTION_FAILED",
                `No secret resolver configured to resolve secret "${action.text.$secret}"`,
                ms(),
                false,
              ),
            );
          }
          try {
            text = await opts.secretResolver.resolve(action.text.$secret);
          } catch {
            return done(
              fail("SECRET_RESOLUTION_FAILED", `Failed to resolve secret "${action.text.$secret}"`, ms(), false),
            );
          }
        } else {
          text = action.text;
        }
        const before = page.url();
        await page.mouse.click(action.x, action.y);
        // Type only into a text field on the same page: a click that submitted a form or followed a link must never be
        // followed by keystrokes, least of all a secret's, into whatever page loads next (Threat Model T1).
        const where = `(${action.x}, ${action.y})`;
        const navigated = () =>
          done(
            fail(
              "ELEMENT_NOT_ACTIONABLE",
              `the click at ${where} navigated the page (to ${page.url()}); nothing was typed`,
              ms(),
              false,
            ),
          );
        if (page.url() !== before) return navigated();
        let editable: boolean;
        try {
          editable = await page.evaluate((secret) => {
            const el = document.activeElement as HTMLElement | null;
            const ok =
              !!el &&
              (el.isContentEditable ||
                el.tagName === "TEXTAREA" ||
                (el.tagName === "INPUT" &&
                  !["button", "submit", "reset", "checkbox", "radio", "file", "image", "range", "color"].includes(
                    ((el as HTMLInputElement).type || "text").toLowerCase(),
                  )));
            // The field that received a secret is hidden in redacted screenshots.
            if (ok && secret) el?.setAttribute("data-tw-sensitive", "true");
            return ok;
          }, isSecretRef(action.text));
        } catch (error) {
          if (/context was destroyed|navigat/i.test(error instanceof Error ? error.message : String(error))) {
            return navigated();
          }
          throw error;
        }
        if (!editable) {
          return done(
            fail(
              "ELEMENT_NOT_ACTIONABLE",
              `no text field has focus after the click at ${where}; nothing was typed`,
              ms(),
              false,
            ),
          );
        }
        await page.keyboard.type(text);
        if (page.url() !== before) return navigated();
        return done({ ok: true, durationMs: ms() });
      } catch (error) {
        return done(fail("INTERNAL_ERROR", error instanceof Error ? error.message : String(error), ms(), false));
      }
    },

    async dispose(): Promise<void> {
      if (disposed) {
        return;
      }
      disposed = true;

      for (const entry of pages.values()) {
        if (!entry.page.isClosed()) {
          await entry.page.close().catch(() => {});
        }
      }
      pages.clear();

      if (sharedContext) {
        await sharedContext.close().catch(() => {});
        sharedContext = undefined;
      }

      if (ownedBrowser) {
        await ownedBrowser.close().catch(() => {});
        ownedBrowser = undefined;
      }
    },
  };

  return provider;
}
