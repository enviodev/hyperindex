import * as THREE from "three";
import { standBefore } from "../cabin/console.ts";
import { Closer } from "../engine/closer.ts";
import { Finger } from "../engine/finger.ts";
import { AHEAD, type Look, OUTSIDE_AT } from "../engine/gaze.ts";
import { approach, clamp, lerp, smoothstep } from "../engine/math.ts";
import type { Kept } from "../engine/raytrace-focus.ts";
import { turnsFor } from "../engine/turns-for.ts";
import type { Readable } from "../play/hands.ts";
import { TUBE } from "../world/cart.ts";
import { line } from "../world/line.ts";
import { USUAL_RADIUS } from "./looked-at.ts";
import type { Ride } from "./ride.ts";
import { Head, type Looking } from "./steering.ts";

/** Degrees from top to bottom of what is seen. Upright screens would lose the walls. `atWork` is while the wagon stands for a job. */
const VIEW = { wide: 62, atWork: 56, upright: 78, console: 40, leaningIn: { most: 56, least: 14, room: 1.35 }, leaningOut: 44 };
/** The head turns less while there is work to do, so that whoever reaches for one end of the tray still sees the other. */
const AT_WORK = { turn: 0.45, turnNarrow: 0.12 };
/** Metres to the furthest scene that is kept sharp whatever the pointer is on. */
const SCENE_WITHIN = 14;
/** Of the way to what an ending has them lean in to, in a second. */
const LEANS_CLOSER = 2.2;
/** What the wagon tells its driver is within this many metres of its screen, and a slip within this of its middle. */
const WAGON_RADIUS = 0.75;
const SLIP_RADIUS = 0.3;
/** Radians. Whoever has turned the head this far doesn't want it led anywhere. */
const TURNED = 0.12;
/** The halls from which the story waits for the first tag of a ride to turn over: while it is quiet anyway, and whenever that is. */
const FIRST_TAG_BY = { inTheQuiet: 1, atAnyCost: 5 };
/** Seconds from when a tag comes out until it has been read. */
const TAG_TAKES = 5;
/** Seconds of the quiet after a piece of the story that are left for the first tag, so that the next piece waits for no more than half of it. */
const QUIET_LEFT = 1.6;
/** Radians below the way ahead that the driver looks, to see the wagon as well. An upright picture is nearly half full of it then, so there the eyes are a little above the way ahead, and it comes up only when there is something to do in it, that many metres before a job and before the end of the line. */
const LOOKS_DOWN = { atWagon: 0.09, atWorld: -0.06, beforeJob: 7, beforeEnd: 6, rate: 2.2, most: THREE.MathUtils.degToRad(5) };
/** How closely the picture follows the finger that drags it. */
const DRAGGED = 30;
/** Radians a second at which the picture turns by itself, to a side and up or down. With what the wagon rocks on top it stays under 21 and 6 degrees: more makes people sick. */
const TURNS_AT_MOST = { yaw: THREE.MathUtils.degToRad(18), pitch: THREE.MathUtils.degToRad(4), withBend: THREE.MathUtils.degToRad(20.5) };
/** An upright picture is so narrow that what is told of goes out at its side metres before the wagon is there. The head follows it, and no further round than that. */
const FOLLOWS_TOLD = { most: 0.5, rate: 3 };
/** Metres from what was told of to what is another scene, and not a part of the same one that has moved. */
const ANOTHER_SCENE = 4;
/** Metres to the furthest thing that the wagon goes up to. */
const COMES_FROM = 16;

/** The eyes of whoever drives: where they look, how near, and what they see sharply. */
export class DriverView {
  /** How far the driver has turned round. */
  readonly head = new Head();
  /** What a finger with nothing in it does. */
  readonly touch = new Finger();
  /** Where the picture looks now. */
  readonly look = { yaw: 0, pitch: 0 };
  /** 0 to 1: how far the driver leans in to the settings on the wagon's screen. */
  lean = 0;
  /** Degrees from top to bottom that they see of what an ending has them lean in to. Null: they sit back. */
  leansTo: number | null = null;
  /** The same, or what it was last, and 0 to 1: how far they are on the way there. */
  private readonly leansCloser = { to: 0, by: 0 };
  private readonly ride: Ride;
  /** Radians that the head is turned towards the pointer, on top of that. */
  private turnedBy = 0;
  /** A finger has turned the head where there is something to do, and it isn't turned back. */
  private looksAbout = false;
  /** What the view was led to when a finger turned it away. */
  private turnedFrom: THREE.Vector3 | null = null;
  private readonly closer = new Closer();
  private fov = VIEW.wide;
  private looksDown = LOOKS_DOWN.atWagon;
  /** Radians that the head is turned towards what is told of. */
  private towardsTold = 0;
  /** What is told of, or was last, and whether a finger has turned the head since that began: then the view isn't led there any more. */
  private readonly toldOf = { z: Infinity, isTurnedFrom: false };
  private wasNarrow: boolean | null = null;
  private wasLeaning = false;

