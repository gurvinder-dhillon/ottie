// G-S01 spike: can vercel-labs/agent-desktop be Taskwright's default desktop driver?
//
// Drives TextEdit and Calculator from Node through the agent-desktop CLI (one JSON envelope per
// command), records pass/fail per check and latency per command, and writes results/<os>.json.
//
// Safety (see AGENTS.md): only apps this script launches are touched. `launch --no-attach` refuses
// to attach to an instance the user already has open, every launched app is closed in a `finally`
// block, and raw snapshots are never written to disk (only trimmed trees of the spike's own apps).
//
// Usage: node spike.mjs [--discover]

import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { arch, platform, release, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(dirname(createRequire(import.meta.url).resolve("agent-desktop/package.json")), "bin", "agent-desktop");
const DISCOVER = process.argv.includes("--discover");
const TEXT_AREA_ROLE = /text ?area|textbox|text_area|textfield/i;
const BIDI_MARKS = /[‎‏‪-‮]/g;
const SAMPLES = 10;

const timings = {};
const checks = [];
const launchedByUs = new Set();
const tempDirs = [];

// ---------------------------------------------------------------------------------------------
// agent-desktop CLI

/** Runs one agent-desktop command and resolves with its JSON envelope. */
function ad(args, { allowFail = false } = {}) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    execFile(BIN, args, { timeout: 30_000, maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => {
      (timings[args[0]] ??= []).push(performance.now() - started);
      let envelope;
      try {
        envelope = JSON.parse(stdout);
      } catch {
        reject(new Error(`non-JSON output from "${args[0]}": ${String(stdout).slice(0, 300)} ${error ?? ""}`));
        return;
      }
      if (!envelope.ok && !allowFail) {
        reject(new Error(`${args.join(" ")} -> ${envelope.error?.code}: ${envelope.error?.message}`));
        return;
      }
      resolve(envelope);
    });
  });
}

/** Starts a fresh instance of an app; refuses to attach to one the user already has open. */
async function launchFresh(app, extraArgs = []) {
  const result = await ad(["launch", app, "--no-attach", ...extraArgs], { allowFail: true });
  if (!result.ok) {
    throw new Error(
      `could not start a fresh ${app} (${result.error?.code}: ${result.error?.message}). ` +
        `If ${app} is already open, close it first; the spike never acts on windows it did not open.`,
    );
  }
  launchedByUs.add(app);
  return result;
}

/** Closes every app this script launched. TextEdit holds only our temp document, so --force is safe. */
async function closeLaunchedApps() {
  for (const app of launchedByUs) {
    await ad(["close-app", app, ...(app === "TextEdit" ? ["--force"] : [])], { allowFail: true });
    launchedByUs.delete(app);
  }
}

function tempFile(name, contents) {
  const dir = mkdtempSync(join(tmpdir(), "tw-spike-"));
  tempDirs.push(dir);
  const file = join(dir, name);
  writeFileSync(file, contents);
  return file;
}

// ---------------------------------------------------------------------------------------------
// Helpers

function check(name, ok, detail = "") {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

function* walk(node) {
  if (!node) return;
  yield node;
  for (const child of node.children ?? []) yield* walk(child);
}

function findNode(tree, predicate) {
  for (const node of walk(tree)) if (predicate(node)) return node;
  return null;
}

function trimTree(node, depth = 0) {
  if (!node || depth > 6) return undefined;
  return {
    role: node.role,
    name: node.name,
    ...(node.value !== undefined && { value: node.value }),
    ...(node.ref_id && { ref: node.ref_id }),
    ...(node.children?.length && { children: node.children.map((c) => trimTree(c, depth + 1)).filter(Boolean) }),
  };
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    n: sorted.length,
    median: Math.round(sorted[Math.floor(sorted.length / 2)] * 10) / 10,
    max: Math.round(sorted.at(-1)),
  };
}

async function timed(fn) {
  const started = performance.now();
  const value = await fn();
  return { value, ms: Math.round(performance.now() - started) };
}

