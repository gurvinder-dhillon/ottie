// SPDX-License-Identifier: Apache-2.0
// Routing desktop apps to a driver by prefix (#226): `java:` apps go to the Java driver, with their own allow-list
// entries. The real Java driver is tested end to end in packages/mcp/src/mcp.java.test.ts (CI only).
import { OttieKernel } from "@ottie-ai/core";
import { definePlugin } from "@ottie-ai/protocol";
import type { DriverProvider, TargetDescriptor } from "@ottie-ai/protocol";
import { describe, expect, it } from "vitest";
import { TargetNotAllowedError } from "./allowlist.js";
import { AuthoringSession, routeApp } from "./session.js";

/** A fake desktop driver that records what it launched and closed. */
function fakeDesktopDriver(id: string) {
  const launched: string[] = [];
  const closed: string[] = [];
  let n = 0;
  const driver = {
    id,
    capabilities: { backgroundActions: true, skeletonDrill: false, nativeQueryPushdown: false, screenshots: false },
    canHandle: () => 0,
    async listTargets(): Promise<TargetDescriptor[]> {
      return [];
    },
    async snapshot() {
      return {
        snapshotId: "s1",
        root: { ref: "r1", role: "window", name: "Fake", states: { enabled: true, visible: true, focused: true } },
      };
    },
    async act() {
      return { ok: true };
    },
    async launchApp(app: string): Promise<TargetDescriptor> {
      launched.push(app);
      return { id: `${id}-${++n}`, kind: "desktop", appName: app };
    },
    async closeApp(targetId: string) {
      closed.push(targetId);
    },
  } as unknown as DriverProvider;
  return { driver, launched, closed };
}

describe("routeApp (#226)", () => {
  it("sends java: apps to the Java driver and everything else to the default", () => {
    expect(routeApp("java:/opt/app/app.jar", "provider-agent-desktop")).toEqual({
      driverId: "provider-java",
      app: "/opt/app/app.jar",
      prefix: "java",
    });
    expect(routeApp("TextEdit", "provider-agent-desktop")).toEqual({
      driverId: "provider-agent-desktop",
      app: "TextEdit",
    });
    // A Windows drive letter is a path, not a prefix; nor is an unknown prefix.
    expect(routeApp("C:\\Apps\\app.exe", "d").driverId).toBe("d");
    expect(routeApp("com.apple.TextEdit", "d").driverId).toBe("d");
    expect(routeApp("other:/x", "d")).toEqual({ driverId: "d", app: "other:/x" });
  });
});

describe("AuthoringSession desktop routing (#226)", () => {
  it("launches a java: app on the Java driver, with the prefix stripped, and closes it on dispose", async () => {
    const kernel = new OttieKernel();
    const os = fakeDesktopDriver("provider-agent-desktop");
    const java = fakeDesktopDriver("provider-java");
    await kernel.registerPlugin(definePlugin({ id: "provider-agent-desktop", provides: { driver: os.driver } }));
    await kernel.registerPlugin(definePlugin({ id: "provider-java", provides: { driver: java.driver } }));
    const session = new AuthoringSession({ kernel, allowedApps: ["java:/opt/app.jar", "TextEdit"] });

    const out = await session.snapshot({ app: "java:/opt/app.jar" });
    expect(java.launched).toEqual(["/opt/app.jar"]);
    expect(os.launched).toEqual([]);
    expect(session.openTargets().desktop).toEqual([out.targetId]);

    await session.snapshot({ app: "TextEdit" });
    expect(os.launched).toEqual(["TextEdit"]);

    await session.dispose();
    expect(java.closed).toEqual([out.targetId]);
    expect(os.closed).toHaveLength(1);
    await kernel.dispose();
  });

  it("needs the java: entry: the plain path allows the OS driver only, and the reverse", async () => {
    const kernel = new OttieKernel();
    const java = fakeDesktopDriver("provider-java");
    const os = fakeDesktopDriver("provider-agent-desktop");
    await kernel.registerPlugin(definePlugin({ id: "provider-java", provides: { driver: java.driver } }));
    await kernel.registerPlugin(definePlugin({ id: "provider-agent-desktop", provides: { driver: os.driver } }));

    const plain = new AuthoringSession({ kernel, allowedApps: ["/opt/app.jar"] });
    await expect(plain.snapshot({ app: "java:/opt/app.jar" })).rejects.toBeInstanceOf(TargetNotAllowedError);
    // A flow run through the session's kernel is held to the same rule.
    const javaInFlow = plain.allowListedKernel().getDriver("provider-java") as unknown as {
      launchApp(app: string): Promise<TargetDescriptor>;
    };
    await expect(javaInFlow.launchApp("/opt/app.jar")).rejects.toBeInstanceOf(TargetNotAllowedError);

    const prefixed = new AuthoringSession({ kernel, allowedApps: ["java:/opt/app.jar"] });
    await expect(prefixed.snapshot({ app: "/opt/app.jar" })).rejects.toBeInstanceOf(TargetNotAllowedError);
    const javaInFlow2 = prefixed.allowListedKernel().getDriver("provider-java") as unknown as {
      launchApp(app: string): Promise<TargetDescriptor>;
    };
    await javaInFlow2.launchApp("/opt/app.jar");
    expect(java.launched).toEqual(["/opt/app.jar"]);
    expect(os.launched).toEqual([]);
    await plain.dispose();
    await prefixed.dispose();
    await kernel.dispose();
  });

  it("names the plugin to add when the project does not load the Java driver", async () => {
    const kernel = new OttieKernel();
    const session = new AuthoringSession({ kernel, allowedApps: ["java:/opt/app.jar"] });
    await expect(session.snapshot({ app: "java:/opt/app.jar" })).rejects.toThrow(
      /@ottie-ai\/provider-java.*ottie\.config\.json/,
    );
    await session.dispose();
    await kernel.dispose();
  });
});
