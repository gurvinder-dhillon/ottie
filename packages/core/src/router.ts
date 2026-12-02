import { CanHandleScoreSchema } from "@taskwright/protocol";
import type { DriverProvider, TargetDescriptor } from "@taskwright/protocol";

export class NoProviderFoundError extends Error {
  constructor(public readonly target: TargetDescriptor) {
    super(`No driver provider can handle target "${target.id}" (kind: ${target.kind})`);
    this.name = "NoProviderFoundError";
  }
}

export interface RouteMatch {
  provider: DriverProvider;
  score: number;
}

/**
 * Routes a TargetDescriptor to the registered DriverProvider with the highest
 * `canHandle(target)` score (> 0). Ties preserve registration order.
 */
export class TargetRouter {
  private readonly providers: DriverProvider[] = [];

  register(provider: DriverProvider): void {
    if (this.providers.some((p) => p.id === provider.id)) {
      throw new Error(`Driver provider "${provider.id}" is already registered`);
    }
    this.providers.push(provider);
  }

  unregister(providerId: string): void {
    const idx = this.providers.findIndex((p) => p.id === providerId);
    if (idx !== -1) {
      this.providers.splice(idx, 1);
    }
  }

  list(): readonly DriverProvider[] {
    return this.providers;
  }

  async route(target: TargetDescriptor): Promise<RouteMatch> {
    let best: RouteMatch | undefined;

    for (const provider of this.providers) {
      const rawScore = await provider.canHandle(target);
      const score = CanHandleScoreSchema.parse(rawScore);
      if (score <= 0) {
        continue;
      }
      if (!best || score > best.score) {
        best = { provider, score };
      }
    }

    if (!best) {
      throw new NoProviderFoundError(target);
    }

    return best;
  }
}
