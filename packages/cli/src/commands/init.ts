import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export interface InitOptions {
  readonly cwd: string;
  readonly targetDir?: string;
  readonly force?: boolean;
}

export interface InitResult {
  readonly dir: string;
  readonly created: readonly string[];
}

function sanitisePackageName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "taskwright-project";
}

function buildFiles(projectName: string): Record<string, string> {
  return {
    "package.json": `${JSON.stringify(
      {
        name: projectName,
        version: "0.1.0",
        private: true,
        type: "module",
        scripts: {
          test: "node --test test/*.test.mjs",
        },
      },
      null,
      2,
    )}\n`,
    "taskwright.config.json": `${JSON.stringify(
      {
        name: projectName,
        journal: ".taskwright/journal.db",
        plugins: ["@taskwright/secrets-env", "@taskwright/provider-playwright"],
      },
      null,
      2,
    )}\n`,
    "flows/hello.mjs": `// Example Taskwright workflow (run with \`taskwright run flows/hello.mjs\`).
export default {
  id: "example.hello",
  description: "Greets a name inside a durable step.",
  input: {
    safeParse(raw) {
      const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
      const name = typeof obj.name === "string" && obj.name.trim().length > 0 ? obj.name.trim() : "World";
      return { success: true, data: { name } };
    },
  },
  async run(ctx, input) {
    return ctx.step(
      "greet",
      () => ({
        greeting: \`Hello, \${input.name}!\`,
      }),
      { readOnly: true },
    );
  },
};
`,
    "test/hello.test.mjs": `import assert from "node:assert/strict";
import test from "node:test";
import helloFlow from "../flows/hello.mjs";

test("hello workflow validates input and executes its durable step", async () => {
  const parsed = helloFlow.input.safeParse({ name: "Taskwright" });
  assert.equal(parsed.success, true);

  const steps = [];
  const result = await helloFlow.run(
    {
      runId: "test-run-1",
      async step(name, body) {
        steps.push(name);
        return body({ attempt: 1 });
      },
    },
    parsed.data,
  );

  assert.deepEqual(steps, ["greet"]);
  assert.deepEqual(result, { greeting: "Hello, Taskwright!" });
});
`,
    ".gitignore": `node_modules/\n.taskwright/\n`,
  };
}

/**
 * Scaffolds a minimal Taskwright project with an example flow and passing test.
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

  mkdirSync(join(dir, "flows"), { recursive: true });
  mkdirSync(join(dir, "test"), { recursive: true });

  const created: string[] = [];
  for (const [rel, contents] of Object.entries(files)) {
    writeFileSync(join(dir, rel), contents, "utf8");
    created.push(rel);
  }

  return { dir, created };
}
