import { afterEach, describe, expect, it } from "vitest";
import { ActivityValidationError, TaskwrightKernel } from "@taskwright/core";
import pack from "./index.js";

let kernel: TaskwrightKernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

describe("greetings-pack", () => {
  it("registers its activity and runs it through the kernel", async () => {
    kernel = new TaskwrightKernel();
    await kernel.registerPlugin(pack);
    expect(kernel.activities.list().map((activity) => activity.id)).toEqual(["greetings-pack.greet"]);
    await expect(kernel.activities.run("greetings-pack.greet", { name: "Ada" })).resolves.toEqual({
      greeting: "Hello, Ada!",
    });
  });

  it("rejects invalid input before the activity runs", async () => {
    kernel = new TaskwrightKernel();
    await kernel.registerPlugin(pack);
    await expect(kernel.activities.run("greetings-pack.greet", { name: "" })).rejects.toBeInstanceOf(ActivityValidationError);
  });
});
