import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import { smoothstep } from "../engine/math.ts";
import { FONTS } from "../engine/text.ts";
import { place } from "../world/assets.ts";
import { Label, scrapWithPictures } from "../world/workshop.ts";
import type { MaskId } from "./masks.ts";
import { makeBehind, makeDuckInHood, makeWagonFront, makeYou } from "./mirror-models.ts";
import { wearOnDuck } from "./on-the-duck.ts";
import type { ToyModel } from "./toy-model.ts";

type Sounds = Pick<GameAudio, "squeak" | "pop" | "tock" | "rattle" | "boing" | "creak" | "meow">;

/** Everything in here is as large as a mirror one metre high wants it. A head is this many times a head. */
const HEADS = 2;
const RIM = -0.33;
/** The picture is turned over from left to right, so whoever is on the left of it has a positive x. */
const YOU = { x: 0.25, y: -0.115, z: -0.27 };
const DUCK = { x: -0.265, y: RIM, z: -0.33, high: 0.41 };
/** So deep that nothing of her shows above the rim, whatever she has on. */
const DUCKED = 0.55;
/** How far she turns to look at somebody beside her. */
const ASIDE = 1.05;
/** Her seconds. The first time she thinks about it, then she is quicker, and from the third on she has it before you do. */
const GAG = [
  { looks: 0.75, looksAway: 1.95, ducks: 2.5, isGone: 0.75, rises: 1.15 },
  { looks: 0.3, looksAway: 0.85, ducks: 1.05, isGone: 0.3, rises: 0.4 },
  { looks: null, looksAway: null, ducks: 0, isGone: 0.06, rises: 0.16 },
] as const;

/** One thing that goes from one value to another, and may be sent somewhere else on the way. */
class Moving {
  value: number;
  private from: number;
  private to: number;
  private age = 0;
  private seconds = 0;
  constructor(value: number) {
    this.value = this.from = this.to = value;
  }
  go(to: number, seconds: number): void {
    [this.from, this.to, this.age, this.seconds] = [this.value, to, 0, seconds];
    if (seconds === 0) this.value = to;
  }
  update(dt: number): void {
    if (this.value === this.to) return;
    this.age += dt;
    this.value = this.age >= this.seconds ? this.to : this.from + (this.to - this.from) * smoothstep(0, 1, this.age / this.seconds);
  }
}

/** What is in the mirror: whoever looks into it, and the duck. Its glass is one high and stands on z = 0, with its middle at the origin, and all the rest is behind that. */
export class Mirror {
  readonly group = new THREE.Group();
  /** Asks whoever draws the picture to make the mirror out of beads, for some seconds, or to stop. */
  onBeads: ((seconds: number) => void) | null = null;
  worn: MaskId | null = null;
  private readonly inside = new THREE.Group();
  private readonly sounds: Sounds;
  private readonly isStill: boolean;
  private readonly you: Awaited<ReturnType<typeof makeYou>>;
  private readonly duck: THREE.Object3D;
  private readonly wagon: THREE.Object3D;
  private readonly behind: THREE.Object3D;
  /** What the duck sees when she looks into the hood. */
  private readonly duckInHood: THREE.Object3D;
  private readonly sayings = new Map<string, Label>();
  private readonly said: { mesh: THREE.Mesh; left: number; age: number }[] = [];
  private yours: ToyModel | null = null;
  private hers: THREE.Object3D | null = null;
  /** The toad is low and wide, and would leave the top of your head bare. */
  private lift = 0;
  private readonly moves = {
    /** How far you have sunk under a mask that has just landed on you, and your head turns and leans. */
    dip: new Moving(0), turn: new Moving(0), lean: new Moving(0), gone: new Moving(0), up: new Moving(0),
    duckTurn: new Moving(0), duckLean: new Moving(0), duckDown: new Moving(0), duckNear: new Moving(0),
    /** 0 is each with their own, 1 is each with the other's. */
    swapped: new Moving(0),
  };
  private later: { in: number; do(): void }[] = [];
  private changes = 0;
  private time = 0;

