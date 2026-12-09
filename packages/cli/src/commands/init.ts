import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface InitOptions {
  readonly cwd: string;
  readonly targetDir?: string;
  readonly force?: boolean;
}

export interface InitResult {
  readonly dir: string;
  readonly created: readonly string[];
}

/** A real flow on the SDK: opens the bundled demo page, fills it (a secret included), submits once. */
const SUBMIT_INVOICE_FLOW = `import { secret, step, web, workflow, z } from "@ottie-ai/sdk";
import type { WebPage } from "@ottie-ai/sdk";

// The demo portal that ships with this project, so the example runs offline. Pass "portal" for a real one.
const DEMO_PORTAL = new URL("../demo/invoice.html", import.meta.url).href;

const Input = z.object({
  invoice: z.string().min(1),
  amount: z.number().positive(),
  portal: z.string().url().default(DEMO_PORTAL),
});
type Input = z.output<typeof Input>;

// A durable step, named after what it does: its result is journaled. If the run is interrupted, running it again
// returns the journaled result instead of submitting twice; retry: "never" pauses for a person if it was cut off
// mid-way, and the post-condition says what must be true afterwards.
const submitInvoice = step(
  "submit-invoice",
  async (page: WebPage, input: Input) => {
    await page.locator("id=invoice-number").fill(input.invoice);
    await page.locator("id=amount").fill(input.amount.toFixed(2));
    // The secret's value never appears in this code, the journal, logs or traces: the driver types it.
    await page.locator("id=api-key").fill(secret("PORTAL_API_KEY"));
    await page.locator("role=button[name='Submit invoice']").click();
    await page.locator("id=status").waitFor({ hasText: input.invoice });
    return page.locator("id=status").textContent();
  },
  { retry: "never", postCondition: (status, _page, input) => status.includes(input.invoice) },
);

export default workflow(
  "demo.submit-invoice",
  async (input) => {
    const page = await web.open(input.portal);
    return submitInvoice(page, input);
  },
  {
    description: "Enters an invoice in the portal and returns the confirmation.",
    input: Input,
  },
);
`;

const SUBMIT_INVOICE_TEST = `import assert from "node:assert/strict";
import { test } from "node:test";
import { createLocalRuntime, newRunId } from "@ottie-ai/sdk";
import submitInvoice from "../flows/submit-invoice.ts";

test("submits the invoice on the demo portal, once", async () => {
  process.env.PORTAL_API_KEY ??= "test-key";
  const runtime = await createLocalRuntime({ journal: ".ottie/test-journal.db" });
  try {
    const runId = newRunId();
    const outcome = await runtime.run(submitInvoice, { invoice: "INV-TEST", amount: 10 }, { runId });
    assert.equal(outcome.status, "completed");
    assert.match(String(outcome.status === "completed" && outcome.result), /INV-TEST/);
    // Running it again replays the journal: the portal is not submitted a second time.
    const again = await runtime.run(submitInvoice, { invoice: "INV-TEST", amount: 10 }, { runId });
    assert.equal(again.status === "completed" && again.resumed, true);
  } finally {
    await runtime.dispose(); // closes the journal and the browser
  }
});
`;

const DEMO_PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Demo invoice portal</title>
    <style>
      body { font: 16px system-ui, sans-serif; max-width: 28rem; margin: 3rem auto; }
      label { display: block; margin-top: 1rem; }
      input { width: 100%; padding: 0.4rem; }
      button { margin-top: 1.5rem; padding: 0.5rem 1rem; }
      #status { margin-top: 1.5rem; font-weight: 600; }
    </style>
  </head>
  <body>
    <h1>Demo invoice portal</h1>
    <form id="invoice-form">
      <label for="invoice-number">Invoice number</label>
      <input id="invoice-number" name="invoice" required />
      <label for="amount">Amount</label>
      <input id="amount" name="amount" inputmode="decimal" required />
      <label for="api-key">API key</label>
      <input id="api-key" name="apiKey" type="password" required />
      <button type="submit">Submit invoice</button>
    </form>
    <p id="status" role="status"></p>
    <script>
      document.getElementById("invoice-form").addEventListener("submit", (event) => {
        event.preventDefault();
        const form = new FormData(event.target);
        const ok = String(form.get("apiKey")).length > 0;
        document.getElementById("status").textContent = ok
          ? "Invoice " + form.get("invoice") + " submitted for " + form.get("amount")
          : "Missing API key";
      });
    </script>
  </body>
</html>
`;

function projectReadme(name: string): string {
  const fence = "```";
  return [
    `# ${name}`,
    "",
    "An [Ottie](https://github.com/gurvinder-dhillon/ottie) project.",
    "",
    `${fence}bash`,
    "npm install                         # the SDK and the web driver",
    "npx playwright install chromium     # once per machine",
    "PORTAL_API_KEY=demo-key npm start   # runs flows/submit-invoice.ts on the bundled demo portal",
    "npm test",
    fence,
    "",
    "- `flows/`: your automations. Each is a `workflow()` made of named, durable `step()`s.",
    "- `ottie.config.json`: the plugins (drivers, secrets) your flows run with.",
    "- `.ottie/`: the local journal of runs (not committed). `ottie runs` lists them; `ottie run … --trace` records a trace.",
    "",
  ].join("\n");
}

