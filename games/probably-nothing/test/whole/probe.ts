// The one way into the game for its tests. src/game.ts opens it only in a build made with `--mode whole`, so nobody who plays
// has it: test/whole/published.check.ts looks. It tells what is there, and draws less often. It never does anything a player can't.
import * as THREE from "three";
import { Cabin } from "../../src/cabin/cabin.ts";
import type { FoldedNote } from "../../src/collapse/note.ts";
import type { Curtain } from "../../src/collapse/curtain.ts";
import { type Grip, Hands } from "../../src/play/hands.ts";
import { Ride } from "../../src/ride/ride.ts";
import type { Place, Services } from "../../src/services.ts";
import type { Saying } from "../../src/story/talk.ts";
import { line } from "../../src/world/line.ts";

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
  /** Which way to turn for it, if it isn't. */
  side: "left" | "right";
  /** Where a handle goes, from where it is now to its end. */
  way: Spot[];
  /** The places that a thing to be carried can go. */
  goesTo: (Spot & { id: string })[];
}
export interface GameState {
  place: "first screen" | "behind the curtain" | "room" | "ride" | "card";
  ride: string | null;
  hall: number | null;
  /** What the note says it is about, while one is open. */
  card: string | null;
  things: Thing[];
  /** What the pointer is on, and what is in the hand. */
  pointedAt: string | null;
  held: string | null;
  saying: Pick<Saying, "who" | "text"> | null;
  /** Everything said since the page was opened, a card at a time. */
  said: Pick<Saying, "who" | "text">[];
  saved: { completed: string[]; answered: string[]; cards: string[] };
  /** The whole of the last picture that was drawn, and what the graphics card and the page hold. */
  costs: { drawCalls: number; triangles: number; geometries: number; textures: number; shaders: number; megabytes: number };
}
export interface WholeProbe {
  state(): GameState;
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

export function openProbe(game: unknown, services: Services): void {
  const insides = game as Insides;
  const { gfx, talk, save } = services;
  const said: GameState["said"] = [];
  let saying: GameState["saying"] = null;
  const { onSaying } = talk;
  talk.onSaying = (now) => {
    saying = now && { who: now.who, text: now.text };
    if (saying) said.push(saying);
    onSaying?.(now);
  };

  const { info } = gfx.renderer;
  info.autoReset = false;
  let costs = { drawCalls: 0, triangles: 0 };
  let [every, undrawn] = [1, 0];
  const render = gfx.render.bind(gfx);
  gfx.render = (dt) => {
    // A place that has just been made is shown once it has really been drawn.
    if (insides.unseen === 0 && ++undrawn < every) return gfx.scene.updateMatrixWorld();
    undrawn = 0;
    info.reset();
    render(dt);
    costs = { drawCalls: info.render.calls, triangles: info.render.triangles };
  };

  const spotOf = (at: THREE.Vector3) => {
    const seen = line.toWorld(at).applyMatrix4(gfx.camera.matrixWorldInverse);
    const { x, z } = seen;
    seen.applyMatrix4(gfx.camera.projectionMatrix);
    const spot = { x: Math.round(((seen.x + 1) / 2) * innerWidth), y: Math.round(((1 - seen.y) / 2) * innerHeight) };
    return { ...spot, isInPicture: z < 0 && spot.x >= 0 && spot.x < innerWidth && spot.y >= 0 && spot.y < innerHeight, side: x < 0 ? ("left" as const) : ("right" as const) };
  };
  const justSpot = ({ x, y }: Spot): Spot => ({ x, y });
  /** Whoever holds up the wooden machine has other hands for it. */
  const handsOf = (place: Place): Hands | null => {
    const { hands, toyHands, toy } = place as unknown as { hands?: Hands; toyHands?: Hands; toy?: { isHeld: boolean } | null };
    return (toy?.isHeld ? toyHands : hands) ?? null;
  };
  const thingsIn = (hands: Hands): Thing[] =>
    [...(hands as unknown as { states: Map<Grip, unknown> }).states.keys()].filter(({ enabled }) => enabled).map((grip) => ({
      id: grip.id,
      verb: grip.verb,
      isLit: hands.breathing.includes(grip),
      ...spotOf(hands.pointOf(grip)),
      way: grip.verb === "pull" ? Array.from({ length: 11 }, (_, i) => hands.pulled(grip) + ((1 - hands.pulled(grip)) * i) / 10).map((t) => justSpot(spotOf(grip.on.localToWorld(grip.path(t).clone())))) : [],
      goesTo: grip.verb === "carry" ? grip.sockets.map(({ id, on, at }) => ({ id, ...justSpot(spotOf(on.localToWorld(at.clone()))) })) : [],
    }));

  window.wholeProbe = {
    state() {
      const { place, desktop, curtain } = insides;
      const note = (game as { note: FoldedNote | null }).note ?? (place as { cardOpen?: FoldedNote | null } | null)?.cardOpen ?? null;
      const hands = place && handsOf(place);
      const { completed, answered, cards } = save.data;
      return {
        place: note ? "card" : desktop ? "first screen" : !place || curtain.covers ? "behind the curtain" : place instanceof Cabin ? "room" : "ride",
        ride: place instanceof Ride ? place.chapter.id : null,
        hall: place instanceof Ride ? place.hallIndex : null,
        card: note ? (note as unknown as { shown: { card: string } }).shown.card : null,
        things: hands ? thingsIn(hands) : [],
        pointedAt: hands?.hovered?.id ?? null,
        held: hands?.held?.id ?? null,
        saying,
        said: [...said],
        saved: { completed: [...completed], answered: [...answered], cards: [...cards] },
        costs: { ...costs, geometries: info.memory.geometries, textures: info.memory.textures, shaders: info.programs?.length ?? 0, megabytes: Math.round(((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 1e6) },
      };
    },
    drawOneOf: (pictures) => void (every = pictures),
    seenAt({ x, y }) {
      const { place } = insides;
      if (!place) return null;
      const ray = new THREE.Raycaster();
      // On a ride things stand where they were made, and only the picture is bent: so look with the eye that is there, too.
      ray.setFromCamera(new THREE.Vector2((x / innerWidth) * 2 - 1, 1 - (y / innerHeight) * 2), place instanceof Ride ? place.camera : gfx.camera);
      const isShown = (object: THREE.Object3D): boolean => object.visible && (!object.parent || isShown(object.parent));
      const hit = ray.intersectObject(place.scene, true).find(({ object }) => isShown(object));
      if (!hit) return null;
      const names: string[] = [];
      for (let object: THREE.Object3D | null = hit.object; object; object = object.parent) if (object.name) names.push(object.name);
      return { names, metres: hit.distance };
    },
  };
}
