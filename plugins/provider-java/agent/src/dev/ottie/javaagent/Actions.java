// SPDX-License-Identifier: Apache-2.0
// G-S07 spike: act on elements through Swing's accessibility API, on the event thread. No OS input: the real
// mouse and keyboard are never used, so the app can be in the background and tests can run side by side.
package dev.ottie.javaagent;

import java.awt.Graphics2D;
import java.awt.Window;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.util.Map;
import javax.accessibility.Accessible;
import javax.accessibility.AccessibleAction;
import javax.accessibility.AccessibleContext;
import javax.accessibility.AccessibleEditableText;
import javax.accessibility.AccessibleSelection;
import javax.accessibility.AccessibleState;
import javax.imageio.ImageIO;
import javax.swing.JComboBox;
import javax.swing.text.JTextComponent;

final class Actions {
  private Actions() {}

  static final long TIMEOUT_MS = 10000;

  /** The first accessible action: press for buttons, toggle for check boxes, expand or collapse for tree nodes. */
  static Map<String, Object> click(final String ref) throws Exception {
    final String[] how = new String[1];
    Edt.fire(
        new Runnable() {
          public void run() {
            AccessibleContext ctx = context(ref);
            AccessibleAction action = ctx.getAccessibleAction();
            if (action == null || action.getAccessibleActionCount() == 0) {
              throw new AgentError(AgentError.NO_ACTION, "element " + ref + " has no accessible action");
            }
            how[0] = action.getAccessibleActionDescription(0);
            action.doAccessibleAction(0);
          }
        },
        TIMEOUT_MS);
    return Json.obj("ok", Boolean.TRUE, "via", "AccessibleAction:" + how[0]);
  }

  /** Replaces the text of an editable element. */
  static Map<String, Object> fill(final String ref, final String text) throws Exception {
    final String[] how = new String[1];
    Edt.fire(
        new Runnable() {
          public void run() {
            Accessible a = Tree.resolve(ref);
            AccessibleContext ctx = a.getAccessibleContext();
            AccessibleEditableText editable = ctx == null ? null : ctx.getAccessibleEditableText();
            if (editable != null) {
              editable.setTextContents(text);
              how[0] = "AccessibleEditableText";
            } else if (a instanceof JTextComponent) {
              ((JTextComponent) a).setText(text);
              how[0] = "JTextComponent";
            } else {
              throw new AgentError(AgentError.NOT_EDITABLE, "element " + ref + " is not editable");
            }
          }
        },
        TIMEOUT_MS);
    return Json.obj("ok", Boolean.TRUE, "via", how[0]);
  }

  /** Selects the element within its parent: a table cell (and so its row), a list item, a tree node, a tab. */
  static Map<String, Object> select(final String ref) throws Exception {
    Edt.fire(
        new Runnable() {
          public void run() {
            AccessibleContext ctx = context(ref);
            Accessible parent = ctx.getAccessibleParent();
            AccessibleContext pctx = parent == null ? null : parent.getAccessibleContext();
            AccessibleSelection sel = pctx == null ? null : pctx.getAccessibleSelection();
            if (sel == null) throw new AgentError(AgentError.NOT_SELECTABLE, "the parent of " + ref + " does not support selection");
            int index = ctx.getAccessibleIndexInParent();
            if (index < 0) throw new AgentError(AgentError.NOT_SELECTABLE, "element " + ref + " has no index in its parent");
            sel.clearAccessibleSelection();
            sel.addAccessibleSelection(index);
          }
        },
        TIMEOUT_MS);
    return Json.obj("ok", Boolean.TRUE, "via", "AccessibleSelection");
  }

  /**
   * Chooses an option of a combo box or list by its text. Swing's combo box exposes its items only through
   * its model, so this is the one Swing-specific action.
   */
  static Map<String, Object> choose(final String ref, final String option) throws Exception {
    final String[] how = new String[1];
    Edt.fire(
        new Runnable() {
          public void run() {
            Accessible a = Tree.resolve(ref);
            if (a instanceof JComboBox) {
              JComboBox<?> combo = (JComboBox<?>) a;
              for (int i = 0; i < combo.getItemCount(); i++) {
                if (option.equals(String.valueOf(combo.getItemAt(i)))) {
                  combo.setSelectedIndex(i);
                  how[0] = "JComboBox";
                  return;
                }
              }
              throw new AgentError(AgentError.NO_OPTION, "no option named " + option);
            }
            AccessibleContext ctx = context(ref);
            AccessibleSelection sel = ctx.getAccessibleSelection();
            if (sel == null) throw new AgentError(AgentError.NOT_SELECTABLE, "element " + ref + " has no options");
            for (int i = 0; i < ctx.getAccessibleChildrenCount(); i++) {
              Accessible child = ctx.getAccessibleChild(i);
              AccessibleContext cc = child == null ? null : child.getAccessibleContext();
              if (cc != null && option.equals(cc.getAccessibleName())) {
                sel.clearAccessibleSelection();
                sel.addAccessibleSelection(i);
                how[0] = "AccessibleSelection";
                return;
              }
            }
            throw new AgentError(AgentError.NO_OPTION, "no option named " + option);
          }
        },
        TIMEOUT_MS);
    return Json.obj("ok", Boolean.TRUE, "via", how[0]);
  }

  /** Expands a collapsed tree node (no-op if already expanded). */
  static Map<String, Object> expand(final String ref) throws Exception {
    final boolean[] acted = new boolean[1];
    Edt.fire(
        new Runnable() {
          public void run() {
            AccessibleContext ctx = context(ref);
            if (!ctx.getAccessibleStateSet().contains(AccessibleState.EXPANDABLE)) {
              throw new AgentError(AgentError.NO_ACTION, "element " + ref + " is not expandable");
            }
            if (ctx.getAccessibleStateSet().contains(AccessibleState.EXPANDED)) return;
            AccessibleAction action = ctx.getAccessibleAction();
            if (action == null || action.getAccessibleActionCount() == 0) {
              throw new AgentError(AgentError.NO_ACTION, "element " + ref + " has no expand action");
            }
            action.doAccessibleAction(0);
            acted[0] = true;
          }
        },
        TIMEOUT_MS);
    return Json.obj("ok", Boolean.TRUE, "via", acted[0] ? "AccessibleAction" : "already expanded");
  }

  /** The window painted by the app itself into a PNG: it can only ever contain this app's pixels. */
  static Map<String, Object> screenshot(final int windowId) throws Exception {
    byte[] png =
        Edt.call(
            new java.util.concurrent.Callable<byte[]>() {
              public byte[] call() throws Exception {
                Window w = Tree.window(windowId);
                int width = Math.max(1, w.getWidth());
                int height = Math.max(1, w.getHeight());
                BufferedImage img = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
                Graphics2D g = img.createGraphics();
                try {
                  w.printAll(g);
                } finally {
                  g.dispose();
                }
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                ImageIO.setUseCache(false); // keep ImageIO from writing temp files
                ImageIO.write(img, "png", out);
                return out.toByteArray();
              }
            },
            TIMEOUT_MS);
    return Json.obj("png", java.util.Base64.getEncoder().encodeToString(png));
  }

  private static AccessibleContext context(String ref) {
    AccessibleContext ctx = Tree.resolve(ref).getAccessibleContext();
    if (ctx == null) throw new AgentError(AgentError.STALE_REF, "element " + ref + " has no accessible context");
    return ctx;
  }
}
