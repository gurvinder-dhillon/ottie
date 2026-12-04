import { describe, expect, it } from "vitest";
import { createLocator, LocatorTimeoutError, parseSelector } from "@taskwright/locators";
import type { AgentDesktopEnvelope, AgentDesktopRunner } from "./cli.js";
import { createAgentDesktopProvider } from "./provider.js";

function createPushdownMockRunner() {
  const commands: string[][] = [];
  let statusValue = "Ready";
  let waitShouldTimeout = false;
  let onWaitText: (() => void) | undefined;

  const runner: AgentDesktopRunner = {
    async exec<T = Record<string, unknown>>(args: readonly string[]): Promise<AgentDesktopEnvelope<T>> {
      commands.push([...args]);
      const cmd = args[0];

      if (cmd === "launch") {
        return {
          ok: true,
          command: "launch",
          data: {
            app: "TaskwrightFixture",
            pid: 424242,
            window: { id: "w-100", title: "Taskwright macOS Fixture" },
          } as unknown as T,
        };
      }

      if (cmd === "close-app") {
        return { ok: true, command: "close-app", data: {} as T };
      }

      if (cmd === "find") {
        const flag = (name: string) => {
          const i = args.indexOf(name);
          return i >= 0 ? args[i + 1] : undefined;
        };
        const nativeId = flag("--native-id");
        const role = flag("--role");
        const name = flag("--name");
        const text = flag("--text");

        if (nativeId === "invoice-number") {
          return {
            ok: true,
            command: "find",
            data: {
              matches: [
                {
                  ref_id: "@s1:e1",
                  role: "textfield",
                  name: "Invoice Number",
                  states: ["focused"],
                  value: null,
                },
              ],
              total_matches: 1,
            } as unknown as T,
          };
        }
        if (nativeId === "api-secret") {
          return {
            ok: true,
            command: "find",
            data: {
              matches: [
                {
                  ref_id: "@s1:e2",
                  role: "textfield",
                  name: "API Secret",
                  states: ["secure"],
                  value: "super-secret-value",
                },
              ],
              total_matches: 1,
            } as unknown as T,
          };
        }
        if (nativeId === "submission-status") {
          return {
            ok: true,
            command: "find",
            data: {
              matches: [
                {
                  ref_id: null,
                  role: "statictext",
                  name: statusValue,
                  value: statusValue,
                  states: [],
                },
              ],
              total_matches: 1,
            } as unknown as T,
          };
        }
        if (role === "button" && name === "Submit Invoice") {
          return {
            ok: true,
            command: "find",
            data: {
              matches: [
                {
                  ref_id: "@s1:e3",
                  role: "button",
                  name: "Submit Invoice",
                  states: [],
                  value: null,
                },
              ],
              total_matches: 1,
            } as unknown as T,
          };
        }
        if (role === "textfield") {
          return {
            ok: true,
            command: "find",
            data: {
              matches: [
                { ref_id: "@s1:e1", role: "textfield", name: "Invoice Number", states: [], value: "" },
                { ref_id: "@s1:e4", role: "textfield", name: "Amount", states: [], value: "" },
              ],
              total_matches: 2,
            } as unknown as T,
          };
        }
        if (text === "Ready") {
          // Simulate agent-desktop returning an ancestor window along with the statictext leaf.
          return {
            ok: true,
            command: "find",
            data: {
              matches: [
                { ref_id: null, role: "window", name: "Taskwright macOS Fixture", states: [], value: null },
                { ref_id: null, role: "statictext", name: "Ready", states: [], value: "Ready" },
              ],
              total_matches: 2,
            } as unknown as T,
          };
        }
        return {
          ok: true,
          command: "find",
          data: { matches: [], total_matches: 0 } as unknown as T,
        };
      }

      if (cmd === "wait") {
        if (waitShouldTimeout) {
          return {
            ok: false,
            command: "wait",
            error: { code: "TIMEOUT", message: "Timed out waiting" },
          };
        }
        if (args.includes("--text") && onWaitText) {
          onWaitText();
        }
        return {
          ok: true,
          command: "wait",
          data: { found: true, elapsed_ms: 15 } as unknown as T,
        };
      }

      if (cmd === "set-value" || cmd === "click") {
        return { ok: true, command: cmd, data: {} as T };
      }

      if (cmd === "snapshot") {
        return {
          ok: true,
          command: "snapshot",
          data: {
            snapshot_id: "snap-fallback",
            tree: {
              role: "window",
              name: "Taskwright macOS Fixture",
              children: [
                {
                  ref_id: "@s9:e99",
                  role: "customwidget",
                  name: "Custom Control",
                },
              ],
            },
          } as unknown as T,
        };
      }

      return { ok: true, command: cmd ?? "unknown", data: {} as T };
    },
    getActiveChildPids: () => [],
    async dispose() {},
  };

  return {
    runner,
    commands,
    setStatus: (v: string) => {
      statusValue = v;
    },
    setWaitTimeout: (v: boolean) => {
      waitShouldTimeout = v;
    },
    setOnWaitText: (fn: (() => void) | undefined) => {
      onWaitText = fn;
    },
  };
}

