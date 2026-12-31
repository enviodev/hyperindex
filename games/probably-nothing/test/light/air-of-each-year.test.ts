import * as THREE from "three";
import { beforeAll, expect, test } from "vitest";
import { LOOKS } from "../../src/ride/looks-of-rides.ts";
import { type RideId, RIDES } from "../../src/together/rides.ts";
import { HALL_LENGTH, mistOf } from "../../src/world/hall-light.ts";
import { openWorld, SCREENS } from "../model/world.ts";
import { type Dot, LightOnPaper, lightOf, lstarOf, oklabDistance, readShaders, type Rgb } from "./lens-on-paper.ts";

// Every ride is known by its air before anything in it is seen: amber mist, blue night, lilac. What is near keeps its own colour, or a hall would be a glass of milk.

/** What the air was in every ride at first, and still is near by. */
const PLUM = "#2b1a2c";
const [NEAR, FURTHER] = [[4, 8, 13], [4, 13, 26, 39, 52]] as const;
const END = 52;
/** Two colours that are no further apart than this are one, and which way they lean is rounding. */
const INVISIBLE = 0.5;
type Kind = "wall" | "floor";
const KINDS: readonly Kind[] = ["wall", "floor"];
interface Seen {
  /** What is seen at the end of the tunnel. */
  far: Record<Kind, Rgb>;
  /** How far the nearest things have moved from what they were in plum air. */
  moved: number[];
  /** Wall beside floor, for somebody who goes away from the two of them. The light on them stays. */
  contrast: number[];
}
const seen = {} as Record<RideId, Seen>;
/** A wall in the air of the wood, by the shader of the game and by that of three. */
let ofTheWood: (readonly [game: Rgb, plain: Rgb])[] = [];
const PLAIN = readShaders((text) => text.replace(/mix\( gl_FragColor\.rgb, .*, fogFactor \)/, "mix( gl_FragColor.rgb, fogColor, fogFactor )"));
beforeAll(async () => {
  const size = { ...SCREENS.computer, isStill: true }, world = await openWorld({ size });
  for (const id of RIDES) {
    world.startAgain({ size });
    const ride = await world.ride(id), { bounce, wall } = ride.tunnel.style, { air, fog } = LOOKS[id];
    ride.tunnel.update(0, 0);
    const dots = (at: number, metres: number): Record<Kind, Dot> => {
      const eye = new THREE.Vector3(0, 1.55, at + metres);
      return { wall: { paint: lightOf(bounce.walls), at: new THREE.Vector3(-wall, 1.5, at), normal: new THREE.Vector3(1, 0, 0), eye }, floor: { paint: lightOf(bounce.floor), at: new THREE.Vector3(1.2, 0, at), normal: new THREE.Vector3(0, 1, 0), eye } };
    };
    const inAir = (mist: THREE.FogExp2) => {
      ride.scene.fog = mist;
      const light = LightOnPaper.of(ride, new THREE.Vector3(0, -1, 0));
      return (at: number, metres: number) => {
        const { wall: aWall, floor } = dots(at, metres);
        return { wall: light.seen(aWall), floor: light.seen(floor) };
      };
    };
    const [before, now] = [inAir(new THREE.FogExp2(PLUM, fog)), inAir(mistOf(air, fog))], from = -HALL_LENGTH;
    seen[id] = {
      far: now(from - END, END),
      moved: NEAR.flatMap((metres) => KINDS.map((kind) => oklabDistance(before(from - metres, metres)[kind], now(from - metres, metres)[kind]))),
      contrast: FURTHER.map((metres) => now(from - 4, metres)).map(({ wall: aWall, floor }) => oklabDistance(aWall, floor)),
    };
    if (id === "genesis") {
      ride.scene.fog = new THREE.FogExp2("#c0c890", fog);
      const [game, plain] = [undefined, PLAIN].map((shaders) => LightOnPaper.of(ride, new THREE.Vector3(0, -1, 0), shaders)) as [LightOnPaper, LightOnPaper];
      ofTheWood = NEAR.map((metres) => dots(from - metres, metres).wall).map((dot) => [game.seen(dot), plain.seen(dot)]);
    }
    ride.dispose();
  }
}, 100_000);

test("no tunnel ends in the dark, but for the one that is told to be dark", () => {
  const dark = RIDES.filter((id) => KINDS.some((kind) => lstarOf(seen[id].far[kind]) < 37));
  expect(dark).toEqual(["locks"]);
});
test("any two rides can be told apart by their air", () => {
  const pairs = RIDES.flatMap((one, i) => RIDES.slice(i + 1).map((other) => ({ pair: `${one} and ${other}`, by: Math.min(...KINDS.map((kind) => oklabDistance(seen[one].far[kind], seen[other].far[kind]))) }))).sort((a, b) => a.by - b.by);
  expect({ many: pairs.length, alike: pairs.filter(({ by }) => by < 4), isMedianEnough: pairs[pairs.length >> 1]!.by >= 12 }).toEqual({ many: 78, alike: [], isMedianEnough: true });
});
test("near things keep their colour", () => {
  expect(RIDES.filter((id) => Math.max(...seen[id].moved) > 2)).toEqual([]);
});
test("every step away makes wall and floor more alike, so depth can be seen", () => {
  expect(RIDES.filter((id) => seen[id].contrast.some((now, i, all) => i > 0 && now >= all[i - 1]! && now > INVISIBLE))).toEqual([]);
});
test("air of any other colour, like the wood's, has it from the first metre on", () => {
  expect(ofTheWood.map(([game, plain]) => oklabDistance(game, plain))).toEqual(NEAR.map(() => 0));
});