  constructor(ride: Ride) {
    this.ride = ride;
  }
  /** Radians from the middle of the picture to its side, and to its top. */
  get half(): { x: number; y: number } {
    const { fov, aspect } = this.ride.camera;
    const up = Math.tan(THREE.MathUtils.degToRad(fov / 2));
    return { x: Math.atan(up * aspect), y: Math.atan(up) };
  }
  /** What the driver looks at by themselves, whatever the view is led to. */
  get looking(): Looking {
    const { head, ride: { hands, byLamp, z, services: { input } } } = this;
    const across = input.byTouch ? 0 : Math.atan(input.finger.x * Math.tan(this.half.x));
    const turned = head.yaw + this.turnedBy - across;
    const angle = Math.abs(Math.atan2(Math.sin(turned), Math.cos(turned)));
    const isHeld = input.byTouch && this.touch.does === "stays";
    const at = hands.leaningTo?.at ?? (input.byTouch ? (isHeld ? byLamp.heldAt : null) : (hands.readableUnderPointer?.at ?? byLamp.aimedAt.thing));
    const thing = at && Math.abs(z - at.z) < COMES_FROM ? at : null;
    const isAtRest = (input.byTouch ? isHeld : !input.isHere) || hands.held !== null;
    return { angle, thing: isAtRest && !isHeld ? null : thing, isAtRest, isOnWords: this.touch.does === "touches" && byLamp.isOnWords };
  }
  /** Something wants all of the eyes. */
  private get isLed(): boolean {
    return this.isKeptAhead || (this.ride.isStanding && !this.looksAbout);
  }
  /** Nobody can look anywhere else now. */
  private get isKeptAhead(): boolean {
    const { isStuck, isHolding, isPaused, headroom } = this.ride;
    return isStuck || isHolding || isPaused || headroom > 0;
  }
  /** Nobody has asked the picture to turn: it goes to a scene, or comes back from one. */
  private get turnsByItself(): boolean {
    const { touch, head, ride: { hands, temptations, headroom, services: { input, gfx } } } = this;
    return input.byTouch && !gfx.reducedMotion && !head.isDragged && touch.does !== "slides" && !hands.leaningTo && !hands.held && headroom === 0 && !temptations.some(({ isFalling }) => isFalling);
  }
  /** There is something in the hand: then a finger is what a mouse is. */
  get isFingerBusy(): boolean {
    const { hands } = this.ride;
    return this.isKeptAhead || hands.held !== null || hands.claimed !== null;
  }
  /** The light belongs where the pointer is, and not in the middle of what somebody looks at. */
  get isFingerMeant(): boolean {
    return !this.ride.services.input.byTouch || this.isFingerBusy || this.touch.does === "stays";
  }