/** Name of the frontmost app, read without any extra permission (macOS). */
function frontmostApp() {
  try {
    const asn = execFileSync("lsappinfo", ["front"], { encoding: "utf8" }).trim();
    const info = execFileSync("lsappinfo", ["info", "-only", "name", asn], { encoding: "utf8" });
    return info.split("=").pop().replaceAll('"', "").trim();
  } catch {
    return "unknown";
  }
}

// ---------------------------------------------------------------------------------------------
// Scenarios

async function textEditScenario(results) {
  const launched = await launchFresh("TextEdit", [`--arg=${tempFile("spike.txt", "")}`]);
  check("TextEdit: launch reports a ready window", launched.data?.window, launched.data?.window?.title ?? "");

  const { value: snap, ms } = await timed(() => ad(["snapshot", "-i", "--app", "TextEdit"]));
  results.firstSnapshotAfterLaunchMs.TextEdit = ms;
  check("TextEdit: snapshot returns a tree with refs", snap.data.ref_count > 0, `${snap.data.ref_count} refs`);
  if (DISCOVER) results.discover.TextEdit = trimTree(snap.data.tree);

  const area = findNode(snap.data.tree, (n) => n.ref_id && TEXT_AREA_ROLE.test(n.role));
  check("TextEdit: document text area found by role", area, area ? `${area.role} ${area.ref_id}` : "");
  if (!area) return;

  const text = `Taskwright spike ${Date.now()}`;
  await ad(["set-value", area.ref_id, text]);
  const read = await ad(["get", area.ref_id, "--property", "value"]);
  check("TextEdit: set-value then get returns the same text (headless)", read.data?.value === text, read.data?.value);

  // Independent verification with a fresh snapshot, as agent-desktop's own guidance requires.
  const fresh = await ad(["snapshot", "-i", "--app", "TextEdit"]);
  const freshArea = findNode(fresh.data.tree, (n) => n.ref_id && TEXT_AREA_ROLE.test(n.role));
  check("TextEdit: fresh snapshot shows the new text", freshArea?.value === text, freshArea?.value);

  // A ref from before the change must resolve correctly or be rejected, never hit the wrong element.
  const old = await ad(["get", area.ref_id, "--property", "value"], { allowFail: true });
  results.staleRefBehaviour = old.ok ? "old ref still resolves" : old.error?.code;
}

async function calculatorScenario(results) {
  const launched = await launchFresh("Calculator");
  check("Calculator: launch reports a ready window", launched.data?.window, launched.data?.window?.title ?? "");

  const { value: snap, ms } = await timed(() => ad(["snapshot", "-i", "--app", "Calculator"]));
  results.firstSnapshotAfterLaunchMs.Calculator = ms;
  check("Calculator: snapshot returns a tree with refs", snap.data.ref_count > 0, `${snap.data.ref_count} refs`);
  if (DISCOVER) {
    results.discover.Calculator = trimTree(snap.data.tree);
    return;
  }

  const button = (...labels) =>
    findNode(snap.data.tree, (n) => n.ref_id && /button/i.test(n.role) && labels.includes(String(n.name ?? "").trim()));
  const keys = [button("2"), button("+", "Add"), button("3"), button("=", "Equals")];
  check(
    "Calculator: buttons 2, +, 3, = found by role and name",
    keys.every(Boolean),
    keys.map((b) => b?.name ?? "?").join(" "),
  );
  if (!keys.every(Boolean)) return;

  const clear = button("AC", "All Clear", "Clear", "C");
  if (clear) await ad(["click", clear.ref_id]);
  for (const key of keys) await ad(["click", key.ref_id]);

  // Read ONLY the display subtree: the keypad has a button literally named "5".
  const after = await ad(["snapshot", "--app", "Calculator"]);
  const field = findNode(after.data.tree, (n) => n.name === "Edit field");
  const display = field
    ? [...walk(field)]
        .flatMap((n) => [n.value, n === field ? null : n.name])
        .filter((t) => t !== undefined && t !== null && t !== "")
        .map(String)
    : [];
  results.calculatorDisplay = display;
  const shown = display.join(" ").replace(BIDI_MARKS, "").trim();
  check("Calculator: display reads 5 after 2 + 3 = (headless clicks, fresh snapshot)", /(^|\s)5$/.test(shown), shown);
}

