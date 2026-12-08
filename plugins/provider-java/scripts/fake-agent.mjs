// SPDX-License-Identifier: Apache-2.0
// A stand-in for a Java app with the Ottie agent loaded, for the driver's unit tests and an in-process TCK run on any
// machine without Java. The driver starts it as a "native launcher": it reads the agent argument from
// JAVA_TOOL_OPTIONS, as a JVM would, connects to the driver and speaks protocol 1 over a small fixed window.
//
// FAKE_AGENT_MODE: "ok" (default) | "instrument" (exits as a runtime without java.instrument) | "protocol-2"
//   | "wrong-token" | "silent" (never connects)

import { connect } from "node:net";
import { clearInterval, setInterval } from "node:timers";
import { solidPng } from "@ottie-ai/imaging";

const mode = process.env.FAKE_AGENT_MODE ?? "ok";
const keepAlive = setInterval(() => {}, 1 << 30);

if (mode === "instrument") {
  process.stderr.write(
    "Error occurred during initialization of VM\nCould not find agent library instrument on the library path\nModule java.instrument may be missing from runtime image.\n",
  );
  process.exit(1);
}
if (mode === "silent") {
  // a JVM that ignores the agent: the driver must time out and kill it
} else {
  const opts = process.env.JAVA_TOOL_OPTIONS ?? "";
  const match = /connect=127\.0\.0\.1:(\d+)/.exec(opts);
  if (!match) {
    process.stderr.write("[ottie-java-agent] not started: missing agent argument\n");
  } else {
    start(Number(match[1]));
  }
}