  /** Something in the wagon is to be used, or is about to be. */
  private get needsWagon(): boolean {
    const { hands, quests: { stopAt }, dressingUp, isStanding, isHolding, isPaused, z, end } = this.ride;
    const mirror = dressingUp?.stopAt ?? null;
    const isAtJob = stopAt !== null && z - stopAt < LOOKS_DOWN.beforeJob;
    return isAtJob || isStanding || isHolding || isPaused || hands.held !== null || z - end < LOOKS_DOWN.beforeEnd || hands.breathing.some(({ owner }) => owner === "wagon") || dressingUp?.isBefore === true || (mirror !== null && z - mirror < LOOKS_DOWN.beforeJob && z > mirror);
  }
  private lookUpOrDown(dt: number): void {
    const { isNarrow, services: { input } } = this.ride;
    const goal = !isNarrow || this.needsWagon ? LOOKS_DOWN.atWagon : LOOKS_DOWN.atWorld;
    // Somebody has turned the phone round, and all of the picture is another one.
    if (this.wasNarrow !== isNarrow) this.looksDown = goal;
    // What a finger is on mustn't move away from under it.
    else if (!input.byTouch || !input.held.has("press")) this.looksDown += clamp(approach(this.looksDown, goal, LOOKS_DOWN.rate, dt) - this.looksDown, -LOOKS_DOWN.most * dt, LOOKS_DOWN.most * dt);
    this.wasNarrow = isNarrow;
  }
  /** It looks wherever the ride turns it, and not where somebody has turned it. */
  get isLedBySights(): boolean {
    const { head, ride: { isNarrow, isStanding } } = this;
    return isNarrow && !isStanding && this.turnsByItself && Math.abs(head.yaw) < TURNED;
  }
  /** A tag that comes out on its string is turned to, if there is nothing to tell. */
  get turnsToTags(): boolean {
    const { teller, tagSwings, glanceAt, hallIndex, services } = this.ride;
    if (!this.isLedBySights || teller.speaksOf !== null) return false;
    // The story waits for a tag that is out, and that takes time. It does so for the first one of a ride, if none has come by then.
    if (tagSwings.out !== null) return true;
    return !teller.isSceneHere && ((!tagSwings.hasShown && (hallIndex >= FIRST_TAG_BY.atAnyCost || (hallIndex >= FIRST_TAG_BY.inTheQuiet && services.talk.secondsUntilRested > QUIET_LEFT))) || (glanceAt === null && teller.untilStory > TAG_TAKES));
  }
  /** Whoever reads that isn't shown or told anything else before they have done so. */
  get isReadingTag(): boolean {
    const { tagSwings, byLamp } = this.ride;
    return byLamp.heldTag !== null || (this.turnsToTags && tagSwings.out !== null);
  }
  /** Whoever has a mouse turns to it on their own. A finger that is down holds the picture still. */
  private followTold(dt: number): void {
    const { ride: { teller, tagSwings, isNarrow, isStanding, camera, services: { input, gfx } }, head, look } = this;
    // A scene that nobody speaks of yet can wait for a tag that is out.
    const turnsTo = teller.speaksOf ?? (tagSwings.out ? new THREE.Vector3().setFromMatrixPosition(tagSwings.out.tag) : teller.turnsTo);
    // All of it is the head's own from the moment that a finger turns that.
    if (head.isDragged) [this.toldOf.isTurnedFrom, this.towardsTold] = [true, 0];
    if (input.held.has("press")) {
      // Not even the last of the way to it.
      if (input.justPressed("press") && this.towardsTold !== 0) this.towardsTold = clamp(look.yaw - head.yaw, -FOLLOWS_TOLD.most, FOLLOWS_TOLD.most);
      return;
    }
    if (turnsTo && Math.abs(turnsTo.z - this.toldOf.z) > ANOTHER_SCENE) this.toldOf.isTurnedFrom = false;
    if (turnsTo) this.toldOf.z = turnsTo.z;
    let goal = 0;
    if (turnsTo && !this.toldOf.isTurnedFrom && Math.abs(head.yaw) < TURNED && isNarrow && !isStanding && this.turnsByItself && camera.position.z - turnsTo.z > 1) {
      // A bend carries it to the side as well.
      const seen = line.toWorld(turnsTo, new THREE.Vector3()).applyMatrix4(gfx.camera.matrixWorldInverse);
      const aside = look.yaw + Math.atan2(-seen.x, -seen.z);
      goal = clamp(aside, -FOLLOWS_TOLD.most, FOLLOWS_TOLD.most) - head.yaw;
    }
    this.towardsTold = approach(this.towardsTold, goal, FOLLOWS_TOLD.rate, dt);
  }

  // ---- Where they look ----

