/** Seconds that all checks may take together, on two workers. Whoever waits for longer stops running them. */
const MOST = 420;

/** Fails the run as a whole: no single check notices that there are too many of them. */
export default function begin(): () => void {
  const began = performance.now();
  return () => {
    const seconds = Math.round((performance.now() - began) / 1000);
    if (seconds > MOST) throw new Error(`The checks took ${seconds} s, and ${MOST} are the most. Give the dearest of them a name that ends in .late.ts, or let two share what they play.`);
  };
}
