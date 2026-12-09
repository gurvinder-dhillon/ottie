// SPDX-License-Identifier: Apache-2.0
// The user docs stay true (PH1-T46):
//   node --test scripts/user-docs.test.mjs     (after `pnpm build`)
//
// - every TypeScript example with imports in the user docs typechecks against the built packages, and Python ones parse;
// - the CLI reference has every command and flag, the configuration reference every field, and the environment
//   variable reference every OTTIE_* variable the code reads;
// - llms.txt lists every page in the user sidebar.
// The Python API reference is generated and checked by pytest (python/ottie/tests/test_api_reference.py).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { llmsFiles, sourceOf, userSections } from "../docs/.vitepress/llms.mjs";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const DOCS = join(ROOT, "docs");
const read = (...path) => readFileSync(join(ROOT, ...path), "utf8");

const userPages = () => userSections(DOCS).flatMap((s) => s.pages.map((p) => sourceOf(p.link)));

const codeBlocks = (text) =>
  [...text.matchAll(/^([ \t]*)```(\w*)\n([\s\S]*?)^\1```/gm)].map((m) => ({
    lang: m[2],
    code: m[3].replace(new RegExp(`^${m[1]}`, "gm"), ""),
  }));

/** Every workspace package's name and folder. */
function workspacePackages() {
  return ["packages", "plugins"].flatMap((folder) =>
    readdirSync(join(ROOT, folder))
      .map((name) => join(ROOT, folder, name))
      .filter((dir) => existsSync(join(dir, "package.json")))
      .map((dir) => {
        const { name, exports } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
        return { dir, name, exports };
      }),
  );
}

