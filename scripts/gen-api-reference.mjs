#!/usr/bin/env node
// Generates the TypeScript SDK's API reference (docs/reference/sdk.md) from its built declaration files, with the
// TypeScript compiler the repository already uses: no extra dependencies (PH0-T16).
//
//   node scripts/gen-api-reference.mjs           write docs/reference/sdk.md (run after `pnpm build`)
//   node scripts/gen-api-reference.mjs --check   fail if the page is out of date with the code
//
// Every symbol the SDK declares is documented with its doc comment and its declaration. Symbols it re-exports
// from other packages are listed with their source.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as prettier from "prettier";
import ts from "typescript";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGE = join(ROOT, "packages", "sdk-ts");
const ENTRY = join(PACKAGE, "dist", "index.d.ts");
const OUT = join(ROOT, "docs", "reference", "sdk.md");

function kindOf(decl) {
  if (ts.isFunctionDeclaration(decl)) return "Functions";
  if (ts.isClassDeclaration(decl)) return "Classes";
  if (ts.isInterfaceDeclaration(decl)) return "Interfaces";
  if (ts.isTypeAliasDeclaration(decl)) return "Types";
  return "Constants";
}

const ORDER = ["Functions", "Classes", "Interfaces", "Types", "Constants"];

function packageOf(file) {
  const inModules = file.lastIndexOf(`node_modules${sep}`);
  if (inModules !== -1) {
    const [scope, name] = file.slice(inModules + "node_modules".length + 1).split(sep);
    return scope.startsWith("@") ? `${scope}/${name}` : scope;
  }
  const match = /[\\/]packages[\\/]([^\\/]+)[\\/]/.exec(file);
  if (!match) return relative(ROOT, file);
  const folder = match[1];
  const pkg = join(ROOT, "packages", folder, "package.json");
  return existsSync(pkg) ? JSON.parse(readFileSync(pkg, "utf8")).name : folder.replace(sep, "/");
}

export async function generate() {
  if (!existsSync(ENTRY)) throw new Error(`${relative(ROOT, ENTRY)} is missing: run pnpm build first`);
  const program = ts.createProgram([ENTRY], {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2023,
    skipLibCheck: true,
    noEmit: true,
  });
  const checker = program.getTypeChecker();
  const moduleSymbol = checker.getSymbolAtLocation(program.getSourceFile(ENTRY));
  const sections = Object.fromEntries(ORDER.map((k) => [k, []]));
  const reexports = new Map();
  const ownDist = join(PACKAGE, "dist") + sep;

  for (const exported of checker.getExportsOfModule(moduleSymbol)) {
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    const decls = symbol.declarations ?? [];
    if (decls.length === 0) continue;
    const file = decls[0].getSourceFile().fileName;
    if (!file.startsWith(ownDist)) {
      const from = packageOf(file);
      reexports.set(from, [...(reexports.get(from) ?? []), exported.getName()]);
      continue;
    }
    const doc = ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim();
    const code = decls
      .map((d) => (ts.isVariableDeclaration(d) ? d.parent.parent : d))
      .map((d) => d.getText().replace(/^export (declare )?/, ""))
      .join("\n");
    sections[kindOf(decls[0])].push({ name: exported.getName(), doc, code });
  }

  const lines = [
    "---",
    'title: "TypeScript SDK API Reference"',
    "---",
    "",
    "# TypeScript SDK API Reference (`@ottie-ai/sdk`)",
    "",
    "Generated from the SDK's type declarations by `scripts/gen-api-reference.mjs`. Do not edit by hand: CI fails",
    "if this page is out of date. To change it, edit the doc comments in `packages/sdk-ts/src` and run",
    "`pnpm build && pnpm docs:api`.",
    "",
    "Write a flow as named, durable steps (`step()`, ADR-004 semantics) called from `workflow()`, and run it with",
    "`createLocalRuntime()` or `ottie run`. The explicit form, `workflow({ id, input, run(ctx, input) })` with",
    "`ctx.step`, is equivalent (ADR-009):",
    "",
    "```ts",
    'import { secret, step, web, workflow, z } from "@ottie-ai/sdk";',
    'import type { WebPage } from "@ottie-ai/sdk";',
    "",
    'const submitToPortal = step("submit-invoice", async (page: WebPage, invoice: string) => {',
    '  await page.locator("id=invoice-number").fill(invoice);',
    '  await page.locator("id=api-secret").fill(secret("PORTAL_API_SECRET"));',
    "  await page.locator(\"role=button[name='Submit Invoice']\").click();",
    "  return invoice;",
    "});",
    "",
    "export const submitInvoice = workflow(",
    '  "finance.submit-invoice",',
    "  async (input) => submitToPortal(await web.open(input.portal), input.invoice),",
    "  { input: z.object({ portal: z.string().url(), invoice: z.string() }) },",
    ");",
    "```",
    "",
  ];
  for (const kind of ORDER) {
    const items = sections[kind].sort((a, b) => a.name.localeCompare(b.name));
    if (!items.length) continue;
    lines.push(`## ${kind}`, "");
    for (const { name, doc, code } of items) {
      lines.push(`### ${name}`, "");
      if (doc) lines.push(doc, "");
      lines.push("```ts", code, "```", "");
    }
  }
  if (reexports.size) {
    lines.push("## Re-exported", "", "| From | Names |", "| --- | --- |");
    for (const [from, names] of [...reexports].sort(([a], [b]) => a.localeCompare(b))) {
      lines.push(
        `| \`${from}\` | ${names
          .sort()
          .map((n) => `\`${n}\``)
          .join(", ")} |`,
      );
    }
    lines.push("");
  }
  // Formatted with the repository's Prettier, so the committed page and the check compare exactly.
  const options = (await prettier.resolveConfig(OUT)) ?? {};
  return prettier.format(lines.join("\n"), { ...options, parser: "markdown" });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const page = await generate();
  if (process.argv.includes("--check")) {
    const current = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
    if (current !== page) {
      console.error(`${relative(ROOT, OUT)} is out of date: run pnpm build && pnpm docs:api, then commit it`);
      process.exit(1);
    }
    console.log(`API reference is up to date (${relative(ROOT, OUT)})`);
  } else {
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, page);
    console.log(`wrote ${relative(ROOT, OUT)}`);
  }
}