function sanitisePackageName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "ottie-project";
}

/** The version range the project depends on: this CLI's own version, so the SDK and the CLI match. */
function ottieRange(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const { version } = JSON.parse(readFileSync(join(here, "..", "..", "package.json"), "utf8")) as { version: string };
  return version === "0.0.0" ? "*" : version; // a development build of the CLI: any version (tests pin tarballs)
}

function buildFiles(projectName: string): Record<string, string> {
  const range = ottieRange();
  return {
    "package.json": `${JSON.stringify(
      {
        name: projectName,
        version: "0.1.0",
        private: true,
        type: "module",
        scripts: {
          start: "ottie run flows/submit-invoice.ts --input-file inputs/invoice.json",
          test: "node --test",
        },
        dependencies: {
          "@ottie-ai/sdk": range,
          "@ottie-ai/provider-playwright": range,
          "@ottie-ai/secrets-env": range,
        },
        // The CLI in the project, at the SDK's version: `npm start` and `npx ottie` use it, never a second copy (#222).
        devDependencies: { ottie: range },
      },
      null,
      2,
    )}\n`,
    "ottie.config.json": `${JSON.stringify(
      {
        name: projectName,
        journal: ".ottie/journal.db",
        plugins: ["@ottie-ai/secrets-env", "@ottie-ai/provider-playwright"],
      },
      null,
      2,
    )}\n`,
    "flows/hello.mjs": `// The smallest Ottie flow, with no browser (run with \`ottie run flows/hello.mjs\`).
import { step, workflow } from "@ottie-ai/sdk";

// A durable step that only reads: its result is journaled, and it may run again after an interruption.
const greet = step("greet", (name) => ({ greeting: \`Hello, \${name}!\` }), { readOnly: true });

export default workflow(
  "example.hello",
  async (input) => {
    const name = typeof input?.name === "string" && input.name.trim() ? input.name.trim() : "World";
    return greet(name);
  },
  { description: "Greets a name inside a durable step." },
);
`,
    "test/hello.test.mjs": `import assert from "node:assert/strict";
import test from "node:test";
import { createLocalRuntime, newRunId } from "@ottie-ai/sdk";
import helloFlow from "../flows/hello.mjs";

test("hello workflow runs its durable step, and a replay returns the journaled result", async () => {
  // No ottie.config.json plugins: this flow needs no browser.
  const runtime = await createLocalRuntime({ journal: ".ottie/test-hello.db", config: false });
  try {
    const runId = newRunId();
    const outcome = await runtime.run(helloFlow, { name: "Ottie" }, { runId });
    assert.equal(outcome.status, "completed");
    assert.deepEqual(outcome.status === "completed" && outcome.result, { greeting: "Hello, Ottie!" });
    const again = await runtime.run(helloFlow, { name: "Ottie" }, { runId });
    assert.equal(again.status === "completed" && again.resumed, true);
  } finally {
    await runtime.dispose();
  }
});
`,
    ".gitignore": `node_modules/\n.ottie/\n`,
    "tsconfig.json": `${JSON.stringify(
      {
        compilerOptions: {
          target: "ES2023",
          module: "nodenext",
          moduleResolution: "nodenext",
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          // Node.js runs .ts files directly (22.18 or later): type-only syntax, nothing to build.
          erasableSyntaxOnly: true,
          verbatimModuleSyntax: true,
        },
        include: ["flows", "test"],
      },
      null,
      2,
    )}\n`,
    "inputs/invoice.json": `${JSON.stringify({ invoice: "INV-1001", amount: 250 }, null, 2)}\n`,
    "flows/submit-invoice.ts": SUBMIT_INVOICE_FLOW,
    "test/submit-invoice.test.ts": SUBMIT_INVOICE_TEST,
    "demo/invoice.html": DEMO_PAGE,
    "README.md": projectReadme(projectName),
  };
}

/**
 * Scaffolds a minimal Ottie project with an example flow and passing test.
 */
export function initProject(options: InitOptions): InitResult {
  const dir = resolve(options.cwd, options.targetDir ?? ".");
  const projectName = sanitisePackageName(basename(dir));
  const files = buildFiles(projectName);

  if (!options.force) {
    for (const rel of Object.keys(files)) {
      const full = join(dir, rel);
      if (existsSync(full)) {
        throw new Error(`Refusing to overwrite existing file: ${rel} (pass --force to overwrite)`);
      }
    }
  }

  for (const rel of Object.keys(files)) mkdirSync(dirname(join(dir, rel)), { recursive: true });

  const created: string[] = [];
  for (const [rel, contents] of Object.entries(files)) {
    writeFileSync(join(dir, rel), contents, "utf8");
    created.push(rel);
  }

  return { dir, created };
}
