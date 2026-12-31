// GM-9 and whatever is thrown at him: what he does, in which order, and what he never does.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Keeper, LooseToy } from "../src/play/loose.ts";
import { Physics } from "../src/play/physics.ts";
import { AT, CATCH, Caught } from "../src/ride/caught.ts";
import type { Caught as Answer } from "../src/save.ts";
import { Gm9, type Move } from "../src/world/gm9.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 60;
const wants = { lessMotion: false };
beforeEach(() => {
  paperOnly();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: wants.lessMotion && query.includes("reduced-motion"), addEventListener() {} }));
});
afterEach(() => {
  wants.lessMotion = false;
  vi.unstubAllGlobals();
});

interface Seen {
  second: number;
  kept: "on his hand" | "on his head" | null;
  at: THREE.Vector3;
  /** Degrees between where his pupils point and the driver. */
  offDriver: number;
  lids: "open" | "half" | "shut";
  turned: number;
}
/** GM-9 where he stands on a wagon, somebody who drives, and one toy. */
class Wagon {
  readonly gm9: Gm9;
  readonly caught: Caught;
  readonly seen: Seen[] = [];
  readonly fallen: { second: number; from: THREE.Vector3; kick: THREE.Vector3 }[] = [];
  readonly host;
  readonly toy: LooseToy;
  private readonly wagon = new THREE.Group();
  second = 0;
  posing: { move: Move; isSpeaking: boolean } = { move: "listens", isSpeaking: false };

  static async on(size = { width: 1440, height: 900 }): Promise<Wagon> {
    const isNarrow = size.width < size.height;
    const gm9 = await Gm9.load({ hasReel: true });
    gm9.group.position.set(isNarrow ? 0.25 : 0.43, 0.82, isNarrow ? -0.82 : -0.84);
    gm9.group.scale.setScalar(isNarrow ? 0.85 : 1);
    return new Wagon(gm9, size, isNarrow);
  }
  private constructor(gm9: Gm9, size: { width: number; height: number }, isNarrow: boolean) {
    this.gm9 = gm9;
    const scene = new THREE.Scene();
    scene.add(this.wagon.add(gm9.group));
    const camera = new THREE.PerspectiveCamera(isNarrow ? 78 : 62, size.width / size.height);
    camera.position.set(0, 1.72, 0.55);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.12).translate(0, 0.12, 0));
    this.toy = { object: ball, fills: 0.65, keeper: null } as unknown as LooseToy;
    scene.add(ball);
    const toys = {
      give: (toy: LooseToy, keeper: Keeper, on: THREE.Object3D) => {
        toy.keeper = keeper;
        on.attach(toy.object);
      },
      fall: (toy: LooseToy, kick = new THREE.Vector3()) => {
        toy.keeper = null;
        scene.attach(toy.object);
        this.fallen.push({ second: this.second, from: toy.object.position.clone(), kick });
      },
    };
    this.host = { gm9, toys, camera, speed: 0, isInTheMood: true, isStill: wants.lessMotion, remembers: { data: { caught: {} as Partial<Record<Answer, number>>, played: 0 }, write() {} } };
    this.caught = new Caught(this.host);
  }
  /** It comes from the front, and he does what he does for so many seconds. */
  hit(seconds: number, speed = 3): this {
    this.toy.object.position.copy(this.gm9.hitAt[0]!.at).add(new THREE.Vector3(-0.1, 0, -0.25));
    this.caught.hit(this.toy, speed, 1);
    return this.goOn(seconds);
  }
  goOn(seconds: number): this {
    const { gm9, toy, host } = this;
    for (let time = 0; time < seconds; time += DT) {
      this.second += DT;
      this.caught.update(DT);
      gm9.update(DT, { ...this.posing, glance: null, shows: null, isCloser: false });
      const eyes = gm9.head.localToWorld(new THREE.Vector3(0, 0.047, 0.0875));
      const way = host.camera.position.clone().sub(eyes);
      const { yaw, pitch } = gm9.gaze;
      const looks = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
      const { half, shut } = (gm9 as unknown as { lids: Record<"half" | "shut", THREE.Object3D> }).lids;
      this.seen.push({ second: this.second, kept: !toy.keeper ? null : toy.object.parent === gm9.head ? "on his head" : "on his hand", at: toy.object.getWorldPosition(new THREE.Vector3()), offDriver: THREE.MathUtils.radToDeg(looks.angleTo(way)), lids: shut.visible ? "shut" : half.visible ? "half" : "open", turned: gm9.turned.upper });
    }
    return this;
  }
  /** What he did, one after the other. */
  get story(): string[] {
    return this.seen.map(({ kept, lids }) => `${kept ?? "nothing"}, ${lids}`).filter((now, i, all) => now !== all[i - 1]);
  }
}

