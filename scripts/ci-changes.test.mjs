import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ALL, classify, globToRegExp } from "./ci-changes.mjs";

const parts = (files) => {
  const r = classify(files);
  return Object.keys(r)
    .filter((k) => k !== "affected" && r[k])
    .sort()
    .join(",");
};

describe("ci-changes (#220)", () => {
  it("matches globs the way the old path filters did", () => {
    assert.ok(globToRegExp("docs/**").test("docs/guides/java.md"));
    assert.ok(globToRegExp("**/*.md").test("README.md"));
    assert.ok(globToRegExp("**/*.md").test("packages/sdk-ts/README.md"));
    assert.ok(!globToRegExp("*.md").test("packages/sdk-ts/README.md"));
    assert.ok(globToRegExp("scripts/**/*.py").test("scripts/roadmap/gen_roadmap.py"));
    assert.ok(globToRegExp(".prettierrc*").test(".prettierrc.json"));
    assert.ok(!globToRegExp("package.json").test("packages/sdk-ts/package.json"));
  });

  it("a docs-only change runs only the docs part", () => {
    assert.equal(parts(["docs/sdlc/roadmap.md"]), "docs");
    assert.equal(parts(["CONTRIBUTING.md"]), "docs");
  });

  it("a user guide change also runs the TypeScript part (guides are typechecked)", () => {
    assert.equal(parts(["docs/guides/java.md"]), "docs,ts");
  });

  it("a Python-only change runs only the Python part", () => {
    assert.equal(parts(["python/ottie/tests/test_models.py"]), "python");
    assert.equal(parts(["scripts/roadmap/gen_roadmap.py"]), "python,ts");
  });

  it("the Python SDK's source also runs the browser part (it is tested on the real kernel)", () => {
    assert.equal(parts(["python/ottie/src/ottie/_runtime.py"]), "python,web");
  });

  it("a package's source runs the browser part; its README and plain unit tests do not", () => {
    assert.equal(parts(["packages/sdk-ts/src/runtime.ts"]), "ts,web");
    assert.equal(parts(["packages/sdk-ts/src/sdk.test.ts"]), "ts");
    assert.equal(parts(["packages/sdk-ts/src/sdk.browser.test.ts"]), "ts,web");
    assert.equal(parts(["plugins/provider-playwright/src/playwright.integration.test.ts"]), "ts,web");
    assert.equal(parts(["packages/sdk-ts/README.md"]), "docs,ts");
    assert.equal(parts(["packages/sdk-ts/package.json"]), "ts,web");
  });

  it("a package the browser tests do not cover runs only TypeScript", () => {
    assert.equal(parts(["plugins/provider-java/src/agent.ts"]), "ts");
    assert.equal(parts(["packages/core/src/kernel.ts"]), "ts");
  });

  it("the lockfile and this workflow run everything they affect", () => {
    assert.equal(parts(["pnpm-lock.yaml"]), "docs,ts,web");
    assert.equal(parts([".github/workflows/ci.yml"]), "docs,python,ts,web");
  });

  it("other workflows and unrelated files run nothing here", () => {
    assert.equal(parts([".github/workflows/java-provider.yml"]), "");
    assert.equal(parts(["fixtures/java-swing/src/Main.java"]), "ts");
  });

  it("tests only affected packages when every change is inside a package, docs or skills", () => {
    assert.equal(classify(["packages/locators/src/index.ts", "docs/guides/java.md"]).affected, true);
    assert.equal(classify(["packages/sdk-ts/README.md"]).affected, true);
  });

  it("tests every package when a change is outside them", () => {
    for (const f of [
      "pnpm-lock.yaml",
      "tsconfig.base.json",
      "turbo.json",
      "fixtures/web/server.mjs",
      "python/ottie-plugin/src/ottie_plugin/__init__.py",
      "examples/python-plugin/plugin.py",
      "scripts/check-docs.mjs",
    ]) {
      assert.equal(classify(["packages/locators/src/index.ts", f]).affected, false, f);
    }
  });

  it("--all (a manual run) runs every part and every test", () => {
    assert.deepEqual(ALL, { ts: true, docs: true, python: true, web: true, affected: false });
  });
});
