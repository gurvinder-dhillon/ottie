// SPDX-License-Identifier: Apache-2.0
// The Java agent's end-to-end tests (PH2-T10, from the G-S07 spike): launch the Swing fixture with the agent,
// drive it over the agent's socket, and record every check in a JSON result. Runs in CI only (ubuntu under
// Xvfb; Windows by hand): nothing Java runs on a developer's Mac. Node built-ins only.
//
//   node scripts/test-agent.mjs --java <path to java> --label temurin-17 [--out results/x.json] [--evidence dir]
//   node scripts/test-agent.mjs --launcher <jpackage launcher> --label jpackage [--expect-start-failure java.instrument]

import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { clearTimeout, setTimeout } from "node:timers";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const agentJar = resolve(args.agent ?? join(here, "..", "dist", "ottie-java-agent.jar"));
const appJar = resolve(args.app ?? join(here, "..", "..", "..", "fixtures", "java-swing", "dist", "swing-fixture.jar"));
const label = args.label ?? "local";
const out = args.out ? resolve(args.out) : null;
const evidence = args.evidence ? resolve(args.evidence) : null;

const results = {
  suite: "provider-java agent (PH2-T10)",
  label,
  platform: process.platform,
  startedAt: new Date().toISOString(),
  java: null,
  checks: [],
  timingsMs: {},
  notes: [],
};
const check = (name, ok, detail) => {
  results.checks.push(detail === undefined ? { name, ok: Boolean(ok) } : { name, ok: Boolean(ok), detail });
  console.log(
    `${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`,
  );
};

const SECRET = `s3cr3t-${randomBytes(6).toString("hex")}`;

try {
  if (args.launcher && args["expect-start-failure"]) {
    await expectStartFailure(args.launcher, args["expect-start-failure"]);
  } else {
    await mainScenario();
    if (!args.launcher) {
      await mutationScenarios();
      await refusalScenario("non-loopback address", "connect=10.0.0.1:9", true, /refusing non-loopback address/);
      await refusalScenario("missing token", null, false, /OTTIE_JAVA_AGENT_TOKEN is not set/);
      await wrongTokenScenario();
    }
  }
} catch (e) {
  check("harness completed without an unexpected error", false, String(e?.stack ?? e));
}

results.finishedAt = new Date().toISOString();
const passed = results.checks.every((c) => c.ok);
results.passed = passed;
const json = JSON.stringify(results, null, 2);
if (json.includes(SECRET)) {
  console.log("FAIL the result itself contains the secret; not written");
  process.exitCode = 1;
} else {
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, json + "\n");
  }
  console.log(`\n${label}: ${results.checks.filter((c) => c.ok).length}/${results.checks.length} checks passed`);
  process.exitCode = passed ? 0 : 1;
}

// ------------------------------------------------------------------ scenarios