test("the first bounces off and he looks at whoever threw it, the second he drops over the side, the third he wears, and the rest bounce off", async () => {
  const wagon = await Wagon.on();
  const [first, second, third] = [2, 4.5, 5].map((seconds) => {
    wagon.seen.length = 0;
    return wagon.hit(seconds).story;
  });
  const { fallen: [dropped, ...more], toy } = wagon;
  toy.keeper!.onTaken();
  toy.keeper = null;
  wagon.seen.length = 0;
  const fourth = wagon.goOn(1).hit(1).story;
  expect({ first, second, third, fourth, dropped: dropped && [dropped.from.x > 0.68 + 0.12, dropped.from.y > 0.72 && dropped.from.y < 1.4], more: more.length }).toEqual({
    first: ["nothing, shut", "nothing, half", "nothing, open"],
    second: ["on his hand, shut", "on his hand, open", "on his hand, half", "nothing, half", "nothing, shut", "nothing, half", "nothing, open"],
    third: ["on his head, shut", "on his head, open"],
    fourth: ["nothing, open", "nothing, shut", "nothing, open"],
    dropped: [true, true],
    more: 0,
  });
});

for (const [name, size] of Object.entries({ "wide screen": { width: 1440, height: 900 }, phone: { width: 390, height: 844 } })) {
  test(`before he drops it he looks the driver in the eye, and does not look away again (${name})`, async () => {
    const wagon = (await Wagon.on(size)).hit(2);
    wagon.seen.length = 0;
    const start = wagon.second;
    wagon.hit(4);
    const looks = wagon.seen.filter(({ second }) => second - start > AT.eyes + 0.35 && second - start < AT.over);
    expect({ off: Math.max(...looks.map(({ offDriver }) => offDriver)) <= 5, dropsAt: Math.abs(wagon.fallen[0]!.second - start - AT.opens) < 0.04, times: [CATCH.sees, CATCH.eyes, CATCH.out, CATCH.nothing], isSlow: AT.over > 3 && AT.over < 4.1 }).toEqual({ off: true, dropsAt: true, times: [0.5, 0.9, 0.6, 0.8], isSlow: true });
  });
}

test("what he drops lies beside the line where it can be picked up again, however fast the wagon goes and however wide the picture is", async () => {
  const places: string[] = [];
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) for (const speed of [0, 1.5, 3]) {
    const wagon = await Wagon.on(size);
    wagon.host.speed = speed;
    const [{ from, kick }] = wagon.hit(2).hit(4).fallen as [Wagon["fallen"][number]];
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.12).translate(0, 0.12, 0));
    ball.position.copy(from);
    const physics = new Physics({ floorY: 0, halfWidth: 3.1, limit: 24 });
    physics.update(DT, 0);
    const { body } = physics.add(ball, "ball", 0.25, kick);
    for (let time = DT; time < 6; time += DT) physics.update(DT, -speed * time);
    const isThere = body.sleepState === 2 && body.position.x > 0.72 && body.position.x < 1.4 && body.position.y < 0.2;
    if (!isThere) places.push(`${body.position.x.toFixed(2)}, ${body.position.y.toFixed(2)} at ${speed} m/s`);
  }
  expect(places).toEqual([]);
});