  static async load(sounds: Sounds, isStill: boolean): Promise<Mirror> {
    const [you, duck, wagon, behind, duckInHood] = await Promise.all([makeYou(), place("rubber_duck_toy", { height: DUCK.high }), makeWagonFront(), makeBehind(), makeDuckInHood()]);
    return new Mirror(sounds, isStill, { you, duck, wagon, behind, duckInHood });
  }
  private constructor(sounds: Sounds, isStill: boolean, { you, duck, wagon, behind, duckInHood }: { you: Awaited<ReturnType<typeof makeYou>>; duck: THREE.Group; wagon: THREE.Group; behind: THREE.Group; duckInHood: THREE.Group }) {
    [this.sounds, this.isStill, this.you, this.wagon, this.behind, this.duckInHood] = [sounds, isStill, you, wagon, behind, duckInHood];
    this.duck = new THREE.Group().add(duck);
    duckInHood.visible = false;
    you.head.add(duckInHood);
    you.whole.scale.setScalar(HEADS);
    behind.position.z = -0.62;
    this.inside.add(you.whole, this.duck, wagon, behind);
    this.inside.scale.x = -1;
    this.group.add(this.inside);
    this.pose();
  }

  /** The head, for a mask that is on its way to it. */
  get head(): THREE.Object3D {
    return this.you.head;
  }

  // ---- What happens ----

  private after(seconds: number, act: () => void): void {
    if (seconds <= 0) act();
    else this.later.push({ in: seconds, do: act });
  }
  private go(move: keyof Mirror["moves"], to: number, seconds: number): void {
    this.moves[move].go(to, this.isStill ? 0 : seconds);
  }
  /** Back to how everybody stands, in the middle of whatever it was. */
  private calm(): void {
    this.later = [];
    for (const move of ["turn", "lean", "up", "gone", "swapped", "duckTurn", "duckLean", "duckNear"] as const) this.moves[move].go(0, 0);
    this.duckInHood.visible = false;
    this.onBeads?.(0);
    for (const { mesh } of this.said.splice(0)) mesh.removeFromParent();
  }
  private takeOffHers(): void {
    this.hers?.removeFromParent();
    this.hers = null;
  }

  /** Nothing on your face, nor on hers. What you had on is yours again. */
  bare(): void {
    this.calm();
    this.takeOffHers();
    this.yours = this.worn = null;
    this.you.hat.visible = true;
  }
  /** It has just landed on you. Then it is her turn, and that is what it is all about: she says nothing, and she looks straight ahead. */
  wear(id: MaskId, model: ToyModel, isAtOnce = false): void {
    this.bare();
    this.worn = id;
    if (isAtOnce) return this.haveOn(id, model);
    this.sounds.pop(0.9);
    this.go("dip", 1, 0.09);
    this.after(this.isStill ? 0 : 0.09, () => this.go("dip", 0, 0.28));
    const turn = Math.min(this.changes++, GAG.length - 1);
    if (id === "me") return this.lookClosely();
    this.putOnYou(id, model);
    if (this.isStill) return this.after(0.9, () => this.dressHer(id, model.group));
    const gag = GAG[turn]!;
    if (gag.looks !== null) {
      this.after(gag.looks, () => this.go("duckTurn", ASIDE, 0.2));
      this.after(gag.looksAway, () => this.go("duckTurn", 0, 0.2));
    }
    this.after(gag.ducks, () => {
      this.go("duckDown", 1, 0.3);
      if (turn < 2) this.sounds.squeak(0.8, 0.4);
    });
    const isUnder = gag.ducks + 0.32;
    this.after(isUnder, () => {
      this.dressHer(id, model.group);
      this.sounds.rattle(turn ? 3 : 7, Math.max(0.2, gag.isGone * 0.8), "wood");
    });
    this.after(isUnder + gag.isGone, () => this.go("duckDown", 0, gag.rises));
    // Up, and still. Then she has another look.
    const isUp = isUnder + gag.isGone + gag.rises;
    this.after(isUp + (turn ? 1.1 : 2.1), () => this.go("duckTurn", ASIDE * 0.8, 0.25));
    this.after(isUp + (turn ? 2 : 3.4), () => this.go("duckTurn", 0, 0.3));
  }
  private putOnYou(id: MaskId, model: ToyModel): void {
    this.yours = model;
    // Everything else goes over the whole head.
    this.you.hat.visible = id === "glasses";
    this.you.head.add(model.group);
    this.lift = id === "toad" ? 0.034 : 0;
    model.group.rotation.set(0, 0, 0);
    model.group.scale.setScalar(1);
  }
  /** Both of you came with it. */
  private haveOn(id: MaskId, model: ToyModel): void {
    if (id === "me") return;
    this.putOnYou(id, model);
    this.dressHer(id, model.group);
  }
  /** Both of you, with everything on, looking at whoever takes the picture. */
  standStill(): void {
    this.calm();
    for (const move of ["dip", "duckDown"] as const) this.moves[move].go(0, 0);
    if (this.yours && !this.hers) this.dressHer(this.worn!, this.yours.group);
    this.pose();
  }
  private dressHer(id: MaskId, model: THREE.Object3D): void {
    this.takeOffHers();
    this.hers = wearOnDuck(this.duck.children[0]!, model, id === "glasses");
    this.duck.add(this.hers);
  }
  /** She doesn't know that face. She comes so near that there is only duck. */
  private lookClosely(): void {
    this.moves.duckDown.go(0, 0);
    this.after(0.7, () => this.go("duckTurn", ASIDE, 0.2));
    this.after(1.5, () => {
      this.go("duckNear", 1, 0.5);
      this.sounds.creak(0.6, 0.5);
    });
    this.after(3.4, () => this.sounds.squeak(1.3));
    this.after(3.6, () => {
      this.go("duckNear", 0, 0.35);
      this.go("duckTurn", 0, 0.5);
    });
  }

