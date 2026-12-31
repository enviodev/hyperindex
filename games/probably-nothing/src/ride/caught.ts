import * as THREE from "three";
import { clamp, lerp, smoothstep } from "../engine/math.ts";
import { Spring } from "../engine/spring.ts";
import type { Keeper, LooseToy, LooseToys } from "../play/loose.ts";
import type { Caught as Answer, Save } from "../save.ts";
import { type Gm9, HEAD_TOP, type Pose } from "../world/gm9.ts";

/** Metres a second from which something has hit him. What is only laid down leans against him. */
export const COUNTS_FROM = 1.5;
/** Seconds that he looks at whoever has thrown it. */
const LOOKS = 1.2;
/** Seconds: his hand gets there, he looks at the toy, he looks at the driver and not away again, his hand goes out over the side, nothing happens, and the toy is gone. Then he blinks, slowly. */
export const CATCH = { gets: 0.12, sees: 0.5, eyes: 0.9, out: 0.6, nothing: 0.8, untilBlink: 0.6, blinks: 0.5 } as const;
/** The second at which each of these begins. */
export const AT = (() => {
  const eyes = CATCH.gets + CATCH.sees;
  const out = eyes + CATCH.eyes;
  const opens = out + CATCH.out + CATCH.nothing;
  return { eyes, out, opens, blinks: opens + CATCH.untilBlink, over: opens + CATCH.untilBlink + CATCH.blinks };
})();
/** From his feet: beside his face, or whoever sees him wouldn't see his eyes. */
const HOLDS = new THREE.Vector3(0.21, 0.1, 0.1);
/** Metres from the middle of the wagon to its side, and from there to what he holds out, and how far behind its front that is. */
const OVER_THE_SIDE = { side: 0.68, beside: 0.05, z: -0.6 };
/** From the middle of a hand up to what lies on it. */
const PALM = 0.026;
/** Metres a second to the side: he doesn't throw it, he lets go. */
const LETS_GO = 0.3;
/** Seconds that it takes to his head, and that he looks up at it. It sinks in so many metres. */
const HAT = { gets: 0.2, looksUp: 0.5, sinks: 0.02, x: -0.012 };
/** Seconds that he feels for it once it is gone. */
const PATS = 0.8;
/** In this order, the first time. */
const ANSWERS: readonly Answer[] = ["looks", "drops", "wears"];
/** Seconds on the rails before he does the same again, as long as a remark waits. */
const AGAIN_AFTER = 600;
/** The share of the picture that something on his head may hide. */
export const HIDES_AT_MOST = 0.02;

export interface CaughtHost {
  readonly gm9: Gm9;
  readonly toys: Pick<LooseToys, "give" | "fall">;
  /** What the driver sees with, where the wagon is. */
  readonly camera: THREE.PerspectiveCamera;
  /** Metres a second, as `Ride` has it. */
  readonly speed: number;
  /** Nothing comes down, he hasn't said goodbye, and it is no ride on which people lost what they had. He does it without a sound, so it may be while somebody speaks. */
  readonly isInTheMood: boolean;
  readonly isStill: boolean;
  /** What he has done about others, on this ride and before it. */
  readonly remembers: { data: Pick<Save["data"], "caught" | "played">; write(): void };
}

type Doing = { is: "looking" | "patting"; since: number } | { is: "catching"; toy: LooseToy; since: number; from: THREE.Vector3; hasOpened: boolean };

/** GM-9 and whatever is thrown at him. The first of the evening bounces off, the second he drops over the side, and the third he wears, on whichever rides that is. After that it is the one that was longest ago. He never says a word about it. */
export class Caught {
  private readonly host: CaughtHost;
  private doing: Doing | null = null;
  private hat: { toy: LooseToy; since: number; from: THREE.Vector3; sinks: Spring } | null = null;

