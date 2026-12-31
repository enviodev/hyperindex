// The whistle toots when it is pulled: by a finger that drags or taps, and by a key. One pull is one toot.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GameAudio, type Toot } from "../src/engine/audio.ts";
import { Input } from "../src/engine/input.ts";
import { Random } from "../src/engine/math.ts";
import { Hands } from "../src/play/hands.ts";
import type { Ride } from "../src/ride/ride.ts";
import { Whistle } from "../src/ride/whistle.ts";
import { Wagon } from "../src/world/wagon.ts";
import { WhistleCord } from "../src/world/whistle-cord.ts";
import { onPaper, type PaperNode } from "./heard.ts";
import { paperOnly } from "./paper-only.ts";

const SIZE = { width: 1200, height: 800 };
const listeners = new Map<string, (event: unknown) => void>();
beforeEach(() => {
  paperOnly();
  listeners.clear();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("addEventListener", (name: string, listen: (event: unknown) => void) => listeners.set(name, listen));
});
afterEach(() => vi.unstubAllGlobals());
const tell = (name: string, event: object) => listeners.get(name)!({ preventDefault() {}, isPrimary: true, button: 0, pointerId: 1, pointerType: "mouse", ...event });

/** A driver at the cord: the real hands, the real keys, the real grip of the wagon and the real whistle. The rest of the ride only takes notes. */
class Driver {
  now = 0;
  readonly toots: { at: number; volume: number; bends: number[]; releasedAt: number | null }[] = [];
  readonly depths: { at: number; depth: number }[] = [];
  readonly wagon = { cord: new WhistleCord(), whistleCord: new THREE.Mesh(new THREE.SphereGeometry(0.03)), body: new THREE.Group(), anchors: { whistle: new THREE.Object3D() }, set: new THREE.Group(), screen: {}, gm9: {} };
  readonly ride;
  readonly input: Input;
  private readonly hands: Hands;
  private readonly whistle: Whistle;
  private readonly fps: number;

  constructor(fps = 60) {
    this.fps = fps;
    const canvas = { clientWidth: SIZE.width, clientHeight: SIZE.height, addEventListener: (name: string, listen: (event: unknown) => void) => listeners.set(name, listen), setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0, ...SIZE }) };
    this.input = new Input(canvas as unknown as HTMLCanvasElement);
    const camera = new THREE.PerspectiveCamera(62, SIZE.width / SIZE.height, 0.03, 900);
    camera.position.set(0, 1.5, 0);
    camera.updateMatrixWorld();
    const { wagon } = this;
    wagon.anchors.whistle.position.set(0, 1.5, -1);
    const holder = new THREE.Group().add(wagon.whistleCord);
    holder.position.copy(wagon.anchors.whistle.position);
    wagon.body.add(wagon.anchors.whistle, holder);
    wagon.body.updateMatrixWorld(true);
    const audio = {
      toot: (volume: number): Toot => {
        const toot: Driver["toots"][number] = { at: this.now, volume, bends: [], releasedAt: null };
        this.toots.push(toot);
        return { release: () => (toot.releasedAt = this.now), bend: (share) => toot.bends.push(share) };
      },
    };
    const heard = new Proxy(audio, { get: (known, name) => Reflect.get(known, name) ?? (() => {}) }) as unknown as GameAudio;
    this.hands = new Hands({ scene: new THREE.Scene(), camera, input: this.input, audio: heard });
    this.ride = {
      services: { audio: heard, input: this.input, talk: { busy: false } }, cart: { wagon }, hands: this.hands, quests: { current: null as object | null }, arrived: false, isHolding: false,
      attention: { answers() {}, asks: () => false }, life: { whistle() {} }, rooms: [], extras: [], onWhistle: null as (() => void) | null, maskOn: { trick() {} },
    };
    this.whistle = new Whistle(this.ride as unknown as Ride, "genesis", null);
    Object.setPrototypeOf(wagon, Wagon.prototype);
    const [grip] = (wagon as unknown as Wagon).controls({ onWhistle: () => this.whistle.blow(), onPoke() {}, onTelevision() {} });
    this.hands.add(grip!);
  }
  /** Goes on, one picture after the other. What happens in between is seen by the next one. */
  goOn(seconds: number, happens: (second: number) => void = () => {}): void {
    const from = this.now;
    for (let picture = 1; picture <= Math.round(seconds * this.fps); picture++) {
      this.now = from + picture / this.fps;
      happens(this.now - from);
      this.hands.choose();
      this.hands.update(1 / this.fps);
      this.whistle.update(1 / this.fps);
      this.input.endFrame();
      this.depths.push({ at: this.now, depth: this.wagon.cord.depth });
    }
  }
  get touches(): number {
    return this.hands.touches;
  }
  /** The pointer, by how far it has gone down from the ball on the cord: 1 is all the way. */
  finger(down: number, does: "pointermove" | "pointerdown" | "pointerup" = "pointermove"): void {
    const pixels = (0.13 / (2 * Math.tan(THREE.MathUtils.degToRad(31)))) * SIZE.height;
    tell(does, { clientX: SIZE.width / 2, clientY: SIZE.height / 2 + down * pixels });
  }
  key(isDown: boolean, code = "KeyT"): void {
    tell(isDown ? "keydown" : "keyup", { code });
  }
}

