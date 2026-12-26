// How much has to come before there is something to see, and before the first ride. Counted in bytes, as a host sends them:
// seconds of this machine would say nothing about anybody's line.
import { gzipSync } from "node:zlib";
import { expect } from "vitest";
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import { LOOK_LIMITS } from "./look-limits.ts";

/** What every host sends packed. Pictures, sounds and models are packed already. */
const IS_PACKED = /\.(html|js|css|json|svg|txt|wasm)$|\/$/;
/** Bytes a second of an ordinary line, 10 Mbit/s: what Lighthouse takes for a computer at home. */
const LINE = 10e6 / 8;
const { loading } = LOOK_LIMITS;

const sizes = new Map<string, Promise<number>>();
function sizeOf(address: string): Promise<number> {
  let size = sizes.get(address);
  if (!size) {
    size = fetch(address).then(async (answer) => {
      const bytes = Buffer.from(await answer.arrayBuffer());
      return answer.ok ? (IS_PACKED.test(new URL(address).pathname) ? gzipSync(bytes).length : bytes.length) : 0;
    });
    sizes.set(address, size);
  }
  return size;
}
/** Megabytes of everything that has come so far, and the largest of it in the log. */
async function cameSoFar(game: WholeGame, what: string, only: "all" | "page"): Promise<number> {
  const addresses = await game.page.evaluate((only) => {
    const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    // What the page itself names comes before anything can be seen. The rest is asked for by the game, behind the first screen.
    const isNamed = ({ initiatorType }: PerformanceResourceTiming) => initiatorType === "script" || initiatorType === "link" || initiatorType === "css";
    return [location.origin + location.pathname, ...entries.filter((entry) => only === "all" || isNamed(entry)).map(({ name }) => name)];
  }, only);
  const all = await Promise.all([...new Set(addresses)].filter((address) => address.startsWith("http")).map(async (address) => ({ address: new URL(address).pathname, bytes: await sizeOf(address) })));
  const sum = all.reduce((sum, { bytes }) => sum + bytes, 0);
  const largest = all.sort((a, b) => b.bytes - a.bytes).slice(0, 12).map(({ address, bytes }) => `${address} ${Math.round(bytes / 1000)} kB`);
  game.log(`${what}: ${all.length} files, ${(sum / 1e6).toFixed(2)} MB. The largest: ${largest.join(", ")}`);
  return sum;
}

check("little has to come before the first screen and the first ride", async (game) => {
  await game.goTo("?ride=genesis&hall=0", { staysOff: true });
  await game.page.evaluate(() => performance.setResourceTimingBufferSize(5000));
  // The game starts to come once the computer is turned on.
  const firstScreen = await cameSoFar(game, "first screen", "page");
  await game.pressButton("Turn it on");
  await game.step(1.6);
  await game.pressButton(/START/);
  await game.until("the ride", ({ place }) => place === "ride", 60);
  const firstRide = await cameSoFar(game, "first ride", "all");
  const wrong = [
    ...(firstScreen / LINE > loading.firstScreen ? [`The first screen takes ${(firstScreen / LINE).toFixed(1)} s to come over 10 Mbit/s, and may take ${loading.firstScreen}.`] : []),
    ...(firstRide / LINE > loading.firstRide ? [`The first ride takes ${(firstRide / LINE).toFixed(1)} s to come over 10 Mbit/s, and may take ${loading.firstRide}.`] : []),
  ];
  expect(wrong).toEqual([]);
}, { address: "?ride=genesis&hall=0", hands: ["mouse"], drawOneOf: 100_000 });
