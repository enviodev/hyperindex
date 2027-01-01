// The one way into the game for its tests. src/game.ts opens it only in a build made with `--mode whole`, so nobody who plays
// has it: test/whole/published.check.ts looks. It tells what is there, and draws less often. It never does anything a player can't.
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import * as THREE from "three";
import { Cabin } from "../../src/cabin/cabin.ts";
import { CardPage } from "../../src/cards/card-page.ts";
import type { Curtain } from "../../src/collapse/curtain.ts";
import { type Grip, Hands } from "../../src/play/hands.ts";
import type { LevelBlock } from "../../shared/types.ts";
import { STANDS_AT } from "../../src/ride/driving.ts";
import { Ride } from "../../src/ride/ride.ts";
import type { Sight } from "../../src/ride/sights/sight.ts";
import type { YearCounter } from "../../src/ride/year-counter.ts";
import type { Place, Services } from "../../src/services.ts";
import type { Saying } from "../../src/story/talk.ts";
import { MaskStop } from "../../src/toys/mask-stop.ts";
import { type PaperTag, PaperTags } from "../../src/toys/paper-tags.ts";
import { line } from "../../src/world/line.ts";
import { yearOf } from "../../src/world/year.ts";
import { whereTheyAreNow } from "../shared/misplaced.ts";
import { openLooks } from "./look-probe.ts";

/** Metres ahead at which a scene can be made out. */
const SCENE_WITHIN = 14;

/** In pixels of the window, from its top left corner. */
export interface Spot {
  x: number;
  y: number;
}
/** Something that can be taken in the hand, as the player meets it. */
export interface Thing extends Spot {
  id: string;
  verb: Grip["verb"];
  /** It has a light round it: this is what to do next. */
  isLit: boolean;
  isInPicture: boolean;
  /** From the eye. */
  metres: number;
  /** Which way to turn for it, if it isn't. */
  side: "left" | "right";
  /** Where a handle goes, from where it is now to its end. */
  way: Spot[];
  /** The places that a thing to be carried can go, and for the rubber what it rubs out. */
  goesTo: (Spot & { id: string })[];
}
/** Something drawn that can be pressed and isn't a thing in anybody's hand: a paper tag, a mask on its hook, a button on a television or in a book. */
export interface DrawnButton extends Spot {
  text: string;
}
/** The wagon, while there is a ride. */
export interface WagonState {
  /** Metres a second. */
  speed: number;
  /** Metres to the end of the line. */
  toGo: number;
  isFast: boolean;
  /** Degrees that the driver has turned round: left is more than nothing. */
  turned: number;
  /** The stop of src/ride/stops.ts that it stands at. */
  standsAt: string | null;
  /** Somebody looks at the settings. */
  isPaused: boolean;
  /** The job that it is at, and which step of it. */
  quest: string | null;
  /** The hall in which it stops for the next one that is still to be done, or for the mirror. */
  waitsInHall: number | null;
  step: string | null;
  /** What the lamp has to be held on and hasn't been, ahead of the wagon. The odd one out is nobody's duty, so it isn't here. */
  toLight: Spot[];
  /** On its screen, and on the arch of this hall. The screen runs from one to the next. */
  year: { onScreen: number; isRunning: boolean; ofHall: number };
  /** The nearest scene ahead, near enough to be looked at. */
  scene: (Spot & { isInPicture: boolean }) | null;
  /** Whether what was last spoken of was in the picture as it began to be. Null if that wasn't about a thing. */
  wasInPictureWhenSpokenOf: boolean | null;
}
export interface GameState {
  place: "first screen" | "behind the curtain" | "room" | "ride" | "card";
  ride: string | null;
  hall: number | null;
  /** Everything is coming down, or something enormous is there, which is all there is to see. */
  isFalling: boolean;
  /** What the card is of, while one is open. */
  card: string | null;
  things: Thing[];
  buttons: DrawnButton[];
  /** In the dark room, what the lamp is to be on and hasn't been: the words on the wall, or the paper that crawls out of it. */
  darkWords: Spot[];
  /** The way the picture looks, in degrees to the left and up, and from its foot to its top. */
  view: { left: number; up: number; high: number };
  wagon: WagonState | null;
  /** What the pointer is on, and what is in the hand. */
  pointedAt: string | null;
  held: string | null;
  /** Pressed on from too far away. It is taken hold of once the wagon is there. */
  waitedFor: string | null;
  /** Everything that has been pressed, or pulled all the way, since the page was opened. */
  pressed: string[];
  saying: Pick<Saying, "who" | "text"> | null;
  /** Everything said since the page was opened, a card at a time. */
  said: Pick<Saying, "who" | "text">[];
  /** The most voices that were ever heard at the same time. */
  mostVoices: number;
  saved: { completed: string[]; answered: string[]; cards: string[]; toys: string[]; worn: string | null; byHand: string[]; finished: boolean; onTheWay: { ride: string; hall: number } | null };
  /** The whole of the last picture that was drawn, and what the graphics card and the page hold. */
  costs: { drawCalls: number; triangles: number; geometries: number; textures: number; shaders: number; megabytes: number };
}
export interface WholeProbe {
  state(): GameState;
  /** What was drawn and never thrown away: how many there are of each, by what it was a part of. */
  held(): { geometries: Record<string, number>; textures: Record<string, number> };
  /** Draws one picture of so many. The others are only worked out. */
  drawOneOf(pictures: number): void;
  /** What is seen at a spot, by the names of what it is a part of, and how many metres away. For a ride, only what is near and not on a job's tray. */
  seenAt(spot: Spot): { names: string[]; metres: number } | null;
}
declare global {
  interface Window {
    /** Absent until START has been pressed and the game has been fetched. */
    wholeProbe?: WholeProbe;
  }
}

