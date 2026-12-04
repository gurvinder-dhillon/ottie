import { pixelAt, pngSize, solidPng } from "@taskwright/imaging";
import { describe, expect, it } from "vitest";
import { formatTckReport, runProviderTck } from "@taskwright/provider-tck";
import type { TckAdapter } from "@taskwright/provider-tck";
import type { UiNode } from "@taskwright/protocol";
import type { AgentDesktopEnvelope, AgentDesktopRunner } from "./cli.js";
import {
  mapAgentDesktopError,
  normaliseDesktopRole,
  normaliseDesktopTree,
  redactActionForEvent,
  scoreDesktopTarget,
  stripBidiMarks,
} from "./normalise.js";
import { createAgentDesktopProvider } from "./provider.js";

function findNode(root: UiNode, pred: (n: UiNode) => boolean): UiNode | undefined {
  const stack: UiNode[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    if (pred(cur)) return cur;
    if (cur.children) {
      for (const ch of cur.children) stack.push(ch);
    }
  }
  return undefined;
}

interface MockRunnerState {
  commands: string[][];
  invoiceValue: string;
  secretValue: string;
  /** PH1-T07: which mock field a physical click focused, and what was typed into it. */
  focusedRef: string | undefined;
  typed: { ref: string; text: string }[];
  checked: boolean;
  statusText: string;
  secondaryView: boolean;
  closedApps: string[];
  disposed: boolean;
}