  // ---- What each does ----

  /** Pressed on. Again before it is over, it starts again. Nobody can take her moment from her: until she has hers on, nothing happens. */
  trick(): void {
    const { worn } = this;
    if (!worn || (worn !== "me" && !this.hers)) return;
    this.calm();
    this.go("duckDown", 0, 0.25);
    this.tricks[worn]();
  }
  private say(text: string, x: number, y: number, seconds: number, size = 1): void {
    let label = this.sayings.get(text);
    if (!label) {
      label = new Label([{ text, size: 92, font: FONTS.hand, weight: 400 }], 0.07 + text.length * 0.041, 0.12, { background: "#fffaf0", ink: "#33271d", border: "#d9b271" }, 0.45);
      this.sayings.set(text, label);
    }
    const mesh = label.mesh.clone();
    mesh.position.set(x, y, -0.02 + this.said.length * 0.001);
    mesh.rotation.z = (this.said.length % 2 ? -1 : 1) * 0.07;
    mesh.userData["size"] = size;
    this.group.add(mesh);
    this.said.push({ mesh, left: seconds, age: 0 });
    this.sounds.tock(this.said.length, 0.5);
  }
  private readonly tricks = {
    me: () => this.lookClosely(),
    fox: () => {
      this.say("Can this shop take your coins?", 0, 0.41, 3.4, 0.78);
      this.after(0.5, () => this.go("duckTurn", ASIDE, 0.25));
      for (const [i, turn] of [0.4, -0.4, 0.4, 0].entries()) this.after(1.1 + i * 0.22, () => this.go("turn", turn, 0.2));
      this.after(1.3, () => this.say("No.", -0.25, 0.27, 2.1, 1.2));
      this.after(3, () => this.go("duckTurn", 0, 0.3));
    },
    glasses: () => {
      for (const [i, lean] of [0.16, -0.16, 0].entries()) {
        this.after(i * 0.35, () => this.go("lean", lean, 0.3));
        this.after(0.6 + i * 0.35, () => this.go("duckLean", lean, 0.3));
      }
      this.after(0.6, () => this.sounds.squeak(1.2, 0.6));
    },
    nobody: () => {
      this.go("duckTurn", ASIDE, 0.25);
      this.after(0.5, () => (this.duckInHood.visible = true));
      this.after(0.9, () => this.sounds.squeak(1.3));
      this.after(2.6, () => {
        this.duckInHood.visible = false;
        this.go("duckTurn", 0, 0.3);
      });
    },
    squares: () => {
      this.onBeads?.(2.4);
      this.sounds.rattle(6, 0.4, "wood");
    },
    ghost: () => {
      this.go("up", 0.05, 0.8);
      this.after(0.4, () => {
        this.say("Boo.", -0.25, 0.42, 1.8, 1.2);
        this.sounds.creak(0.6, 0.5);
      });
      this.after(2.3, () => this.go("up", 0, 0.5));
    },
    toad: () => {
      for (const [seconds, x, y, size] of [[0, -0.25, 0.4, 1.2], [1.2, 0.27, 0.3, 0.95]] as const) this.after(seconds, () => {
        this.say("Croak.", x, y, 1.6, size);
        this.sounds.creak(0.35, 0.9);
      });
    },
    cow: () => {
      this.go("turn", 0.5, 0.25);
      this.go("duckTurn", ASIDE * 0.7, 0.25);
      this.after(0.4, () => {
        this.go("swapped", 1, 0.6);
        this.sounds.boing(0.5);
      });
      for (const [seconds, x, pitch] of [[1.2, 0.28, 0.42], [1.7, -0.28, 0.5]] as const) this.after(seconds, () => {
        this.say("Moo.", x, 0.42, 1.8);
        this.sounds.meow(0.8, pitch);
      });
      this.after(1.6, () => {
        this.go("turn", 0, 0.3);
        this.go("duckTurn", 0, 0.3);
      });
      this.after(3.4, () => this.go("swapped", 0, 0.5));
    },
  } satisfies Record<MaskId, () => void>;

