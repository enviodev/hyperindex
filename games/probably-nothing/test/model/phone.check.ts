import { readFileSync } from "node:fs";
import { MathUtils } from "three";
import { expect, test } from "vitest";
import type { CabinEvents, CabinState } from "../../src/cabin/cabin.ts";
import { DraggedView, Finger } from "../../src/engine/finger.ts";
import { Random } from "../../src/engine/math.ts";
import { byPhone, type PhoneRide, wrongOnPhone } from "./phone.ts";
import { openWorld, PICTURE, SCREENS, type World } from "./world.ts";

const opening = openWorld({ size: SCREENS.phone });
const { width, height } = SCREENS.phone;
/** Pixels that somebody slides, in so many seconds, and the degrees that the picture has to go along with it at least. */
const SLIDE = { pixels: 100, seconds: 0.3, degrees: 5 };
/** Seconds after which the light is where a finger stays, and the degrees that nobody sees. */
const LIGHT = { seconds: 0.15, degrees: 1 };

type Place = Parameters<World["step"]>[0];
const yawOf = (world: World) => 2 * Math.atan2(world.services.gfx.camera.quaternion.y, world.services.gfx.camera.quaternion.w);
/** Slides a finger across where nothing is, and tells how far the view has turned. */
async function slides(world: World, place: Place): Promise<number> {
  const steps = Math.round(SLIDE.seconds / PICTURE);
  world.point(0.4, 0.86, "pointerdown");
  await world.step(place, PICTURE);
  const before = yawOf(world);
  for (let i = 1; i <= steps; i++) {
    world.point(0.4 - ((SLIDE.pixels * 2) / width) * (i / steps), 0.86);
    await world.step(place, PICTURE);
  }
  const turned = MathUtils.radToDeg(Math.abs(yawOf(world) - before));
  world.point(0.4, 0.86, "pointerup");
  return turned;
}
const roomOf = async ({ services }: World, mood: CabinState["mood"], isOver = false) => {
  const { Cabin } = await import("../../src/cabin/cabin.ts");
  const state: CabinState = { completed: [], progress: 0, mood, isOver, kept: new Set(), fresh: null, leadsTo: null, asks: null, pages: [], oddOnes: [], cards: [], tempts: new Set(), hasTodaysBox: false, hasBlanket: false, hasPhoneBook: false, sentFor: null, isAfterTin: false, score: {} as CabinState["score"] };
  return Cabin.load(services, state, new Proxy({}, { get: () => () => {} }) as CabinEvents);
};

test("a slide of a thumb turns the view on the train and in every mood of the room, and the light is under a finger that stays", async () => {
  const world = await opening;
  const turned: Record<string, boolean> = {};
  const ride = await world.ride("genesis");
  ride.skipTo(2);
  await world.step(ride, 1);
  turned["on the train"] = (await slides(world, ride)) >= SLIDE.degrees;
  await world.step(ride, 1);
  world.point(-0.3, 0.5, "pointerdown");
  const { byLamp, view } = ride as unknown as { byLamp: { light: { at: { x: number; y: number } } }; view: { touch: { does: string } } };
  while (view.touch.does !== "stays") await world.step(ride, PICTURE);
  await world.step(ride, LIGHT.seconds);
  const { at } = byLamp.light, up = Math.tan(MathUtils.degToRad(world.services.gfx.camera.fov / 2));
  const away = MathUtils.radToDeg(Math.hypot((at.x - world.services.input.finger.x) * up * (width / height), (at.y - world.services.input.finger.y) * up));
  world.point(-0.3, 0.5, "pointerup");
  ride.dispose();
  for (const [name, mood, isOver] of [["an ordinary room", "ordinary", false], ["the dark room", "dark", false], ["the morning", "morning", false], ["the room when all is over", "ordinary", true]] as const) {
    world.startAgain({ size: SCREENS.phone });
    const room = await roomOf(world, mood, isOver);
    await world.step(room, 1);
    turned[name] = (await slides(world, room)) >= SLIDE.degrees;
    room.dispose();
  }
  expect({ turned, isLightThere: away <= LIGHT.degrees }).toEqual({ turned: { "on the train": true, "an ordinary room": true, "the dark room": true, "the morning": true, "the room when all is over": true }, isLightThere: true });
});

/** Degrees that the view may still go in two seconds after a finger has let go of it, on top of what the head comes back towards the way ahead, and how soon that counts. */
const LEFT_ALONE = { degrees: 2, from: 0.5, until: 2.5 };
/** Radians that the view has been led to what is told of, by which it is. */
const IS_LED = 0.1;
test("whoever turns the view while something is told of keeps it where they have turned it, to either side", { timeout: 120_000 }, async () => {
  const world = await opening;
  const went: Record<string, boolean> = {};
  for (const way of [1, -1]) {
    world.startAgain({ size: SCREENS.phone, seed: 3 });
    const ride = await world.ride("genesis");
    const { view } = ride as unknown as { view: { look: { yaw: number }; head: { yaw: number }; towardsTold: number } };
    world.point(0, 0.9, "pointerdown");
    await world.step(ride, PICTURE);
    world.point(0, 0.9, "pointerup");
    for (let waited = 0; waited < 60 && (Math.abs(view.towardsTold) < IS_LED || ride.speed < 0.5); waited += PICTURE) await world.step(ride, PICTURE);
    const side = Math.sign(view.towardsTold) * way;
    const isLed = Math.abs(view.towardsTold) >= IS_LED;
    world.point(-0.45 * side, 0.75, "pointerdown");
    await world.step(ride, PICTURE);
    for (let i = 1; i <= 9; i++) {
      world.point(-0.45 * side + 0.1 * i * side, 0.75);
      await world.step(ride, PICTURE);
    }
    world.point(0.45 * side, 0.75, "pointerup");
    await world.step(ride, LEFT_ALONE.from);
    const { look: { yaw }, head: { yaw: turned } } = view;
    let most = 0;
    await world.step(ride, LEFT_ALONE.until - LEFT_ALONE.from, () => (most = Math.max(most, Math.abs(view.look.yaw - yaw - (view.head.yaw - turned)))));
    ride.dispose();
    went[way === 1 ? "towards it" : "away from it"] = isLed && MathUtils.radToDeg(most) <= LEFT_ALONE.degrees;
  }
  expect(went).toEqual({ "towards it": true, "away from it": true });
});