async function focusScenario(results) {
  // Does launching take focus, and do headless actions leave the foreground app alone?
  const before = frontmostApp();
  await launchFresh("Calculator");
  const afterLaunch = frontmostApp();
  if (afterLaunch !== before) {
    // Give focus back to the user's app so the click below acts on a background window.
    execFileSync("open", ["-a", before]);
    await new Promise((resolve) => setTimeout(resolve, 800));
  }
  const snap = await ad(["snapshot", "-i", "--app", "Calculator"]);
  const nine = findNode(snap.data.tree, (n) => n.ref_id && n.name === "9");
  const beforeAction = frontmostApp();
  if (nine) await ad(["click", nine.ref_id]);
  const afterAction = frontmostApp();
  results.focus = { before, afterLaunch, beforeAction, afterAction };
  check(
    "Focus: headless click on a background app does not change the frontmost app",
    nine && beforeAction === afterAction && afterAction !== "Calculator",
    `launch: ${before} -> ${afterLaunch}; click: ${beforeAction} -> ${afterAction}`,
  );
}

async function latencyScenario(results) {
  const sample = async (label, args) => {
    await ad(args); // warm-up
    const ms = [];
    for (let i = 0; i < SAMPLES; i++) ms.push((await timed(() => ad(args))).ms);
    results.latencyDetail[label] = stats(ms);
  };

  await sample("version (process start only)", ["version"]);

  await launchFresh("TextEdit", [`--arg=${tempFile("latency.txt", "hello")}`]);
  await sample("snapshot -i TextEdit document", ["snapshot", "-i", "--app", "TextEdit"]);
  await closeLaunchedApps();

  await launchFresh("Calculator");
  await sample("snapshot -i (full interactive tree)", ["snapshot", "-i", "--app", "Calculator"]);
  await sample("snapshot --skeleton -i", ["snapshot", "--skeleton", "-i", "--app", "Calculator"]);
  await sample("find button by name", ["find", "--app", "Calculator", "--role", "button", "--name", "7"]);
  const snap = await ad(["snapshot", "-i", "--app", "Calculator"]);
  const seven = findNode(snap.data.tree, (n) => n.ref_id && n.name === "7");
  if (seven) {
    await sample("click ref", ["click", seven.ref_id]);
    await sample("get ref title", ["get", seven.ref_id, "--property", "title"]);
  }
}

// ---------------------------------------------------------------------------------------------
// Main

const results = {
  spike: "G-S01",
  agentDesktop: (await ad(["version"])).data,
  os: { platform: platform(), release: release(), arch: arch() },
  node: process.version,
  startedAt: new Date().toISOString(),
  firstSnapshotAfterLaunchMs: {},
  latencyDetail: {},
  discover: {},
};

const status = await ad(["status"]);
results.permissions = Object.fromEntries(Object.entries(status.data.permissions).map(([k, v]) => [k, v.state]));
const permitted = results.permissions.accessibility === "granted";
check("Accessibility permission granted to the launching app", permitted, results.permissions.accessibility);

const scenarios = DISCOVER
  ? { TextEdit: textEditScenario, Calculator: calculatorScenario }
  : { TextEdit: textEditScenario, Calculator: calculatorScenario, focus: focusScenario, latency: latencyScenario };

if (permitted) {
  for (const [name, scenario] of Object.entries(scenarios)) {
    try {
      await scenario(results);
    } catch (error) {
      check(`${name}: scenario completed without error`, false, error.message);
    } finally {
      await closeLaunchedApps();
    }
  }
} else {
  console.error("\nGrant Accessibility to the app that runs this script (see README), then re-run.");
}
for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });

results.checks = checks;
results.latencyMs = Object.fromEntries(Object.entries(timings).map(([cmd, ms]) => [cmd, stats(ms)]));
results.passed = checks.filter((c) => c.ok).length;
results.failed = checks.length - results.passed;

mkdirSync(join(HERE, "results"), { recursive: true });
const out = join(HERE, "results", `${platform()}${DISCOVER ? "-discover" : ""}.json`);
writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`);
console.log(`\n${results.passed} passed, ${results.failed} failed -> ${out}`);
process.exitCode = results.failed ? 1 : 0;