const WAYS: Record<string, (driver: Driver) => void> = {
  tap: (driver) => (driver.finger(0, "pointerdown"), driver.goOn(0.1), driver.finger(0, "pointerup")),
  drag: (driver) => (driver.finger(0, "pointerdown"), driver.goOn(0.1), driver.finger(1)),
  key: (driver) => driver.key(true),
};
const LETS_GO: Record<string, (driver: Driver) => void> = { tap: () => {}, drag: (driver) => driver.finger(1, "pointerup"), key: (driver) => driver.key(false) };

test("from the finger or the key to the sound it is at most 0.12 s, however many pictures there are", () => {
  const late: string[] = [];
  const most: Record<string, number> = {};
  for (const fps of [30, 60, 120]) for (const [name, pulls] of Object.entries(WAYS)) {
    const driver = new Driver(fps);
    driver.goOn(0.5);
    pulls(driver);
    // It happened just after a picture, and nobody saw it until the next one.
    const { now } = driver;
    driver.goOn(1);
    LETS_GO[name]!(driver);
    driver.goOn(1);
    const seconds = driver.toots.length === 1 ? driver.toots[0]!.at - now : Infinity;
    most[name] = Math.max(most[name] ?? 0, seconds);
    if (seconds > 0.12) late.push(`${name} at ${fps}: ${driver.toots.length} toots, ${seconds.toFixed(3)} s`);
  }
  expect({ late, ways: Object.keys(most) }).toEqual({ late: [], ways: ["tap", "drag", "key"] });
});

test("one pull is one toot, however a hand trembles, and there are never two within 0.14 s", () => {
  const faults: string[] = [];
  const random = new Random("a hand that trembles");
  let toots = 0;
  for (let run = 0; run < 200; run++) {
    const driver = new Driver([30, 60, 120][run % 3]!);
    const way = ["drag", "tap", "key"][Math.floor(run / 3) % 3]!;
    driver.goOn(0.2);
    if (way === "drag") {
      driver.finger(0, "pointerdown");
      let aim = 0;
      let until = 0;
      driver.goOn(3, (second) => {
        if (second > until) [aim, until] = [random.pick([0, 0.2, 0.45, 0.62, 0.68]), second + random.range(0.05, 0.5)];
        driver.finger(aim + random.range(-0.12, 0.12) / (aim ? 1 : 4));
      });
    } else for (let i = 0; i < 6; i++) {
      WAYS[way]!(driver);
      driver.goOn(random.range(0.02, 0.4));
      LETS_GO[way]!(driver);
      driver.goOn(random.range(0.02, 0.4));
    }
    // What the cord did, counted without the cord.
    const passages: number[] = [];
    let isUp = true;
    for (const { at, depth } of driver.depths) {
      if (depth < 0.3) isUp = true;
      if (!isUp || depth < 0.55) continue;
      isUp = false;
      if (at - (passages.at(-1) ?? -1) >= 0.14 - 1e-6) passages.push(at);
    }
    toots += driver.toots.length;
    const apart = Math.min(...driver.toots.slice(1).map(({ at }, i) => at - driver.toots[i]!.at));
    if (driver.toots.length !== passages.length || apart < 0.14 - 1e-6) faults.push(`run ${run}, ${way}: ${driver.toots.length} toots for ${passages.length} pulls, ${apart.toFixed(3)} s apart`);
  }
  expect({ faults: faults.slice(0, 6), many: toots > 400 }).toEqual({ faults: [], many: true });
});

