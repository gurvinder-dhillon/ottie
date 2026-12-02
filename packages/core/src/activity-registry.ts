import type { ActivityDefinition, ActivityDescriptor, ServiceLookup } from "@taskwright/protocol";

export class ActivityNotFoundError extends Error {
  constructor(id: string, available: readonly string[]) {
    super(
      `No loaded pack provides the activity "${id}".` +
        (available.length > 0 ? ` Loaded activities: ${available.join(", ")}.` : " No activities are loaded."),
    );
    this.name = "ActivityNotFoundError";
  }
}

export class ActivityValidationError extends Error {
  constructor(id: string, which: "input" | "output", detail: string) {
    super(`Activity "${id}" ${which} is invalid: ${detail}`);
    this.name = "ActivityValidationError";
  }
}

interface Registered {
  readonly pluginId: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly activity: ActivityDefinition<any, any>;
}

/** Activities from packs (ADR-006 §4): input and output are validated on every run. */
export class ActivityRegistry {
  private readonly activities = new Map<string, Registered>();

  constructor(private readonly services: ServiceLookup) {}

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  register(pluginId: string, activity: ActivityDefinition<any, any>): () => void {
    const id = activity.descriptor.id;
    const existing = this.activities.get(id);
    if (existing) {
      throw new Error(
        `Activity "${id}" from plugin "${pluginId}" is already provided by plugin "${existing.pluginId}"`,
      );
    }
    const entry = { pluginId, activity };
    this.activities.set(id, entry);
    return () => {
      if (this.activities.get(id) === entry) this.activities.delete(id);
    };
  }

  async run<O = unknown>(id: string, input: unknown): Promise<O> {
    const entry = this.activities.get(id);
    if (!entry) throw new ActivityNotFoundError(id, [...this.activities.keys()].sort());
    const parsedInput = entry.activity.input.safeParse(input);
    if (!parsedInput.success) throw new ActivityValidationError(id, "input", parsedInput.error.message);
    const result = await entry.activity.run(parsedInput.data, { services: this.services });
    const parsedOutput = entry.activity.output.safeParse(result);
    if (!parsedOutput.success) throw new ActivityValidationError(id, "output", parsedOutput.error.message);
    return parsedOutput.data as O;
  }

  list(): Array<ActivityDescriptor & { pluginId: string }> {
    return [...this.activities.values()]
      .map(({ pluginId, activity }) => ({ ...activity.descriptor, pluginId }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }
}
