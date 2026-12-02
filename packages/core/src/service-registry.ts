import { satisfiesContract } from "@taskwright/protocol";
import type {
  ServiceCallEvent,
  ServiceDescriptor,
  ServiceImplementation,
  ServiceInfo,
  ServiceLookup,
  ServiceLookupOptions,
} from "@taskwright/protocol";
import type { EventBus } from "./event-bus.js";

export class ServiceNotFoundError extends Error {
  constructor(
    public readonly service: string,
    available: readonly string[],
  ) {
    super(
      `No plugin provides the service "${service}". ` +
        (available.length > 0 ? `Loaded services: ${available.join(", ")}. ` : "No services are loaded. ") +
        "Install or load a plugin that provides it.",
    );
    this.name = "ServiceNotFoundError";
  }
}

export class ServiceConflictError extends Error {
  constructor(
    public readonly service: string,
    existingPluginId: string,
    newPluginId: string,
  ) {
    super(
      `Plugin "${newPluginId}" provides the service "${service}", which plugin "${existingPluginId}" already provides. ` +
        `To take it over deliberately, list "${service}" in the plugin's "replaces".`,
    );
    this.name = "ServiceConflictError";
  }
}

export class ServiceContractError extends Error {
  constructor(
    public readonly service: string,
    provided: string,
    required: string,
    pluginId: string,
  ) {
    super(
      `The service "${service}" from plugin "${pluginId}" implements contract ${provided}, ` +
        `but ${required} is required.`,
    );
    this.name = "ServiceContractError";
  }
}

interface Provider {
  readonly pluginId: string;
  readonly descriptor: ServiceDescriptor;
  readonly implementation: ServiceImplementation;
}

/**
 * The open service registry (ADR-006). One active provider per service name; a plugin takes over a
 * service only when it says so (`replaces`), and the previous provider is restored when it unloads.
 * Every call through a looked-up service is dispatched as the event `<service>.<method>`, so
 * plugins can observe or wrap any service call.
 */
export class ServiceRegistry implements ServiceLookup {
  private readonly providers = new Map<string, Provider[]>();

  constructor(private readonly events: EventBus) {}

  /** Registers a provider; returns a function that unregisters it. */
  provide(
    pluginId: string,
    descriptor: ServiceDescriptor,
    implementation: ServiceImplementation,
    opts: { replaces?: readonly string[] } = {},
  ): () => void {
    for (const method of descriptor.methods) {
      if (typeof implementation[method] !== "function") {
        throw new Error(`Plugin "${pluginId}" declares ${descriptor.name}.${method} but does not implement it`);
      }
    }
    const stack = this.providers.get(descriptor.name) ?? [];
    const active = stack.at(-1);
    if (active && !(opts.replaces ?? []).includes(descriptor.name)) {
      throw new ServiceConflictError(descriptor.name, active.pluginId, pluginId);
    }
    const provider: Provider = { pluginId, descriptor, implementation };
    stack.push(provider);
    this.providers.set(descriptor.name, stack);
    return () => {
      const current = this.providers.get(descriptor.name);
      if (!current) return;
      const index = current.indexOf(provider);
      if (index !== -1) current.splice(index, 1);
      if (current.length === 0) this.providers.delete(descriptor.name);
    };
  }

  get<T extends ServiceImplementation = ServiceImplementation>(name: string, opts: ServiceLookupOptions = {}): T {
    const provider = this.providers.get(name)?.at(-1);
    if (!provider) {
      throw new ServiceNotFoundError(name, [...this.providers.keys()].sort());
    }
    if (opts.contract !== undefined && !satisfiesContract(provider.descriptor.contractVersion, opts.contract)) {
      throw new ServiceContractError(name, provider.descriptor.contractVersion, opts.contract, provider.pluginId);
    }
    const proxy: ServiceImplementation = {};
    for (const method of provider.descriptor.methods) {
      proxy[method] = (...args: unknown[]) => {
        const event = `${name}.${method}`;
        const call = (payload: ServiceCallEvent) => provider.implementation[method]?.(...payload.args);
        if (!this.events.has(event)) return call({ service: name, method, args });
        return this.events.dispatch<ServiceCallEvent, unknown>(event, { service: name, method, args }, call);
      };
    }
    return proxy as T;
  }

  has(name: string): boolean {
    return (this.providers.get(name)?.length ?? 0) > 0;
  }

  list(): ServiceInfo[] {
    return [...this.providers.entries()]
      .map(([name, stack]) => {
        const active = stack.at(-1) as Provider;
        return {
          name,
          contractVersion: active.descriptor.contractVersion,
          pluginId: active.pluginId,
          shadowed: stack
            .slice(0, -1)
            .reverse()
            .map((p) => p.pluginId),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}
