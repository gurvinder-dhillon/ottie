import type { ObserveHandler, WrapHandler } from "@taskwright/protocol";

type AnyObserve = ObserveHandler<unknown>;
type AnyWrap = WrapHandler<unknown, unknown>;

/**
 * Observe-or-wrap events (ADR-006 §2). Observers run first, in registration order; then wrappers
 * run around the final handler, the first registered outermost. A wrapper continues with
 * `next(payload?)` (optionally changing the payload) or returns without it to short-circuit;
 * throwing blocks the action.
 */
export class EventBus {
  private readonly observers = new Map<string, AnyObserve[]>();
  private readonly wrappers = new Map<string, AnyWrap[]>();

  observe<P>(event: string, handler: ObserveHandler<P>): () => void {
    return add(this.observers, event, handler as AnyObserve);
  }

  wrap<P, R>(event: string, handler: WrapHandler<P, R>): () => void {
    return add(this.wrappers, event, handler as AnyWrap);
  }

  has(event: string): boolean {
    return (this.observers.get(event)?.length ?? 0) > 0 || (this.wrappers.get(event)?.length ?? 0) > 0;
  }

  async dispatch<P, R>(event: string, payload: P, handler: (payload: P) => Promise<R> | R): Promise<R> {
    for (const observe of [...(this.observers.get(event) ?? [])]) {
      await observe(payload);
    }
    const chain = [...(this.wrappers.get(event) ?? [])];
    const invoke = async (index: number, current: P): Promise<R> => {
      const wrapper = chain[index];
      if (!wrapper) return handler(current);
      return (await wrapper(current, (next?: unknown) => invoke(index + 1, (next ?? current) as P))) as R;
    };
    return invoke(0, payload);
  }
}

function add<H>(map: Map<string, H[]>, event: string, handler: H): () => void {
  const list = map.get(event) ?? [];
  list.push(handler);
  map.set(event, list);
  return () => {
    const current = map.get(event);
    if (!current) return;
    const index = current.indexOf(handler);
    if (index !== -1) current.splice(index, 1);
    if (current.length === 0) map.delete(event);
  };
}
