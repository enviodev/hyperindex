import * as THREE from "three";
import type { PosedModel } from "../../collapse/smash/posed-model.ts";
import { Puffs } from "../../collapse/smash/puffs.ts";
import { type GiantPoses, THE_GIANT } from "../../collapse/smash/the-giant.ts";
import { lerp } from "../../engine/math.ts";
import { boxAt, BOXES, HANGS_BY, type NextBox, PLAYERS_BOX, pushedAt } from "../../play/machines.ts";
import { MORNING } from "../../story/script.ts";
import type { Ride } from "../ride.ts";
import { FallingLeaves } from "./falling-leaves.ts";
import { TremblingCup } from "./trembling-cup.ts";
import { ASKS_AT, BEFORE, CLOSES_AT, GONE_AT, type HandAt, HEAD_FROM, lastStep, type Look, type Moment, momentAt, PICTURE_SECONDS, PICTURES, SAYS_AT, type Sound, SOUNDS, STANDS_AT, WAITING_PICTURE } from "./visit-film.ts";

/** Metres of the den. The end wall is this high, and that far in. */
const WALL = { high: 4.55, z: -25 } as const;
/** Where things are, for a wide picture and for one that is higher than it is wide. */
interface Layout {
  /** The wrist of the hand on the wall, and what is under the chin once the head is up. */
  hand: number;
  head: readonly [x: number, y: number, z: number];
  /** What the driver looks at: with the row there is the shade under its brow, clear of the card that says what to do. */
  looks: Record<Exclude<Look, "cup" | "gm9">, readonly [x: number, y: number, z: number]>;
}
const LAYOUTS = {
  wide: { hand: -3.5, head: [0.7, 9, -27.8], looks: { wall: [0, 2.6, -25], over: [0.7, 7.3, -25], row: [0.5, 3.25, -20], tenth: [1.1, 3.25, -20], sky: [0.2, 2.7, -25] } },
  upright: { hand: -2.3, head: [0.9, 9, -28.6], looks: { wall: [-1, 2.6, -25], over: [0.4, 6.5, -25], row: [1.2, 2.5, -20], tenth: [1.9, 2.5, -20], sky: [0.4, 2.6, -25] } },
} as const satisfies Record<string, Layout>;
/** How far behind the wall the wrist is, how far above it, and how far below its top it waits, with the fingers up. */
const ON_WALL = { behind: 2.6, above: 0.42, waits: 5.6, fingersUp: -1.25 } as const;
/** How far each joint of a finger bends about its own x, so that it lies over the top of the wall and hangs down before it. */
const HANGS = [0.04, 1.24, 0.3].map((tilt) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), tilt));
/** Metres that the head goes down when it bends to the row, and down and aside when it has seen enough. It comes up from `back` behind that, and draws back as far before it goes, or its branch would go through the wall. */
const HEAD_GOES = { waits: -9, back: 6, stoops: 1, down: 12, aside: 4.5 } as const;
/** From above, where the arm is out of the picture, with the back of the hand to whoever looks. */
const FROM_ABOVE = new THREE.Quaternion().setFromEuler(new THREE.Euler(1.22, -0.16, 0.12, "YZX"));
/** From the last joint of the forefinger to its tip, and to where the skin is. */
const [TIP, SKIN] = [0.62, 0.3];
/** How far the lamp has to be moved, as a share of half the picture, how many seconds it has to be on the row, how squarely, when somebody says so, and when everybody else's lamps will do. */
const LAMP = { moves: 0.06, holds: 1.5, squarely: 0.12, says: 4, enough: 7 } as const;
const FADE = 0.5;

/**
 * Something that has brought everything down nine times comes to look. It pushes the row of boxes, the row stays up, and it
 * adds one. Everything that is shown comes from a second of `visit-film.ts`.
 */
export class GiantVisit {
  /** The second that is shown. */
  now: number = BEFORE;
  moment: Moment = momentAt(BEFORE);
  /** Told once the row has gone back and stands. */
  onStands: (() => void) | null = null;
  private readonly group = new THREE.Group();
  private readonly wallHand: PosedModel<GiantPoses["rightHand"]>;
  private readonly hand: PosedModel<GiantPoses["leftHand"]>;
  private readonly head: PosedModel<GiantPoses["figure"]>;
  private readonly cup: TremblingCup;
  private readonly leaves: FallingLeaves;
  private readonly dust: Puffs;
  private readonly bones: THREE.Object3D[][];
  /** From the wrist to the tip of the finger that pushes, and to between the two that hold. */
  private readonly reaches: Record<"pushes" | "pinches", THREE.Vector3>;
  private row: NextBox | null = null;
  private rowAt = new THREE.Vector3();
  /** Seconds in which the lamp has been on the row, and in which nobody has done it. */
  private held = 0;
  private waited = 0;
  private hasLamp = false;
  /** Where the lamp was when it was asked for: it may have been on the row by itself. */
  private readonly aimedAt = new THREE.Vector2();
  /** For whoever wants no motion: which picture, seconds that it has been up, and whether the next one is on its way. */
  private still = { index: 0, since: 0, isChanging: false };
  private over: (() => void) | null = null;
  private readonly look = new THREE.Vector3();