async function mainScenario() {
  // Baseline: what the JVM and toolkit write on their own (for example a font cache), without the agent.
  const baseline = await launch({ withAgent: false, expectHello: false });
  await sleep(5000);
  await baseline.stop();
  results.notes.push(`Files the app writes without the agent: ${JSON.stringify(baseline.writtenFiles)}`);

  const session = await launch({ withAgent: true });
  try {
    const hello = await session.hello;
    results.java = hello.java;
    check("agent connects over loopback, presents the one-time token and speaks protocol 1", hello.protocol === 1, {
      protocol: hello.protocol,
      agent: hello.agent,
      java: hello.java.version,
      vendor: hello.java.vendor,
      arch: hello.java.arch,
    });

    const main = await waitForWindow(session.rpc, (w) => w.title === "Ottie Swing Fixture", 30000);
    check("the app's main window is listed", Boolean(main), main?.title);

    let t = Date.now();
    let tree = await session.rpc("snapshot", { window: main.id });
    results.timingsMs.snapshot = Date.now() - t;
    results.nodeCount = count(tree);
    const invoice = find(tree, (n) => n.componentName === "invoiceNumber");
    check(
      "the snapshot has role, accessible name, getName() and class for a text field",
      invoice?.role === "text" &&
        invoice?.name === "Invoice number" &&
        invoice?.className === "javax.swing.JTextField" &&
        Boolean(invoice?.bounds),
      pick(invoice, ["role", "name", "componentName", "className", "bounds"]),
    );

    t = Date.now();
    const filled = await session.rpc("fill", { ref: invoice.ref, text: "INV-7" });
    results.timingsMs.fill = Date.now() - t;
    await session.rpc("fill", { ref: find(tree, (n) => n.componentName === "amount").ref, text: "12.50" });
    const secretField = find(tree, (n) => n.componentName === "apiSecret");
    await session.rpc("fill", { ref: secretField.ref, text: SECRET });
    const readInvoice = await session.rpc("read", { ref: invoice.ref });
    check("fill sets text through the accessibility API, with no OS input", readInvoice.value === "INV-7", {
      via: filled.via,
      value: readInvoice.value,
    });

    const readSecret = await session.rpc("read", { ref: secretField.ref });
    tree = await session.rpc("snapshot", { window: main.id });
    check(
      "a password field's text is never returned",
      readSecret.masked === true && readSecret.value === null && !JSON.stringify(tree).includes(SECRET),
      pick(readSecret, ["role", "masked", "value"]),
    );

    const chosen = await session.rpc("choose", {
      ref: find(tree, (n) => n.componentName === "currency").ref,
      option: "USD",
    });
    const urgentRef = find(tree, (n) => n.componentName === "urgent").ref;
    await session.rpc("click", { ref: urgentRef });
    const urgent = await session.rpc("read", { ref: urgentRef });
    check(
      "choose picks a combo box option, and click checks a check box",
      chosen.via === "JComboBox" && urgent.states.includes("checked"),
      {
        via: chosen.via,
        urgentStates: urgent.states,
      },
    );
    const noOption = await session
      .rpc("choose", { ref: find(tree, (n) => n.componentName === "currency").ref, option: "JPY" })
      .then(
        () => null,
        (e) => e.code,
      );
    check("choosing a missing option fails with NO_OPTION", noOption === "NO_OPTION", noOption);

    t = Date.now();
    const clicked = await session.rpc("click", { ref: find(tree, (n) => n.componentName === "submit").ref });
    results.timingsMs.click = Date.now() - t;
    const status = await session.rpc("read", { ref: find(tree, (n) => n.componentName === "status").ref });
    check(
      "click presses the button and the result can be read",
      status.name === "Submitted INV-7 for 12.50 USD (urgent)",
      {
        via: clicked.via,
        status: status.name,
      },
    );

    // A ref to a replaced component is stale, even though its path still resolves.
    await session.rpc("click", { ref: find(tree, (n) => n.componentName === "reload").ref });
    const stale = await session.rpc("fill", { ref: invoice.ref, text: "x" }).then(
      () => null,
      (e) => e.code,
    );
    const fresh = find(await session.rpc("snapshot", { window: main.id }), (n) => n.componentName === "invoiceNumber");
    check(
      "a ref to a replaced component fails with STALE_REF, and the new one has a new ref",
      stale === "STALE_REF" && fresh && fresh.ref !== invoice.ref,
      {
        stale,
        before: invoice.ref,
        after: fresh?.ref,
      },
    );

    // Table: cells are accessible children; the Status column has a custom renderer.
    const table = find(tree, (n) => n.componentName === "invoices");
    const cell = find(table, (n) => n.name === "INV-2" && n.ref !== table.ref);
    const rendered = find(table, (n) => n.name === "● OVERDUE");
    check("a custom-rendered table cell has the renderer's text as its name", Boolean(rendered), rendered?.name);
    let selected = false;
    let selectDetail;
    if (cell) {
      const r = await session.rpc("select", { ref: cell.ref });
      const label = await readByName(session.rpc, main.id, "selection");
      selected = label === "Selected INV-2";
      selectDetail = { via: r.via, selection: label };
    }
    check("select picks a table row", selected, selectDetail ?? "no INV-2 cell found");

    // Tree: expand a collapsed branch, then select a node inside it.
    tree = await session.rpc("snapshot", { window: main.id });
    const receivable = find(tree, (n) => n.name === "Receivable");
    const collapsed = Boolean(receivable?.states?.includes("expandable")) && !receivable?.states?.includes("expanded");
    let expanded = false;
    let treeDetail = { receivableStates: receivable?.states };
    if (receivable) {
      const r = await session.rpc("expand", { ref: receivable.ref });
      tree = await session.rpc("snapshot", { window: main.id });
      const globex = find(
        find(tree, (n) => n.componentName === "accounts"),
        (n) => n.name === "Globex",
      );
      expanded = Boolean(globex);
      treeDetail = { ...treeDetail, expandVia: r.via, globexFound: expanded };
      if (globex) {
        const s = await session.rpc("select", { ref: globex.ref });
        const label = await readByName(session.rpc, main.id, "selection");
        treeDetail = { ...treeDetail, selectVia: s.via, selection: label };
      }
    }
    check("expand opens a collapsed tree node", collapsed && expanded, treeDetail);
    check("select picks a tree node", treeDetail.selection === "Selected node Globex", treeDetail.selection);

    // Tabs: page tabs are children of the tabbed pane, selected through it.
    tree = await session.rpc("snapshot", { window: main.id });
    const historyTab = find(
      find(tree, (n) => n.componentName === "details"),
      (n) => n.role === "page tab" && n.name === "History",
    );
    let tabDetail = "no History tab";
    let tabOk = false;
    if (historyTab) {
      const r = await session.rpc("select", { ref: historyTab.ref });
      tree = await session.rpc("snapshot", { window: main.id });
      const historyText = find(tree, (n) => n.componentName === "historyText");
      tabOk = Boolean(historyText?.states?.includes("showing"));
      tabDetail = { via: r.via, historyShowing: tabOk };
    }
    check("select switches tabs", tabOk, tabDetail);

    // Menu: the item is reachable in the tree without opening the menu.
    const exportItem = find(tree, (n) => n.componentName === "export");
    if (exportItem) await session.rpc("click", { ref: exportItem.ref });
    const exported = await readByName(session.rpc, main.id, "status");
    check("click runs a menu item", exported === "Exported", { found: Boolean(exportItem), status: exported });

    // Modal dialog: the click must return while the dialog is open (no frozen event thread).
    t = Date.now();
    await session.rpc("click", { ref: find(tree, (n) => n.componentName === "confirm").ref });
    results.timingsMs.clickOpeningModal = Date.now() - t;
    const dialog = await session.rpc("wait", { title: "Confirm submission", timeoutMs: 10000 }).catch(() => null);
    check(
      "a click that opens a modal dialog returns, and the dialog is listed",
      Boolean(dialog?.modal),
      dialog && pick(dialog, ["title", "modal"]),
    );
    if (dialog) {
      const dtree = await session.rpc("snapshot", { window: dialog.id });
      await session.rpc("click", { ref: find(dtree, (n) => n.componentName === "ok").ref });
      const gone = await session.rpc("wait", { gone: dialog.id, timeoutMs: 10000 }).then(
        (r) => r.gone === true,
        () => false,
      );
      const statusAfter = await readByName(session.rpc, main.id, "status");
      check("the dialog's button closes it and the app continues", gone && statusAfter === "Confirmed", {
        dialogClosed: gone,
        status: statusAfter,
      });
    }

    // Screenshot: painted by the app itself, so only its own pixels.
    t = Date.now();
    const shot = await session.rpc("screenshot", { window: main.id });
    results.timingsMs.screenshot = Date.now() - t;
    const png = Buffer.from(shot.png, "base64");
    const isPng = png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const size = isPng ? { width: png.readUInt32BE(16), height: png.readUInt32BE(20) } : null;
    check(
      "screenshot paints the app's own window to a PNG",
      isPng && size.width === main.bounds.width && size.height === main.bounds.height,
      { size, window: main.bounds && pick(main.bounds, ["width", "height"]), bytes: png.length },
    );
    if (evidence && isPng) {
      mkdirSync(evidence, { recursive: true });
      writeFileSync(join(evidence, `${label}-main-window.png`), png);
    }

    const bad = await session.rpc("read", { ref: "999/0" }).then(
      () => null,
      (e) => ({ code: e.code, message: e.message }),
    );
    check("a ref to a closed window fails with NO_WINDOW", bad?.code === "NO_WINDOW", bad);
    const malformed = await session.rpc("read", { ref: "a/b" }).then(
      () => null,
      (e) => e.code,
    );
    const unknown = await session.rpc("nope").then(
      () => null,
      (e) => e.code,
    );
    const timeout = await session.rpc("wait", { title: "No such window", timeoutMs: 300 }).then(
      () => null,
      (e) => e.code,
    );
    check(
      "bad requests fail with stable codes",
      malformed === "BAD_REQUEST" && unknown === "BAD_REQUEST" && timeout === "TIMEOUT",
      { malformed, unknown, timeout },
    );
  } finally {
    await session.stop();
  }
  const output = session.output();
  check("the app's output never contains the secret", !output.includes(SECRET));
  check(
    "the agent logs only fixed messages (no field values)",
    !/INV-7|12\.50/.test(output),
    output.split("\n").filter((l) => l.includes("ottie-java-agent")),
  );
  const extra = session.writtenFiles.filter((f) => !baseline.writtenFiles.includes(f));
  check(
    "the agent writes nothing to the app's working folder or home (beyond what the app writes without it)",
    extra.length === 0,
    extra,
  );
}

