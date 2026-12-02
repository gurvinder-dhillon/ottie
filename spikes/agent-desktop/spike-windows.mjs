// G-S01 spike, Windows half: agent-desktop on Windows (UI Automation), driven from Node.
//
// Runs once, in a single budgeted GitHub Actions job on windows-latest (see AGENTS.md, CI budget), so it
// never stops early: every scenario records what it saw, and failures are captured rather than thrown.
// The workflow starts fixtures/winforms.ps1 first ("Taskwright Fixture" window). Notepad is launched here.
// Windows are always targeted by id, never by app name, so nothing else on the runner is touched.
//
// Usage (Windows only): node spike-windows.mjs

import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { ad, baseResults, check, finish, findNode, HERE, stats, timed, trimTree, walk } from "./lib.mjs";

const FIXTURE_TITLE = "Taskwright Fixture";
const TEXT_ROLE = /text ?area|textbox|text_area|textfield|edit|document/i;
const SAMPLES = 10;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const results = { ...baseResults("G-S01 (Windows)"), latencyDetail: {}, trees: {}, diagnostics: {} };

async function capture(label, args) {
  const env = await ad(args, { allowFail: true });
  results.diagnostics[label] = env.ok ? env.data : { error: env.error };
  return env;
}

async function windows() {
  const env = await ad(["list-windows"], { allowFail: true });
  return env.ok ? env.data : [];
}

async function waitForWindow(predicate, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = (await windows()).find(predicate);
    if (match) return match;
    await sleep(500);
  }
  return null;
}

/** Text of a node and its descendants, without invisible bidi marks. */
const textOf = (node) =>
  [...walk(node)]
    .flatMap((n) => [n.name, n.value])
    .filter((t) => typeof t === "string" && t)
    .join(" | ")
    .replace(/[‎‏‪-‮]/g, "");

// ---------------------------------------------------------------------------------------------

async function notepadScenario() {
  const launched = await ad(["launch", "notepad.exe", "--no-attach"], { allowFail: true });
  results.diagnostics.notepadLaunch = launched.ok ? launched.data : { error: launched.error };
  let win = launched.ok ? launched.data?.window : null;
  win ??= await waitForWindow((w) => /notepad/i.test(`${w.app_name} ${w.title}`));
  check(
    "Notepad: launch reports a window",
    win,
    win ? `${win.app_name}: ${win.title}` : JSON.stringify(launched.error),
  );
  if (!win?.id) return;
  try {
    const { value: snap, ms } = await timed(() => ad(["snapshot", "-i", "--window-id", win.id]));
    results.diagnostics.notepadFirstSnapshotMs = ms;
    results.trees.notepad = trimTree(snap.data.tree);
    check("Notepad: snapshot returns refs", snap.data.ref_count > 0, `${snap.data.ref_count} refs`);
    const area = findNode(snap.data.tree, (n) => n.ref_id && TEXT_ROLE.test(n.role));
    check(
      "Notepad: text area found by role",
      area,
      area
        ? `${area.role} ${area.ref_id}`
        : "roles: " + [...new Set([...walk(snap.data.tree)].map((n) => n.role))].join(","),
    );
    if (!area) return;
    const text = `Taskwright spike ${Date.now()}`;
    const set = await ad(["set-value", area.ref_id, text], { allowFail: true });
    check("Notepad: set-value accepted (headless)", set.ok, set.ok ? "" : `${set.error?.code}: ${set.error?.message}`);
    const read = await ad(["get", area.ref_id, "--property", "value"], { allowFail: true });
    check(
      "Notepad: get returns the same text",
      read.data?.value === text,
      read.ok ? read.data?.value : read.error?.code,
    );
    const fresh = await ad(["snapshot", "-i", "--window-id", win.id], { allowFail: true });
    check("Notepad: fresh snapshot shows the new text", fresh.ok && textOf(fresh.data.tree).includes(text));
  } finally {
    await ad(["close-app", win.app_name || "Notepad", "--force"], { allowFail: true });
  }
}

