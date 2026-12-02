import { afterEach, describe, expect, it } from "vitest";
import { SnapshotResultSchema, definePlugin } from "@taskwright/protocol";
import type { UiNode } from "@taskwright/protocol";
import { TaskwrightKernel } from "@taskwright/core";
import { createDriver } from "./index.js";

let kernel: TaskwrightKernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`expected ${what}`);
  return value;
}

async function setup() {
  kernel = new TaskwrightKernel();
  await kernel.registerPlugin(definePlugin({ id: "notes-driver", version: "0.1.0", provides: { driver: createDriver() } }));
  const driver = must(kernel.getDriver("notes-driver"), "the driver to be registered");
  const target = must((await driver.listTargets())[0], "one target");
  const match = await kernel.routeTarget(target);
  return { driver: match.provider, target };
}

async function elements(driver: Awaited<ReturnType<typeof setup>>["driver"], targetId: string) {
  const children: UiNode[] = (await driver.snapshot(targetId)).root.children ?? [];
  const named = (name: string) =>
    must(
      children.find((node) => node.name === name),
      `an element named ${name}`,
    );
  return { children, note: named("Note"), save: named("Save") };
}

describe("notes-driver driver", () => {
  it("is chosen by the kernel for its own targets", async () => {
    const { driver } = await setup();
    expect(driver.id).toBe("notes-driver");
    expect(await driver.canHandle({ id: "other", kind: "web" })).toBe(0);
  });

  it("returns snapshots that match the protocol", async () => {
    const { driver, target } = await setup();
    const snapshot = await driver.snapshot(target.id);
    expect(SnapshotResultSchema.safeParse(snapshot).success).toBe(true);
    expect(snapshot.root.children?.map((node) => node.name)).toEqual(["Note", "Save"]);
  });

  it("fills and clicks by ref, and the result shows in a fresh snapshot", async () => {
    const { driver, target } = await setup();
    const { note, save } = await elements(driver, target.id);
    expect(await driver.perform(target.id, note.ref, { kind: "fill", value: "buy milk" })).toEqual({ ok: true });
    expect(await driver.perform(target.id, save.ref, { kind: "click" })).toEqual({ ok: true });
    const after = await elements(driver, target.id);
    expect(after.children.map((node) => node.name)).toContain("Saved: buy milk");
  });

  it("reports stale refs and unsupported actions as errors, not exceptions", async () => {
    const { driver, target } = await setup();
    const { note, save } = await elements(driver, target.id);
    await driver.perform(target.id, save.ref, { kind: "click" });
    expect(await driver.perform(target.id, note.ref, { kind: "fill", value: "x" })).toMatchObject({
      ok: false,
      error: { code: "STALE_REF", retryable: true },
    });
    const fresh = await elements(driver, target.id);
    expect(await driver.perform(target.id, fresh.note.ref, { kind: "hover" })).toMatchObject({
      ok: false,
      error: { code: "UNSUPPORTED_ACTION" },
    });
  });
});
