// SPDX-License-Identifier: Apache-2.0
// The email pack's activities as function-style steps (ADR-009 §7): `import { email } from "@ottie-ai/pack-email/steps"`.

import { packSteps } from "./activity-step.js";
import type { PackStepOptions, PackSteps } from "./activity-step.js";
import {
  emailGraphMarkRead,
  emailGraphRead,
  emailGraphSend,
  emailImapMarkRead,
  emailImapRead,
  emailSmtpSend,
} from "./index.js";

export { activityStep } from "./activity-step.js";
export type { ActivityInput, ActivityOutput, ActivityStep, ActivityStepOptions } from "./activity-step.js";

const activities = {
  smtpSend: emailSmtpSend,
  imapRead: emailImapRead,
  imapMarkRead: emailImapMarkRead,
  graphSend: emailGraphSend,
  graphRead: emailGraphRead,
  graphMarkRead: emailGraphMarkRead,
};

/** The email steps, keyed by name: `email.graphRead(input)` runs the `email.graph-read` activity as one step. */
export type EmailSteps = PackSteps<typeof activities>;
/** Options for each email step: its journal `name`, `key`, `check`, `idempotencyKey`, `retry` or `postCondition`. */
export type EmailStepOptions = PackStepOptions<typeof activities>;

// Reads may run again after an interruption. Marking messages read is keyed by message, so a flow can mark each
// message it handles; an interrupted send or mark pauses the run (the default), so nothing is sent twice.
const defaults: EmailStepOptions = {
  imapRead: { readOnly: true },
  graphRead: { readOnly: true },
  imapMarkRead: { key: ({ uid, folder }) => (folder ? `${folder}/${uid}` : String(uid)) },
  graphMarkRead: { key: ({ messageId }) => messageId },
};

/**
 * The email activities as steps, with `options` merged over the defaults. Use it to rename a step or to give one
 * that runs more than once in a run (a send in a loop, say) a `key`.
 *
 * @example
 * const email = emailSteps({ smtpSend: { name: "send-ack", key: (input) => String(input.message.to) } });
 */
export function emailSteps(options: EmailStepOptions = {}): EmailSteps {
  return packSteps(activities, defaults, options);
}

/**
 * The email activities as steps, each journaled under its activity id (`email.graph-read`, …), and the mark-read
 * steps under `<activity id>:<message>`. Call them from inside a running workflow.
 *
 * @example
 * const { messages } = await email.graphRead({ config, filter: { unseenOnly: true } });
 */
export const email: EmailSteps = emailSteps();