  /** At once: between two pictures, for whoever wants nothing to move. */
  cutTo(point: THREE.Vector3): void {
    const { ride } = this;
    ride.glanceAt = point;
    const to = point.clone().sub(ride.camera.position);
    this.look.yaw = Math.atan2(-to.x, -to.z);
    this.look.pitch = Math.atan2(to.y, Math.hypot(to.x, to.z));
    this.fov = ride.isNarrow ? VIEW.upright : VIEW.wide;
  }
  /** So narrow a view that what somebody leans in to fills the picture. */
  viewOf({ at, radius }: Readable): number {
    const { most, least, room } = VIEW.leaningIn;
    const { camera } = this.ride;
    return clamp(THREE.MathUtils.radToDeg(2 * Math.atan((radius * room) / Math.min(1, camera.aspect) / at.distanceTo(camera.position))), least, most);
  }
  update(dt: number): void {
    const { ride, head, touch, look } = this;
    const { camera, hands, headroom, isNarrow, rolling: { atWork }, services: { input, gfx } } = ride;
    const still = gfx.reducedMotion ? 0.4 : 1;
    // What is to be pressed stays where it is while the hand goes there.
    const follows = ride.isHolding ? 0.12 : 1;
    const { leaningTo } = hands;
    // A finger that has nothing in it drags the picture round. Otherwise it is where the driver looks, as a mouse is.
    const isDragging = touch.does === "slides" && !leaningTo;
    this.lookUpOrDown(dt);
    this.followTold(dt);
    this.looksAbout = ride.isStanding && (this.looksAbout || isDragging);
    head.update(dt, { pointer: input.finger, isDragging, isByMouse: !input.byTouch && input.isHere && !hands.held, isOnThing: Boolean(hands.hovered || hands.readableUnderPointer), half: this.half, isLed: this.isLed, looks: { yaw: look.yaw, pitch: look.pitch + this.looksDown }, isRolling: !input.byTouch || ride.speed !== 0 });
    const isFollowed = !input.byTouch || this.isKeptAhead || hands.held !== null;
    this.turnedBy = !isFollowed ? 0 : -turnsFor(input.finger.x) * follows * (0.42 + headroom * 0.55) * (1 + ((isNarrow ? AT_WORK.turnNarrow : AT_WORK.turn) - 1) * atWork);
    let yaw = head.yaw + this.turnedBy + (head.isDragged ? 0 : this.towardsTold);
    let pitch = head.pitch + (isFollowed ? turnsFor(input.finger.y) * follows * 0.2 : 0) - this.looksDown;
    // The view is only led as long as nobody turns it.
    if (isDragging || ride.glanceAt === null) this.turnedFrom = ride.glanceAt;
    const outcome = isNarrow && !head.isDragged ? ride.quests.current?.step.showsAt?.() : null;
    const lookAt = leaningTo?.at ?? outcome ?? (head.isDragged || (input.byTouch && (ride.glanceAt === this.turnedFrom || Math.abs(head.yaw) > TURNED) || this.isReadingTag) ? null : ride.glanceAt);
    if (lookAt) {
      const to = lookAt.clone().sub(camera.position);
      yaw = Math.atan2(-to.x, -to.z) + yaw * 0.12;
      const straight = Math.atan2(to.y, Math.hypot(to.x, to.z)) + pitch * 0.12;
      // A scene is as well seen above the middle of an upright picture, and then the wagon doesn't come up with every one of them.
      pitch = isNarrow && this.turnsByItself && lookAt === ride.glanceAt ? Math.max(straight, -this.looksDown) : straight;
    }
    // A finger comes down out of nowhere, and what it is on mustn't jump from under it.
    const isCut = gfx.reducedMotion && this.wasLeaning !== (leaningTo !== null);
    this.wasLeaning = leaningTo !== null;
    const rate = isCut ? 1000 : head.isDragged ? DRAGGED : leaningTo ? 4 : lookAt ? 1.6 : input.byTouch ? 5 : 9;
    const isCalm = this.turnsByItself;
    const turnTo = (from: number, to: number, most: number) => {
      const by = approach(from, to, rate, dt) - from;
      return from + (isCalm ? clamp(by, -most * dt, most * dt) : by);
    };
    // A bend turns the picture as well.
    const mostAcross = clamp(TURNS_AT_MOST.withBend - line.sharpest(ride.z, 1) * Math.abs(ride.speed), 0, TURNS_AT_MOST.yaw);
    // The short way round.
    look.yaw = turnTo(look.yaw, look.yaw + Math.atan2(Math.sin(yaw - look.yaw), Math.cos(yaw - look.yaw)), mostAcross);
    look.pitch = turnTo(look.pitch, pitch, TURNS_AT_MOST.pitch);
    const { eye, body } = ride.cart;
    camera.position.set(eye.x, eye.y + body.position.y * still, eye.z + ride.z);
    camera.rotation.set(look.pitch + body.rotation.x * still, look.yaw, body.rotation.z * still, "YXZ");
    const ordinary = isNarrow ? VIEW.upright : ride.isStanding ? VIEW.atWork : VIEW.wide;
    const wanted = leaningTo ? (leaningTo.isOutside ? VIEW.leaningOut : this.viewOf(leaningTo)) : ordinary;
    this.fov = isCut ? wanted : approach(this.fov, wanted, 4, dt);
    camera.fov = this.fov;
    const { leansCloser } = this;
    if (this.leansTo !== null) leansCloser.to = this.leansTo;
    leansCloser.by = approach(leansCloser.by, this.leansTo === null ? 0 : 1, gfx.reducedMotion ? 1000 : LEANS_CLOSER, dt);
    if (leansCloser.by > 0.002) camera.fov = lerp(camera.fov, Math.min(camera.fov, leansCloser.to), leansCloser.by);
    this.lean = approach(this.lean, ride.isPaused ? 1 : 0, 5, dt);
    if (this.lean > 0.002) {
      camera.fov += (VIEW.console - camera.fov) * this.lean;
      const before = standBefore(ride.cart.screen.mesh, TUBE, camera, camera.fov);
      camera.position.lerp(before.position, this.lean);
      camera.quaternion.slerp(before.quaternion, this.lean);
    }
    camera.aspect = gfx.camera.aspect;
    this.closer.update(dt, {
      pointer: input.finger, aspect: camera.aspect, under: hands.frameUnderPointer, find: () => null, isCut: gfx.reducedMotion,
      isFree: ride.isStanding && !leaningTo && !hands.held && !ride.isPaused && !input.byTouch && !input.held.has("press"),
      isHeld: touch.does === "stays" && !leaningTo, words: ride.byLamp.wordsHeldOn(),
    });
    this.closer.apply(camera);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  // ---- What they see sharply ----

  isInPicture(at: THREE.Vector3): boolean {
    const { x, y, z } = line.toWorld(at, new THREE.Vector3()).project(this.ride.services.gfx.camera);
    // Behind the eye it is further off than the end of the view.
    return Math.abs(x) < 1 && Math.abs(y) < 1 && z < 1;
  }
  /** What the eye is on instead of what the pointer is on. */
  private get seen(): Look | null {
    const { temptations, hands: { leaningTo }, services: { gfx } } = this.ride;
    // An ending turns the head by itself, and whatever the pointer comes past then isn't looked at.
    if (temptations.some(({ isFalling }) => isFalling)) return { as: "led", distance: AHEAD };
    if (!leaningTo) return null;
    return leaningTo.isOutside ? { as: "outside", distance: OUTSIDE_AT } : { as: "held", distance: Math.max(0.3, line.toWorld(leaningTo.at).distanceTo(gfx.camera.position)) };
  }
  /** What stays sharp while the eye is on something else, what matters most first: what somebody touches, reads or hears about, and the scene that they have come to. The wagon gives way only to the world outside. */
  private *kept(): Generator<Kept> {
    const { hands, sights, z, speaksOf, cart, quests, slip, services: { gfx } } = this.ride;
    const inHand = hands.held ?? hands.hovered;
    if (inHand) yield { at: hands.pointOf(inHand), radius: inHand.radius * 1.5, share: 1 };
    const scene = sights.map((sight) => ({ at: sight.pointIn(sight.hall)!, radius: sight.radius })).filter(({ at }) => at.z < z && at.z > z - SCENE_WITHIN).sort((one, other) => other.at.z - one.at.z)[0];
    if (scene) yield { at: scene.at, radius: scene.radius * 2, share: 1 };
    if (speaksOf) yield { at: speaksOf, radius: USUAL_RADIUS * 1.5, share: 1 };
    yield { at: cart.screen.mesh.getWorldPosition(new THREE.Vector3()), radius: WAGON_RADIUS, share: 1 - smoothstep(0.35, 0.9, gfx.outside) };
    const paper = quests.current && slip.at;
    if (paper) yield { at: paper, radius: SLIP_RADIUS, share: 1 };
    for (const grip of hands.breathing) yield { at: hands.pointOf(grip), radius: grip.radius * 1.2, share: 1 };
  }
  /** Tells the picture what to draw sharply. */
  focus(): void {
    const { hands, services: { gfx } } = this.ride;
    gfx.looksAt = this.seen;
    gfx.kept = [...this.kept()].map((kept) => ({ ...kept, at: line.toWorld(kept.at) }));
    gfx.renderer.domElement.style.cursor = hands.hovered || hands.readableUnderPointer ? "pointer" : "";
  }
}