test("whoever moves the light with the keys is told in the room what it is on, too", async () => {
  const world = await opening;
  world.startAgain({ size: SCREENS.computer });
  const room = await roomOf(world, "ordinary");
  await world.step(room, 1);
  const { hands } = room as unknown as { hands: { hovered: { id: string } | null } };
  const heard = new Set<string>();
  for (const [key, seconds] of [["KeyA", 1], ["KeyS", 0.6], ["KeyD", 2.5], ["KeyW", 0.6], ["KeyA", 2]] as const) {
    dispatchEvent(Object.assign(new Event("keydown"), { code: key }));
    await world.step(room, seconds, () => {
      const said = document.querySelector("#spoken")!.textContent ?? "";
      if (hands.hovered) heard.add(said);
    });
    dispatchEvent(Object.assign(new Event("keyup"), { code: key }));
  }
  room.dispose();
  expect({ areThingsNamed: heard.size > 1 && [...heard].every((said) => / E (presses it|pulls it|puts it where it goes)\./.test(said)), left: document.querySelector("#spoken")!.childElementCount }).toEqual({ areThingsNamed: true, left: 0 });
});

test("a finger that stays never selects a word and opens no menu", () => {
  const css = readFileSync(new URL("../../src/ui/style.css", import.meta.url), "utf8");
  const rule = (selector: string) => css.split("\n").find((line) => line.startsWith(selector)) ?? "";
  let isMenuKept = false;
  return opening.then(({ canvas }) => {
    canvas.dispatchEvent(Object.assign(new Event("contextmenu", { cancelable: true }), { preventDefault: () => (isMenuKept = true) }));
    expect({ words: /user-select: none; -webkit-user-select: none; -webkit-touch-callout: none/.test(rule("html, body")), game: /touch-action: none/.test(rule("#game")), isMenuKept }).toEqual({ words: true, game: true, isMenuKept: true });
  });
});

test("one finger never does two things, wherever and however it goes", () => {
  const random = new Random("strokes");
  const wrong: string[] = [];
  for (let stroke = 0; stroke < 5000; stroke++) {
    const [finger, view] = [new Finger(), new DraggedView()];
    const [seconds, angle, pixels] = [random.range(0.03, 1.5), random.range(0, Math.PI * 2), random.next() < 0.3 ? random.range(0, 9) : random.range(0, 300)];
    const did = new Set<string>();
    let turned = 0;
    for (let now = 0; now < seconds; now += PICTURE) {
      const gone = (pixels * now) / seconds;
      const at = { x: (Math.cos(angle) * gone * 2) / width, y: (Math.sin(angle) * gone * 2) / height };
      finger.update(PICTURE, at, true, { width, height });
      did.add(finger.does);
      const { left, up } = view.update(PICTURE, finger.does === "slides" ? at : null, { x: 0.4, y: 0.7 });
      turned += Math.abs(left) + Math.abs(up);
    }
    did.delete("touches");
    // It turns the picture if it slides, and holds the light if it stays: never both. What does neither is a tap.
    if (did.size > 1 || (turned > 0) !== (did.has("slides") && turned > 0) || (did.size === 0 && pixels > 12 && seconds > 0.3)) wrong.push(`${pixels.toFixed()} pixels in ${seconds.toFixed(2)} s: ${[...did].join(" and ")}`);
  }
  expect(wrong).toEqual([]);
});

/** The first halls of a ride are enough to see whether it has all come undone. ./phone.late.ts looks at all of every ride. */
const AT = { ride: "peg", until: 20 } as const;
test("an upright picture is mostly of what is near, and a wagon that comes up into it is found", async () => {
  const world = await opening;
  const now = await byPhone(world, AT);
  const sunk = await byPhone(world, { ...AT, put: (_, ride) => void Object.defineProperty((ride as unknown as { view: object }).view, "needsWagon", { get: () => true }) });
  const isWrong = (change: Partial<PhoneRide>) => wrongOnPhone({ ride: "a ride", wagon: 0.2, near: 0.6, nods: 1, nodsUnderFinger: 0, cutOff: [], ...change }).length > 0;
  expect({
    now: wrongOnPhone(now),
    gross: [wrongOnPhone(sunk).length > 0, isWrong({ wagon: 0.5 }), isWrong({ near: 0.1 }), isWrong({ nods: 30 }), isWrong({ nodsUnderFinger: 3 }), isWrong({ cutOff: ["a ball"] })],
    justOver: [isWrong({ wagon: 0.27 * 1.2 }), isWrong({ near: 0.5 / 1.2 }), isWrong({ nods: 6 })],
    harmless: [isWrong({ wagon: 0.27 * 0.8 }), isWrong({ near: 0.5 / 0.8 }), isWrong({ nods: 4 })],
  }).toEqual({ now: [], gross: [true, true, true, true, true, true], justOver: [true, true, true], harmless: [false, false, false] });
});
