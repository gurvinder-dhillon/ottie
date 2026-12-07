// SPDX-License-Identifier: Apache-2.0
// An error with a stable code, so the driver can react to the kind of failure rather than its message.
package dev.ottie.javaagent;

final class AgentError extends RuntimeException {
  private static final long serialVersionUID = 1L;

  /** Stable error codes, part of the agent protocol. */
  static final String BAD_REQUEST = "BAD_REQUEST";
  static final String NO_WINDOW = "NO_WINDOW";
  static final String STALE_REF = "STALE_REF";
  static final String NOT_EDITABLE = "NOT_EDITABLE";
  static final String NO_ACTION = "NO_ACTION";
  static final String NOT_SELECTABLE = "NOT_SELECTABLE";
  static final String NO_OPTION = "NO_OPTION";
  static final String TIMEOUT = "TIMEOUT";
  static final String INTERNAL = "INTERNAL";

  final String code;

  AgentError(String code, String message) {
    super(message);
    this.code = code;
  }
}