/** Each mutation mode starts, and its change is visible in the tree (the healing tests build on these). */
async function mutationScenarios() {
  const expect = {
    "renamed-labels": (tree) =>
      find(tree, (n) => n.componentName === "invoiceNumber")?.name === "Invoice no." &&
      Boolean(find(tree, (n) => n.name === "Send Invoice")),
    "renamed-components": (tree) =>
      Boolean(find(tree, (n) => n.componentName === "invoiceNo")) &&
      !find(tree, (n) => n.componentName === "invoiceNumber"),
    "moved-fields": (tree) => {
      const order = [];
      (function walk(n) {
        if (n.componentName === "amount" || n.componentName === "invoiceNumber") order.push(n.componentName);
        for (const c of n.children ?? []) walk(c);
      })(tree);
      return order.join(",") === "amount,invoiceNumber";
    },
  };
  for (const [mode, ok] of Object.entries(expect)) {
    const session = await launch({ withAgent: true, appArgs: [`--mutation=${mode}`] });
    try {
      await session.hello;
      const main = await waitForWindow(session.rpc, (w) => w.title === "Ottie Swing Fixture", 30000);
      const tree = await session.rpc("snapshot", { window: main.id });
      check(`mutation mode ${mode} changes the tree as described`, ok(tree));
    } finally {
      await session.stop();
    }
  }
}