/** What the game keeps to itself. */
interface Insides {
  place: Place | null;
  desktop: object | null;
  curtain: Curtain;
  unseen: number;
}

/** A page on something in the room, as src/desktop/page-held-up.ts keeps it. */
interface PageOnGlass {
  size: { width: number; height: number };
  presses: readonly { name: string; x: number; y: number; width: number; height: number }[];
}
/** What a place keeps to itself. */
interface PlaceInsides {
  hands?: Hands;
  toyHands?: Hands;
  /** The wooden machine that is in the hand, or would be. */
  machine?: { isHeld: boolean } | null;
  console?: { glass: PageOnGlass };
  /** How far somebody has leant in to the television, 0 to 1. In a ride it is the driver's view that leans. */
  lean?: number;
  view?: { lean: number };
  screen?: { mesh: THREE.Mesh };
  phoneBook?: { isOpen: boolean; lifted: number; page: PageOnGlass; sheet: THREE.Mesh } | null;
}

/** Where a spot of its picture is on a thing that isn't flat, or null if that part of the picture isn't on it. */
function onSurface({ geometry, matrixWorld }: THREE.Mesh, u: number, v: number): THREE.Vector3 | null {
  const [at, uv] = [geometry.getAttribute("position"), geometry.getAttribute("uv")];
  const corners = geometry.index?.count ?? at.count;
  const point = new THREE.Vector3(u, v, 0);
  for (let i = 0; i < corners; i += 3) {
    const [a, b, c] = [0, 1, 2].map((corner) => geometry.index?.getX(i + corner) ?? i + corner) as [number, number, number];
    const share = THREE.Triangle.getBarycoord(point, new THREE.Vector3(uv.getX(a), uv.getY(a), 0), new THREE.Vector3(uv.getX(b), uv.getY(b), 0), new THREE.Vector3(uv.getX(c), uv.getY(c), 0), new THREE.Vector3());
    if (!share || Math.min(share.x, share.y, share.z) < -1e-6) continue;
    const [first, second, third] = [a, b, c].map((corner) => new THREE.Vector3().fromBufferAttribute(at, corner)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
    return first.multiplyScalar(share.x).addScaledVector(second, share.y).addScaledVector(third, share.z).applyMatrix4(matrixWorld);
  }
  return null;
}

export function openProbe(game: unknown, services: Services): void {
  const insides = game as Insides;
  const { gfx, talk, save, voices } = services;
  const said: GameState["said"] = [];
  let saying: GameState["saying"] = null;
  let wasInPictureWhenSpokenOf: boolean | null = null;
  const { onSaying } = talk;
  talk.onSaying = (now) => {
    saying = now && { who: now.who, text: now.text };
    const { place } = insides;
    if (saying && place instanceof Ride) wasInPictureWhenSpokenOf = place.speaksOf && spotOf(place.speaksOf).isInPicture;
    if (saying) said.push(saying);
    onSaying?.(now);
  };

  let mostVoices = 0;
  const speaking = new Set<{ until: number }>();
  const speak = voices.say.bind(voices);
  voices.say = async (...said) => {
    const voice = await speak(...said);
    const now = performance.now() / 1000;
    for (const other of speaking) if (other.until <= now) speaking.delete(other);
    const its = { until: now + voice.seconds };
    speaking.add(its);
    mostVoices = Math.max(mostVoices, speaking.size);
    return { ...voice, stop: () => (speaking.delete(its), voice.stop()) };
  };

  const pressed: string[] = [];
  const pressing = Hands.prototype as unknown as { press(grip: Grip): void; add(grip: Grip): void; find(id: string): Grip | undefined };
  const { press, add } = pressing;
  pressing.add = function (grip) {
    if (grip.verb === "pull" && !this.find(grip.id)) {
      const { onDone } = grip;
      grip.onDone = () => (pressed.push(grip.id), onDone.call(grip));
    }
    add.call(this, grip);
  };
  pressing.press = function (grip) {
    pressed.push(grip.id);
    press.call(this, grip);
  };

  // Whoever has paper tags or masks to choose from keeps them to themselves, so they are met as they are updated.
  let pictures = 0;
  const inUse = new Map<PaperTags | MaskStop, number>();
  let laid: CardPage | null = null;
  const { lay, remove } = CardPage.prototype;
  CardPage.prototype.lay = function (...given) {
    laid = this;
    lay.apply(this, given);
  };
  CardPage.prototype.remove = function () {
    if (laid === this) laid = null;
    remove.call(this);
  };
  for (const { prototype } of [PaperTags, MaskStop] as unknown as { prototype: PaperTags | MaskStop }[]) {
    const { update } = prototype;
    prototype.update = function (dt) {
      inUse.set(this, pictures);
      update.call(this, dt);
    };
  }

  const madeAt = new WeakMap<object, string>();
  const stackHere = () => new Error().stack!.split("\n").slice(3).join("\n");
  const geometries = THREE.BufferGeometry.prototype;
  const { setAttribute } = geometries;
  geometries.setAttribute = function (this: THREE.BufferGeometry, ...given: Parameters<typeof setAttribute>) {
    if (!madeAt.has(this)) madeAt.set(this, stackHere());
    return setAttribute.apply(this, given);
  } as typeof setAttribute;
  const createElement = document.createElement.bind(document);
  document.createElement = ((...given: Parameters<typeof createElement>) => {
    const element = createElement(...given);
    if (element instanceof HTMLCanvasElement) madeAt.set(element, stackHere());
    return element;
  }) as typeof document.createElement;
  // Only names are kept, or whatever is asked about would be held by the asking.
  const kept = { geometries: new Map<string, string>(), textures: new Map<string, string>() };
  // The renderer listens for the end of whatever it holds, also of what is in no scene, such as a picture that is drawn into.
  const { addEventListener } = THREE.EventDispatcher.prototype;
  THREE.EventDispatcher.prototype.addEventListener = function (this: THREE.EventDispatcher, ...given: Parameters<typeof addEventListener>) {
    addEventListener.apply(this, given);
    if ((given[0] as string) !== "dispose") return;
    if (this instanceof THREE.BufferGeometry) keep(kept.geometries, this, `never seen (${this.type}, ${this.getAttribute("position")?.count ?? 0} points)\n${madeAt.get(this) ?? stackHere()}`);
    else if (this instanceof THREE.RenderTarget) keep(kept.textures, this, `drawn into, ${this.width} x ${this.height}\n${stackHere()}`);
    else if (this instanceof THREE.Texture) keep(kept.textures, this, `${describePicture(this)}, never seen\n${madeAt.get(this.image as object) ?? stackHere()}`);
  } as typeof addEventListener;
  type Disposable = THREE.EventDispatcher<{ dispose: object }> & { uuid?: string };
  const ids = new WeakMap<object, string>();
  const idOf = (one: Disposable): string => one.uuid ?? ids.get(one) ?? (ids.set(one, THREE.MathUtils.generateUUID()), ids.get(one)!);
  const describePicture = (texture: THREE.Texture): string => {
    const image = texture.image as { src?: string; width?: number; height?: number; depth?: number } | null;
    const size = [image?.width, image?.height, image?.depth].filter((many) => many !== undefined).join(" x ");
    const kind = image instanceof HTMLCanvasElement ? "drawn" : texture instanceof THREE.DepthTexture ? "depth" : texture.isRenderTargetTexture ? "drawn into" : ArrayBuffer.isView((image as { data?: unknown } | null)?.data) ? "worked out" : "loaded";
    return [kind, size, texture.name, image?.src?.slice(-60)].filter(Boolean).join(", ");
  };
  const keep = (held: Map<string, string>, one: Disposable, name: string) => {
    const id = idOf(one);
    const isNew = !held.has(id);
    held.set(id, name);
    if (!isNew) return;
    const forget = () => (held.delete(id), one.removeEventListener("dispose", forget));
    addEventListener.call(one, "dispose" as never, forget as never);
  };
  const remember = (scene: THREE.Object3D) => scene.traverseVisible((object) => {
    const { geometry, material } = object as Partial<THREE.Mesh>;
    if (!geometry) return;
    const names: string[] = [];
    for (let at: THREE.Object3D | null = object; at; at = at.parent) if (at.name) names.push(at.name);
    const name = `${names.join(" of ") || "without a name"} (${geometry.type}, ${geometry.getAttribute("position")?.count ?? 0} points)`;
    keep(kept.geometries, geometry, `${name}\n${madeAt.get(geometry) ?? ""}`);
    for (const one of [material ?? []].flat()) for (const value of Object.values(one)) if (value instanceof THREE.Texture) keep(kept.textures, value, `${describePicture(value)}, on ${name}\n${madeAt.get(value.image as object) ?? ""}`);
  });
  const countOf = (held: Map<string, string>) => {
    const counts: Record<string, number> = {};
    for (const name of held.values()) counts[name] = (counts[name] ?? 0) + 1;
    return counts;
  };

  const { info } = gfx.renderer;
  info.autoReset = false;
  let costs = { drawCalls: 0, triangles: 0 };
  let [every, undrawn] = [1, 0];
  const render = gfx.render.bind(gfx);
  gfx.render = (dt) => {
    pictures++;
    // A place that has just been made is shown once it has really been drawn.
    if (insides.unseen === 0 && ++undrawn < every) return gfx.scene.updateMatrixWorld();
    undrawn = 0;
    info.reset();
    render(dt);
    remember(gfx.scene);
    costs = { drawCalls: info.render.calls, triangles: info.render.triangles };
  };

  const spotOf = (at: THREE.Vector3) => {
    const seen = line.toWorld(at).applyMatrix4(gfx.camera.matrixWorldInverse);
    const { x, z } = seen;
    seen.applyMatrix4(gfx.camera.projectionMatrix);
    const spot = { x: Math.round(((seen.x + 1) / 2) * innerWidth), y: Math.round(((1 - seen.y) / 2) * innerHeight) };
    return { ...spot, isInPicture: z < 0 && spot.x >= 0 && spot.x < innerWidth && spot.y >= 0 && spot.y < innerHeight, side: x < 0 ? ("left" as const) : ("right" as const) };
  };
  const buttonAt = (text: string, at: THREE.Vector3): DrawnButton => ({ text, ...justSpot(spotOf(at)) });
  const buttonsOn = (mesh: THREE.Mesh, { size, presses }: PageOnGlass): DrawnButton[] =>
    presses.flatMap(({ name, x, y, width, height }) => {
      const at = onSurface(mesh, (x + width / 2) / size.width, 1 - (y + height / 2) / size.height);
      return at ? [buttonAt(name, at)] : [];
    });
  const buttonsIn = (place: Place): DrawnButton[] => {
    const inHand = [...inUse].flatMap(([one, since]): DrawnButton[] => {
      if (since < pictures - 1) {
        inUse.delete(one);
        return [];
      }
      if (one instanceof PaperTags) {
        const { tags, before } = one as unknown as { tags: PaperTag[]; before: { group: THREE.Object3D } };
        return tags.map(({ text, at: { x, y } }) => buttonAt(text, before.group.localToWorld(new THREE.Vector3(x, y, 0))));
      }
      const { hooks, layout, board, isWatched, opened } = one as unknown as { hooks: { mask: { id: string } }[]; layout: { pegs: Spot[]; masks: number }; board: THREE.Object3D; isWatched: boolean; opened: number | null };
      if (!isWatched || opened !== null || one.isBusy) return [];
      return hooks.map(({ mask: { id } }, i) => buttonAt(`mask ${id}`, board.localToWorld(new THREE.Vector3(layout.pegs[i]!.x, layout.pegs[i]!.y - 0.1 * layout.masks, 0.05))));
    });
    const { console, view, lean = view?.lean ?? 0, screen, phoneBook } = place as unknown as PlaceInsides;
    const glass = place instanceof Ride ? place.cart.screen.mesh : screen?.mesh;
    return [
      ...inHand,
      ...(console && glass && lean > 0.75 ? buttonsOn(glass, console.glass) : []),
      ...(phoneBook?.isOpen && phoneBook.lifted === 1 ? buttonsOn(phoneBook.sheet, phoneBook.page) : []),
    ];
  };
  const sceneAhead = (ride: Ride): WagonState["scene"] => {
    const { sights } = ride as unknown as { sights: Sight[] };
    const ahead = sights.map((sight) => sight.pointIn(sight.hall)!).filter(({ z }) => z < ride.z - 1 && z > ride.z - SCENE_WITHIN).sort((one, other) => other.z - one.z);
    if (!ahead[0]) return null;
    const { x, y, isInPicture } = spotOf(ahead[0]);
    return { x, y, isInPicture };
  };
  const yearsOf = (ride: Ride): WagonState["year"] => {
    const { years, hall } = ride as unknown as { years: YearCounter; hall: { data: LevelBlock } };
    return { onScreen: years.year, isRunning: years.isRunning, ofHall: yearOf(hall.data) };
  };
  /** Where a job or the mirror is in the way. */
  const barrierOf = (ride: Ride): number => {
    const { dressingUp } = ride as unknown as { dressingUp: { stopAt: number | null } | null };
    return Math.max(ride.quests.stopAt ?? -Infinity, dressingUp?.stopAt ?? -Infinity);
  };
  const hallAt = (z: number): number | null => (z === -Infinity ? null : Math.floor(-z / HALL_LENGTH));
  const wagonOf = (ride: Ride): WagonState => ({
    speed: Math.round(ride.speed * 100) / 100,
    toGo: Math.round(ride.remaining * 10) / 10,
    isFast: ride.fast,
    turned: Math.round(THREE.MathUtils.radToDeg((ride as unknown as { head: { yaw: number } }).head.yaw)),
    standsAt: ride.speed === 0 ? (ride.stops.find(({ z }) => Math.abs(z - ride.z) < STANDS_AT)?.id ?? null) : null,
    isPaused: ride.isPaused,
    quest: ride.quests.current?.job.id ?? null,
    waitsInHall: hallAt(barrierOf(ride)),
    step: ride.quests.current?.step.id ?? null,
    toLight: ride.spots.filter((spot) => !spot.read && spot.position.z < ride.z && !(ride as unknown as { aboard: { oddOne: { spots: readonly unknown[] } | null } }).aboard.oddOne?.spots.includes(spot)).map(({ position }) => justSpot(spotOf(position))),
    year: yearsOf(ride),
    scene: sceneAhead(ride),
    wasInPictureWhenSpokenOf,
  });
  const justSpot = ({ x, y }: Spot): Spot => ({ x, y });
  /** Whoever holds up the wooden machine has other hands for it. */
  const handsOf = (place: Place): Hands | null => {
    const { hands, toyHands, machine } = place as unknown as PlaceInsides;
    return (machine?.isHeld ? toyHands : hands) ?? null;
  };
  /** The rubber is let go anywhere, and is there for the open notebook. */
  const rubbedOut = ({ id }: Grip): (Spot & { id: string })[] => {
    if (id !== "rubber" || !(insides.place instanceof Cabin)) return [];
    const { page } = (insides.place as unknown as { furniture: { book: { page: THREE.Mesh } } }).furniture.book;
    return [{ id: "notebook", ...justSpot(spotOf(page.getWorldPosition(new THREE.Vector3()))) }];
  };
  const thingsIn = (hands: Hands): Thing[] =>
    [...(hands as unknown as { states: Map<Grip, unknown> }).states.keys()].filter(({ enabled }) => enabled).map((grip) => ({
      id: grip.id,
      verb: grip.verb,
      isLit: hands.breathing.includes(grip) && !hands.isOnItsWay(grip),
      metres: Math.round((hands as unknown as { distanceTo(grip: Grip): number }).distanceTo(grip) * 10) / 10,
      ...spotOf(hands.pointOf(grip)),
      way: grip.verb === "pull" ? Array.from({ length: 11 }, (_, i) => Math.min(1, hands.pulled(grip) + ((1 - hands.pulled(grip)) * i) / 10)).map((t) => justSpot(spotOf(grip.on.localToWorld(grip.path(t).clone())))) : [],
      goesTo: grip.verb === "carry" ? grip.sockets.filter((socket) => socket.accepts(grip)).map(({ id, on, at }) => ({ id, ...justSpot(spotOf(on.localToWorld(at.clone()))) })).concat(rubbedOut(grip)) : [],
    }));

  const viewOf = (camera: THREE.PerspectiveCamera): GameState["view"] => {
    const { x, y } = new THREE.Euler().setFromQuaternion(camera.quaternion, "YXZ");
    return { left: THREE.MathUtils.radToDeg(y), up: THREE.MathUtils.radToDeg(x), high: camera.fov };
  };
  openLooks(services, () => insides.place);
  window.wholeProbe = {
    state() {
      const { place, desktop, curtain } = insides;
      const card = laid;
      const hands = place && handsOf(place);
      const { completed, answered, cards, toys, worn, byHand, finished, onTheWay } = save.data;
      return {
        place: card ? "card" : desktop ? "first screen" : !place || curtain.covers ? "behind the curtain" : place instanceof Cabin ? "room" : "ride",
        ride: place instanceof Ride ? place.chapter.id : null,
        hall: place instanceof Ride ? place.hallIndex : null,
        isFalling: place instanceof Ride ? (place as unknown as { temptations: readonly { isFalling: boolean }[] }).temptations.some(({ isFalling }) => isFalling) || (place as unknown as { ending: { made?: { giant?: { isPlaying: boolean } } } }).ending.made?.giant?.isPlaying === true : (place as unknown as { falling: object | null } | null)?.falling != null || (place instanceof Cabin && place.isPackedAway),
        card: card ? (card as unknown as { shown: { card: string } }).shown.card : null,
        things: hands ? thingsIn(hands) : [],
        buttons: place ? buttonsIn(place) : [],
        darkWords: place instanceof Cabin && place.dark?.isReading ? [justSpot(spotOf(place.dark.list.newest))] : [],
        view: viewOf(place instanceof Ride ? place.camera : gfx.camera),
        wagon: place instanceof Ride ? wagonOf(place) : null,
        pointedAt: hands?.hovered?.id ?? null,
        held: hands?.held?.id ?? null,
        waitedFor: (hands as unknown as { claimed: Grip | null } | null)?.claimed?.id ?? null,
        pressed: [...pressed],
        // What has been said stays on the card until somebody goes on.
        saying: talk.busy ? saying : null,
        said: [...said],
        mostVoices,
        saved: { completed: [...completed], answered: [...answered], cards: [...cards], toys: [...toys], worn, byHand: [...byHand], finished, onTheWay: onTheWay && { ride: onTheWay.ride, hall: onTheWay.hall } },
        costs: { ...costs, geometries: info.memory.geometries, textures: info.memory.textures, shaders: info.programs?.length ?? 0, megabytes: Math.round(((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 1e6) },
      };
    },
    held: () => ({ geometries: countOf(kept.geometries), textures: countOf(kept.textures) }),
    drawOneOf: (pictures) => void (every = pictures),
    seenAt({ x, y }) {
      const { place } = insides;
      if (!place) return null;
      const ray = new THREE.Raycaster();
      // On a ride things stand where they were made, and only the picture is bent: so look with the eye that is there, too.
      ray.setFromCamera(new THREE.Vector2((x / innerWidth) * 2 - 1, 1 - (y / innerHeight) * 2), place instanceof Ride ? place.camera : gfx.camera);
      const isShown = (object: THREE.Object3D): boolean => object.visible && (!object.parent || isShown(object.parent));
      whereTheyAreNow([place.scene]);
      const hit = ray.intersectObject(place.scene, true).find(({ object }) => isShown(object));
      if (!hit) return null;
      const names: string[] = [];
      for (let object: THREE.Object3D | null = hit.object; object; object = object.parent) if (object.name) names.push(object.name);
      return { names, metres: hit.distance };
    },
  };
}
