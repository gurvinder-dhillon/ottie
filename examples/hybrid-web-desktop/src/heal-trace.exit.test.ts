import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRuntime } from "@ottie-ai/sdk";
import { readTraceBundle } from "@ottie-ai/trace";
import * as objectStyle from "./flow.js";
import * as functionStyle from "./flow-steps.js";
import { createExitKernel } from "./kernel.js";

// #228: the exit flow heals a broken selector and writes a trace bundle with code locations and no secret, in both
// styles. A lockfile is recorded on the original portal; the `renamed-id` mutation then breaks `id=invoice-number`.

interface Fixture {
  url: string;
  submissions: Array<{ invoiceNumber: string; apiSecret: string }>;
  close(): Promise<void>;
}

const SECRET = "tw-heal-trace-secret-3c90b7";
const here = fileURLToPath(new URL(".", import.meta.url));
let fixture: Fixture;
let work: string;

beforeAll(async () => {
  const server = (await import(pathToFileURL(resolve(here, "../../../fixtures/web/server.mjs")).href)) as {
    startWebFixtureServer(): Promise<Fixture>;
  };
  fixture = await server.startWebFixtureServer();
  work = mkdtempSync(join(tmpdir(), "tw-heal-trace-"));
});

afterAll(async () => {
  await fixture?.close();
  if (work) rmSync(work, { recursive: true, force: true });
});

const FLOWS = [
  { style: "workflow({ run(ctx) })", file: "flow", hybridInvoice: objectStyle.hybridInvoice },
  { style: "step() + workflow(id, fn)", file: "flow-steps", hybridInvoice: functionStyle.hybridInvoice },
] as const;

describe.each(FLOWS)("exit flow healing and traces, $style", ({ file, hybridInvoice }) => {
  const flowPath = () => join(work, `${file}.ts`); // the lockfile lives beside it: <file>.lock.json
  const traces = () => join(work, `traces-${file}`);

  async function run(runId: string, invoice: string, variant: string, update: boolean) {
    const { kernel } = await createExitKernel({ journal: join(work, `${file}.db`), secret: SECRET, desktop: false });
    try {
      const runtime = createRuntime({ kernel, trace: { dir: traces(), root: here } });
      const portal = variant ? `${fixture.url}?variant=${variant}` : fixture.url;
      const outcome = await runtime.run(
        hybridInvoice,
        { portal, invoice, amount: 99, desktop: false },
        { runId, lockfile: { flowPath: flowPath(), update } },
      );
      await kernel.createDriverSecretResolver().resolve("PORTAL_API_SECRET"); // so the masker can scan for it
      return { outcome, events: await runtime.events(runId), leaks: kernel.masker.scanDirectory(work, [SECRET]) };
    } finally {
      await kernel.dispose();
    }
  }

  it("records the lockfile, then heals the renamed field, accepts it after the postCondition, and traces it", async () => {
    const recorded = await run("record", `INV-REC-${file}`, "", true);
    expect(recorded.outcome.status).toBe("completed");
    const lock = JSON.parse(readFileSync(join(work, `${file}.lock.json`), "utf8")) as { entries: object };
    expect(Object.keys(lock.entries)).toContain("submit-to-portal / invoice-number");

    const invoice = `INV-HEAL-${file}`;
    const { outcome, events, leaks } = await run("healed", invoice, "renamed-id", false);
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: "completed" });
    const heals = events.filter((e) => e.type === "action.healed" || e.type.startsWith("heal."));
    expect(heals.map((e) => [e.type, e.step, e.heal_strategy])).toEqual([
      ["action.healed", "submit-to-portal", "name"],
      ["heal.accepted", "submit-to-portal", "name"],
    ]);
    expect(fixture.submissions.filter((s) => s.invoiceNumber === invoice)).toHaveLength(1);
    expect(fixture.submissions.find((s) => s.invoiceNumber === invoice)?.apiSecret).toBe(SECRET); // typed by the driver
    expect(events.every((e) => e.model_calls === 0)).toBe(true);

    const bundle = readTraceBundle(join(traces(), "healed"));
    expect(bundle.events.map((e) => e.type)).toEqual(expect.arrayContaining(["action.healed", "heal.accepted"]));
    // Each step's code location points into the flow's own file, at the line that calls the step.
    const steps = bundle.manifest.attempts[0]?.steps ?? [];
    expect(steps.map((s) => s.name)).toEqual(["submit-to-portal", "checkpoint"]);
    for (const s of steps) expect(s.location, s.name).toMatch(new RegExp(`^${file}\\.(ts|js):\\d+:\\d+$`));
    expect(leaks).toEqual([]); // journal, lockfile and trace bundle: no secret anywhere
  }, 120_000);
});