  static async load(): Promise<GiantVisit> {
    const [wallHand, hand, head, cup, leaves, dust] = await Promise.all([THE_GIANT.rightHand(), THE_GIANT.leftHand(), THE_GIANT.figure(), TremblingCup.load(), FallingLeaves.load(), Puffs.load()]);
    return new GiantVisit({ wallHand, hand, head, cup, leaves, dust });
  }
  private constructor({ wallHand, hand, head, cup, leaves, dust }: { wallHand: GiantVisit["wallHand"]; hand: GiantVisit["hand"]; head: GiantVisit["head"]; cup: TremblingCup; leaves: FallingLeaves; dust: Puffs }) {
    [this.wallHand, this.hand, this.head, this.cup, this.leaves, this.dust] = [wallHand, hand, head, cup, leaves, dust];
    this.group.add(wallHand.object, hand.object, head.object, dust.group);
    this.group.visible = false;
    this.bones = ["fore", "middle", "ring", "little"].map((finger) => [1, 2, 3].map((joint) => wallHand.object.getObjectByName(`${finger}${joint}`)!));
    const fromWrist = (pose: "pushes" | "pinches", part: THREE.Object3D, z: number) => {
      hand.pose(pose);
      hand.object.updateMatrixWorld(true);
      return part.localToWorld(new THREE.Vector3(0, 0, z));
    };
    this.reaches = { pushes: fromWrist("pushes", hand.object.getObjectByName("fore3")!, TIP), pinches: fromWrist("pinches", hand.carries, 0) };
    for (const reach of Object.values(this.reaches)) reach.applyQuaternion(FROM_ABOVE);
    hand.object.quaternion.copy(FROM_ABOVE);
  }
  /** Everything is in the scene from the start, so that nothing has to be made ready later. */
  addTo(ride: Ride, mouth: number, row: NextBox): void {
    this.row = row;
    this.group.position.z = mouth;
    this.rowAt.copy(row.group.position).setZ(row.group.position.z - mouth);
    this.leaves.group.position.z = mouth;
    ride.scene.add(this.group, this.leaves.group);
  }
  get isPlaying(): boolean {
    return this.over !== null;
  }

  /** As it left things, for whoever comes back. */
  hasBeen(): void {
    this.now = GONE_AT;
  }
  /** From its first step until its last can't be heard any more. */
  play(ride: Ride): Promise<void> {
    this.now = BEFORE;
    if (ride.services.gfx.reducedMotion) this.go(ride, PICTURES[0], true);
    return new Promise((done) => (this.over = done));
  }
  /** Whoever has seen it goes on to the finger, and from there to where it has gone. */
  async skip(ride: Ride): Promise<void> {
    if (!this.over || this.still.isChanging) return;
    this.still.isChanging = true;
    await ride.services.gfx.fadeTo(0, 0.35);
    const goesTo = this.now < ASKS_AT - 1 ? ASKS_AT : GONE_AT;
    if (goesTo === ASKS_AT) this.still.index = WAITING_PICTURE;
    this.go(ride, goesTo, false);
    if (goesTo === GONE_AT) this.finish();
    await ride.services.gfx.fadeTo(1, 0.45);
    this.still.isChanging = false;
  }
  private finish(): void {
    const { over } = this;
    this.over = null;
    over?.();
  }

