// What is better left alone: once is answered with a warning, and only the second time comes down.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CardId } from "../src/collapse/cards.ts";
import { FORKS } from "../src/collapse/forks.ts";
import type { Hands } from "../src/play/hands.ts";
import { HelpfulRobot } from "../src/play/machines/helpful-robot.ts";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { Notices } from "../src/play/machines/notices.ts";
import { loadTemptation } from "../src/play/temptations/index.ts";
import type { Ride } from "../src/ride/ride.ts";
import type { Line, RideLines } from "../src/story/script.ts";
import { TEMPTED } from "../src/story/collapse-lines.ts";
import { daylightUniforms } from "../src/world/daylight.ts";
import { ForestAllRound } from "../src/world/forest-all-round.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { CRUISE } from "../src/world/pace.ts";
import { paperOnly } from "./paper-only.ts";

const model = () => ({ parts: [{ geometry: new THREE.BoxGeometry(), material: new THREE.MeshStandardMaterial() }], size: new THREE.Vector3(1, 1, 1) });
vi.mock("../src/world/assets.ts", async (original) => ({ ...(await original<object>()), loadModel: async () => model() }));

const DT = 1 / 30;
const LINE_SECONDS = 5;
/** Nothing that falls takes longer. */
const FALL_SECONDS = 12;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

/** A ride of nothing but the temptation: a wagon that goes until something stops it, and somebody who only does what they are told. */
async function rideOf(look: "merge" | "letters" | "kitties" | "defi" | "head" | "locks", hall: number, owned: CardId[] = []) {
  const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
  const said: string[] = [];
  /** Whole metres before the end of the hall. */
  const told: object[] = [];
  const ahead = (): number => Math.round(ride.z + (hall + 1) * HALL_LENGTH);
  const speaking: { left: number; done(): void }[] = [];
  const offers: RideLines[] = [];
  const seen: { falling: CardId[]; down: CardId[] } = { falling: [], down: [] };
  const grips: Hands["held"][] = [];
  const talk = { busy: false, hush() {}, say: (lines: Line[]) => (said.push(...lines.map(([, text]) => text)), told.push({ says: ahead() }), new Promise<void>((done) => speaking.push({ left: LINE_SECONDS, done }))) };
  const light = () => new THREE.PointLight();
  const lamp = new THREE.Group().add(light());
  const ride = {
    scene: new THREE.Scene(), z: -(hall - 3) * HALL_LENGTH, isRolling: true, fast: false, brakes: new Map<string, number>(), stop: () => void (ride.isRolling = false), glanceAt: null, attention: { asks: () => true }, borrowedLights: [light(), light()], quests: { stopAt: null },
    hands: { held: null, claimed: null, stir: () => told.push({ stirs: ahead() }), add: (grip: Hands["held"]) => grips.push(grip) },
    services: { audio: silent, talk, gfx: { reducedMotion: false, camera: { aspect: 16 / 9 }, addShake() {}, dip() {}, fadeTo: async () => {} }, save: { data: { cards: owned } } },
    daylight: { setOpenings() {}, shade: 0, sunSide: null, forestAllRound: () => new ForestAllRound({ ...daylightUniforms }, false) }, told: { add: (offer: RideLines) => offers.push(offer) },
    tunnel: { falls: null, openings: [], makeEverySignSay() {} }, camera: new THREE.PerspectiveCamera(), cart: { group: new THREE.Group(), body: new THREE.Group(), tip: { forward: 0, left: 0 }, wagon: { lamp, wheels: [new THREE.Group(), new THREE.Group()] } },
    endIsHidden: false, hideEndOfLine: () => void (ride.endIsHidden = true), onFalling: (card: CardId) => seen.falling.push(card), onCollapse: (card: CardId) => seen.down.push(card),
  };
  ride.scene.add(lamp);
  const temptation = (await loadTemptation(look, ride as unknown as Ride))!;
  const roll = async (seconds: number) => {
    for (let time = 0; time < seconds; time += DT) {
      if (ride.isRolling) ride.z -= CRUISE * DT;
      temptation.update(DT);
      for (const line of speaking) if ((line.left -= DT) < 0) line.done();
      await Promise.resolve();
    }
  };
  /** Throws where the wagon never gets there. */
  const rollUntil = async (isThere: () => boolean) => {
    for (let time = 0; !isThere(); time += DT) {
      if (time > 60) throw new Error(`The wagon stands ${toIt().toFixed(1)} metres before it.`);
      await roll(DT);
    }
  };
  /** What hands do with it, whenever it can be taken hold of. */
  const go = async (): Promise<boolean> => {
    const grip = grips.find((one) => one!.enabled);
    if (!grip) return false;
    ride.hands.held = grip as never;
    await roll(DT);
    if (grip.verb === "pull") grip.onDone();
    if (grip.verb === "press") grip.onPress();
    if (grip.verb === "carry") {
      const socket = grip.sockets.find((one) => one.accepts(grip))!;
      grip.onDrop(socket, new THREE.Vector3());
      ride.hands.held = null;
      // What has been given away has to be taken back before it can be given away again.
      if (socket.id === "own-hook") return go();
    }
    ride.hands.held = null;
    return true;
  };
  /** Metres to where it stands. */
  const toIt = (): number => ride.z - temptation["at"].z;
  return { ride, said, offers, told, seen, grips, toIt, roll, rollUntil, go };
}

