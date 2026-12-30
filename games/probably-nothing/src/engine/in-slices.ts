// Long sums, such as a tune or a sound, done a little at a time, so that pictures and presses come in between. A worker would
// do it, too, but the policy in docs/HOSTING.md allows none.

/** Samples between two chances to put the work aside. */
const PIECE = 1024;
/** Milliseconds: a third of a picture. */
const SLICE = 6;

/** A long loop that can be put aside: `work` does everything from the one up to the other. */
export function* inPieces(count: number, work: (from: number, to: number) => void): Generator<void, void> {
  for (let from = 0; from < count; from += PIECE) {
    work(from, Math.min(count, from + PIECE));
    yield;
  }
}

/** Does the work for a few milliseconds, lets the page have its turn, and goes on. It begins with the page's turn. */
export function inSlices<T>(work: Generator<void, T>, most = SLICE): Promise<T> {
  return new Promise((resolve, reject) => {
    // Waits for its turn, but not for the four milliseconds that a timer takes at least.
    const { port1: next, port2: later } = new MessageChannel();
    next.onmessage = () => {
      try {
        const until = performance.now() + most;
        do {
          const { done, value } = work.next();
          if (!done) continue;
          next.close();
          return resolve(value);
        } while (performance.now() < until);
        later.postMessage(null);
      } catch (error) {
        next.close();
        reject(error);
      }
    };
    later.postMessage(null);
  });
}

/** The same work in one go. */
export function atOnce<T>(work: Generator<void, T>): T {
  for (;;) {
    const { done, value } = work.next();
    if (done) return value;
  }
}
