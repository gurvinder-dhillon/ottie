// SPDX-License-Identifier: Apache-2.0
// G-S07 spike: compiles the agent and the fixture to Java 8 bytecode and packs them as jars. With
// --jpackage it also makes two app images with native launchers: one with the default runtime and one whose
// runtime has only java.desktop (no java.instrument), to see how a jlinked app reacts to an agent.
// Runs in CI only. Uses the JDK in JAVA_HOME (or on the PATH).
//
//   node build.mjs [--out build] [--jpackage]

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const out = resolve(argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : join(here, "build"));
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

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
run(tool("java"), ["-version"]);

const javac = ["--release", "8", "-encoding", "UTF-8", "-Xlint:all,-options,-serial"];
run(tool("javac"), [...javac, "-d", join(out, "agent-classes"), ...sources(join(here, "agent", "src"))]);
run(tool("jar"), [
  "cfm",
  join(out, "ottie-java-agent.jar"),
  join(here, "agent", "MANIFEST.MF"),
  "-C",
  join(out, "agent-classes"),
  ".",
]);
run(tool("javac"), [...javac, "-d", join(out, "app-classes"), ...sources(join(here, "app", "src"))]);
mkdirSync(join(out, "app-input"));
run(tool("jar"), [
  "cfe",
  join(out, "app-input", "swing-fixture.jar"),
  "SwingFixture",
  "-C",
  join(out, "app-classes"),
  ".",
]);
run(tool("jar"), ["cfe", join(out, "swing-fixture.jar"), "SwingFixture", "-C", join(out, "app-classes"), "."]);

if (argv.includes("--jpackage")) {
  const common = [
    "--type",
    "app-image",
    "--input",
    join(out, "app-input"),
    "--main-jar",
    "swing-fixture.jar",
    "--main-class",
    "SwingFixture",
    "--dest",
    join(out, "images"),
  ];
  run(tool("jpackage"), [...common, "--name", "SwingFixture"]);
  run(tool("jpackage"), [...common, "--name", "SwingFixtureDesktopOnly", "--add-modules", "java.desktop"]);
}
console.log(`built into ${out}`);
