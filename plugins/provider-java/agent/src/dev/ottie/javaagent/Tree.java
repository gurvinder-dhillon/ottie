// SPDX-License-Identifier: Apache-2.0
// G-S07 spike: the app's windows and their accessibility trees, read on the Swing event thread.
//
// A node's ref is "<window id>/<child index>/...#<identity>": the path of accessible child indices from the
// window, then the element's identity (the component's identity hash, or for elements that are not components,
// such as table cells, a hash of role, name and index). Window ids are stable for the life of a window. Refs are
// resolved again for every action, and a ref whose element was replaced fails with STALE_REF instead of acting
// on the wrong element.
package dev.ottie.javaagent;

import java.awt.Component;
import java.awt.Dialog;
import java.awt.Frame;
import java.awt.Point;
import java.awt.Rectangle;
import java.awt.Window;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.WeakHashMap;
import javax.accessibility.Accessible;
import javax.accessibility.AccessibleComponent;
import javax.accessibility.AccessibleContext;
import javax.accessibility.AccessibleRole;
import javax.accessibility.AccessibleState;
import javax.accessibility.AccessibleStateSet;
import javax.accessibility.AccessibleText;
import javax.accessibility.AccessibleValue;
import javax.swing.JPasswordField;
import javax.swing.text.JTextComponent;

final class Tree {
  private Tree() {}

  static final int MAX_NODES = 5000;
  static final int MAX_DEPTH = 60;

  private static final Map<Window, Integer> IDS = new WeakHashMap<Window, Integer>();
  private static int nextId = 1;

  static synchronized int idOf(Window w) {
    Integer id = IDS.get(w);
    if (id == null) {
      id = Integer.valueOf(nextId++);
      IDS.put(w, id);
    }
    return id.intValue();
  }

  /** Visible windows of this JVM, in z-order as AWT reports them. Call on the EDT. */
  static List<Window> visibleWindows() {
    List<Window> out = new ArrayList<Window>();
    for (Window w : Window.getWindows()) {
      if (w.isShowing()) out.add(w);
    }
    return out;
  }

  static Window window(int id) {
    for (Window w : visibleWindows()) {
      if (idOf(w) == id) return w;
    }
    throw new AgentError(AgentError.NO_WINDOW, "no visible window with id " + id);
  }

  static Map<String, Object> describeWindow(Window w) {
    String title = w instanceof Frame ? ((Frame) w).getTitle() : w instanceof Dialog ? ((Dialog) w).getTitle() : null;
    boolean modal = w instanceof Dialog && ((Dialog) w).isModal();
    return Json.obj(
        "id", Integer.valueOf(idOf(w)),
        "title", title,
        "modal", Boolean.valueOf(modal),
        "focused", Boolean.valueOf(w.isFocused()),
        "className", w.getClass().getName(),
        "bounds", bounds(w));
  }

  /** The whole tree of one window. Call on the EDT. */
  static Map<String, Object> snapshot(Window w) {
    int[] budget = {MAX_NODES};
    Map<String, Object> root = node(w, String.valueOf(idOf(w)), 0, budget);
    root.put("window", describeWindow(w));
    root.put("truncated", Boolean.valueOf(budget[0] <= 0));
    return root;
  }

  private static Map<String, Object> node(Accessible a, String ref, int depth, int[] budget) {
    budget[0]--;
    Map<String, Object> n = describe(a, ref);
    AccessibleContext ctx = a.getAccessibleContext();
    if (ctx == null || depth >= MAX_DEPTH) return n;
    int count = ctx.getAccessibleChildrenCount();
    if (count <= 0) return n;
    List<Object> children = new ArrayList<Object>();
    for (int i = 0; i < count && budget[0] > 0; i++) {
      Accessible child = ctx.getAccessibleChild(i);
      if (child == null) continue;
      children.add(node(child, ref + "/" + i, depth + 1, budget));
    }
    n.put("children", children);
    return n;
  }

