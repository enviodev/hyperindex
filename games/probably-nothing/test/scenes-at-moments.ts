import * as THREE from "three";
import type { People } from "../src/ride/rooms/people.ts";
import type { Ride } from "../src/ride/ride.ts";
import type { Tale } from "../src/ride/tale.ts";
import type { Sight, SightHost } from "../src/ride/sights/sight.ts";
import { stopsOf } from "../src/ride/stops.ts";
import { openPage } from "./model/page.ts";
import { type Solid, solidFrom, solidOf } from "./solid.ts";

/** Longer than a scene takes to come round. */
export const MOMENTS = { many: 30, seconds: 12 } as const;
const EYES_HIGH = 1.72;
/** From where a wagon stands before a scene, which is there from much further off. */
const STANDS = 5;

export interface Shown {
  look: string;
  hall: number;
  side: -1 | 1;
  sight: Sight;
  group: THREE.Group;
  people: People;
  /** The second that whoever wants no motion is shown. */
  still: number;
  /** What the scene itself says may be inside of a duck, and why. */
  touches: Readonly<Record<string, string>>;
  /** Everything but the ducks and what falls in many pieces, by the names that the scene gives them. */
  parts: () => Solid[];
  /** Body, head and bill. A wing is what holds a thing, so it isn't in it. */
  ducks: () => Solid[];
  wings: () => Solid[];
  /** On to a second of it. It only goes forwards. */
  goTo: (second: number) => void;
}
/** What is still to be repaired, in files that others are at work on. Whatever is repaired has to go from here: a test says so. */
export const OWED: Record<"ducks" | "seen" | "room", readonly string[]> = {
  ducks: ["kitties 1 right", "kitties 2 right", "kitties 7 right", "defi 6 left", "jpegs 2 right", "jpegs 7 left", "jpegs 7 right", "merge 1 right", "merge 2 right", "letters 1 left", "letters 2 right", "letters 6 right", "head 5 right", "head 9 left", "head 5 left", "head 9 right", "locks 2 left", "morning 1 right", "morning 3 left", "morning 4 left", "envelope halt 7 left"],
  seen: ["letters 6 right"],
  room: ["dao 6 left", "dao 7 right", "kitties 7 right", "defi 8 right", "defi 6 right", "defi 8 left", "jpegs 1 right", "jpegs 2 right", "jpegs 7 left", "jpegs 8 right", "jpegs 1 left", "jpegs 7 right", "peg 6 left", "merge 1 right", "letters 1 left", "letters 6 right", "head 10 left", "head 5 left", "morning 1 right", "morning 4 left"],
};
export const nameOf = ({ look, hall, side }: Shown): string => `${look} ${hall} ${side > 0 ? "right" : "left"}`;
/** What is wrong, by scene, without what is owed. Only for the scenes of one ride. */
export function notOwed(what: keyof typeof OWED, look: string, wrong: readonly { scene: Shown; says: string }[]): string[] {
  const found = new Set(wrong.map(({ scene }) => nameOf(scene)));
  return [...wrong.filter(({ scene }) => !OWED[what].includes(nameOf(scene))).map(({ scene, says }) => `${nameOf(scene)}: ${says}`), ...OWED[what].filter((name) => name.startsWith(`${look} `) && !found.has(name)).map((name) => `${name} is repaired: take it out of \`OWED.${what}\``)];
}
let hasPage = false;
/** Every scene beside the line of a ride, or those that only a tale has there, with nothing round them. */
export async function scenesOf(look: string, tale?: Tale): Promise<Shown[]> {
  if (!hasPage) openPage({ width: 1280, height: 720, isTouched: false });
  hasPage = true;
  const { loadPeople, loadSights } = await import("../src/ride/sights/index.ts");
  const people = await loadPeople(look, "low");
  const ride = { people, scene: new THREE.Scene(), z: 0, fast: false, isNarrow: false, hasHandsFull: false, glanceAt: null, speaksOf: null, tunnel: { falls: null }, hands: { add() {}, remove() {} }, services: { input: { held: new Set() }, audio: new Proxy({}, { get: () => () => {} }), talk: { busy: false }, gfx: { quality: "low", reducedMotion: false } } };
  const sights = await loadSights(look, ride as unknown as SightHost, tale);
  if (!tale) return sights.map((sight) => shown(look, ride, people, sight));
  return sights.slice(sights.length - tale.sights.length - Number(tale.end !== undefined)).map((sight) => shown(`envelope ${look}`, ride, people, sight));
}
/** The same in the ride itself, with its halls. Call it with one that nobody has begun to play. */
export const scenesIn = (look: string, ride: Ride): Shown[] => (ride as unknown as { sights: Sight[] }).sights.map((sight) => shown(look, ride, ride.people, sight));
function shown(look: string, ride: { z: number }, people: People, sight: Sight): Shown {
  const { group, still, parts = {}, plan } = sight as unknown as { group: THREE.Group; still: number; parts?: Record<string, THREE.Object3D>; plan?: { touches?: Record<string, string> } };
  const names = new Map(Object.entries(parts).map(([name, part]) => [part, name]));
  let now = -1;
  const crowd = (nth: number): THREE.InstancedMesh[] => people.group.children[nth]!.children as THREE.InstancedMesh[];
  /** Bodies, arms and heads are drawn in this order: see `People.load`. */
  const [BODIES, ARMS, HEADS] = [0, 1, 2];
  const drawnOf = (meshes: readonly THREE.InstancedMesh[], i: number) => meshes.map((mesh) => ({ geometry: mesh.geometry as THREE.BufferGeometry, matrix: (mesh.getMatrixAt(i, spare), spare.clone()) }));
  const show = (seconds: number) => {
    ride.z = group.position.z + STANDS;
    people.begin();
    sight.update(seconds);
    people.end();
  };
  return {
    look, hall: sight.hall, side: group.position.x > 0 ? 1 : -1, sight, group, people, still, touches: plan?.touches ?? {},
    goTo(second) {
      if (now < 0) show(0);
      show(second - Math.max(now, 0));
      now = second;
    },
    parts: () => group.children.filter((child) => !(child instanceof THREE.InstancedMesh)).flatMap((child) => solidOf(child, names.get(child) ?? child.name) ?? []),
    ducks: () => people.drawn.map((_, i) => solidFrom(`duck ${i}`, [...drawnOf(crowd(BODIES), i), ...drawnOf(crowd(HEADS), i)])),
    wings: () => Array.from({ length: people.drawn.length * 2 }, (_, i) => solidFrom(`wing ${i % 2} of duck ${i >> 1}`, drawnOf(crowd(ARMS), i))),
  };
}
const spare = new THREE.Matrix4();
/** The driver's eyes where the wagon stops for a scene, or before one that it only rolls past. */
export function eyesBefore({ look, hall, group }: Shown): THREE.Vector3 {
  return new THREE.Vector3(0, EYES_HIGH, stopsOf(look).find(({ id }) => id === `scene ${hall}`)?.z ?? group.position.z + STANDS);
}
/** The seconds at which a scene is looked at. */
export const seconds = (): number[] => Array.from({ length: MOMENTS.many }, (_, i) => (i / (MOMENTS.many - 1)) * MOMENTS.seconds);