function start(port) {
  const values = { invoiceNumber: "", apiSecret: "" };
  let invoiceIdentity = "a1";
  let status = "Ready";
  let urgent = false;
  let currency = "EUR";
  let receivedSecret = false;
  let dialogOpen = false;

  const node = (path, id, role, extra = {}) => ({
    ref: `${path}#${id}`,
    role,
    states: ["enabled", "visible", "showing"],
    ...extra,
  });
  const main = () => ({
    ...node("1", "f0", "frame", { name: "Fake Swing App", className: "javax.swing.JFrame" }),
    bounds: { x: 100, y: 50, width: 400, height: 300 },
    window: {
      id: 1,
      title: "Fake Swing App",
      modal: false,
      focused: !dialogOpen,
      bounds: { x: 100, y: 50, width: 400, height: 300 },
    },
    children: [
      node("1/0", invoiceIdentity, "text", {
        name: "Invoice number",
        componentName: "invoiceNumber",
        className: "javax.swing.JTextField",
        value: values.invoiceNumber,
        editable: true,
        bounds: { x: 110, y: 60, width: 200, height: 20 },
      }),
      node("1/1", "b2", "password text", {
        name: "API secret",
        componentName: "apiSecret",
        className: "javax.swing.JPasswordField",
        value: null,
        masked: true,
        editable: true,
        bounds: { x: 110, y: 90, width: 200, height: 20 },
      }),
      node("1/2", "c3", "push button", {
        name: "Submit Invoice",
        componentName: "submit",
        actions: ["click"],
        bounds: { x: 110, y: 120, width: 120, height: 24 },
      }),
      node("1/3", "d4", "check box", {
        name: "Urgent",
        componentName: "urgent",
        states: ["enabled", "showing", ...(urgent ? ["checked"] : [])],
        actions: ["click"],
      }),
      node("1/4", "e5", "combo box", { name: "Currency", componentName: "currency", value: currency }),
      node("1/5", "f6", "label", { name: status, componentName: "status" }),
      node("1/6", "a7", "push button", { name: "Reload form", componentName: "reload", actions: ["click"] }),
      node("1/7", "b8", "push button", { name: "Confirm…", componentName: "confirm", actions: ["click"] }),
      {
        ...node("1/8", "c9", "table", { name: "Invoices", componentName: "invoices" }),
        children: [node("1/8/0", "d0", "label", { name: "INV-1" }), node("1/8/1", "d1", "label", { name: "INV-2" })],
      },
    ],
  });
  const dialog = () => ({
    ...node("2", "90", "dialog", { name: "Confirm submission", className: "javax.swing.JDialog" }),
    bounds: { x: 150, y: 100, width: 200, height: 100 },
    window: {
      id: 2,
      title: "Confirm submission",
      modal: true,
      focused: true,
      bounds: { x: 150, y: 100, width: 200, height: 100 },
    },
    children: [node("2/0", "91", "push button", { name: "OK", componentName: "ok", actions: ["click"] })],
  });
  const windows = () => [main().window, ...(dialogOpen ? [dialog().window] : [])];
  const resolve = (ref) => {
    const [path, id] = ref.split("#");
    const root = path.startsWith("2") ? (dialogOpen ? dialog() : null) : main();
    if (!root) throw Object.assign(new Error(`no visible window with id 2`), { code: "NO_WINDOW" });
    let cur = root;
    for (const i of path.split("/").slice(1)) {
      cur = cur.children?.[Number(i)];
      if (!cur) throw Object.assign(new Error(`stale ref ${ref}`), { code: "STALE_REF" });
    }
    if (id !== undefined && cur.ref.split("#")[1] !== id)
      throw Object.assign(new Error(`stale ref ${ref}: the element was replaced`), { code: "STALE_REF" });
    return cur;
  };
  const strip = (n) => {
    const { children: _c, window: _w, ...rest } = n;
    void _c;
    void _w;
    return rest;
  };

  const methods = {
    windows: () => windows(),
    snapshot: ({ window }) =>
      window === 2 && dialogOpen
        ? dialog()
        : window === 1
          ? main()
          : fail("NO_WINDOW", `no visible window with id ${window}`),
    read: ({ ref }) => strip(resolve(ref)),
    fill: ({ ref, text }) => {
      const n = resolve(ref);
      if (!n.editable) fail("NOT_EDITABLE", `element ${ref} is not editable`);
      if (n.componentName === "apiSecret") receivedSecret = text === process.env.FAKE_AGENT_EXPECT_SECRET;
      else values[n.componentName] = text;
      return { ok: true, via: "AccessibleEditableText" };
    },
    click: ({ ref }) => {
      const n = resolve(ref);
      if (!n.actions) fail("NO_ACTION", `element ${ref} has no accessible action`);
      if (n.componentName === "submit")
        status = `Submitted ${values.invoiceNumber} ${currency}${urgent ? " (urgent)" : ""}${receivedSecret ? " with the secret" : ""}`;
      if (n.componentName === "urgent") urgent = !urgent;
      if (n.componentName === "reload") invoiceIdentity = invoiceIdentity === "a1" ? "a2" : "a1";
      if (n.componentName === "confirm") dialogOpen = true;
      if (n.componentName === "ok") {
        dialogOpen = false;
        status = "Confirmed";
      }
      return { ok: true, via: "AccessibleAction:click" };
    },
    select: ({ ref }) => {
      const n = resolve(ref);
      status = `Selected ${n.name}`;
      return { ok: true, via: "AccessibleSelection" };
    },
    choose: ({ ref, option }) => {
      resolve(ref);
      if (!["EUR", "USD", "GBP"].includes(option)) fail("NO_OPTION", `no option named ${option}`);
      currency = option;
      return { ok: true, via: "JComboBox" };
    },
    expand: () => ({ ok: true, via: "AccessibleAction" }),
    screenshot: ({ window }) => {
      const w = windows().find((x) => x.id === window) ?? fail("NO_WINDOW", `no visible window with id ${window}`);
      return { png: Buffer.from(solidPng(w.bounds.width, w.bounds.height, "#ffffff")).toString("base64") };
    },
  };
  function fail(code, message) {
    throw Object.assign(new Error(message), { code });
  }

  const socket = connect(port, "127.0.0.1", () => {
    const token = mode === "wrong-token" ? "nope" : process.env.OTTIE_JAVA_AGENT_TOKEN;
    const protocol = mode === "protocol-2" ? 2 : 1;
    socket.write(
      JSON.stringify({
        type: "hello",
        token,
        agent: "fake",
        protocol,
        pid: String(process.pid),
        java: { version: "fake-1.0", vendor: "Test", arch: "none" },
      }) + "\n",
    );
  });
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      const req = JSON.parse(line);
      let reply;
      try {
        const fn = methods[req.method] ?? (() => fail("BAD_REQUEST", `unknown method ${req.method}`));
        reply = { id: req.id, result: fn(req.params ?? {}) };
      } catch (e) {
        reply = { id: req.id, error: { code: e.code ?? "INTERNAL", message: e.message } };
      }
      socket.write(JSON.stringify(reply) + "\n");
    }
  });
  socket.on("close", () => {
    clearInterval(keepAlive);
    process.exit(0);
  });
  socket.on("error", () => process.exit(0));
}