  update(ride: Ride, dt: number): void {
    if (this.over && !this.still.isChanging) {
      if (this.now === ASKS_AT && !this.hasLamp) this.waitForLamp(ride, dt);
      else if (ride.services.gfx.reducedMotion) this.turnPictures(ride, dt);
      else this.go(ride, this.now < ASKS_AT ? Math.min(ASKS_AT, this.now + dt) : this.now + dt, true);
      if (this.now >= GONE_AT && !this.still.isChanging) this.finish();
    }
    this.show(ride);
  }
  private go(ride: Ride, to: number, isHeard: boolean): void {
    const from = this.now;
    this.now = Math.min(to, GONE_AT);
    if (isHeard) {
      // Between two pictures there is a lot, so each sound is heard once.
      const heard = new Map(SOUNDS.filter(({ at }) => at > from && at <= to).map((sound) => [sound.plays, sound]));
      for (const { plays, volume = 1 } of heard.values()) PLAYS[plays](ride.services.audio, volume);
    }
    if (from < SAYS_AT && to >= SAYS_AT && to < ASKS_AT) void ride.services.talk.say(MORNING.itsNothing);
    // What was said is about what came before, and would lie over the head as that comes up.
    if (this.now > HEAD_FROM && this.now !== ASKS_AT) ride.services.talk.goOn();
    if (from < STANDS_AT && to >= STANDS_AT) this.onStands?.();
  }
  private turnPictures(ride: Ride, dt: number): void {
    const { still } = this;
    still.since += dt;
    if (still.since < PICTURE_SECONDS || ride.services.talk.busy) return;
    still.isChanging = true;
    void ride.services.gfx.fadeTo(0, FADE).then(() => {
      still.since = 0;
      this.go(ride, PICTURES[++still.index]!, true);
      still.isChanging = false;
      return ride.services.gfx.fadeTo(1, FADE);
    });
  }
  /** One plain act, and no way to do it wrong: the lamp on any of the boxes. */
  private waitForLamp(ride: Ride, dt: number): void {
    const before = this.waited;
    if (before === 0) this.aimedAt.set(ride.services.input.finger.x, ride.services.input.finger.y);
    this.waited += dt;
    const hasMoved = this.aimedAt.distanceTo(ride.services.input.finger) > LAMP.moves;
    const isOnRow = hasMoved && [0, 1, 2, 3, 4, 5].some((back) => ride.cart.lights(this.onRow(this.look, PLAYERS_BOX - back)) > LAMP.squarely);
    this.held = isOnRow ? this.held + dt : Math.max(0, this.held - dt * 0.5);
    if (before < LAMP.says && this.waited >= LAMP.says) void ride.services.talk.say(MORNING.lampOnBoxes);
    this.hasLamp = this.held >= LAMP.holds || this.waited >= LAMP.enough;
    if (this.hasLamp) this.still.since = PICTURE_SECONDS;
  }
  private onRow(into: THREE.Vector3, box: number): THREE.Vector3 {
    return into.copy(boxAt(box)).add(this.rowAt).setY(1.25).setZ(this.rowAt.z + this.group.position.z + 0.25);
  }
  /** Where the light is that goes along the row while everybody waits for the lamp. Null: nobody waits. */
  asksAt(into: THREE.Vector3, isStill: boolean): THREE.Vector3 | null {
    if (!this.over || this.now !== ASKS_AT || this.hasLamp) return null;
    this.onRow(into, PLAYERS_BOX);
    if (!isStill) into.x -= (0.5 - 0.5 * Math.cos(this.waited * 1.1)) * 3;
    return into.setZ(into.z + 0.55);
  }

  // ---- What it looks like at a moment ----

