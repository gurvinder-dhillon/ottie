// SPDX-License-Identifier: Apache-2.0
// Tests for scripts/install/install.sh (PH1-T43), run with dash (the /bin/sh of Debian and Ubuntu):
//   node --test scripts/install/install.test.mjs
// Stub `node`, `npm` and `brew` commands on a controlled PATH cover the branches a machine with Node cannot reach.
// OTTIE_INSTALL_E2E_DIR=<folder of .tgz> also runs a real install from those files into a throwaway prefix.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "install.sh");
const SH = existsSync("/bin/dash") ? "/bin/dash" : "/bin/sh";

/** A folder of stub commands. Each stub records its arguments in calls.log; `node` reports `nodeVersion`. */
function stubs({ nodeVersion, withBrew = false, withApt = false, withNpm = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "tw-install-test-"));
  const log = join(dir, "calls.log");
  const stub = (name, body) => {
    writeFileSync(join(dir, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  if (nodeVersion)
    stub("node", `case "$*" in *versions.node*) echo "${nodeVersion}";; *) echo "v${nodeVersion}";; esac`);
  if (withNpm) stub("npm", 'case "$1" in prefix) echo "/nonexistent-global";; esac');
  if (withBrew) stub("brew", "");
  if (withApt) stub("apt-get", "");
  // The few real tools the script uses, and nothing else from this machine.
  for (const tool of ["sed", "mkdir", "ln", "printf", "cat", "dirname"]) {
    const real = spawnSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
    if (real && real.startsWith("/")) writeFileSync(join(dir, tool), `#!/bin/sh\nexec ${real} "$@"\n`, { mode: 0o755 });
  }
  return {
    dir,
    calls: () => (existsSync(log) ? spawnSync("cat", [log], { encoding: "utf8" }).stdout : ""),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function install(args, { path, env = {} } = {}) {
  const prefix = mkdtempSync(join(tmpdir(), "tw-install-prefix-"));
  rmSync(prefix, { recursive: true }); // must not exist: a dry run must not create it
  const r = spawnSync(SH, [SCRIPT, "--prefix", prefix, ...args], {
    encoding: "utf8",
    env: { HOME: tmpdir(), PATH: path, OTTIE_INSTALL_NONINTERACTIVE: "1", ...env },
  });
  const created = existsSync(prefix);
  rmSync(prefix, { recursive: true, force: true });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, created };
}

test("--help and an unknown option", () => {
  const s = stubs({ nodeVersion: "22.18.0" });
  try {
    assert.equal(install(["--help"], { path: s.dir }).code, 0);
    const bad = install(["--frobnicate"], { path: s.dir });
    assert.equal(bad.code, 2);
    assert.match(bad.out, /unknown option: --frobnicate/);
  } finally {
    s.cleanup();
  }
});

test("without Node.js and without a package manager: says what to install, installs nothing, exits 1", () => {
  const s = stubs({ withNpm: false });
  try {
    const r = install([], { path: s.dir });
    assert.equal(r.code, 1);
    assert.match(r.out, /needs Node\.js 22\.18 or later/);
    assert.match(r.out, /https:\/\/nodejs\.org/);
    assert.equal(r.created, false);
  } finally {
    s.cleanup();
  }
});

test("Node.js too old, Homebrew present, no consent: shows the command but never runs it", () => {
  const s = stubs({ nodeVersion: "20.18.1", withBrew: true });
  try {
    const r = install([], { path: s.dir });
    assert.equal(r.code, 1);
    assert.match(r.out, /\(found v20\.18\.1\)/);
    assert.match(r.out, /brew install node/);
    assert.doesNotMatch(s.calls(), /^brew /m); // consent is never assumed
    assert.equal(r.created, false);
  } finally {
    s.cleanup();
  }
});

test("on Debian or Ubuntu (apt-get, no Homebrew): offers the apt-get command, with sudo only there", () => {
  const s = stubs({ withApt: true, withNpm: false });
  try {
    const r = install([], { path: s.dir });
    assert.equal(r.code, 1);
    assert.match(r.out, /install it with: sudo apt-get install -y nodejs npm/);
    assert.doesNotMatch(s.calls(), /^apt-get /m);
    const dry = install(["--dry-run", "--yes"], { path: s.dir });
    assert.match(dry.out, /\$ sudo apt-get install -y nodejs npm/);
    assert.doesNotMatch(dry.out.replace(/\$ sudo apt-get[^\n]*/, ""), /sudo/); // nothing else ever uses sudo
  } finally {
    s.cleanup();
  }
});

test("--yes --dry-run with Node.js missing: prints the Homebrew command and the install, runs neither", () => {
  const s = stubs({ withBrew: true });
  try {
    const r = install(["--yes", "--dry-run"], { path: s.dir });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /\$ brew install node/);
    assert.match(
      r.out,
      /\$ npm install --prefix .*\/lib\/ottie .* ottie@0\.1\.0-alpha\.1 @ottie-ai\/provider-playwright@0\.1\.0-alpha\.1/,
    );
    assert.match(r.out, /\$ ln -sf .*\/lib\/ottie\/node_modules\/\.bin\/ottie .*\/bin\/ottie/);
    assert.match(r.out, /\$ .*\/bin\/ottie doctor/);
    assert.doesNotMatch(s.calls(), /^brew /m);
    assert.doesNotMatch(s.calls(), /^npm install/m);
    assert.equal(r.created, false); // a dry run writes nothing
  } finally {
    s.cleanup();
  }
});

test("--version, --with-chromium and --with-python in a dry run, with Node.js present", () => {
  const s = stubs({ nodeVersion: "22.18.0" });
  try {
    const r = install(["--dry-run", "--version", "0.2.0-beta.3", "--with-chromium", "--with-python"], { path: s.dir });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Node\.js 22\.18\.0 found/);
    assert.match(r.out, /ottie@0\.2\.0-beta\.3/);
    assert.match(r.out, /\$ .*\/lib\/ottie\/node_modules\/\.bin\/playwright install chromium/);
    // No active virtual environment: the SDK is never installed system-wide; the exact command is shown (PEP 440).
    assert.match(r.out, /activate it, then run: pip install "ottie==0\.2\.0b3"/);
    const venv = install(["--dry-run", "--with-python"], { path: s.dir, env: { VIRTUAL_ENV: "/tmp/venv" } });
    assert.match(venv.out, /\$ python -m pip install ottie==0\.1\.0a1/);
  } finally {
    s.cleanup();
  }
});

test("--from: installs every Ottie package in the folder; refuses an empty folder", () => {
  const s = stubs({ nodeVersion: "22.18.0" });
  const empty = mkdtempSync(join(tmpdir(), "tw-install-empty-"));
  try {
    const r = install(["--from", empty], { path: s.dir });
    assert.equal(r.code, 1);
    assert.match(r.out, /no \.tgz packages in/);
    writeFileSync(join(empty, "ottie-0.1.0.tgz"), "");
    const dry = install(["--dry-run", "--from", empty], { path: s.dir });
    assert.match(dry.out, /installing Ottie from .* into .*\/lib\/ottie/);
    assert.match(dry.out, /ottie-0\.1\.0\.tgz/);
  } finally {
    s.cleanup();
    rmSync(empty, { recursive: true, force: true });
  }
});

const e2e = process.env["OTTIE_INSTALL_E2E_DIR"];
test(
  "end to end: a real install from packed files into a throwaway prefix, run twice, ends with ottie doctor",
  { skip: !e2e },
  () => {
    const prefix = mkdtempSync(join(tmpdir(), "tw-install-e2e-"));
    const work = mkdtempSync(join(tmpdir(), "tw-install-e2e-cwd-"));
    try {
      for (let run = 1; run <= 2; run++) {
        const r = spawnSync(SH, [SCRIPT, "--from", e2e, "--prefix", prefix], {
          cwd: work,
          encoding: "utf8",
          env: { ...process.env, OTTIE_INSTALL_NONINTERACTIVE: "1" },
        });
        assert.equal(r.status, 0, `run ${run}: ${r.stdout}${r.stderr}`);
        assert.match(r.stdout, /✓ Node\.js:/);
        assert.match(r.stdout, /✓ Web driver: @ottie-ai\/provider-playwright found/);
        assert.match(r.stdout, /ottie-install: done/);
      }
      const version = spawnSync(join(prefix, "bin", "ottie"), ["--version"], { encoding: "utf8" });
      assert.equal(version.status, 0);
      // Everything went into <prefix>/lib/ottie and the one link: nothing else in the prefix.
      assert.deepEqual(readdirSync(prefix).sort(), ["bin", "lib"]);
      assert.deepEqual(readdirSync(join(prefix, "bin")), ["ottie"]);
      assert.deepEqual(readdirSync(join(prefix, "lib")), ["ottie"]);
      assert.deepEqual(readdirSync(work), []); // and nothing in the folder it ran from
    } finally {
      rmSync(prefix, { recursive: true, force: true });
      rmSync(work, { recursive: true, force: true });
    }
  },
);
