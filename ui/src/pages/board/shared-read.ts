/** A caller owns its wait, never the controller of the underlying operation.
 * Retire synchronously before aborting: a new caller may arrive during abort
 * dispatch, before the old request even has a stream ID. */
export class SharedRead<T> {
  private readonly controller = new AbortController();
  private readonly result: Promise<T>;
  private waiting = 0;
  private readonly discard: () => void;
  pending = true;

  constructor(start: (signal: AbortSignal) => Promise<T>, done: (value: T) => void, discard: () => void) {
    this.discard = discard;
    this.result = start(this.controller.signal);
    this.result.then(value => {
      if (!this.pending) return;
      this.pending = false;
      done(value);
    }, () => {
      if (!this.pending) return;
      this.pending = false;
      this.discard();
    });
  }

  join(signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (!this.pending) return this.result;
    this.waiting++;
    // A caller without a signal stays until settlement.
    if (!signal) return this.result;
    return new Promise<T>((resolve, reject) => {
      const leave = () => {
        reject(signal.reason);
        if (--this.waiting === 0 && this.pending) {
          this.pending = false;
          this.discard();
          this.controller.abort();
        }
      };
      signal.addEventListener('abort', leave, {once:true});
      this.result.then(
        value => { signal.removeEventListener('abort', leave); resolve(value); },
        error => { signal.removeEventListener('abort', leave); reject(error); },
      );
    });
  }
}
