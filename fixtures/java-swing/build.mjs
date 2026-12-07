// SPDX-License-Identifier: Apache-2.0
// Builds the Swing fixture (PH2-T10) into dist/swing-fixture.jar (Java 8 bytecode). With --jpackage it also
// makes two app images with native launchers: one with the default runtime and one whose runtime has only
// java.desktop (no java.instrument). Runs in CI only. Uses the JDK in JAVA_HOME (or on the PATH).
//
//   node fixtures/java-swing/build.mjs [--jpackage]

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "dist");
const exe = process.platform === "win32" ? ".exe" : "";
const tool = (name) => (process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", name + exe) : name);
const run = (cmd, args) => {
  console.log(`$ ${[cmd, ...args].join(" ")}`);
  execFileSync(cmd, args, { stdio: "inherit" });
};

rmSync(out, { recursive: true, force: true });
const classes = join(out, "classes");
const input = join(out, "input");
mkdirSync(classes, { recursive: true });
mkdirSync(input, { recursive: true });
run(tool("javac"), [
  "--release",
  "8",
  "-encoding",
  "UTF-8",
  "-Xlint:all,-options,-serial",
  "-d",
  classes,
  join(here, "src", "SwingFixture.java"),
]);
run(tool("jar"), ["cfe", join(out, "swing-fixture.jar"), "SwingFixture", "-C", classes, "."]);
run(tool("jar"), ["cfe", join(input, "swing-fixture.jar"), "SwingFixture", "-C", classes, "."]);

if (process.argv.includes("--jpackage")) {
  const common = [
    "--type",
    "app-image",
    "--input",
    input,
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
