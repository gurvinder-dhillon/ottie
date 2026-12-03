import { describe, expect, it } from "vitest";
import type {
  ActionRequest,
  ActionResult,
  DriverProvider,
  SecretRef,
  SnapshotResult,
  TargetDescriptor,
} from "@taskwright/protocol";
import { ActionFailedError, DriverUnavailableError, desktop, secrets, web } from "./index.js";

// PH1-T35 library mode with an in-memory driver: no kernel, journal or config in the caller's code.

const SECRET = "tw-library-secret-5f21aa";

interface Resolver {
  resolve(name: string): Promise<string>;
}

interface FakeApp {
  readonly driver: DriverProvider & Record<string, unknown>;
  readonly typed: string[];
  readonly calls: string[];
}

function fakeDriver(
  kind: "web" | "desktop",
): FakeApp & { factory: (c: { secretResolver: Resolver }) => DriverProvider } {
  const typed: string[] = [];
  const calls: string[] = [];
  const target: TargetDescriptor = { id: "t1", kind: kind === "web" ? "web" : "custom", title: "Fake" };
  let secretResolver: Resolver | undefined;
  const base: DriverProvider & Record<string, unknown> = {
    id: `fake-${kind}`,
    capabilities: { backgroundActions: true, skeletonDrill: false, nativeQueryPushdown: false, screenshots: false },
    canHandle: () => 100,
    listTargets: async () => [target],
    snapshot: async (): Promise<SnapshotResult> => ({
      snapshotId: "s1",
      root: {
        ref: "@root",
        role: "window",
        name: "Fake",
        states: { enabled: true, visible: true, focused: false },
        hasChildren: true,
        children: [
          {
            ref: "@field",
            role: "textbox",
            name: "Field",
            states: { enabled: true, visible: true, focused: false },
            hasChildren: false,
          },
        ],
      },
    }),
    perform: async (_target: string, _ref: string, action: ActionRequest): Promise<ActionResult> => {
      if (action.kind !== "fill") {
        const message = `cannot ${action.kind}; the field holds ${typed.at(-1) ?? "nothing"}`;
        return { ok: false, error: { code: "UNSUPPORTED_ACTION", message, retryable: false } };
      }
      const value = action.value as string | SecretRef;
      typed.push(typeof value === "string" ? value : await (secretResolver?.resolve(value.$secret) ?? "missing"));
      return { ok: true };
    },
    dispose: async () => {
      calls.push("dispose");
    },
  };
  if (kind === "web") {
    Object.assign(base, {
      openPage: async () => (calls.push("openPage"), target),
      closePage: async () => {
        calls.push("closePage");
      },
      navigate: async () => {},
    });
  } else {
    Object.assign(base, {
      launchApp: async (app: string) => (calls.push(`launchApp:${app}`), target),
      closeApp: async () => {
        calls.push("closeApp");
      },
    });
  }
  const factory = (context: { secretResolver: Resolver }) => {
    secretResolver = context.secretResolver;
    return base;
  };
  return { driver: base, factory, typed, calls };
}

describe("@taskwright/sdk library mode (PH1-T35)", () => {
  it("web.open drives a page with locators and closes the page, then the driver, exactly once", async () => {
    const fake = fakeDriver("web");
    {
      await using page = await web.open("https://example.test", { driver: fake.factory });
      await page.locator("role=textbox[name='Field']").fill("hello");
      expect(fake.typed).toEqual(["hello"]);
      await page.close(); // closing early and then leaving the `await using` block closes once
    }
    expect(fake.calls).toEqual(["openPage", "closePage", "dispose"]);
  });

  it("desktop.launch launches, and `await using` quits the app and disposes the driver", async () => {
    const fake = fakeDriver("desktop");
    {
      await using app = await desktop.launch("com.example.Notes", { driver: fake.factory });
      expect(app.target.id).toBe("t1");
    }
    expect(fake.calls).toEqual(["launchApp:com.example.Notes", "closeApp", "dispose"]);
  });

  it("closes the app when the block throws (AGENTS.md §7)", async () => {
    const fake = fakeDriver("desktop");
    await expect(
      (async () => {
        await using app = await desktop.launch("com.example.Notes", { driver: fake.factory });
        await app.locator("role=textbox[name='Field']").click({ timeoutMs: 100 });
      })(),
    ).rejects.toBeInstanceOf(ActionFailedError);
    expect(fake.calls).toEqual(["launchApp:com.example.Notes", "closeApp", "dispose"]);
  });

  it("resolves secrets.ref() from the configured store inside the driver and masks the value in errors", async () => {
    const fake = fakeDriver("web");
    const store = { resolve: async (name: string) => (name === "TOKEN" ? SECRET : Promise.reject(new Error("no"))) };
    await using page = await web.open("https://example.test", { driver: fake.factory, secrets: store });
    const field = page.locator("role=textbox[name='Field']");
    await field.fill(secrets.ref("TOKEN"));
    expect(fake.typed).toEqual([SECRET]); // the driver typed the value; our code only held a reference
    const error = await field.click({ timeoutMs: 100 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ActionFailedError);
    expect((error as Error).message).toContain("the field holds");
    expect((error as Error).message).not.toContain(SECRET);
    expect(secrets.ref("TOKEN")).toEqual({ $secret: "TOKEN" });
    expect(() => secrets.ref("")).toThrow();
  });

  it("reads secrets from environment variables by default", async () => {
    const fake = fakeDriver("web");
    process.env["TW_LIBRARY_TEST_SECRET"] = SECRET;
    try {
      await using page = await web.open("https://example.test", { driver: fake.factory });
      await page.locator("role=textbox[name='Field']").fill(secrets.ref("TW_LIBRARY_TEST_SECRET"));
      expect(fake.typed).toEqual([SECRET]);
    } finally {
      delete process.env["TW_LIBRARY_TEST_SECRET"];
    }
  });

  it("reports a driver that cannot open targets", async () => {
    const fake = fakeDriver("desktop"); // no openPage
    await expect(web.open("https://example.test", { driver: fake.factory })).rejects.toBeInstanceOf(
      DriverUnavailableError,
    );
    expect(fake.calls).toEqual(["dispose"]); // the private kernel was still cleaned up
  });
});
