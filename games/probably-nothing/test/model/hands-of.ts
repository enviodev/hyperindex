import type * as THREE from "three";
import type { Hands } from "../../src/play/hands.ts";
import type { Act } from "../../src/play/quest.ts";
import { line } from "../../src/world/line.ts";
import type { World } from "./world.ts";

/** Where somebody looks who wants to get on: ahead, a little above the middle. */
const AHEAD = { x: 0, y: 0.16 };
/** Halves of the picture that an arrow key moves the light in a second, at least. The game never takes a step of more than a twentieth. */
const LIGHT_GOES = 1.9;
/** Nearer than this to a thing is on it: half of what an arrow key does in one picture, and a little. */
const nearEnough = (dt: number): number => LIGHT_GOES * Math.min(dt, 0.05) * 0.51;
/** The head turns after a pointer at either side of the picture, and further away from whatever it was to be on. */
const EDGE = { x: 0.74, y: 0.94 };

/** Of its way that a hand pulls a handle in a second. */
const PULLS = 1.1;

/** Whatever somebody plays with. */
export interface Hand {
  /** A little of what gets this done. Call it once in each picture. */
  do(act: Act, dt: number, hands: Hands): void;
  /** Leaves everything as it is, for as long as somebody only watches. */
  rest(): void;
  /** Nothing is held or pressed, and they look ahead. */
  lookAhead(): void;
}

/** A mouse or a finger. */
export const pointerOf = (world: World): Hand => ({
  do(act, dt, hands) {
    // Whoever follows a wire round its loops isn't quicker than the bead is by itself.
    const isOnTrack = "grip" in act && act.grip === hands.held && act.grip.verb === "pull" && act.grip.isTrack === true;
    const pace = isOnTrack && act.grip.verb === "pull" ? 1 / (act.grip.byItself ?? 1) / PULLS : 1;
    world.services.input.perform(act, dt * Math.min(1, pace), hands);
  },
  rest() {},
  lookAhead() {
    world.services.input.release("press");
    world.point(AHEAD.x, AHEAD.y);
  },
});

/** Seconds without it lighting up after which the light is brought to all sides of a thing, halves of the picture away, and after which they press all the same. */
const [FEELS_AFTER, GIVES_UP] = [1.5, 8];
const AROUND = [{ x: 0, y: 0 }, { x: 0, y: 0.05 }, { x: 0.05, y: 0 }, { x: 0, y: -0.05 }, { x: -0.05, y: 0 }] as const;
const ARROWS = { x: ["ArrowRight", "ArrowLeft"], y: ["KeyR", "KeyF"] } as const;
/** Nothing but a keyboard: the arrows, R and F bring the light to a thing, and E takes hold of it. */
export function keysOf(world: World): Hand {
  const down = new Set<string>();
  /** Seconds. */
  let sincePicture = 1 / 30;
  const key = (code: string, isDown: boolean) => {
    if (down.has(code) === isDown) return;
    isDown ? down.add(code) : down.delete(code);
    pressKey(code, isDown ? "keydown" : "keyup");
  };
  /** Whether the light is there. */
  const bringTo = ({ x, y }: { x: number; y: number }): boolean => {
    const { finger } = world.services.input;
    const near = nearEnough(sincePicture);
    const off = { x: Math.max(-EDGE.x, Math.min(EDGE.x, x)) - finger.x, y: Math.max(-EDGE.y, Math.min(EDGE.y, y)) - finger.y };
    for (const axis of ["x", "y"] as const) {
      const [more, less] = ARROWS[axis];
      key(more, off[axis] > near);
      key(less, off[axis] < -near);
    }
    return Math.abs(off.x) <= near && Math.abs(off.y) <= near;
  };
  const inPicture = (point: THREE.Vector3, camera: THREE.Camera) => line.toWorld(point).project(camera);
  const letGo = () => {
    for (const code of [...down]) key(code, false);
  };
  let since = 0;
  let along = 0;
  return {
    do(act, dt, hands) {
      sincePicture = dt;
      if (act.do === "wait" || act.do === "choose") return letGo();
      if (act.do === "shine") return void (key("KeyE", false), bringTo(inPicture(act.at, hands.camera)));
      since += dt;
      const { grip } = act;
      if (!down.has("KeyE")) {
        const { x, y } = inPicture(hands.pointOf(grip), hands.camera);
        // Something small, or half behind another thing: they feel their way round it until it lights up.
        const beside = since > FEELS_AFTER ? AROUND[Math.floor(since) % AROUND.length]! : AROUND[0]!;
        if (!bringTo({ x: x + beside.x, y: y + beside.y }) || since < 0.5 || (hands.hovered !== grip && since < GIVES_UP)) return;
        [since, along] = [0, hands.pulled(grip)];
        return key("KeyE", true);
      }
      const isThere = () => {
        if (act.do === "press") return since > 0.1;
        if (hands.held !== grip) return bringTo(inPicture(hands.pointOf(grip), hands.camera)) && since > 3;
        if (act.do === "carry") {
          const end = act.to.on.localToWorld(act.to.at.clone());
          const origin = grip.object.getWorldPosition(end.clone());
          return bringTo(inPicture(hands.pointOf(grip).sub(origin).add(end), hands.camera)) && since > 0.25;
        }
        along = Math.min(1, along + dt * 0.8);
        // An arrow key isn't let go of at just the right place, but a little after it.
        const [from, to] = [hands.pointerAt(Math.max(0, along - 0.4)), hands.pointerAt(along)];
        bringTo(along < 1 ? to : { x: to.x + (to.x - from.x), y: to.y + (to.y - from.y) });
        return false;
      };
      if (!isThere() && since < 6) return;
      key("KeyE", false);
      since = 0;
    },
    rest: letGo,
    lookAhead() {
      key("KeyE", false);
      bringTo(AHEAD);
    },
  };
}
/** What a key is called that isn't a letter, by its place on the keyboard. */
const NAMES: Record<string, string> = { Space: " ", Enter: "Enter", Escape: "Escape" };
export function pressKey(code: string, kind: "keydown" | "keyup"): void {
  dispatchEvent(Object.assign(new Event(kind), { code, key: NAMES[code] ?? code.replace(/^(Key|Digit)/, ""), repeat: false, metaKey: false, ctrlKey: false }));
}
export function tapKey(code: string): void {
  pressKey(code, "keydown");
  pressKey(code, "keyup");
}
