import type { GuidedAction } from "./guided";

/** Inputs the user sends while an attempt runs. */
export type Command =
  | { type: "totp"; code: string }
  | { type: "use_code" }
  | { type: "choose"; id: string }
  | { type: "guided"; action: GuidedAction };

/** Single-consumer async queue: the driver waits on it instead of sleeping, so commands act immediately. */
export class CommandQueue {
  private readonly items: Command[] = [];
  private waiter: ((command: Command | undefined) => void) | null = null;

  push(command: Command): void {
    if (this.waiter) {
      const resolve = this.waiter;
      this.waiter = null;
      resolve(command);
      return;
    }
    this.items.push(command);
  }

  /** Next command, or undefined after `timeoutMs` or on abort. */
  next(timeoutMs: number, signal?: AbortSignal): Promise<Command | undefined> {
    const queued = this.items.shift();
    if (queued) return Promise.resolve(queued);
    if (signal?.aborted) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const finish = (command: Command | undefined) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (this.waiter === finish) this.waiter = null;
        resolve(command);
      };
      const onAbort = () => finish(undefined);
      const timer = setTimeout(() => finish(undefined), timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiter = finish;
    });
  }

  clear(): void {
    this.items.length = 0;
  }
}