  private show(ride: Ride): void {
    const { now, row } = this;
    const moment = (this.moment = momentAt(now));
    const isThere = this.over !== null;
    this.group.visible = isThere && moment.lid > 0;
    row!.lean(moment.leans);
    this.showTenth(moment);
    if (isThere && now < SAYS_AT + 2) this.cup.show(ride, lastStep(now));
    this.leaves.show(now);
    if (!this.group.visible) return;
    const layout = LAYOUTS[ride.camera.aspect < 1 ? "upright" : "wide"];
    this.showWallHand(moment, layout);
    this.showHand(moment);
    this.dust.show([{ at: CLOSES_AT, from: scratch.set(layout.hand, WALL.high - 0.1, WALL.z + 0.3), puffs: 6 }], now);
    const { object } = this.head;
    const [x, y, z] = layout.head;
    object.visible = moment.head > 0 && moment.aside < 1;
    object.position.set(x + moment.aside * HEAD_GOES.aside, lerp(HEAD_GOES.waits, y, moment.head) - moment.stoops * HEAD_GOES.stoops - moment.aside * HEAD_GOES.down, z - HEAD_GOES.back * (1 - moment.leansIn));
    // It comes up, and later it bends down to the row, so that its brow stays in the picture.
    if (moment.stoops > 0) this.head.blend("over", "stoops", moment.stoops);
    else this.head.blend("low", "over", moment.head);
  }
  private showWallHand({ holds, fingers }: Moment, { hand: x }: Layout): void {
    const { wallHand: { object }, wallHand, bones } = this;
    object.visible = holds > 0;
    if (!object.visible) return;
    object.position.set(x, WALL.high + lerp(-ON_WALL.waits, ON_WALL.above, holds), WALL.z - ON_WALL.behind);
    object.rotation.set(lerp(ON_WALL.fingersUp, 0, holds), 0, 0);
    // Each finger closes by itself, so each is taken from the hand as it is when all of them have closed that far.
    const closed = bones.map((joints, i) => {
      wallHand.blend("open", "flat", fingers[i]!);
      return joints.map(({ quaternion }, j) => quaternion.clone().multiply(scratchTurn.identity().slerp(HANGS[j]!, fingers[i]!)));
    });
    for (const [i, joints] of bones.entries()) for (const [j, joint] of joints.entries()) joint.quaternion.copy(closed[i]![j]!);
  }
  private showHand({ hand: { from, to, share } }: Moment): void {
    const { hand, reaches } = this;
    const pose = from === "sets" || to === "sets" ? "pinches" : "pushes";
    hand.object.visible = !(from === "away" && share === 0) && !(to === "away" && share === 1);
    if (!hand.object.visible) return;
    hand.pose(pose);
    hand.object.position.lerpVectors(this.placeOf(from, new THREE.Vector3()), this.placeOf(to, new THREE.Vector3()), share).sub(reaches[pose]);
  }
  /** Where the tip of its finger is, or whatever it holds is held. */
  private placeOf(at: HandAt, into: THREE.Vector3): THREE.Vector3 {
    const { rowAt, now } = this;
    const tenth = boxAt(BOXES).add(rowAt);
    if (at === "sets") return into.copy(tenth).add(scratch.set(this.moment.crooked, HANGS_BY, 0));
    if (at === "above") return into.copy(tenth).add(scratch.set(0.7, 2.1, -0.3));
    if (at === "away") return into.set(tenth.x + 2.6, 13.5, tenth.z - 3);
    // It stays on the box for as long as that leans over, and lets it come back by itself.
    const away = 0.05 * (1 - Math.min(1, Math.max(0, now - ASKS_AT) / 0.3)) + 0.55 * momentShare(now, ASKS_AT + 4.4, ASKS_AT + 5.6);
    return into.copy(pushedAt(this.moment.leans(0))).add(rowAt).add(scratch.set(SKIN + away, 0, 0.05));
  }
  private showTenth({ tenth, crooked, hand }: Moment): void {
    const { tenth: box, strings } = this.row!;
    box.visible = tenth !== "nowhere";
    const { position } = box;
    position.copy(boxAt(BOXES)).setX(boxAt(BOXES).x + crooked);
    if (tenth === "held") position.copy(this.placeOf("away", new THREE.Vector3()).lerp(this.placeOf("sets", scratch2), hand.share)).sub(this.rowAt).setY(position.y - HANGS_BY);
    strings.visible = box.visible && this.over !== null && hand.share < 1;
    if (!strings.visible) return;
    strings.position.copy(position);
    // It takes its strings with it.
    if (tenth === "stands" && hand.from === "sets") strings.position.add(this.placeOf("away", new THREE.Vector3()).sub(this.placeOf("sets", scratch2)).multiplyScalar(hand.share));
  }
  /** What the driver looks at, in line space, once their eyes have gone there. */
  lookAt(ride: Ride, into: THREE.Vector3): THREE.Vector3 {
    const { look } = this.moment;
    if (look === "cup") return this.cup.middle(into);
    if (look === "gm9") return ride.cart.wagon.gm9.group.getWorldPosition(into).setY(1.5);
    const [x, y, z] = LAYOUTS[ride.camera.aspect < 1 ? "upright" : "wide"].looks[look];
    return into.set(x, y, z + this.group.position.z);
  }
  /** After the camera has been put where the driver sits. */
  lookInto(ride: Ride): void {
    if (this.over) this.cup.lookInto(ride, this.moment.near);
  }
  dispose(): void {
    for (const part of [this.wallHand, this.hand, this.head, this.cup, this.leaves, this.dust]) part.dispose();
    this.group.removeFromParent();
  }
}
const momentShare = (now: number, from: number, to: number) => THREE.MathUtils.smootherstep(now, from, to);
const [scratch, scratch2, scratchTurn] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Quaternion()];

const PLAYS: Record<Sound, (audio: Ride["services"]["audio"], volume: number) => void> = {
  step: (audio, volume) => audio.giantStep(volume),
  tremble: (audio, volume) => (volume > 0.2 ? audio.rattle(3, 0.45, "glass") : undefined),
  creak: (audio, volume) => audio.giantCreak(1.6, volume),
  longCreak: (audio) => audio.giantCreak(2.6),
  breath: (audio) => audio.giantBreath(),
  cloth: (audio) => audio.creak(0.6),
  shelf: (audio) => (audio.tock(0), audio.rattle(5, 0.35, "wood")),
  tock: (audio) => audio.tock(4),
  squeak: (audio) => audio.squeak(0.8, 0.5),
};