  constructor(host: CaughtHost) {
    this.host = host;
  }
  /** `from`: 1 is from behind him. */
  hit(toy: LooseToy | undefined, speed: number, from: 1 | -1): void {
    const { host } = this;
    if (speed < COUNTS_FROM) return;
    host.gm9.knock(from);
    if (!toy || !host.isInTheMood || this.doing) return;
    const answer = this.next(toy);
    if (answer === null) return;
    if (answer === "looks") this.doing = { is: "looking", since: 0 };
    else if (answer === "drops") this.catch(toy);
    else this.wear(toy);
    const { data } = host.remembers;
    data.caught = { ...data.caught, [answer]: data.played };
    host.remembers.write();
  }
  /** Null: he has done it all only just now, or can't wear that one, and only blinks. */
  private next(toy: LooseToy): Answer | null {
    const { host } = this;
    const { caught, played } = host.remembers.data;
    const longAgo = (answer: Answer) => played - (caught[answer] ?? -Infinity);
    const fits = () => this.hat === null && hides(toy, host.gm9, host.camera) <= HIDES_AT_MOST;
    const [next = null] = ANSWERS.filter((answer) => longAgo(answer) >= AGAIN_AFTER && (answer !== "wears" || fits())).sort((one, other) => (longAgo(one) === longAgo(other) ? 0 : longAgo(other) - longAgo(one)));
    return next;
  }

  private catch(toy: LooseToy): void {
    const { toys, gm9 } = this.host;
    toys.give(toy, { isOffered: false, onTaken: () => {} }, gm9.body);
    this.doing = { is: "catching", toy, since: 0, from: toy.object.position.clone(), hasOpened: false };
  }
  private wear(toy: LooseToy): void {
    const { toys, gm9 } = this.host;
    const keeper: Keeper = { isOffered: true, onTaken: () => {
      if (this.hat?.toy !== toy) return;
      this.hat = null;
      if (this.host.isInTheMood) this.doing = { is: "patting", since: 0 };
    } };
    toys.give(toy, keeper, gm9.head);
    const sinks = new Spring(3, 0.4);
    this.hat = { toy, since: 0, from: toy.object.position.clone(), sinks };
  }

  update(dt: number): void {
    const { host: { gm9 }, doing, hat } = this;
    if (doing) doing.since += dt;
    const pose: Partial<Pose> = hat ? this.wearing(hat, dt) : {};
    if (doing?.is === "looking") Object.assign(pose, this.eyesOnDriver, { lids: 0.5 });
    if (doing?.is === "patting") Object.assign(pose, patting(doing.since));
    if (doing?.is === "catching") Object.assign(pose, this.catching(doing));
    if (doing && doing.since >= { looking: LOOKS, patting: PATS, catching: AT.over }[doing.is]) this.doing = null;
    gm9.catches = Object.keys(pose).length > 0 ? pose : null;
  }
  private get eyesOnDriver(): Partial<Pose> {
    const { gm9, camera } = this.host;
    return gm9.lookingAt(camera.position);
  }