  // ---- Every frame ----

  update(dt: number): void {
    this.time += dt;
    for (const act of this.later) act.in -= dt;
    const due = this.later.filter((act) => act.in <= 0);
    this.later = this.later.filter((act) => act.in > 0);
    for (const act of due) act.do();
    for (const move of Object.values(this.moves)) move.update(dt);
    this.yours?.update?.(dt);
    for (const saying of [...this.said]) {
      saying.age += dt;
      saying.left -= dt;
      const size = saying.mesh.userData["size"] as number;
      saying.mesh.scale.setScalar(size * (this.isStill ? 1 : 0.6 + 0.4 * smoothstep(0, 0.14, saying.age)));
      if (saying.left > 0) continue;
      saying.mesh.removeFromParent();
      this.said.splice(this.said.indexOf(saying), 1);
    }
    this.pose();
  }
  private pose(): void {
    const { you, duck, moves, isStill, time } = this;
    const { dip, turn, lean, gone, up, duckTurn, duckLean, duckDown, duckNear, swapped } = moves;
    const breath = isStill ? 0 : Math.sin(time * 1.6) * 0.004;
    this.wagon.position.set(0, RIM, -0.12);
    you.whole.position.set(YOU.x, YOU.y + breath, YOU.z);
    const flat = dip.value;
    you.head.position.y = -flat * 0.016 + up.value;
    you.head.scale.set(1 + flat * 0.12, 1 - flat * 0.2, 1 + flat * 0.12);
    you.head.rotation.set(0, -turn.value, lean.value);
    you.body.visible = you.hand.visible = gone.value < 0.5;
    if (this.yours) {
      const { value } = swapped;
      // Over each other's heads, and each comes down as large as it was.
      this.yours.group.position.set((value * (DUCK.x - YOU.x)) / HEADS, this.lift + Math.sin(value * Math.PI) * 0.1 - value * 0.035, value * 0.045);
      if (this.hers) {
        const at = this.hers.userData["at"] as THREE.Vector3;
        this.hers.position.set(at.x + value * (YOU.x - DUCK.x), at.y + Math.sin(value * Math.PI) * 0.34 + value * 0.06, at.z);
      }
    }
    const near = duckNear.value;
    duck.position.set(THREE.MathUtils.lerp(DUCK.x, -0.02, near), DUCK.y - duckDown.value * DUCKED - near * 0.2, DUCK.z + near * 0.18);
    duck.scale.setScalar(1 + near * 0.72);
    duck.rotation.set(near * 0.12, duckTurn.value, duckLean.value + near * 0.1);
    duck.visible = duckDown.value < 1;
  }
  /** The masks are whoever hung them up's. */
  dispose(): void {
    this.bare();
    this.group.removeFromParent();
    for (const label of this.sayings.values()) label.dispose();
    for (const part of [this.you.whole, this.wagon, this.behind]) scrapWithPictures(part);
  }
}