  /** One node without children. Never returns the text of a password field. */
  static Map<String, Object> describe(Accessible a, String ref) {
    AccessibleContext ctx = a.getAccessibleContext();
    Map<String, Object> n = Json.obj("ref", path(ref) + "#" + identity(a));
    if (ctx == null) return n;
    AccessibleRole role = ctx.getAccessibleRole();
    n.put("role", role == null ? null : role.toDisplayString(Locale.US));
    n.put("name", ctx.getAccessibleName());
    n.put("description", ctx.getAccessibleDescription());
    if (a instanceof Component) {
      Component c = (Component) a;
      n.put("componentName", c.getName());
      n.put("className", c.getClass().getName());
    }
    boolean secret = role == AccessibleRole.PASSWORD_TEXT || a instanceof JPasswordField;
    if (secret) {
      n.put("value", null);
      n.put("masked", Boolean.TRUE);
    } else {
      n.put("value", value(a, ctx));
    }
    AccessibleStateSet states = ctx.getAccessibleStateSet();
    List<Object> s = new ArrayList<Object>();
    if (states != null) {
      for (AccessibleState st : states.toArray()) s.add(st.toDisplayString(Locale.US));
    }
    n.put("states", s);
    AccessibleComponent comp = ctx.getAccessibleComponent();
    if (comp != null) n.put("bounds", bounds(comp));
    if (ctx.getAccessibleAction() != null && ctx.getAccessibleAction().getAccessibleActionCount() > 0) {
      List<Object> actions = new ArrayList<Object>();
      for (int i = 0; i < ctx.getAccessibleAction().getAccessibleActionCount(); i++) {
        actions.add(ctx.getAccessibleAction().getAccessibleActionDescription(i));
      }
      n.put("actions", actions);
    }
    n.put("editable", Boolean.valueOf(ctx.getAccessibleEditableText() != null));
    n.put("selectable", Boolean.valueOf(ctx.getAccessibleSelection() != null));
    return n;
  }

  private static Object value(Accessible a, AccessibleContext ctx) {
    if (a instanceof JTextComponent) return ((JTextComponent) a).getText();
    AccessibleValue v = ctx.getAccessibleValue();
    if (v != null && v.getCurrentAccessibleValue() != null) return v.getCurrentAccessibleValue().toString();
    AccessibleText t = ctx.getAccessibleText();
    if (t != null && ctx.getAccessibleEditableText() != null) {
      int len = t.getCharCount();
      return len <= 0 ? "" : ctx.getAccessibleEditableText().getTextRange(0, len);
    }
    return null;
  }

  private static Map<String, Object> bounds(Component c) {
    if (!c.isShowing()) return null;
    Point p = c.getLocationOnScreen();
    return Json.obj("x", p.x, "y", p.y, "width", c.getWidth(), "height", c.getHeight());
  }

  private static Map<String, Object> bounds(AccessibleComponent c) {
    try {
      if (!c.isShowing()) return null;
      Point p = c.getLocationOnScreen();
      Rectangle r = c.getBounds();
      if (p == null || r == null) return null;
      return Json.obj("x", p.x, "y", p.y, "width", r.width, "height", r.height);
    } catch (RuntimeException e) {
      return null; // some cells throw when they are not on screen
    }
  }

  /** The ref without its identity. */
  static String path(String ref) {
    int hash = ref.indexOf('#');
    return hash < 0 ? ref : ref.substring(0, hash);
  }

  static String identity(Accessible a) {
    if (a instanceof Component) return Integer.toHexString(System.identityHashCode(a));
    AccessibleContext ctx = a.getAccessibleContext();
    if (ctx == null) return "0";
    AccessibleRole role = ctx.getAccessibleRole();
    String key = (role == null ? "" : role.toDisplayString(Locale.US)) + "|" + ctx.getAccessibleName() + "|" + ctx.getAccessibleIndexInParent();
    return Integer.toHexString(key.hashCode());
  }

  /** Resolves a ref to its accessible, checking its identity when the ref carries one. Call on the EDT. */
  static Accessible resolve(String ref) {
    if (!ref.matches("[0-9]+(/[0-9]+)*(#[0-9a-f]+)?")) throw new AgentError(AgentError.BAD_REQUEST, "malformed ref " + ref);
    Accessible found = resolvePath(path(ref));
    int hash = ref.indexOf('#');
    if (hash >= 0 && !ref.substring(hash + 1).equals(identity(found))) {
      throw new AgentError(AgentError.STALE_REF, "stale ref " + ref + ": the element was replaced");
    }
    return found;
  }

  private static Accessible resolvePath(String ref) {
    String[] parts = ref.split("/");
    Window w = window(Integer.parseInt(parts[0]));
    Accessible cur = w;
    for (int i = 1; i < parts.length; i++) {
      AccessibleContext ctx = cur.getAccessibleContext();
      int index = Integer.parseInt(parts[i]);
      if (ctx == null || index >= ctx.getAccessibleChildrenCount()) {
        throw new AgentError(AgentError.STALE_REF, "stale ref " + ref + ": the tree changed at depth " + i);
      }
      cur = ctx.getAccessibleChild(index);
      if (cur == null) throw new AgentError(AgentError.STALE_REF, "stale ref " + ref + ": no child at depth " + i);
    }
    return cur;
  }
}