test.each([["merge", FORKS.twins.hall, "twins"], ["letters", FORKS.doorman.hall, "doorman"], ["kitties", FORKS.cats.hall, "cats"], ["defi", FORKS.yams.hall, "yams"], ["head", FORKS.robot.hall, "robot"], ["locks", FORKS.snooze.hall, "snooze"]] as const)("in %s the first go is answered with a warning, and only the second brings it down", async (look, hall, card) => {
  const { ride, said, seen, roll, rollUntil, go } = await rideOf(look, hall);
  await rollUntil(() => ride.z <= -(hall + 0.1) * HALL_LENGTH);
  const states: object[] = [];
  const note = (did: boolean) => states.push({ did, falling: [...seen.falling], down: [...seen.down] });
  note(await go());
  // Nobody can do it again before they have been told.
  await roll(LINE_SECONDS - 1);
  note(await go());
  await roll(3);
  const stands = !ride.isRolling;
  note(await go());
  await roll(1);
  note(false);
  await roll(FALL_SECONDS);
  note(await go());
  expect({ states, said, stands, endIsHidden: ride.endIsHidden }).toEqual({
    endIsHidden: true,
    states: [
      { did: true, falling: [], down: [] },
      { did: false, falling: [], down: [] },
      { did: true, falling: [], down: [] },
      { did: false, falling: [card], down: [] },
      { did: false, falling: [card], down: [card] },
    ],
    said: [TEMPTED[card].once[1]],
    stands: true,
  });
});

test.each([["merge", FORKS.twins.hall], ["letters", FORKS.doorman.hall], ["kitties", FORKS.cats.hall], ["defi", FORKS.yams.hall], ["head", FORKS.robot.hall], ["locks", FORKS.snooze.hall]] as const)("whoever leaves it alone rolls past in %s, and whoever has done it once can still go on", async (look, hall) => {
  const [kind, curious] = [await rideOf(look, hall), await rideOf(look, hall)];
  await kind.roll(22);
  await curious.rollUntil(() => curious.ride.z <= -(hall + 0.1) * HALL_LENGTH);
  await curious.go();
  await curious.roll(LINE_SECONDS + 3);
  const stood = !curious.ride.isRolling;
  curious.ride.isRolling = true;
  await curious.roll(8);
  const end = ({ ride, seen }: typeof kind) => ({ isPast: ride.z < -(hall + 1) * HALL_LENGTH, glances: ride.glanceAt !== null, seen });
  const untouched = { isPast: true, glances: false, seen: { falling: [], down: [] } };
  expect({ stood, kind: end(kind), curious: end(curious) }).toEqual({ stood: true, kind: untouched, curious: untouched });
});

test.each([["merge", FORKS.twins.hall], ["letters", FORKS.doorman.hall], ["kitties", FORKS.cats.hall], ["defi", FORKS.yams.hall], ["head", FORKS.robot.hall], ["locks", FORKS.snooze.hall]] as const)("in %s nobody can begin once they are nearly past it, or it would come down behind them", async (look, hall) => {
  const { seen, toIt, rollUntil, go } = await rideOf(look, hall);
  await rollUntil(() => toIt() <= 1.4);
  expect([await go(), seen]).toEqual([false, { falling: [], down: [] }]);
});

test("the wagon goes slower while somebody could take hold of it, and not once it has been done", async () => {
  const { ride, rollUntil, toIt, go, roll } = await rideOf("merge", FORKS.twins.hall);
  const braked = () => [...ride.brakes.values()];
  await rollUntil(() => toIt() < 10);
  const farAway = braked();
  await rollUntil(() => toIt() < 8);
  const near = braked();
  await go();
  await roll(DT);
  expect({ farAway, near, afterwards: braked() }).toEqual({ farAway: [], near: [0.5], afterwards: [] });
});

test("whoever takes hold of it from too far away is still driven up to it, and the wagon stands once it is in the hand", async () => {
  const { ride, grips, roll } = await rideOf("merge", FORKS.twins.hall);
  const [grip] = grips;
  ride.hands.claimed = grip as never;
  await roll(DT);
  const whileReaching = ride.isRolling;
  Object.assign(ride.hands, { claimed: null, held: grip });
  await roll(DT);
  expect({ whileReaching, inTheHand: ride.isRolling }).toEqual({ whileReaching: true, inTheHand: false });
});