function createMockAgentDesktopRunner(): { runner: AgentDesktopRunner; state: MockRunnerState } {
  const state: MockRunnerState = {
    commands: [],
    invoiceValue: "",
    secretValue: "",
    checked: false,
    statusText: "Ready",
    secondaryView: false,
    closedApps: [],
    disposed: false,
    focusedRef: undefined,
    typed: [],
  };

  const runner: AgentDesktopRunner = {
    async exec<T = Record<string, unknown>>(
      args: readonly string[],
      opts?: { stdin?: string },
    ): Promise<AgentDesktopEnvelope<T>> {
      state.commands.push([...args]);
      const cmd = args[0];

      if (cmd === "launch") {
        const app = args[1] ?? "TaskwrightFixture";
        return {
          ok: true,
          command: "launch",
          data: {
            app,
            pid: 999999,
            window: { id: "win-42", title: "Taskwright macOS Fixture" },
          } as unknown as T,
        };
      }

      if (cmd === "close-app") {
        if (args[1]) {
          state.closedApps.push(args[1]);
        }
        return { ok: true, command: "close-app", data: {} as T };
      }

      if (cmd === "status") {
        return {
          ok: true,
          command: "status",
          data: {
            permissions: {
              accessibility: { state: "granted" },
              screen_recording: { state: "denied" },
              automation: { state: "unknown" },
            },
          } as unknown as T,
        };
      }

      if (cmd === "snapshot") {
        const children = state.secondaryView
          ? [
              {
                ref_id: "@s1:e20",
                role: "statictext",
                name: "Secondary View Active",
                value: "Secondary View Active",
                identifier: "secondary-status",
              },
              {
                ref_id: "@s1:e21",
                role: "button",
                name: "Switch View",
                identifier: "switch-view",
              },
            ]
          : [
              {
                ref_id: "@s1:e1",
                role: "textfield",
                name: "Invoice Number",
                value: state.invoiceValue,
                identifier: "invoice-number",
                bounds: { x: 170, y: 230, width: 260, height: 26 },
                focused: state.focusedRef === "@s1:e1",
              },
              {
                ref_id: "@s1:e2",
                role: "securetextfield",
                name: "API Secret",
                value: state.secretValue,
                identifier: "api-secret",
                bounds: { x: 170, y: 150, width: 260, height: 26 },
              },
              {
                ref_id: "@s1:e3",
                role: "checkbox",
                name: "Auto Approve",
                checked: state.checked,
                identifier: "auto-approve",
              },
              {
                ref_id: "@s1:e4",
                role: "button",
                name: "Submit Invoice",
                identifier: "submit-invoice",
              },
              {
                ref_id: "@s1:e5",
                role: "statictext",
                name: "Submission Status",
                value: `\u200e${state.statusText}`,
                identifier: "submission-status",
              },
              {
                ref_id: "@s1:e6",
                role: "button",
                name: "Switch View",
                identifier: "switch-view",
              },
            ];

        return {
          ok: true,
          command: "snapshot",
          data: {
            snapshot_id: "snap-mock-1",
            tree: {
              role: "window",
              name: "Taskwright macOS Fixture",
              bounds: { x: 120, y: 120, width: 460, height: 340 },
              children,
            },
          } as unknown as T,
        };
      }

      if (cmd === "focus-window") return { ok: true, command: "focus-window", data: {} as T };
      if (cmd === "mouse-click") {
        // Screen points; the invoice field is at x 170-430, y 230-256 on screen.
        const [x, y] = (args.find((a) => a.startsWith("--xy="))?.slice(5) ?? "0,0").split(",").map(Number);
        state.focusedRef =
          (x ?? 0) >= 170 && (x ?? 0) <= 430 && (y ?? 0) >= 230 && (y ?? 0) <= 256 ? "@s1:e1" : undefined;
        return { ok: true, command: "mouse-click", data: {} as T };
      }
      if (cmd === "type") {
        const ref = args[1] ?? "";
        const text = args[2] === "--stdin" ? (opts?.stdin ?? "") : (args[2] ?? "");
        state.typed.push({ ref, text });
        if (ref === "@s1:e1") state.invoiceValue += text;
        return { ok: true, command: "type", data: {} as T };
      }

      if (cmd === "set-value") {
        const ref = args[1];
        const value = args[2] === "--stdin" ? (opts?.stdin ?? "") : (args[2] ?? "");
        if (ref === "@s1:e1") {
          state.invoiceValue = value;
          return { ok: true, command: "set-value", data: {} as T };
        }
        if (ref === "@s1:e2") {
          state.secretValue = value;
          return { ok: true, command: "set-value", data: {} as T };
        }
        return {
          ok: false,
          command: "set-value",
          error: { code: "STALE_REF", message: `Unknown ref ${ref}` },
        };
      }

      if (cmd === "click") {
        const ref = args[1];
        if (ref === "@s1:e4" && !state.secondaryView) {
          state.statusText = `Submitted: ${state.invoiceValue}`;
          return { ok: true, command: "click", data: {} as T };
        }
        if (ref === "@s1:e6" || ref === "@s1:e21") {
          state.secondaryView = !state.secondaryView;
          return { ok: true, command: "click", data: {} as T };
        }
        return {
          ok: false,
          command: "click",
          error: { code: "STALE_REF", message: `Stale ref ${ref}` },
        };
      }

      if (cmd === "check" || cmd === "uncheck") {
        state.checked = cmd === "check";
        return { ok: true, ...(cmd !== undefined ? { command: cmd } : {}), data: {} as T };
      }

      if (cmd === "is") {
        return { ok: true, command: "is", data: { result: state.checked } as unknown as T };
      }

      if (cmd === "get") {
        const ref = args[1];
        if (ref === "@s1:e1") {
          return { ok: true, command: "get", data: { value: state.invoiceValue } as unknown as T };
        }
        if (ref === "@s1:e5") {
          return { ok: true, command: "get", data: { value: `\u200e${state.statusText}\u200f` } as unknown as T };
        }
        return {
          ok: false,
          command: "get",
          error: { code: "STALE_REF", message: `Unknown ref ${ref}` },
        };
      }

      if (cmd === "screenshot") {
        // A real PNG of the 460x340-point window at 2x, as on a Retina display.
        const png = Buffer.from(solidPng(920, 680, "#ffffff")).toString("base64");
        return { ok: true, command: "screenshot", data: { base64: png } as unknown as T };
      }

      return { ok: true, ...(cmd !== undefined ? { command: cmd } : {}), data: {} as T };
    },

    async dispose(): Promise<void> {
      state.disposed = true;
    },

    getActiveChildPids(): number[] {
      return [];
    },
  };

  return { runner, state };
}