test("whoever waits for the whistle hears of each pull once, whichever way it is pulled", () => {
  const heard = Object.keys(WAYS).map((way) => {
    const driver = new Driver();
    let calls = 0;
    driver.ride.quests.current = {};
    driver.ride.onWhistle = () => calls++;
    driver.goOn(0.3);
    for (let i = 0; i < 3; i++) {
      WAYS[way]!(driver);
      driver.goOn(0.5);
      LETS_GO[way]!(driver);
      driver.goOn(0.5);
    }
    return [way, { calls, touches: driver.touches }];
  });
  // What a key does counts as done by hand.
  const each = { calls: 3, touches: 3 };
  expect(Object.fromEntries(heard)).toEqual({ tap: each, drag: each, key: each });
});

test("a cord that is held stays down and sags, a short pull is over at once, and the story is never drowned", () => {
  const long = new Driver();
  long.goOn(0.3);
  WAYS["drag"]!(long);
  long.goOn(0.7);
  const { depth } = long.wagon.cord;
  LETS_GO["drag"]!(long);
  long.goOn(0.5);
  const short = new Driver();
  short.goOn(0.3);
  short.ride.services.talk.busy = true;
  WAYS["tap"]!(short);
  short.goOn(0.5);
  const [held, tapped] = [long.toots[0]!, short.toots[0]!];
  expect({ depth, isBack: long.wagon.cord.depth, sagsTo: Math.min(...held.bends).toFixed(2), heldFor: held.releasedAt! - held.at > 0.6, tappedFor: tapped.releasedAt! - tapped.at < 0.2, volumes: [held.volume, tapped.volume] })
    .toEqual({ depth: 1, isBack: 0, sagsTo: "0.94", heldFor: true, tappedFor: true, volumes: [1, 0.5] });
});

test("the key is a letter for whoever writes, the cord is silent where there is a job that has no use for it, and nobody pulls it with a toy in the hand", () => {
  const pulled = (before: (driver: Driver) => void) => {
    const driver = new Driver();
    before(driver);
    driver.key(true);
    driver.goOn(0.3);
    const { depth } = driver.wagon.cord;
    driver.key(false);
    driver.goOn(0.3);
    return `${driver.toots.length} toots, ${depth} down`;
  };
  expect({
    usual: pulled(() => {}),
    writing: pulled(({ input }) => (input.onKey = () => {})),
    atAJob: pulled(({ ride }) => (ride.quests.current = {})),
    withAToy: pulled(({ ride }) => (ride.isHolding = true)),
  }).toEqual({ usual: "1 toots, 1 down", writing: "0 toots, 0 down", atAJob: "0 toots, 1 down", withAToy: "0 toots, 0 down" });
});

test("a pip is over after 0.27 s, a toot that is held plays to its end, and a cord that is pulled further makes it lower", async () => {
  const { context, sources, clock } = onPaper();
  const audio = new GameAudio(context);
  await audio.whenToysSound;
  const lasts = (letsGoAfter: number) => {
    clock.now += 5;
    const toot = audio.toot();
    const source = sources.at(-1)! as PaperNode;
    const plain = source.setting("playbackRate").value;
    clock.now += letsGoAfter;
    toot.bend(0.94);
    toot.release();
    return { seconds: Math.round((source.stopsAt - source.startsAt!) * 100) / 100, bentTo: (source.setting("playbackRate").valueAt(clock.now + 0.1) / plain).toFixed(2) };
  };
  expect({ pip: lasts(0.05), held: lasts(0.4) }).toEqual({ pip: { seconds: 0.27, bentTo: "0.94" }, held: { seconds: Infinity, bentTo: "0.94" } });
});