  private catching(doing: Extract<Doing, { is: "catching" }>): Partial<Pose> {
    const { toy, from } = doing;
    const { gm9, toys, isStill, isInTheMood, speed } = this.host;
    // Something comes down, or it is time to say goodbye: then he lets go of it where it is.
    if (!isInTheMood && !doing.hasOpened) {
      doing.since = AT.over;
      toys.fall(toy, new THREE.Vector3(LETS_GO, 0, -speed));
      return {};
    }
    const { since } = doing;
    const { radius } = sizeOf(toy.object);
    const moves = (begins: number, seconds: number) => (isStill ? Number(since >= begins) : smoothstep(begins, begins + seconds, since));
    const side = gm9.body.worldToLocal(gm9.group.parent!.localToWorld(new THREE.Vector3(OVER_THE_SIDE.side + OVER_THE_SIDE.beside + radius, 0, OVER_THE_SIDE.z)));
    const hand = HOLDS.clone().lerp(side.setY(HOLDS.y), moves(AT.out, CATCH.out));
    if (!doing.hasOpened) {
      toy.object.position.lerpVectors(from, hand.clone().setY(hand.y + PALM), isStill ? 1 : smoothstep(0, CATCH.gets, since));
      toy.object.quaternion.slerp(STANDS, isStill ? 1 : clamp(since / CATCH.gets, 0, 1) * 0.3);
    }
    if (since >= AT.opens && !doing.hasOpened) {
      doing.hasOpened = true;
      toys.fall(toy, new THREE.Vector3(LETS_GO, 0, -speed));
    }
    const back = doing.hasOpened ? smoothstep(AT.opens + 0.2, AT.blinks, since) : 0;
    const blinks = since - AT.blinks;
    const lids = blinks < 0 ? 0.5 : blinks > CATCH.blinks * 0.25 && blinks < CATCH.blinks * 0.75 ? 1 : 0.5;
    const eyes = since < AT.eyes ? gm9.lookingAt(gm9.body.localToWorld(toy.object.position.clone())) : this.eyesOnDriver;
    return { ...eyes, lids: since < AT.eyes ? 0 : lids, ...(back < 1 && { rightX: lerp(hand.x, 0.135, back), rightY: lerp(hand.y, 0.06, back), rightZ: lerp(hand.z, 0.03, back), rightTurn: -lerp(Math.PI / 2, Math.PI, back) }) };
  }
  private wearing(hat: NonNullable<Caught["hat"]>, dt: number): Partial<Pose> {
    const { toy, from, sinks } = hat;
    const { isStill } = this.host;
    const before = hat.since;
    hat.since += dt;
    if (before < HAT.gets && hat.since >= HAT.gets && !isStill) sinks.push(-HAT.sinks);
    const share = isStill ? 1 : clamp(hat.since / HAT.gets, 0, 1);
    toy.object.position.lerpVectors(from, new THREE.Vector3(HAT.x, HEAD_TOP, 0), share);
    toy.object.position.y += Math.sin(share * Math.PI) * 0.08 + sinks.to(0, dt);
    toy.object.quaternion.slerp(STANDS, share);
    // It pushes his aerial over.
    return { aerial: -1.1, ...(hat.since < HAT.gets + HAT.looksUp && !this.doing && { eyesX: 0, eyesY: 1, back: -0.06 }) };
  }
}
const STANDS = new THREE.Quaternion();
/** Once on the head, where it was. */
function patting(since: number): Partial<Pose> {
  const there = smoothstep(0, 0.2, since) * (1 - smoothstep(PATS - 0.2, PATS, since));
  const pats = Math.max(0, Math.sin(((since - 0.25) / 0.25) * Math.PI)) * Number(since > 0.25 && since < 0.5) * 0.03;
  return { eyesY: 0.8 * there, rightX: lerp(0.135, 0.06, there), rightY: lerp(0.06, 0.315, there) + pats, rightZ: lerp(0.03, 0.02, there), rightTurn: -lerp(Math.PI, Math.PI * 0.75, there) };
}

/** How wide it is to each side, and how large it is as a whole. */
function sizeOf(object: THREE.Object3D): { radius: number; size: THREE.Vector3 } {
  const box = new THREE.Box3();
  object.updateWorldMatrix(true, true);
  const back = object.matrixWorld.clone().invert();
  object.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    node.geometry.computeBoundingBox();
    box.union(node.geometry.boundingBox!.clone().applyMatrix4(back.clone().multiply(node.matrixWorld)));
  });
  const size = box.getSize(new THREE.Vector3()).multiply(object.getWorldScale(new THREE.Vector3()));
  return { radius: Math.max(size.x, size.z) / 2, size };
}
/** The share of the picture that something would take on his head. */
export function hides({ object, fills }: Pick<LooseToy, "object" | "fills">, { head, body }: Gm9, camera: THREE.PerspectiveCamera): number {
  const { size: { x: wide, y: tall, z: deep } } = sizeOf(object);
  const way = camera.position.clone().sub(head.localToWorld(new THREE.Vector3(0, HEAD_TOP, 0)));
  const ahead = way.clone().negate().dot(camera.getWorldDirection(new THREE.Vector3()));
  const high = 2 * ahead * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  // As he has it on: he stands turned, and is looked down on.
  const { x, y, z } = way.normalize().applyQuaternion(body.getWorldQuaternion(new THREE.Quaternion()).invert());
  return ((Math.abs(x) * tall * deep + Math.abs(y) * wide * deep + Math.abs(z) * wide * tall) * fills) / (high * high * camera.aspect);
}
