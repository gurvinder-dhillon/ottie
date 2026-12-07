// SPDX-License-Identifier: Apache-2.0
// G-S07 spike: the Ottie Java agent. Loaded into an app Ottie launches, with
//
//   -javaagent:ottie-java-agent.jar=connect=127.0.0.1:<port>      (or the same in JAVA_TOOL_OPTIONS)
//   OTTIE_JAVA_AGENT_TOKEN=<one-time token>                       (environment, so it is not in the process list)
//
// The app never listens on a socket: the agent connects out to Ottie on the loopback interface, presents the
// token, then answers newline-delimited JSON requests. It refuses any non-loopback address, writes nothing to
// disk, logs no field values, and never stops the app from starting: every failure is caught and reported.
package dev.ottie.javaagent;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.lang.instrument.Instrumentation;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import javax.accessibility.Accessible;
import java.awt.Window;

public final class Agent {
  private Agent() {}

  static final String VERSION = "0.0.0";
  /** The agent protocol version, sent in the hello. The driver refuses an agent it does not support. */
  static final int PROTOCOL = 1;
  private static final String LOG = "[ottie-java-agent] ";

  public static void premain(String args, Instrumentation inst) {
    start(args);
  }

  public static void agentmain(String args, Instrumentation inst) {
    start(args);
  }

  private static void start(String args) {
    try {
      final InetSocketAddress target = parseTarget(args);
      final String token = System.getenv("OTTIE_JAVA_AGENT_TOKEN");
      if (token == null || token.isEmpty()) {
        System.err.println(LOG + "OTTIE_JAVA_AGENT_TOKEN is not set; the agent stays idle");
        return;
      }
      Thread t =
          new Thread(
              new Runnable() {
                public void run() {
                  serve(target, token);
                }
              },
              "ottie-java-agent");
      t.setDaemon(true); // never keeps the app alive
      t.start();
    } catch (Throwable e) {
      System.err.println(LOG + "not started: " + e.getClass().getSimpleName() + ": " + e.getMessage());
    }
  }

  /** "connect=127.0.0.1:1234". Only literal loopback addresses are accepted, so no name lookup happens. */
  static InetSocketAddress parseTarget(String args) throws IOException {
    if (args == null) throw new IllegalArgumentException("missing agent argument connect=127.0.0.1:<port>");
    String connect = null;
    for (String part : args.split(",")) {
      if (part.startsWith("connect=")) connect = part.substring("connect=".length());
    }
    if (connect == null) throw new IllegalArgumentException("missing agent argument connect=127.0.0.1:<port>");
    int colon = connect.lastIndexOf(':');
    if (colon <= 0) throw new IllegalArgumentException("connect must be <loopback address>:<port>");
    String host = connect.substring(0, colon);
    if (host.startsWith("[") && host.endsWith("]")) host = host.substring(1, host.length() - 1);
    if (!host.equals("127.0.0.1") && !host.equals("::1")) {
      throw new IllegalArgumentException("refusing non-loopback address " + host);
    }
    int port = Integer.parseInt(connect.substring(colon + 1));
    InetAddress addr = InetAddress.getByName(host); // a literal: no lookup
    if (!addr.isLoopbackAddress()) throw new IllegalArgumentException("refusing non-loopback address " + host);
    return new InetSocketAddress(addr, port);
  }

  private static void serve(InetSocketAddress target, String token) {
    Socket socket = null;
    try {
      socket = new Socket();
      socket.connect(target, 5000);
      socket.setTcpNoDelay(true);
      BufferedReader in = new BufferedReader(new InputStreamReader(socket.getInputStream(), "UTF-8"));
      Writer out = new OutputStreamWriter(socket.getOutputStream(), "UTF-8");
      send(out, hello(token));
      System.err.println(LOG + "connected");
      String line;
      while ((line = in.readLine()) != null) {
        if (line.trim().isEmpty()) continue;
        send(out, handle(line));
      }
    } catch (Throwable e) {
      System.err.println(LOG + "stopped: " + e.getClass().getSimpleName());
    } finally {
      if (socket != null) {
        try {
          socket.close();
        } catch (IOException ignored) {
          // closing anyway
        }
      }
    }
  }

  private static void send(Writer out, Map<String, Object> msg) throws IOException {
    out.write(Json.write(msg));
    out.write('\n');
    out.flush();
  }

  private static Map<String, Object> hello(String token) {
    String pid = null;
    try {
      String name = java.lang.management.ManagementFactory.getRuntimeMXBean().getName();
      pid = name.contains("@") ? name.substring(0, name.indexOf('@')) : name;
    } catch (Throwable e) {
      // java.management may be missing from a jlinked runtime
    }
    return Json.obj(
        "type", "hello",
        "token", token,
        "agent", VERSION,
        "protocol", Integer.valueOf(PROTOCOL),
        "pid", pid,
        "java",
            Json.obj(
                "version", System.getProperty("java.version"),
                "vendor", System.getProperty("java.vendor"),
                "vm", System.getProperty("java.vm.name"),
                "arch", System.getProperty("os.arch"),
                "os", System.getProperty("os.name")));
  }

