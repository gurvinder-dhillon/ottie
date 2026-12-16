// SPDX-License-Identifier: Apache-2.0
// Unit tests for scripts/release.mjs (PH1-T21): node --test scripts/release.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  distTag,
  npmPackageNames,
  npmTag,
  npmTrustArgs,
  parseVersion,
  pep440,
  publishOrder,
  publishable,
  setVersion,
} from "./release.mjs";

test("accepts release versions and refuses anything else", () => {
  assert.deepEqual(parseVersion("0.1.0"), { core: "0.1.0", pre: undefined, n: undefined });
  assert.deepEqual(parseVersion("0.1.0-alpha.1"), { core: "0.1.0", pre: "alpha", n: "1" });
  for (const bad of ["0.1", "v0.1.0", "0.1.0-alpha", "0.1.0-dev.1", "0.1.0-alpha.1+build", "latest"]) {
    assert.throws(() => parseVersion(bad), /not a release version/, bad);
  }
});

test("maps the version to PEP 440 for Python, and a pre-release to its own npm tag", () => {
  assert.equal(pep440("0.1.0-alpha.1"), "0.1.0a1");
  assert.equal(pep440("1.2.0-beta.3"), "1.2.0b3");
  assert.equal(pep440("1.0.0-rc.2"), "1.0.0rc2");
  assert.equal(pep440("1.0.0"), "1.0.0");
  assert.equal(distTag("0.1.0-alpha.1"), "alpha"); // never `latest`
  assert.equal(distTag("1.0.0"), "latest");
});

test("publishes each package after the packages it depends on", () => {
  const order = publishOrder([
    { name: "ottie", dependencies: { "@ottie-ai/sdk": "1", "@ottie-ai/core": "1" } },
    { name: "@ottie-ai/sdk", dependencies: { "@ottie-ai/core": "1", zod: "4" } },
    { name: "@ottie-ai/core", dependencies: { "@ottie-ai/protocol": "1" } },
    { name: "@ottie-ai/protocol", dependencies: { zod: "4" } },
    { name: "@ottie-ai/provider-playwright", peerDependencies: { "@ottie-ai/protocol": "1" } },
  ]).map((m) => m.name);
  for (const [before, after] of [
    ["@ottie-ai/protocol", "@ottie-ai/core"],
    ["@ottie-ai/core", "@ottie-ai/sdk"],
    ["@ottie-ai/sdk", "ottie"],
    ["@ottie-ai/protocol", "@ottie-ai/provider-playwright"],
  ]) {
    assert.ok(order.indexOf(before) < order.indexOf(after), `${before} before ${after}: ${order.join(", ")}`);
  }
  assert.throws(
    () =>
      publishOrder([
        { name: "a", dependencies: { b: "1" } },
        { name: "b", dependencies: { a: "1" } },
      ]),
    /dependency cycle/,
  );
});

test("sets one version on every publishable package of the repository, and leaves private ones alone", () => {
  const root = mkdtempSync(join(tmpdir(), "release-test-"));
  try {
    const write = (path, content) => {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), content);
    };
    write("packages/sdk/package.json", JSON.stringify({ name: "@ottie-ai/sdk", version: "0.0.0" }));
    write("plugins/web/package.json", JSON.stringify({ name: "@ottie-ai/web", version: "0.0.0" }));
    write("packages/private/package.json", JSON.stringify({ name: "x", version: "0.0.0", private: true }));
    write("python/ottie/pyproject.toml", '[project]\nname = "ottie"\nversion = "0.0.0"\n');
    write("python/ottie-plugin/pyproject.toml", '[project]\nname = "ottie-plugin"\nversion = "0.0.0"\n');

    const changed = setVersion("0.1.0-alpha.1", root);
    assert.equal(changed.length, 4);
    const ver = (p) => JSON.parse(readFileSync(join(root, p), "utf8")).version;
    assert.equal(ver("packages/sdk/package.json"), "0.1.0-alpha.1");
    assert.equal(ver("plugins/web/package.json"), "0.1.0-alpha.1");
    assert.equal(ver("packages/private/package.json"), "0.0.0");
    assert.match(readFileSync(join(root, "python/ottie/pyproject.toml"), "utf8"), /^version = "0\.1\.0a1"$/m);
    assert.throws(() => setVersion("one", root), /not a release version/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("finds this repository's publishable packages: the CLI, the SDK and both Python projects", () => {
  const { npm, python } = publishable();
  const names = npm.map((f) => JSON.parse(readFileSync(f, "utf8")).name);
  for (const name of ["ottie", "@ottie-ai/sdk", "@ottie-ai/protocol", "create-ottie"])
    assert.ok(names.includes(name), name);
  assert.ok(!names.some((n) => n === "phase1-exit" || n.startsWith("reference-")), "examples are private");
  assert.deepEqual(python.map((f) => f.split("/").slice(-2, -1)[0]).sort(), ["ottie", "ottie-plugin"]);
});

test("a pre-release is latest until the package has a stable release (#222)", () => {
  assert.equal(npmTag("0.1.0-alpha.1", []), "latest"); // first publish
  assert.equal(npmTag("0.1.0-alpha.2", ["0.1.0-alpha.1"]), "latest"); // latest follows the alphas
  assert.equal(npmTag("0.2.0-beta.1", ["0.1.0-alpha.1", "0.1.0"]), "beta"); // a stable exists: never move latest
  assert.equal(npmTag("0.2.0", ["0.1.0"]), "latest");
});

test("trusts the release workflow's npm environment to publish every npm package", () => {
  assert.deepEqual(npmTrustArgs("@ottie-ai/sdk"), [
    "trust",
    "github",
    "@ottie-ai/sdk",
    "--file",
    "release.yml",
    "--repository",
    "gurvinder-dhillon/ottie",
    "--environment",
    "npm",
    "--allow-publish",
    "--yes",
  ]);
  assert.equal(npmTrustArgs("ottie", { dryRun: true }).at(-1), "--dry-run");
  const names = npmPackageNames();
  for (const name of ["ottie", "create-ottie", "@ottie-ai/sdk", "@ottie-ai/protocol"])
    assert.ok(names.includes(name), name);
  assert.equal(new Set(names).size, names.length);
});
