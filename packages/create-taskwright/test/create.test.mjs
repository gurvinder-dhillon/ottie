import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { EXAMPLES, check, generate, templates } from "../index.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bin = resolve(here, "..", "index.mjs");
const work = mkdtempSync(join(tmpdir(), "create-taskwright-test-"));
after(() => rmSync(work, { recursive: true, force: true }));

function allText(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => readFileSync(join(d.parentPath, d.name), "utf8"))
    .join("\n");
}

describe("create-taskwright", () => {
  it("offers the pack and driver-plugin templates, each with a test", () => {
    assert.deepEqual(templates().sort(), ["driver-plugin", "pack"]);
    for (const t of templates()) assert.ok(existsSync(join(here, "..", "templates", t, "src", "index.test.ts")));
  });

  it("replaces every placeholder, and pins Taskwright packages to its own version outside the repository", () => {
    for (const t of templates()) {
      const out = generate(t, `my-${t}`, join(work, `npm-${t}`), { workspace: false, version: "1.2.3" });
      const text = allText(out);
      assert.ok(!text.includes("__name__"), `${t}: a placeholder is left`);
      assert.ok(!text.includes("workspace:"), `${t}: a workspace: range would not install from npm`);
      assert.ok(!text.includes("tsconfig.base.json"), `${t}: tsconfig must not depend on the repository`);
      const pkg = JSON.parse(readFileSync(join(out, "package.json"), "utf8"));
      assert.equal(pkg.name, `my-${t}`);
      assert.equal(pkg.private, true);
      assert.equal(pkg.dependencies["@taskwright/protocol"], "^1.2.3");
      for (const dev of ["typescript", "vitest", "@taskwright/core"]) assert.ok(pkg.devDependencies[dev], dev);
    }
  });

  it("keeps workspace:* ranges for examples inside the repository", () => {
    const out = generate("pack", "ws-pack", join(work, "ws-pack"), { workspace: true });
    const pkg = JSON.parse(readFileSync(join(out, "package.json"), "utf8"));
    assert.equal(pkg.dependencies["@taskwright/protocol"], "workspace:*");
  });

  it("rejects bad names, unknown templates and existing folders", () => {
    assert.throws(() => generate("pack", "My_Pack", join(work, "bad")), /lowercase/);
    assert.throws(() => generate("nope", "ok-name", join(work, "nope")), /unknown template "nope"/);
    assert.throws(() => generate("pack", "my-pack", join(work, "npm-pack")), /already exists/);
  });

  it("works as an npm bin, through a symlink, outside the repository", () => {
    const binDir = join(work, "node_modules", ".bin");
    mkdirSync(binDir, { recursive: true });
    symlinkSync(bin, join(binDir, "create-taskwright"));
    const r = spawnSync(process.execPath, [join(binDir, "create-taskwright"), "pack", "cli-pack"], {
      cwd: work,
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /created cli-pack from the pack template/);
    assert.match(r.stdout, /npm install && npm test/);
    const pkg = JSON.parse(readFileSync(join(work, "cli-pack", "package.json"), "utf8"));
    assert.match(pkg.dependencies["@taskwright/protocol"], /^\^\d/);
    const usage = spawnSync(process.execPath, [bin], { encoding: "utf8" });
    assert.equal(usage.status, 2);
    assert.match(usage.stderr, /usage: create-taskwright <driver-plugin\|pack> <name>/);
  });

  it("the examples in the repository match the templates", () => {
    assert.deepEqual(check(), []);
    assert.equal(EXAMPLES.length, 2);
  });

  it("ships only its entry, templates and README", () => {
    const [packed] = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json"], { cwd: resolve(here, ".."), encoding: "utf8" }),
    );
    const files = packed.files.map((f) => f.path);
    assert.ok(files.includes("index.mjs") && files.includes("README.md"));
    assert.ok(files.every((f) => ["index.mjs", "README.md", "package.json"].includes(f) || f.startsWith("templates/")));
    assert.ok(!files.some((f) => f.startsWith("test/") || f.includes("node_modules")));
  });
});