describe("@taskwright/provider-agent-desktop unit tests", () => {
  it("normalises platform accessibility roles to Taskwright CanonicalRole", () => {
    expect(normaliseDesktopRole("textfield")).toBe("textbox");
    expect(normaliseDesktopRole("AXTextArea")).toBe("textbox");
    expect(normaliseDesktopRole("securetextfield")).toBe("textbox");
    expect(normaliseDesktopRole("AXPushButton")).toBe("button");
    expect(normaliseDesktopRole("statictext")).toBe("text");
    expect(normaliseDesktopRole("popupbutton")).toBe("combobox");
    expect(normaliseDesktopRole("sheet")).toBe("dialog");
    expect(normaliseDesktopRole("unknownwidget")).toBe("custom");
  });

  it("strips invisible Unicode bidi marks from desktop text values", () => {
    expect(stripBidiMarks("\u200e5\u200f")).toBe("5");
    expect(stripBidiMarks("Submitted:\u202a INV-1\u202c")).toBe("Submitted: INV-1");
  });

  it("routes desktop targets with score 100 and rejects web/electron targets", () => {
    expect(scoreDesktopTarget({ id: "d1", kind: "desktop", appName: "TaskwrightFixture" })).toBe(100);
    expect(scoreDesktopTarget({ id: "w1", kind: "web", url: "https://example.com" })).toBe(0);
    expect(scoreDesktopTarget({ id: "e1", kind: "electron", appName: "VS Code" })).toBe(0);
  });

  it("maps agent-desktop error codes to canonical ActionErrorCode", () => {
    expect(mapAgentDesktopError("STALE_REF")).toEqual({ code: "STALE_REF", retryable: true });
    expect(mapAgentDesktopError("REF_NOT_FOUND")).toEqual({ code: "STALE_REF", retryable: true });
    expect(mapAgentDesktopError("WINDOW_NOT_FOUND")).toEqual({ code: "TARGET_NOT_FOUND", retryable: false });
    expect(mapAgentDesktopError("PERMISSION_DENIED")).toEqual({ code: "PERMISSION_DENIED", retryable: false });
    expect(mapAgentDesktopError("TIMEOUT")).toEqual({ code: "TIMEOUT", retryable: true });
  });

  it("redacts SecretRef values in action events", () => {
    expect(redactActionForEvent({ kind: "fill", value: { $secret: "API_TOKEN" } })).toEqual({
      kind: "fill",
      clear: undefined,
      value: "[REDACTED:$secret:API_TOKEN]",
    });
  });

  it("passes the full Provider TCK v0 against the mocked agent-desktop runner", async () => {
    const adapter: TckAdapter = {
      name: "provider-agent-desktop (mocked CLI)",
      host: "in-process",
      async setup() {
        const { runner } = createMockAgentDesktopRunner();
        const provider = createAgentDesktopProvider({ runner });
        const target = await provider.launchApp("TaskwrightFixture");

        return {
          provider,
          target,
          unhandledTarget: { id: "web-1", kind: "web", url: "https://example.com" },
          fillCase: {
            findRef: (root) => findNode(root, (n) => n.role === "textbox" && n.automationId === "invoice-number")?.ref,
            value: "INV-DESK-001",
          },
          staleRefCase: {
            findTargetRef: (root) => findNode(root, (n) => n.role === "button" && n.name === "Submit Invoice")?.ref,
            async invalidate(_drv, targetId) {
              provider.invalidateTarget(targetId);
            },
          },
          async cleanup() {
            await provider.dispose?.();
          },
        };
      },
    };

    const report = await runProviderTck(adapter);
    expect(report.passed, formatTckReport(report)).toBe(true);
    expect(report.passedCount).toBe(8);
    // Headless by default: screenshots are checked, coordinate actions do not apply (PH1-T07).
    expect(report.checks.filter((c) => c.skipped).map((c) => c.id)).toEqual(["coordinate-actions"]);
  });

  it("crops and masks screenshots in window points, at the display's scale (PH1-T07)", async () => {
    const { runner } = createMockAgentDesktopRunner();
    const provider = createAgentDesktopProvider({ runner });
    const target = await provider.launchApp("TaskwrightFixture");
    try {
      // The window is 460x340 points and the screenshot 920x680 pixels: 2 pixels per point.
      const capture = provider.captureScreenshot?.bind(provider);
      if (!capture) throw new Error("captureScreenshot is missing");
      const part = await capture(target.id, { x: 10, y: 10, w: 50, h: 40 });
      expect(pngSize(part)).toEqual({ width: 100, height: 80 });
      const masked = await capture(target.id, undefined, { mask: [{ x: 100, y: 50, w: 20, h: 10 }] });
      expect(pixelAt(masked, 200, 100)).toEqual([0, 0, 0, 255]); // (100, 50) points
      expect(pixelAt(masked, 239, 119)).toEqual([0, 0, 0, 255]);
      expect(pixelAt(masked, 240, 120)).toEqual([255, 255, 255, 255]); // just past the mask
    } finally {
      await provider.dispose?.();
    }
  });

  it("refuses coordinate actions without the headed opt-in, never escalating (PH1-T07, PH1-T41)", async () => {
    const { runner, state } = createMockAgentDesktopRunner();
    const provider = createAgentDesktopProvider({ runner });
    const target = await provider.launchApp("TaskwrightFixture");
    try {
      expect(provider.capabilities.coordinateActions).toBe(false);
      const res = await provider.performAt?.(target.id, { kind: "click", x: 60, y: 120 });
      expect(res).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
      expect(res?.ok === false && res.error.message).toContain("headed: true");
      expect(state.commands.some((c) => c[0] === "mouse-click" || c.includes("--headed"))).toBe(false);
    } finally {
      await provider.dispose?.();
    }
  });

  it("clicks and types at window points when headed, only inside its own window, secrets on stdin (PH1-T07)", async () => {
    const SECRET = "tw-coordinate-secret-5521";
    const { runner, state } = createMockAgentDesktopRunner();
    const provider = createAgentDesktopProvider({
      runner,
      headed: true,
      secretResolver: { resolve: async () => SECRET },
    });
    const target = await provider.launchApp("TaskwrightFixture");
    try {
      expect(provider.capabilities.coordinateActions).toBe(true);
      // The window is at (120, 120) on screen: window point (60, 120) is screen (180, 240), inside the invoice field.
      const click = await provider.performAt?.(target.id, { kind: "click", x: 60, y: 120, clickCount: 2 });
      expect(click?.ok).toBe(true);
      const clickCmd = state.commands.find((c) => c[0] === "mouse-click");
      expect(clickCmd).toEqual(["mouse-click", "--xy=180,240", "--count", "2"]);
      // The window is focused first, so the physical click lands on this app.
      const order = state.commands.map((c) => c[0]);
      expect(order.lastIndexOf("focus-window")).toBeLessThan(order.lastIndexOf("mouse-click"));

      const typed = await provider.performAt?.(target.id, { kind: "type", x: 60, y: 120, text: { $secret: "PIN" } });
      expect(typed?.ok).toBe(true);
      expect(state.typed).toEqual([{ ref: "@s1:e1", text: SECRET }]);
      expect(JSON.stringify(state.commands)).not.toContain(SECRET);
      expect(JSON.stringify(provider.events)).not.toContain(SECRET);

      // Outside the 460x340 window: refused before any click, so it can never land on another app.
      const clicks = state.commands.filter((c) => c[0] === "mouse-click").length;
      const outside = await provider.performAt?.(target.id, { kind: "click", x: 470, y: 10 });
      expect(outside).toMatchObject({ ok: false, error: { code: "ELEMENT_NOT_ACTIONABLE" } });
      expect(state.commands.filter((c) => c[0] === "mouse-click")).toHaveLength(clicks);

      // A click that focuses nothing: typing is refused rather than sent somewhere unknown.
      const nowhere = await provider.performAt?.(target.id, { kind: "type", x: 5, y: 5, text: "x" });
      expect(nowhere).toMatchObject({ ok: false, error: { code: "ELEMENT_NOT_ACTIONABLE" } });
    } finally {
      await provider.dispose?.();
    }
  });

  it("enforces --no-attach safety, blind secret injection, bidi stripping, and clean disposal", async () => {
    const SECRET = "tw-desktop-secret-value-887766";
    const { runner, state } = createMockAgentDesktopRunner();
    const provider = createAgentDesktopProvider({
      runner,
      secretResolver: {
        async resolve(name) {
          if (name === "DESKTOP_API_KEY") return SECRET;
          throw new Error(`Unknown secret ${name}`);
        },
      },
    });

    const target = await provider.launchApp("TaskwrightFixture", { args: ["--mode=test"] });
    // Safety rule: launch MUST pass --no-attach and MUST NOT pass --activate by default.
    const launchCmd = state.commands.find((c) => c[0] === "launch");
    expect(launchCmd).toContain("--no-attach");
    expect(launchCmd).not.toContain("--activate");

    const snap = await provider.snapshot(target.id);
    const invoiceRef = findNode(snap.root, (n) => n.automationId === "invoice-number")?.ref;
    const secretRef = findNode(snap.root, (n) => n.automationId === "api-secret")?.ref;
    const submitRef = findNode(snap.root, (n) => n.automationId === "submit-invoice")?.ref;
    const statusRef = findNode(snap.root, (n) => n.automationId === "submission-status")?.ref;
    expect(invoiceRef).toBeTruthy();
    expect(secretRef).toBeTruthy();
    expect(submitRef).toBeTruthy();
    expect(statusRef).toBeTruthy();

    await provider.perform(target.id, invoiceRef ?? "", { kind: "fill", value: "INV-77" });
    await provider.perform(target.id, secretRef ?? "", { kind: "fill", value: { $secret: "DESKTOP_API_KEY" } });
    await provider.perform(target.id, submitRef ?? "", { kind: "click" });

    // Real secret reached the mock app, but snapshots, reads, and events never expose it.
    expect(state.secretValue).toBe(SECRET);
    // The secret went on stdin: no agent-desktop command line ever held it (ps shows command lines to local users).
    expect(JSON.stringify(state.commands)).not.toContain(SECRET);

    const secretRead = await provider.perform(target.id, secretRef ?? "", { kind: "read", property: "value" });
    expect(secretRead.ok).toBe(true);
    if (secretRead.ok) {
      expect(secretRead.value).toBe("[REDACTED]");
    }

    const snapAfter = await provider.snapshot(target.id);
    expect(JSON.stringify(snapAfter)).not.toContain(SECRET);
    expect(JSON.stringify(provider.events)).not.toContain(SECRET);
    expect(JSON.stringify(provider.events)).toContain("[REDACTED:$secret:DESKTOP_API_KEY]");

    // Bidi marks are stripped when reading status text.
    const statusRead = await provider.perform(target.id, statusRef ?? "", { kind: "read", property: "value" });
    expect(statusRead.ok).toBe(true);
    if (statusRead.ok) {
      expect(statusRead.value).toBe("Submitted: INV-77");
    }

    // Screenshot returns PNG bytes.
    const png = await provider.captureScreenshot?.(target.id);
    expect(Array.from(png?.slice(0, 4) ?? [])).toEqual([0x89, 0x50, 0x4e, 0x47]);

    // Dispose closes launched apps and is idempotent.
    await provider.dispose?.();
    await provider.dispose?.();
    expect(state.closedApps).toContain("TaskwrightFixture");
    expect(state.disposed).toBe(true);
  });

  it("maps agent-desktop native_id.value to automationId and masks states: ['secure'] (PH1-T28)", () => {
    const refMap = new Map();
    const root = normaliseDesktopTree(
      {
        role: "window",
        name: "Taskwright macOS Fixture",
        children: [
          {
            role: "statictext",
            name: "Ready",
            value: "Ready",
            native_id: { kind: "ax_identifier", value: "submission-status" },
          },
          {
            ref_id: "@s1:e3",
            role: "textfield",
            name: "API Secret",
            value: "top-secret-value",
            native_id: { kind: "ax_identifier", value: "api-secret" },
            states: ["secure"],
          },
        ],
      },
      { generation: 1, refMap, nodeCounter: 0 },
    );

    const status = root.children?.[0];
    expect(status?.automationId).toBe("submission-status");
    expect(status?.nativeAttrs?.["nativeIdKind"]).toBe("ax_identifier");

    const secret = root.children?.[1];
    expect(secret?.automationId).toBe("api-secret");
    expect(secret?.value).toBe("[REDACTED]");
  });

  it("forwards --surface on snapshot, maps scroll/right-click/double-click, and reports headless refusals without auto-escalating (PH1-T41)", async () => {
    const commands: string[][] = [];
    const runner: AgentDesktopRunner = {
      async exec<T = Record<string, unknown>>(args: readonly string[]): Promise<AgentDesktopEnvelope<T>> {
        commands.push([...args]);
        const cmd = args[0];
        if (cmd === "launch") {
          return {
            ok: true,
            command: "launch",
            data: { app: "TaskwrightFixture", pid: 777777, window: { id: "win-9", title: "Fixture" } } as unknown as T,
          };
        }
        if (cmd === "snapshot") {
          const surfaceIdx = args.indexOf("--surface");
          const surface = surfaceIdx >= 0 ? args[surfaceIdx + 1] : "window";
          return {
            ok: true,
            command: "snapshot",
            data: {
              snapshot_id: `snap-${surface}`,
              tree: {
                role: surface === "menubar" ? "menubar" : "window",
                name: `Surface:${surface}`,
                children: [{ ref_id: "@s1:e1", role: "button", name: "Submit Invoice" }],
              },
            } as unknown as T,
          };
        }
        if (cmd === "hover" || cmd === "right-click" || cmd === "double-click") {
          return {
            ok: false,
            command: cmd,
            error: {
              code: cmd === "hover" ? "POLICY_DENIED" : "HEADED_REQUIRED",
              message: `${cmd} requires physical input`,
              recovery: { strategy: "request_explicit_policy_then_retry_original", retryable: true },
              details: { headed_required: true },
            },
          };
        }
        if (cmd === "scroll") {
          if (args.includes("--direction") && args.includes("up")) {
            return {
              ok: false,
              command: "scroll",
              error: { code: "ACTION_NOT_SUPPORTED", message: "Scroll is not available on this element" },
            };
          }
          return { ok: true, command: "scroll", data: {} as T };
        }
        return { ok: true, command: cmd ?? "ok", data: {} as T };
      },
      getActiveChildPids: () => [],
      async dispose() {},
    };

    const provider = createAgentDesktopProvider({ runner });
    try {
      const target = await provider.launchApp("TaskwrightFixture");

      // Window surface keeps --window-id scope; secondary surfaces use --app scope + --surface <name>.
      const winSnap = await provider.snapshot(target.id, { surface: "window" });
      expect(winSnap.root.name).toBe("Surface:window");
      expect(commands).toContainEqual(["snapshot", "--window-id", "win-9", "--include-bounds", "--surface", "window"]);

      for (const surface of ["sheet", "popover", "menu", "menubar", "alert"] as const) {
        const snap = await provider.snapshot(target.id, { surface });
        expect(snap.root.name).toBe(`Surface:${surface}`);
        expect(commands).toContainEqual([
          "snapshot",
          "--app",
          "TaskwrightFixture",
          "--include-bounds",
          "--surface",
          surface,
        ]);
      }

      const btnRef = winSnap.root.children?.[0]?.ref as string;

      // scroll maps cleanly (down succeeds; unsupported element returns UNSUPPORTED_ACTION).
      const scrollOk = await provider.perform(target.id, btnRef, { kind: "scroll", deltaY: 120 });
      expect(scrollOk.ok).toBe(true);
      expect(commands).toContainEqual(["scroll", "@s1:e1", "--direction", "down", "--amount", "120"]);

      const scrollUnsupported = await provider.perform(target.id, btnRef, { kind: "scroll", deltaY: -40 });
      expect(scrollUnsupported.ok).toBe(false);
      if (!scrollUnsupported.ok) {
        expect(scrollUnsupported.error.code).toBe("UNSUPPORTED_ACTION");
        expect(scrollUnsupported.error.retryable).toBe(false);
      }

      // Headless refusals surface as PERMISSION_DENIED mentioning explicit --headed opt-in and NEVER auto-retry with --headed.
      const hoverRes = await provider.perform(target.id, btnRef, { kind: "hover" });
      expect(hoverRes.ok).toBe(false);
      if (!hoverRes.ok) {
        expect(hoverRes.error.code).toBe("PERMISSION_DENIED");
        expect(hoverRes.error.retryable).toBe(false);
        expect(hoverRes.error.message).toContain("--headed");
      }

      const rightClickRes = await provider.perform(target.id, btnRef, { kind: "click", button: "right" });
      expect(rightClickRes.ok).toBe(false);
      if (!rightClickRes.ok) {
        expect(rightClickRes.error.code).toBe("PERMISSION_DENIED");
        expect(rightClickRes.error.message).toContain("--headed");
      }

      const dblClickRes = await provider.perform(target.id, btnRef, { kind: "click", clickCount: 2 });
      expect(dblClickRes.ok).toBe(false);
      if (!dblClickRes.ok) {
        expect(dblClickRes.error.code).toBe("PERMISSION_DENIED");
        expect(dblClickRes.error.message).toContain("--headed");
      }

      expect(commands.some((argv) => argv.includes("--headed"))).toBe(false);
    } finally {
      await provider.dispose?.();
    }
  });
});