  @SuppressWarnings("unchecked")
  private static Map<String, Object> handle(String line) {
    Object id = null;
    try {
      Map<String, Object> req = (Map<String, Object>) Json.read(line);
      id = req.get("id");
      String method = (String) req.get("method");
      Map<String, Object> params = (Map<String, Object>) req.get("params");
      if (params == null) params = Json.obj();
      return Json.obj("id", id, "result", dispatch(method, params));
    } catch (Throwable e) {
      // The message goes to Ottie only, never to the app's logs.
      String message = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
      String code =
          e instanceof AgentError
              ? ((AgentError) e).code
              : e instanceof IllegalArgumentException || e instanceof ClassCastException
                  ? AgentError.BAD_REQUEST
                  : AgentError.INTERNAL;
      return Json.obj("id", id, "error", Json.obj("code", code, "message", message));
    }
  }

  private static Object dispatch(String method, final Map<String, Object> params) throws Exception {
    if ("ping".equals(method)) return Json.obj("ok", Boolean.TRUE);
    if ("windows".equals(method)) {
      return Edt.call(
          new Callable<Object>() {
            public Object call() {
              List<Object> list = new ArrayList<Object>();
              for (Window w : Tree.visibleWindows()) list.add(Tree.describeWindow(w));
              return list;
            }
          },
          Actions.TIMEOUT_MS);
    }
    if ("snapshot".equals(method)) {
      final int window = intParam(params, "window");
      return Edt.call(
          new Callable<Object>() {
            public Object call() {
              return Tree.snapshot(Tree.window(window));
            }
          },
          Actions.TIMEOUT_MS);
    }
    if ("read".equals(method)) {
      final String ref = strParam(params, "ref");
      return Edt.call(
          new Callable<Object>() {
            public Object call() {
              Accessible a = Tree.resolve(ref);
              return Tree.describe(a, ref);
            }
          },
          Actions.TIMEOUT_MS);
    }
    if ("click".equals(method)) return Actions.click(strParam(params, "ref"));
    if ("fill".equals(method)) return Actions.fill(strParam(params, "ref"), strParam(params, "text"));
    if ("select".equals(method)) return Actions.select(strParam(params, "ref"));
    if ("expand".equals(method)) return Actions.expand(strParam(params, "ref"));
    if ("choose".equals(method)) return Actions.choose(strParam(params, "ref"), strParam(params, "option"));
    if ("wait".equals(method)) return waitFor(params);
    if ("screenshot".equals(method)) return Actions.screenshot(intParam(params, "window"));
    throw new IllegalArgumentException("unknown method " + method);
  }

  /**
   * Waits until a visible window has the given title ({"title": ...}) or a window has closed ({"gone": id}).
   * Polls on this thread, so the event thread stays free.
   */
  private static Object waitFor(Map<String, Object> params) throws Exception {
    final Object title = params.get("title");
    final Object gone = params.get("gone");
    if (!(title instanceof String) && !(gone instanceof Number)) {
      throw new AgentError(AgentError.BAD_REQUEST, "wait needs a title or a gone window id");
    }
    Object t = params.get("timeoutMs");
    long timeout = t instanceof Number ? ((Number) t).longValue() : Actions.TIMEOUT_MS;
    long end = System.currentTimeMillis() + timeout;
    while (true) {
      Object found =
          Edt.call(
              new Callable<Object>() {
                public Object call() {
                  for (Window w : Tree.visibleWindows()) {
                    if (gone instanceof Number && Tree.idOf(w) == ((Number) gone).intValue()) return null;
                    if (title instanceof String && title.equals(Tree.describeWindow(w).get("title"))) {
                      return Tree.describeWindow(w);
                    }
                  }
                  return gone instanceof Number ? Json.obj("gone", Boolean.TRUE) : null;
                }
              },
              Actions.TIMEOUT_MS);
      if (found != null) return found;
      if (System.currentTimeMillis() >= end) {
        throw new AgentError(AgentError.TIMEOUT, "wait timed out after " + timeout + " ms");
      }
      Thread.sleep(100);
    }
  }

  private static String strParam(Map<String, Object> params, String key) {
    Object v = params.get(key);
    if (!(v instanceof String)) throw new IllegalArgumentException("missing string parameter " + key);
    return (String) v;
  }

  private static int intParam(Map<String, Object> params, String key) {
    Object v = params.get(key);
    if (!(v instanceof Number)) throw new IllegalArgumentException("missing number parameter " + key);
    return ((Number) v).intValue();
  }
}
