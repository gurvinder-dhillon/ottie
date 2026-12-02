export type DeferrableResource = AsyncDisposable | Disposable | (() => Promise<void> | void);

/**
 * LIFO async disposal stack aligned with ADR-003 (explicit resource
 * management). Supports `await using` as well as explicit `dispose()`.
 */
export class DisposalStack implements AsyncDisposable {
  private readonly callbacks: Array<() => PromiseLike<void> | void> = [];
  private disposed = false;

  get isDisposed(): boolean {
    return this.disposed;
  }

  defer(resource: DeferrableResource): void {
    if (this.disposed) {
      throw new Error("Cannot defer a resource on an already disposed stack");
    }

    if (typeof resource === "function") {
      this.callbacks.push(resource);
      return;
    }

    if (Symbol.asyncDispose in resource) {
      this.callbacks.push(() => resource[Symbol.asyncDispose]());
      return;
    }

    if (Symbol.dispose in resource) {
      this.callbacks.push(() => {
        resource[Symbol.dispose]();
      });
      return;
    }

    throw new TypeError("Unsupported deferrable resource");
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    const errors: unknown[] = [];
    while (this.callbacks.length > 0) {
      const fn = this.callbacks.pop();
      if (!fn) {
        continue;
      }
      try {
        await fn();
      } catch (err) {
        errors.push(err);
      }
    }

    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      throw new AggregateError(errors, `Multiple errors during LIFO disposal (${errors.length})`);
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.dispose();
  }
}