/** The agent refuses to start or stays idle, and the app keeps running regardless. */
async function refusalScenario(name, agentArgs, withToken, expectedLog) {
  const session = await launch({ withAgent: true, agentArgs, withToken, expectHello: false });
  try {
    await sleep(4000);
    const alive = session.alive();
    const output = session.output();
    check(
      `${name}: the agent does not connect, says why, and the app keeps running`,
      alive && !session.connected() && expectedLog.test(output),
      {
        alive,
        connected: session.connected(),
        log: output.split("\n").filter((l) => l.includes("ottie-java-agent")),
      },
    );
  } finally {
    await session.stop();
  }
}

/** Ottie rejects an agent that presents the wrong token, and the app keeps running. */
async function wrongTokenScenario() {
  const session = await launch({ withAgent: true, tokenOverride: "wrong-token", expectHello: false });
  try {
    await sleep(4000);
    check(
      "wrong token: Ottie refuses the connection and the app keeps running",
      session.rejected() && !session.connected() && session.alive(),
      {
        rejected: session.rejected(),
        alive: session.alive(),
      },
    );
  } finally {
    await session.stop();
  }
}

/** A runtime without java.instrument cannot load any agent: the JVM refuses to start. Recorded as a finding. */
async function expectStartFailure(launcher, expected) {
  const session = await launch({ withAgent: true, expectHello: false });
  const exited = await waitFor(async () => !session.alive(), 20000);
  const output = session.output();
  check(`the launcher fails to start with the agent and reports ${expected}`, exited && output.includes(expected), {
    exited,
    exitCode: session.exitCode(),
    firstLines: output.split("\n").slice(0, 4),
  });
  results.notes.push(
    `A runtime without ${expected} rejects -javaagent at startup; the driver must detect this (PH2-T11).`,
  );
  await session.stop();
}

// ------------------------------------------------------------------ launching and RPC