test.each([["kitties", FORKS.cats.hall], ["defi", FORKS.yams.hall]] as const)("in %s it moves a little by itself, once", async (look, hall) => {
  const { told, roll } = await rideOf(look, hall);
  await roll(16);
  expect(told).toEqual([{ stirs: 14 }]);
});

test.each([["merge", FORKS.twins.hall], ["letters", FORKS.doorman.hall], ["kitties", FORKS.cats.hall], ["defi", FORKS.yams.hall], ["head", FORKS.robot.hall], ["locks", FORKS.snooze.hall]] as const)("nothing that falls in %s switches a light on or off, or every shader would be compiled again", async (look, hall) => {
  const { ride, seen, roll, rollUntil, go } = await rideOf(look, hall);
  const counts = new Set<number>();
  const count = () => {
    let lights = 0;
    ride.scene.traverseVisible((thing) => (lights += Number(thing instanceof THREE.Light)));
    counts.add(lights);
  };
  await rollUntil(() => ride.z <= -(hall + 0.1) * HALL_LENGTH);
  await go();
  await roll(LINE_SECONDS + 7);
  await go();
  for (let time = 0; time < FALL_SECONDS; time += DT) {
    await roll(DT);
    count();
  }
  expect({ down: seen.down.length, counts: [...counts] }).toEqual({ down: 1, counts: [1] });
});

test.each([[[0, 1]], [[1, 0]]])("the odd ones of the merge can be swapped in any order, each of them once: %j", async (order) => {
  const { ride, seen, roll, rollUntil, grips } = await rideOf("merge", FORKS.twins.hall);
  await rollUntil(() => ride.z <= -(FORKS.twins.hall + 0.1) * HALL_LENGTH);
  const free: boolean[][] = [];
  for (const i of order) {
    const grip = grips[0]!;
    if (grip.verb !== "carry") throw new Error("There is nothing to carry.");
    free.push(grip.sockets.map((socket) => socket.accepts(grip)));
    ride.hands.held = grip as never;
    await roll(DT);
    ride.hands.held = null;
    grip.onDrop(grip.sockets[i]!, new THREE.Vector3());
    await roll(FALL_SECONDS);
  }
  expect({ free, down: seen.down }).toEqual({ free: [[true, true], [order[0] !== 0, order[0] !== 1]], down: ["twins"] });
});

test("it is offered to whoever looks at where it stands, and never of itself", async () => {
  const { said, offers, roll } = await rideOf("letters", FORKS.doorman.hall);
  await roll(16);
  expect({ said, offers }).toEqual({ said: [], offers: [{ hall: FORKS.doorman.hall, about: [expect.any(Number), 1.15, expect.any(Number)], lines: [TEMPTED.doorman.offer] }] });
});

test("whoever has the card already is shown the first half three times as fast, and the rest as it is", async () => {
  const secondsOf = async (owned: CardId[]): Promise<number> => {
    const { ride, seen, roll, rollUntil, go } = await rideOf("kitties", FORKS.cats.hall, owned);
    await rollUntil(() => ride.z <= -(FORKS.cats.hall + 0.1) * HALL_LENGTH);
    await go();
    await roll(LINE_SECONDS + 7);
    await go();
    let seconds = 0;
    for (; !seen.down.length; seconds += DT) await roll(DT);
    return Math.round(seconds * 10) / 10;
  };
  expect([await secondsOf([]), await secondsOf(["cats"])]).toEqual([10.2, 8.2]);
});

test("the board that says he is welcome stands on its stake, however high the magnet has him by then", async () => {
  const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
  const robot = await HelpfulRobot.load(silent, true, { lamp: new THREE.Group(), wheel: new THREE.Group() });
  const show = vi.spyOn(Notices.prototype, "show");
  const boardWhenMagnetIsAt = (height: number): string => {
    robot.magnet = new THREE.Matrix4().makeTranslation(0, height, -6);
    robot.since = 10.5;
    show.mockClear();
    robot.update(0);
    robot.group.updateMatrixWorld(true);
    const [[notice, at], notices] = [show.mock.lastCall!, show.mock.contexts.at(-1) as Notices];
    const { x, y, z } = new THREE.Vector3().setFromMatrixPosition(at).applyMatrix4(notices.group.matrixWorld);
    return `${JSON.stringify(notice.lines)} ${[x, y, z].map((metres) => metres.toFixed(2))}`;
  };
  expect(boardWhenMagnetIsAt(8)).toBe(boardWhenMagnetIsAt(3));
  show.mockRestore();
});
