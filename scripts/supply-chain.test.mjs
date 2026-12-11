// SPDX-License-Identifier: Apache-2.0
// Unit tests for scripts/supply-chain.mjs (PH1-T23): node --test scripts/supply-chain.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  TOOLS,
  VEX_FILE,
  findingsBySeverity,
  platformKey,
  publishableNpmPackages,
  registryLeaks,
  treeManifest,
  vexStatements,
} from "./supply-chain.mjs";

test("packs every publishable package, and no private one", () => {
  const names = publishableNpmPackages().map((p) => p.name);
  for (const name of ["ottie", "@ottie-ai/sdk", "@ottie-ai/llm-ai-sdk", "@ottie-ai/llm-agent-cli"]) {
    assert.ok(names.includes(name), `${name} is packed`);
  }
  assert.ok(!names.some((n) => n.startsWith("reference-") || n === "phase1-exit"), "examples are private, not packed");
});

test("pins our own packages to their tarballs everywhere in the tree", () => {
  const manifest = treeManifest([{ name: "@ottie-ai/core", path: "/out/npm/ottie-core-0.0.0.tgz" }]);
  assert.equal(manifest.dependencies["@ottie-ai/core"], "file:/out/npm/ottie-core-0.0.0.tgz");
  assert.deepEqual(manifest.overrides, manifest.dependencies);
  assert.equal(manifest.private, true);
});

test("catches one of our packages resolved from the registry instead of its tarball", () => {
  const own = new Set(["@ottie-ai/protocol"]);
  const clean = {
    packages: {
      "node_modules/@ottie-ai/protocol": { resolved: "file:../npm/ottie-protocol-0.0.0.tgz" },
      "node_modules/zod": { resolved: "https://registry.npmjs.org/zod/-/zod-4.6.7.tgz" },
    },
  };
  assert.deepEqual(registryLeaks(clean, own), []);
  const leaked = {
    packages: {
      "node_modules/@ottie-ai/sdk/node_modules/@ottie-ai/protocol": {
        resolved: "https://registry.npmjs.org/@ottie-ai/protocol/-/protocol-0.0.0.tgz",
      },
    },
  };
  assert.deepEqual(registryLeaks(leaked, own), ["node_modules/@ottie-ai/sdk/node_modules/@ottie-ai/protocol"]);
});

test("reads the project's VEX file, and refuses a not_affected statement without a reason", () => {
  // The committed file is valid, and every statement in it has a reason.
  for (const s of vexStatements(VEX_FILE)) assert.ok(s.justification || s.impact_statement, s.vulnerability.name);
  const dir = mkdtempSync(join(tmpdir(), "tw-vex-"));
  try {
    const file = join(dir, "vex.json");
    const doc = (statements) => ({
      "@context": "https://openvex.dev/ns/v0.2.0",
      "@id": "x",
      author: "t",
      timestamp: "2026-12-03T00:00:00Z",
      version: 1,
      statements,
    });
    const statement = {
      vulnerability: { name: "CVE-1" },
      products: [{ "@id": "pkg:npm/x@1" }],
      status: "not_affected",
    };
    writeFileSync(file, JSON.stringify(doc([statement])));
    assert.throws(() => vexStatements(file), /not_affected without a justification/);
    writeFileSync(file, JSON.stringify(doc([{ ...statement, justification: "vulnerable_code_not_present" }])));
    assert.equal(vexStatements(file).length, 1);
    writeFileSync(file, JSON.stringify({ statements: [] }));
    assert.throws(() => vexStatements(file), /not an OpenVEX v0.2.0 document/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("counts findings by severity", () => {
  const report = {
    matches: [
      { vulnerability: { severity: "High" } },
      { vulnerability: { severity: "Medium" } },
      { vulnerability: { severity: "Medium" } },
    ],
  };
  assert.deepEqual(findingsBySeverity(report), { high: 1, medium: 2 });
  assert.deepEqual(findingsBySeverity({}), {});
});

test("pins a checksum for every platform it supports, and refuses others", () => {
  for (const t of Object.values(TOOLS)) {
    for (const key of ["linux_amd64", "linux_arm64", "darwin_amd64", "darwin_arm64"]) {
      assert.match(t.sha256[key], /^[0-9a-f]{64}$/);
    }
  }
  assert.equal(platformKey("linux", "x64"), "linux_amd64");
  assert.equal(platformKey("darwin", "arm64"), "darwin_arm64");
  assert.throws(() => platformKey("win32", "x64"), /no pinned/);
});