async function fixtureScenario() {
  const win = await waitForWindow((w) => w.title === FIXTURE_TITLE, 30_000);
  check(
    "WinForms fixture: window found by title",
    win,
    win ? `${win.app_name} pid ${win.pid} id ${win.id}` : "not found",
  );
  if (!win) return;

  const { value: snap, ms } = await timed(() => ad(["snapshot", "-i", "--window-id", win.id]));
  results.diagnostics.fixtureFirstSnapshotMs = ms;
  results.trees.fixture = trimTree(snap.data.tree);
  check("WinForms fixture: snapshot returns refs", snap.data.ref_count > 0, `${snap.data.ref_count} refs`);

  const vendor = findNode(snap.data.tree, (n) => n.ref_id && n.name === "Vendor");
  const post = findNode(snap.data.tree, (n) => n.ref_id && /button/i.test(n.role) && n.name === "Post");
  const exit = findNode(snap.data.tree, (n) => n.ref_id && /button/i.test(n.role) && n.name === "Exit");
  check(
    "WinForms fixture: Vendor text box found by accessible name",
    vendor,
    vendor ? `${vendor.role} ${vendor.ref_id}` : "",
  );
  check("WinForms fixture: Post and Exit buttons found by role and name", post && exit);
  if (!vendor || !post) return;

  const set = await ad(["set-value", vendor.ref_id, "ACME"], { allowFail: true });
  check(
    "WinForms fixture: set-value on Vendor (headless)",
    set.ok,
    set.ok ? "" : `${set.error?.code}: ${set.error?.message}`,
  );
  const click = await ad(["click", post.ref_id], { allowFail: true });
  check(
    "WinForms fixture: click Post (headless)",
    click.ok,
    click.ok ? "" : `${click.error?.code}: ${click.error?.message}`,
  );
  const after = await ad(["snapshot", "--window-id", win.id], { allowFail: true });
  const shown = after.ok ? textOf(after.data.tree) : "";
  check(
    "WinForms fixture: status reads 'Posted: ACME' in a fresh snapshot",
    shown.includes("Posted: ACME"),
    shown.slice(0, 160),
  );

  const shot = await ad(["screenshot", "--window-id", win.id, join(HERE, "results", "win32-fixture.png")], {
    allowFail: true,
  });
  results.diagnostics.screenshot = shot.ok ? "results/win32-fixture.png" : shot.error;

  // Latency on the fixture: 10 samples each after one warm-up.
  const sample = async (label, args) => {
    await ad(args, { allowFail: true });
    const ms = [];
    for (let i = 0; i < SAMPLES; i++) ms.push((await timed(() => ad(args, { allowFail: true }))).ms);
    results.latencyDetail[label] = stats(ms);
  };
  await sample("version (process start only)", ["version"]);
  await sample("snapshot -i (fixture window)", ["snapshot", "-i", "--window-id", win.id]);
  await sample("click ref (Post)", ["click", post.ref_id]);
  await sample("get ref value (Vendor)", ["get", vendor.ref_id, "--property", "value"]);

  if (exit) {
    await ad(["click", exit.ref_id], { allowFail: true });
    const gone = !(await waitForWindow((w) => w.id === win.id, 5_000));
    check("WinForms fixture: Exit button closes the window", gone);
  }
}

// ---------------------------------------------------------------------------------------------

results.agentDesktop = (await ad(["version"], { allowFail: true })).data;
await capture("status", ["status"]);
results.diagnostics.windowsBefore = (await windows()).map(({ app_name, title, pid, accessible, visible }) => ({
  app_name,
  title,
  pid,
  accessible,
  visible,
}));
try {
  results.diagnostics.osBuild = execFileSync("cmd", ["/c", "ver"], { encoding: "utf8" }).trim();
} catch {
  results.diagnostics.osBuild = "unknown";
}

for (const [name, scenario] of Object.entries({ notepad: notepadScenario, fixture: fixtureScenario })) {
  try {
    await scenario();
  } catch (error) {
    check(`${name}: scenario completed without error`, false, error.message);
  }
}
finish(results, "win32");
