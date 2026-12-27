import { expect, test } from "vitest";
import { beside, Head, type Looking, type Standing, Steering, type Turn } from "../src/ride/steering.ts";

const STEP = 1 / 30;
const degrees = Math.PI / 180;
const looking = (angle: number, more: Partial<Looking> = {}): Looking => ({ angle: angle * degrees, thing: null, isAtRest: false, ...more });
const ON_THE_WAY: Standing = { isAtStop: false, isTold: false };
/** What the wagon does after somebody has looked there for so long. */
function after(seconds: number, look: Looking, standing = ON_THE_WAY, steering = new Steering()) {
  let wish = steering.update(STEP, look, standing);
  for (let now = STEP; now < seconds; now += STEP) wish = steering.update(STEP, look, standing);
  return wish;
}

test("the wagon goes on where somebody looks ahead, back where they look behind, stands for what is beside it, and rolls up to a thing further on", () => {
  const thing = { x: -2.1, z: -40 };
  expect({
    ahead: after(1, looking(5)),
    aside: after(1, looking(60)),
    behind: after(1, looking(170)),
    thing: after(1, looking(18, { thing })),
    thingInPassing: after(0.2, looking(18, { thing })),
    thingUnderAnEyeThatRests: after(1, looking(4, { thing })),
    wagon: after(1, looking(5, { isAtRest: true })),
  }).toEqual({
    ahead: { to: "on" },
    aside: { to: "stand" },
    behind: { to: "back" },
    thing: { to: "thing", z: beside(thing) },
    thingInPassing: { to: "wait" },
    thingUnderAnEyeThatRests: { to: "on" },
    wagon: { to: "stand" },
  });
});

test("at something worth seeing it waits until all has been said and a little longer, and whoever looks at it has it for as long as they like", () => {
  const steering = new Steering();
  const seen = {
    told: after(20, looking(5), { isAtStop: true, isTold: true }, steering),
    justTold: after(1, looking(5), { isAtStop: true, isTold: false }, steering),
    later: after(2, looking(5), { isAtStop: true, isTold: false }, steering),
    looksAtIt: after(60, looking(50), { isAtStop: true, isTold: false }),
  };
  expect(seen).toEqual({ told: { to: "wait" }, justTold: { to: "wait" }, later: { to: "on" }, looksAtIt: { to: "stand" } });
});

test("a mouse at the edge and a finger that drags both turn the head all the way round, and near the way ahead it comes back to it", () => {
  const still: Turn = { pointer: { x: 0, y: 0 }, isDragging: false, isByMouse: false, isOnThing: false, half: { x: 0.36, y: 0.68 }, isLed: false, looks: { yaw: 0, pitch: 0 }, isRolling: true };
  const turned = (head: Head) => Math.round(Math.abs(head.yaw) / degrees);
  const turn = (head: Head, seconds: number, at: (now: number) => Partial<Turn>) => {
    for (let now = 0; now < seconds; now += STEP) head.update(STEP, { ...still, looks: head, ...at(now) });
    return turned(head);
  };
  const mouse = new Head(), finger = new Head();
  const byMouse = turn(mouse, 1.65, () => ({ pointer: { x: 1, y: 0 }, isByMouse: true }));
  const stays = turn(mouse, 5, () => ({}));
  for (let swipe = 0; swipe < 2; swipe++) {
    turn(finger, 0.5, (now) => ({ pointer: { x: -0.9 + now * 3.6, y: 0 }, isDragging: true }));
    turn(finger, 0.5, () => ({}));
  }
  const slight = new Head(), standing = new Head();
  turn(slight, 0.15, () => ({ pointer: { x: 1, y: 0 }, isByMouse: true }));
  const beside = turn(standing, 0.15, () => ({ pointer: { x: 1, y: 0 }, isByMouse: true }));
  expect({ isMouseRound: byMouse > 170, staysThere: stays === byMouse, isFingerRound: turned(finger) > 120, comesBack: turn(slight, 4, () => ({})), staysWhileStanding: turn(standing, 4, () => ({ isRolling: false })) === beside, isLedBack: turn(mouse, 3, () => ({ isLed: true })) }).toEqual({ isMouseRound: true, staysThere: true, isFingerRound: true, comesBack: 0, staysWhileStanding: true, isLedBack: 0 });
});

test("a thing that rolls along at the edge of the picture doesn't hold the head of a mouse at the very edge", () => {
  const turnedOn = (x: number) => {
    const head = new Head();
    head.update(STEP, { pointer: { x, y: 0 }, isDragging: false, isByMouse: true, isOnThing: true, half: { x: 0.36, y: 0.68 }, isLed: false, looks: { yaw: 0, pitch: 0 }, isRolling: false });
    return head.yaw !== 0;
  };
  expect({ nearIt: turnedOn(0.9), atIt: turnedOn(0.99) }).toEqual({ nearIt: false, atIt: true });
});

test("whoever has looked ahead all the way to something worth seeing still has time for it", () => {
  const steering = new Steering();
  const ahead = { angle: 0, thing: null, isAtRest: false };
  const wishes = (seconds: number, isAtStop: boolean) => Array.from({ length: seconds * 10 }, () => steering.update(0.1, ahead, { isAtStop, isTold: false }).to);
  wishes(20, false);
  expect([...new Set(wishes(2, true)), wishes(1, true).at(-1)]).toEqual(["wait", "on"]);
});
