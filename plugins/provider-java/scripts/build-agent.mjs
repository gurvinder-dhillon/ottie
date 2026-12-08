// SPDX-License-Identifier: Apache-2.0
// Builds the Ottie Java agent (PH2-T10): Java 8 bytecode, no dependencies, into dist/ottie-java-agent.jar with
// its SHA-256 beside it, where the driver looks for it and from where it is published. Uses the JDK in JAVA_HOME (or on the PATH). Runs in CI: it is not part of `pnpm build`,
// so nothing Java runs on a developer's machine unless they ask for it.
//
//   node scripts/build-agent.mjs

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist");
const exe = process.platform === "win32" ? ".exe" : "";
const tool = (name) => (process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", name + exe) : name);
const run = (cmd, args) => {
  console.log(`$ ${[cmd, ...args].join(" ")}`);
  execFileSync(cmd, args, { stdio: "inherit" });
};
const sources = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : p.endsWith(".java") ? [p] : [];
  });

// Only the agent's own files are replaced: dist/ also holds the TypeScript build.
const classes = join(out, "agent-classes");
rmSync(classes, { recursive: true, force: true });
mkdirSync(classes, { recursive: true });
run(tool("javac"), [
  "--release",
  "8",
  "-encoding",
  "UTF-8",
  "-Xlint:all,-options",
  "-Werror",
  "-d",
  classes,
  ...sources(join(root, "agent", "src")),
]);
const jar = join(out, "ottie-java-agent.jar");
run(tool("jar"), ["cfm", jar, join(root, "agent", "MANIFEST.MF"), "-C", classes, "."]);
rmSync(classes, { recursive: true, force: true });
const sha = createHash("sha256").update(readFileSync(jar)).digest("hex");
writeFileSync(`${jar}.sha256`, `${sha}  ottie-java-agent.jar\n`);
console.log(`built ${jar} (sha256 ${sha})`);
