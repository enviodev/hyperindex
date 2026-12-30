import { expect, test } from "vitest";
import { type Recorder, recordRide } from "./recording.ts";
import { openWorld } from "./world.ts";

const opening = openWorld();
/** What was told by itself more than once on a ride. */
async function toldTwice(playing: Recorder): Promise<string[]> {
  const { lines } = await recordRide(await opening, playing);
  const told = lines.filter(({ kind }) => kind === "story").map(({ text }) => text);
  return told.filter((text, i) => told.indexOf(text) < i);
}

// The wagon goes back a little to whatever is looked at, and a head that turns loses the scene. Either was enough to be told again, up to four times.
test("whoever only looks about at a scene isn't told the same twice", async () => {
  const [genesis, defi] = [await toldTwice({ ride: "genesis", player: "presses anywhere", screen: "computer", isStill: true, seed: 13 }), await toldTwice({ ride: "defi", player: "tries everything", screen: "computer" })];
  expect({ genesis, defi }).toEqual({ genesis: [], defi: [] });
});

test("whoever goes back to the start and comes again is told once more", async () => {
  const twice = await toldTwice({
    ride: "genesis", player: "does it", screen: "computer", until: 110,
    each({ world: { services: { input } }, second }) {
      // On from the start at the 60th second.
      const action = second > 40 && second < 60 ? "back" : "go";
      if (Math.round(second * 30) % 60 !== 0 || second < 40 || (action === "go" && second > 62)) return;
      input.press(action);
      input.release(action);
    },
  });
  expect(twice).not.toEqual([]);
});
