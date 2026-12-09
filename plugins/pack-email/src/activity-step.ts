// SPDX-License-Identifier: Apache-2.0
// An activity as a function-style step (ADR-009 §7). The same file is in pack-excel and pack-email; it belongs in
// @ottie-ai/sdk once a second consumer outside the packs needs it.

import { step } from "@ottie-ai/sdk";
import type { Json, Step, StepFunctionOptions } from "@ottie-ai/sdk";
import type { ActivityDefinition, ServiceLookup } from "@ottie-ai/protocol";

/** Options for `activityStep`: `step()`'s options, plus the journal name (the activity id by default). */
export interface ActivityStepOptions<I, O> extends StepFunctionOptions<[input: I], O> {
  /** The step's journal name. Defaults to the activity id, e.g. `excel.read-sheet`. */
  readonly name?: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyActivity = ActivityDefinition<any, any>;

/** The input an activity accepts. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ActivityInput<A> = A extends ActivityDefinition<infer I, any> ? I : never;
/** The output an activity returns. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ActivityOutput<A> = A extends ActivityDefinition<any, infer O> ? O : never;

/** An activity as a step: call it with the activity's input, from inside a running workflow. */
export type ActivityStep<A> = Step<[input: ActivityInput<A>], ActivityOutput<A>>;

// These packs' activities use no services. One that does is run through the kernel instead.
const noServices: ServiceLookup = {
  get(name: string): never {
    throw new Error(`a pack step has no "${name}" service; run this activity through the kernel instead`);
  },
  has: () => false,
  list: () => [],
};

/** Runs an activity as the kernel's activity registry does: input and output are validated. */
async function runActivity<I, O>(activity: ActivityDefinition<I, O>, input: unknown): Promise<O> {
  const id = activity.descriptor.id;
  const parsedInput = activity.input.safeParse(input);
  if (!parsedInput.success) throw new Error(`Activity "${id}" input is invalid: ${parsedInput.error.message}`);
  const result = await activity.run(parsedInput.data, { services: noServices });
  const parsedOutput = activity.output.safeParse(result);
  if (!parsedOutput.success) throw new Error(`Activity "${id}" output is invalid: ${parsedOutput.error.message}`);
  return parsedOutput.data;
}

/**
 * Makes an activity a durable step (ADR-009): each call is one journaled step, named after the activity unless
 * `name` says otherwise. A step called more than once in a run needs a `key`.
 *
 * @example
 * const appendInvoice = activityStep(excelAppendRows, { name: "append-invoice", key: (input) => String(input.rows[0]?.[0]) });
 */
export function activityStep<A extends AnyActivity>(
  activity: A,
  options: ActivityStepOptions<ActivityInput<A>, ActivityOutput<A>> = {},
): ActivityStep<A> {
  const { name = activity.descriptor.id, ...stepOptions } = options;
  // Activity outputs are validated JSON (zod object types are not assignable to `Json` with optional fields).
  const body = (input: ActivityInput<A>): Promise<Json> => runActivity(activity, input) as Promise<Json>;
  return step(
    name,
    body,
    stepOptions as StepFunctionOptions<[input: ActivityInput<A>], Json>,
  ) as unknown as ActivityStep<A>;
}

/** Options for each step of a pack, keyed by the step's property name. */
export type PackStepOptions<M extends Record<string, AnyActivity>> = {
  readonly [K in keyof M]?: ActivityStepOptions<ActivityInput<M[K]>, ActivityOutput<M[K]>>;
};

/** One step per activity of a pack, keyed by property name. */
export type PackSteps<M extends Record<string, AnyActivity>> = { readonly [K in keyof M]: ActivityStep<M[K]> };

/** Makes every activity of a pack a step; `options` are merged over each step's `defaults`. */
export function packSteps<M extends Record<string, AnyActivity>>(
  activities: M,
  defaults: PackStepOptions<M>,
  options: PackStepOptions<M>,
): PackSteps<M> {
  const steps: Record<string, unknown> = {};
  for (const key of Object.keys(activities) as Array<keyof M & string>) {
    steps[key] = activityStep(activities[key], { ...defaults[key], ...options[key] });
  }
  return steps as PackSteps<M>;
}