async function launch({ withAgent, agentArgs, withToken = true, tokenOverride, expectHello = true, appArgs = [] }) {
  const work = mkdtempSync(join(tmpdir(), "ottie-g-s07-"));
  const home = join(work, "home");
  const cwd = join(work, "cwd");
  mkdirSync(home);
  mkdirSync(cwd);
  const token = randomBytes(24).toString("hex");
  let connected = false;
  let rejected = false;
  let socketRef = null;
  let helloResolve;
  let helloReject;
  const hello = new Promise((res, rej) => {
    helloResolve = res;
    helloReject = rej;
  });
  hello.catch(() => {});
  const pending = new Map();
  let nextId = 1;

  const server = createServer((socket) => {
    let buf = "";
    let authed = false;
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (!authed) {
          const a = Buffer.from(String(msg.token ?? ""));
          const b = Buffer.from(token);
          if (msg.type !== "hello" || a.length !== b.length || !timingSafeEqual(a, b)) {
            rejected = true;
            socket.destroy();
            return;
          }
          authed = true;
          connected = true;
          socketRef = socket;
          helloResolve(msg);
          continue;
        }
        const p = pending.get(msg.id);
        if (p) {
          pending.delete(msg.id);
          if (msg.error) p.reject(Object.assign(new Error(msg.error.message), { code: msg.error.code }));
          else p.resolve(msg.result);
        }
      }
    });
    socket.on("error", () => {});
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  const agentArg = `-javaagent:${agentJar}=${agentArgs ?? `connect=127.0.0.1:${port}`}`;
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_CONFIG_HOME: join(home, ".config"),
  };
  delete env.JAVA_TOOL_OPTIONS;
  delete env.OTTIE_JAVA_AGENT_TOKEN;
  if (withToken) env.OTTIE_JAVA_AGENT_TOKEN = tokenOverride ?? token;
  let cmd;
  let cmdArgs;
  if (args.launcher) {
    cmd = resolve(args.launcher);
    cmdArgs = [];
    if (withAgent) env.JAVA_TOOL_OPTIONS = agentArg;
  } else {
    cmd = args.java ?? "java";
    cmdArgs = [...(withAgent ? [agentArg] : []), "-jar", appJar, ...appArgs];
  }
  const child = spawn(cmd, cmdArgs, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  let exitCode = null;
  let alive = true;
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  child.on("exit", (code) => {
    alive = false;
    exitCode = code;
    helloReject(new Error(`the app exited (code ${code}) before the agent connected:\n${output}`));
  });
  child.on("error", (e) => {
    alive = false;
    helloReject(e);
  });

  const helloTimeout = expectHello
    ? setTimeout(() => helloReject(new Error(`no hello from the agent within 30 s:\n${output}`)), 30000)
    : null;
  hello.finally(() => helloTimeout && clearTimeout(helloTimeout)).catch(() => {});

  const rpc = (method, params = {}) =>
    new Promise((res, rej) => {
      if (!socketRef) return rej(new Error("the agent is not connected"));
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`${method} timed out`));
      }, 20000);
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          res(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          rej(e);
        },
      });
      socketRef.write(JSON.stringify({ id, method, params }) + "\n");
    });

  const session = {
    hello,
    rpc,
    connected: () => connected,
    rejected: () => rejected,
    alive: () => alive,
    exitCode: () => exitCode,
    output: () => output,
    writtenFiles: [],
    async stop() {
      if (alive) {
        child.kill("SIGKILL");
        await waitFor(async () => !alive, 5000);
      }
      socketRef?.destroy();
      await new Promise((r) => server.close(r));
      session.writtenFiles = [...listFiles(cwd), ...listFiles(home)].map((f) => relative(work, f));
      rmSync(work, { recursive: true, force: true });
    },
  };
  return session;
}

// ------------------------------------------------------------------ helpers

async function waitForWindow(rpc, predicate, timeoutMs) {
  let found = null;
  await waitFor(async () => {
    found = (await rpc("windows")).find(predicate) ?? null;
    return Boolean(found);
  }, timeoutMs);
  return found;
}

async function readByName(rpc, windowId, componentName) {
  const tree = await rpc("snapshot", { window: windowId });
  return find(tree, (n) => n.componentName === componentName)?.name ?? null;
}

async function waitFor(fn, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(200);
  }
  return false;
}

function find(node, predicate) {
  if (!node) return null;
  if (predicate(node)) return node;
  for (const c of node.children ?? []) {
    const f = find(c, predicate);
    if (f) return f;
  }
  return null;
}

function count(node) {
  return 1 + (node.children ?? []).reduce((n, c) => n + count(c), 0);
}

function pick(obj, keys) {
  if (!obj) return null;
  return Object.fromEntries(keys.map((k) => [k, obj[k]]));
}

function listFiles(dir) {
  const outList = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) outList.push(...listFiles(p));
    else outList.push(p);
  }
  return outList;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      const key = argv[i].slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) o[key] = true;
      else {
        o[key] = next;
        i++;
      }
    }
  }
  return o;
}