describe("@taskwright/provider-agent-desktop native query & wait pushdown (PH1-T40)", () => {
  it("pushes id=, role=, name=, text= through agent-desktop find with zero snapshots", async () => {
    const mock = createPushdownMockRunner();
    const provider = createAgentDesktopProvider({ runner: mock.runner });
    try {
      expect(provider.capabilities.nativeQueryPushdown).toBe(true);
      const target = await provider.launchApp("TaskwrightFixture");

      // id= resolves via `find --native-id`, preserves automationId, and performs fill without snapshots.
      const invoiceLoc = createLocator(provider, target.id, "id=invoice-number");
      const invoiceNode = await invoiceLoc.resolve();
      expect(invoiceNode.automationId).toBe("invoice-number");
      expect(invoiceNode.role).toBe("textbox");
      await invoiceLoc.fill("INV-PUSH-1");

      // role= + name= resolves via `find --role button --name "Submit Invoice" --exact`.
      await createLocator(provider, target.id, "role=button[name='Submit Invoice']").click();

      // text= filters out the spurious ancestor window returned by `agent-desktop find --text`.
      const textNode = await createLocator(provider, target.id, "text='Ready'").resolve();
      expect(textNode.role).toBe("text");
      expect(textNode.value).toBe("Ready");

      // Sensitive fields returned by `find` are redacted (Threat Model T1).
      const secretNode = await createLocator(provider, target.id, "id=api-secret").resolve();
      expect(secretNode.value).toBe("[REDACTED]");

      // Trailing .nth(1) works via pushdown without taking a snapshot.
      const secondField = await createLocator(provider, target.id, "role=textbox").nth(1).resolve();
      expect(secondField.name).toBe("Amount");

      const snapshots = mock.commands.filter((c) => c[0] === "snapshot");
      const finds = mock.commands.filter((c) => c[0] === "find");
      expect(snapshots).toEqual([]);
      expect(finds.length).toBeGreaterThanOrEqual(5);
      expect(finds).toContainEqual(["find", "--window-id", "w-100", "--native-id", "invoice-number"]);
      expect(finds).toContainEqual([
        "find",
        "--window-id",
        "w-100",
        "--role",
        "button",
        "--name",
        "Submit Invoice",
        "--exact",
      ]);
    } finally {
      await provider.dispose?.();
    }
  });

  it("pushes waitFor through agent-desktop wait (--text and --element) with zero snapshots", async () => {
    const mock = createPushdownMockRunner();
    const provider = createAgentDesktopProvider({ runner: mock.runner });
    try {
      const target = await provider.launchApp("TaskwrightFixture");

      // 1. Pure text= selector pushes directly to `wait --app ... --text ...`.
      await createLocator(provider, target.id, "text=Ready").waitFor({ timeoutMs: 1_500 });
      expect(mock.commands).toContainEqual([
        "wait",
        "--app",
        "TaskwrightFixture",
        "--text",
        "Ready",
        "--timeout",
        "1500",
      ]);

      // 2. Interactive selector pushes to `wait --element <ref> --predicate visible`.
      await createLocator(provider, target.id, "role=button[name='Submit Invoice']").waitFor({ timeoutMs: 2_000 });
      expect(mock.commands).toContainEqual([
        "wait",
        "--app",
        "TaskwrightFixture",
        "--element",
        "@s1:e3",
        "--predicate",
        "visible",
        "--timeout",
        "2000",
      ]);

      // 3. Non-interactive id= with hasText blocks on `wait --text <hasText>` then re-verifies with `find`.
      mock.setOnWaitText(() => mock.setStatus("Submitted: INV-99"));
      await createLocator(provider, target.id, "id=submission-status").waitFor({
        hasText: "Submitted: INV-99",
        timeoutMs: 2_000,
      });
      expect(mock.commands).toContainEqual([
        "wait",
        "--app",
        "TaskwrightFixture",
        "--text",
        "Submitted: INV-99",
        "--timeout",
        "2000",
      ]);

      // 4. Timeout from `agent-desktop wait` surfaces as LocatorTimeoutError.
      mock.setWaitTimeout(true);
      await expect(createLocator(provider, target.id, "text=Never").waitFor({ timeoutMs: 200 })).rejects.toBeInstanceOf(
        LocatorTimeoutError,
      );

      expect(mock.commands.filter((c) => c[0] === "snapshot")).toEqual([]);
    } finally {
      await provider.dispose?.();
    }
  });

  it("falls back cleanly to snapshot matching for unsupported selectors (role=custom)", async () => {
    const mock = createPushdownMockRunner();
    const provider = createAgentDesktopProvider({ runner: mock.runner });
    try {
      const target = await provider.launchApp("TaskwrightFixture");

      const customParsed = parseSelector("role=custom[name='Custom Control']");
      expect(await provider.query?.(target.id, customParsed)).toBeUndefined();
      expect(await provider.waitFor?.(target.id, customParsed, { timeoutMs: 500 })).toBe(false);

      // End-to-end through Locator: falls back to snapshot and resolves the custom element.
      const node = await createLocator(provider, target.id, "role=custom[name='Custom Control']").resolve();
      expect(node.role).toBe("custom");
      expect(node.name).toBe("Custom Control");
      expect(mock.commands.filter((c) => c[0] === "snapshot").length).toBeGreaterThanOrEqual(1);
    } finally {
      await provider.dispose?.();
    }
  });
});
