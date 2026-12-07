// SPDX-License-Identifier: Apache-2.0
// G-S07 spike: run work on Swing's event dispatch thread (EDT) with a timeout.
//
// Swing is single-threaded: every read and every action must run on the EDT. SwingUtilities.invokeAndWait
// has no timeout, and an action that opens a modal dialog blocks it until the dialog closes, which would
// freeze the RPC. So reads use call() with a timeout, and actions use fire(), which queues the action and
// then waits for the EDT to go idle. A modal dialog runs its own event loop, so the idle marker still runs.
package dev.ottie.javaagent;

import java.awt.EventQueue;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

final class Edt {
  private Edt() {}

  /** Runs a read on the EDT and returns its result, or throws after timeoutMs. */
  static <T> T call(Callable<T> work, long timeoutMs) throws Exception {
    if (EventQueue.isDispatchThread()) return work.call();
    FutureTask<T> task = new FutureTask<T>(work);
    EventQueue.invokeLater(task);
    try {
      return task.get(timeoutMs, TimeUnit.MILLISECONDS);
    } catch (ExecutionException e) {
      Throwable cause = e.getCause();
      if (cause instanceof Exception) throw (Exception) cause;
      throw e;
    } catch (TimeoutException e) {
      task.cancel(false);
      throw new AgentError(AgentError.TIMEOUT, "the Swing event thread did not answer within " + timeoutMs + " ms");
    }
  }

  /**
   * Queues an action on the EDT without waiting for it to finish (it may open a modal dialog), then waits
   * until the EDT has processed it and is idle again. Errors thrown by the action are reported.
   */
  static void fire(final Runnable action, long timeoutMs) throws Exception {
    final Throwable[] failure = new Throwable[1];
    EventQueue.invokeLater(
        new Runnable() {
          public void run() {
            try {
              action.run();
            } catch (Throwable t) {
              failure[0] = t;
            }
          }
        });
    // If the action opened a modal dialog it is still running, but the dialog's own event loop runs the
    // idle marker, so this returns while the dialog is open: the expected outcome for such a button.
    idle(timeoutMs);
    if (failure[0] instanceof Exception) throw (Exception) failure[0];
    if (failure[0] != null) throw new RuntimeException(failure[0]);
  }

  /** Waits until events queued before now have been processed. */
  static void idle(long timeoutMs) throws Exception {
    call(
        new Callable<Void>() {
          public Void call() {
            return null;
          }
        },
        timeoutMs);
  }
}