test("every TypeScript example with imports in the user docs typechecks, and the Python ones parse", () => {
  const dir = mkdtempSync(join(tmpdir(), "tw-user-docs-"));
  try {
    // Flows the examples import from "../flows/…".
    mkdirSync(join(dir, "flows"));
    const stub = (input) =>
      `import { workflow, z } from "@ottie-ai/sdk";\n` +
      `export default workflow({ id: "stub", input: z.object({ ${input} }), run: async () => "" });\n`;
    writeFileSync(join(dir, "flows", "submit-invoice.ts"), stub("invoice: z.string(), amount: z.number()"));
    writeFileSync(join(dir, "flows", "pay-invoice.ts"), stub("invoice: z.string()"));
    mkdirSync(join(dir, "examples"));
    // What the "From Playwright" guide's test example takes from its surroundings.
    writeFileSync(
      join(dir, "examples", "flows.ts"),
      stub("portal: z.string(), invoice: z.string()").replace("export default", "export const submitInvoice ="),
    );
    writeFileSync(join(dir, "globals.d.ts"), "declare const portalUrl: string;\n");
    const files = [];
    // Not checked here: the generated Python reference shows signatures, not programs, and the orchestrator
    // adapters are built and tested in examples/orchestrators.
    const unchecked = new Set(["reference/python.md", "guides/orchestrators.md"]);
    for (const page of userPages().filter((p) => !unchecked.has(p))) {
      for (const [n, { lang, code }] of codeBlocks(read("docs", page)).entries()) {
        if (lang === "python") {
          execFileSync("python3", ["-I", "-c", "import ast,sys; ast.parse(sys.stdin.read())"], { input: code });
        }
        if ((lang !== "ts" && lang !== "typescript") || !/^import /m.test(code)) continue;
        const out = join(dir, "examples", `${page.replace(/\W+/g, "-")}-${n}.ts`);
        writeFileSync(out, `${code}\nexport {};\n`);
        files.push(out);
      }
    }
    assert.ok(files.length >= 12, `expected the guides to have examples, found ${files.length}`);
    // Each package's entry points, subpaths such as "@ottie-ai/pack-excel/steps" included.
    const paths = Object.fromEntries(
      workspacePackages().flatMap((p) =>
        Object.entries(p.exports && typeof p.exports === "object" ? p.exports : { ".": { types: "./dist/index.d.ts" } })
          .filter(([, target]) => typeof target?.types === "string" && existsSync(join(p.dir, target.types)))
          .map(([sub, target]) => [sub === "." ? p.name : `${p.name}/${sub.slice(2)}`, [join(p.dir, target.types)]]),
      ),
    );
    paths.playwright = [join(ROOT, "plugins", "provider-playwright", "node_modules", "playwright", "index.d.ts")];
    writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2023",
          lib: ["ES2023", "ESNext.Disposable", "DOM"],
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          allowImportingTsExtensions: true,
          typeRoots: [join(ROOT, "node_modules", "@types")],
          types: ["node"],
          paths,
        },
        files: [
          ...files,
          join(dir, "globals.d.ts"),
          join(dir, "flows", "submit-invoice.ts"),
          join(dir, "flows", "pay-invoice.ts"),
        ],
      }),
    );
    execFileSync(process.execPath, [join(ROOT, "node_modules", "typescript", "bin", "tsc"), "-p", dir], {
      encoding: "utf8",
    });
  } catch (error) {
    assert.fail(`${error.message}\n${error.stdout ?? ""}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the CLI reference has every command and flag", () => {
  const source = read("packages", "cli", "src", "cli.ts");
  const page = read("docs", "reference", "cli.md");
  const cases = source.split(/\n {6}case "/).slice(1);
  assert.ok(cases.length >= 9, `expected the CLI's commands, found ${cases.length}`);
  for (const chunk of cases) {
    const command = chunk.slice(0, chunk.indexOf('"'));
    const start = page.indexOf(`## \`ottie ${command}`);
    assert.ok(start >= 0, `docs/reference/cli.md has no section for "ottie ${command}"`);
    const end = page.indexOf("\n## ", start + 3);
    const section = page.slice(start, end < 0 ? undefined : end);
    const options = [...chunk.matchAll(/^\s+"?([a-z][a-z-]*)"?: \{ type: "(?:string|boolean)"/gm)].map((m) => m[1]);
    for (const option of options) {
      assert.match(section, new RegExp(`--${option}(?![a-z-])`), `"ottie ${command}" section is missing --${option}`);
    }
  }
});

test("the configuration reference has every field", () => {
  const source = read("packages", "sdk-ts", "src", "config.ts");
  const schema = read("packages", "protocol", "src", "plugin.ts");
  const page = read("docs", "reference", "configuration.md");
  const bodies = [
    ...["PackagePluginConfigEntry", "EnvironmentProfile", "OttieConfig"].map(
      (name) => new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`).exec(source)?.[1],
    ),
    /export const PluginConfigEntrySchema = z\.object\(\{([\s\S]*?)\n\}\);/.exec(schema)?.[1],
  ];
  const fields = bodies.flatMap((body) => {
    assert.ok(body, "a configuration type was not found");
    return [...body.matchAll(/^ {2}(?:readonly )?(\w+)\??:/gm)].map((m) => m[1]);
  });
  assert.ok(fields.length >= 15, `expected configuration fields, found ${fields}`);
  for (const field of fields) {
    assert.match(page, new RegExp(`[\`"]${field}[\`"]`), `docs/reference/configuration.md is missing "${field}"`);
  }
});

test("the environment variable reference has every OTTIE_* variable the code reads", () => {
  const names = new Set();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!["tests", "__pycache__"].includes(entry.name)) walk(path);
      } else if (/\.(ts|py)$/.test(entry.name) && !/\.test\.|^test_/.test(entry.name)) {
        for (const [name] of readFileSync(path, "utf8").matchAll(/\bOTTIE_[A-Z][A-Z0-9_]*/g)) names.add(name);
      }
    }
  };
  for (const folder of ["packages", "plugins", "python"]) {
    for (const name of readdirSync(join(ROOT, folder))) {
      const src = join(ROOT, folder, name, "src");
      if (existsSync(src)) walk(src);
    }
  }
  assert.ok(names.has("OTTIE_KERNEL"));
  const page = read("docs", "reference", "environment-variables.md");
  for (const name of names) assert.ok(page.includes(name), `environment-variables.md is missing ${name}`);
});

test("llms.txt lists every page in the user sidebar, and llms-full.txt holds them", () => {
  const { index, full, pages } = llmsFiles(DOCS);
  const config = read("docs", ".vitepress", "config.mts");
  const sidebar = config.slice(config.indexOf("const docsSidebar"), config.indexOf("const projectSidebar"));
  const links = [...sidebar.matchAll(/link: "([^"]+)"/g)].map((m) => m[1]);
  assert.ok(links.length >= 30, `expected the user sidebar, found ${links.length} links`);
  for (const link of links) {
    assert.ok(index.includes(`](/${sourceOf(link)})`), `llms.txt is missing ${link}`);
    assert.ok(full.includes(`Source: /${sourceOf(link)}\n`), `llms-full.txt is missing ${link}`);
    assert.ok(pages.has(sourceOf(link)));
  }
  for (const dirName of ["getting-started", "concepts", "agents", "guides", "reference"]) {
    for (const file of readdirSync(join(DOCS, dirName)).filter((f) => f.endsWith(".md"))) {
      assert.ok(pages.has(`${dirName}/${file}`), `${dirName}/${file} is not in the user sidebar, so not in llms.txt`);
    }
  }
});
