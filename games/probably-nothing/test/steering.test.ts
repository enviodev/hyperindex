import { expect, test } from "vitest";
import { beside, Head, type Looking, Steering, type Turn } from "../src/ride/steering.ts";

const STEP = 1 / 30;
const degrees = Math.PI / 180;
const looking = (angle: number, more: Partial<Looking> = {}): Looking => ({ angle: angle * degrees, thing: null, isOnWords: false, isAtRest: false, ...more });
/** What the wagon does after somebody has looked there for so long. */
function after(seconds: number, look: Looking, steering = new Steering()) {
  let wish = steering.update(STEP, look);
  for (let now = STEP; now < seconds; now += STEP) wish = steering.update(STEP, look);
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
    thing: { to: "thing", z: thing.z, place: beside(thing) },
    thingInPassing: { to: "on" },
    thingUnderAnEyeThatRests: { to: "on" },
    wagon: { to: "stand" },
  });
});

test("the wagon is slower the further aside somebody looks, and at once for a finger on words, before anybody knows that it stays", () => {
  const attentionAt = (look: Looking, seconds = 2) => {
    const steering = new Steering();
    after(seconds, look, steering);
    return steering.attention;
  };
  const thing = { x: 2, z: -30 };
  const shares = [5, 15, 20, 25, 40].map((angle) => attentionAt(looking(angle, { thing })));
  const onWords = attentionAt(looking(0, { isOnWords: true }), 0.28);
  expect({ ahead: shares[0], isRising: shares.every((share, i) => i === 0 || share > shares[i - 1]!), isAllOfIt: shares.at(-1)! > 0.99, isNoticed: onWords > 0.6, resting: attentionAt(looking(40, { isAtRest: true })) }).toEqual({ ahead: 0, isRising: true, isAllOfIt: true, isNoticed: true, resting: 0 });
});

test("the wagon comes back for what it has rolled past under somebody's eyes, and not for what they find behind them", () => {
  const thing = { x: 2, z: -30 };
  const rolledPast = new Steering();
  after(1, looking(20, { thing }), rolledPast);
  expect({ rolledPast: after(1, looking(100, { thing }), rolledPast), foundBehind: after(1, looking(100, { thing })) }).toEqual({ rolledPast: { to: "thing", z: -30, place: null }, foundBehind: { to: "stand" } });
});

test("whoever looks ahead again after a look aside is on their way in a moment, whatever is being said", () => {
  const steering = new Steering();
  const aside = after(20, looking(60), steering);
  let seconds = 0;
  while (steering.update(STEP, looking(5)).to !== "on" && seconds < 10) seconds += STEP;
  expect({ aside, isAtOnce: seconds < 0.2 }).toEqual({ aside: { to: "stand" }, isAtOnce: true });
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