test("what he has moves without a jump, and with less motion it is at once where it is going", async () => {
  const jumps = async () => {
    const wagon = (await Wagon.on()).hit(2).hit(4);
    const held = wagon.seen.filter(({ kept }) => kept);
    // Metres that it goes from one picture to the next. The first few are how it gets into his hand.
    const metres = held.slice(1).map(({ at }, i) => at.distanceTo(held[i]!.at));
    const gets = Math.ceil(CATCH.gets / DT) + 1;
    return { flying: Math.max(...metres.slice(0, gets)), held: Math.max(...metres.slice(gets)), moves: metres.filter((far) => far > 1e-4).length };
  };
  const usual = await jumps();
  wants.lessMotion = true;
  const still = await jumps();
  expect({ flies: usual.flying < 0.15, isSmooth: usual.held < 0.035, stillMoves: still.moves }).toEqual({ flies: true, isSmooth: true, stillMoves: 1 });
});

test("while something falls and on a ride with no jokes it only bounces off, and does not count", async () => {
  const wagon = await Wagon.on();
  wagon.host.isInTheMood = false;
  wagon.hit(1).hit(1).hit(1);
  const answered = () => Object.keys(wagon.host.remembers.data.caught);
  const [quiet, blinks] = [answered(), wagon.story];
  wagon.host.isInTheMood = true;
  wagon.hit(2, 1.4).hit(2);
  expect({ quiet, blinks, then: answered() }).toEqual({ quiet: [], blinks: ["nothing, shut", "nothing, open", "nothing, shut", "nothing, open", "nothing, shut", "nothing, open"], then: ["looks"] });
});

test("he does it while he speaks, too, and then his mouth goes on", async () => {
  const wagon = await Wagon.on();
  wagon.posing = { move: "explains", isSpeaking: true };
  const [first, second, third] = [2, 4.5, 1].map((seconds) => {
    wagon.seen.length = 0;
    return wagon.hit(seconds).story;
  });
  expect({ first, second, third }).toEqual({
    first: ["nothing, shut", "nothing, half", "nothing, open"],
    second: ["on his hand, shut", "on his hand, open", "on his hand, half", "nothing, half", "nothing, shut", "nothing, half", "nothing, open"],
    third: ["on his head, shut", "on his head, open"],
  });
});

test("he goes on on the next ride with what he hasn't done yet, does nothing twice within ten minutes, and then what was longest ago", async () => {
  const caught: Partial<Record<Answer, number>> = {};
  const done: string[] = [];
  for (const played of [0, 60, 120, 180, 599, 601, 640, 700]) {
    const wagon = await Wagon.on();
    wagon.host.remembers.data = { caught, played };
    const before = { ...caught };
    wagon.hit(1);
    Object.assign(caught, wagon.host.remembers.data.caught);
    done.push(Object.keys(caught).find((answer) => caught[answer as Answer] !== before[answer as Answer]) ?? "nothing");
  }
  expect(done).toEqual(["looks", "drops", "wears", "nothing", "nothing", "looks", "nothing", "drops"]);
});

test("he lets go at once as soon as something comes down", async () => {
  const wagon = (await Wagon.on()).hit(2).hit(0.8);
  wagon.host.isInTheMood = false;
  wagon.goOn(DT * 2);
  const after = [wagon.fallen.length, wagon.toy.keeper];
  wagon.goOn(2);
  expect({ after, eyes: wagon.seen.at(-1)!.lids }).toEqual({ after: [1, null], eyes: "open" });
});

test("whoever takes it off his head sees him feel for it, once", async () => {
  const wagon = (await Wagon.on()).hit(2).hit(4.5).hit(1.5);
  const hand = () => (wagon.gm9 as unknown as { hands: THREE.Object3D[] }).hands[1]!.position.y;
  const { keeper } = wagon.toy;
  const isOffered = keeper!.isOffered;
  wagon.toy.keeper = null;
  keeper!.onTaken();
  const heights: number[] = [];
  for (let i = 0; i < 90; i++) heights.push((wagon.goOn(DT / 2), hand()));
  expect({ isOffered, reaches: Math.max(...heights) > 0.3, back: Math.abs(heights.at(-1)! - heights[0]!) < 0.05 }).toEqual({ isOffered: true, reaches: true, back: true });
});
