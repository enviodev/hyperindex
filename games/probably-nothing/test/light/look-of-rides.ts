import * as THREE from "three";
import { DUCK_COLORS } from "../../src/life/ducks.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { type Beat, BEATS, type DaylightChapter, HOURS, lightWay } from "../../src/world/daylight-hours.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { toyMaterial } from "../../src/world/toys.ts";
import { type Dot, LightOnPaper, lightOf, lstarOf, type Rgb } from "./lens-on-paper.ts";
import { paintOf } from "./paint.ts";

/** Metres from the eye. */
const DISTANCES = [4, 8, 13, 52] as const;
type Distance = `${(typeof DISTANCES)[number]} m`;
/** Colours as the screen has them, 0 to 1. */
export interface LookOfAnHour {
  /** While no lamp is lit yet. */
  wall: Record<Distance, Rgb>;
  floor: Record<Distance, Rgb>;
  /** The nearest of them once the lamps are lit. */
  underLamp: { wall: Rgb; floor: Rgb };
  floorInSun: Rgb;
}
export interface LookOfARide {
  first: LookOfAnHour;
  last: LookOfAnHour;
  /** How bright each scene is, 0 to 100, by its hall and its side: before its lamp is lit, and after. */
  scenes: Record<string, { unlit: number; lit: number }>;
}
export interface LookOfPaints {
  /** `traced` is where rays are sent out for what is mirrored. */
  [paint: string]: { low: Rgb; traced: Rgb };
}

const rounded = (value: number, places = 3): number => Number(value.toFixed(places)) + 0;
const kept = (color: Rgb): Rgb => color.map((part) => rounded(part)) as unknown as Rgb;

/** The hall that somebody looks along: the one after the entrance, which has a gate and a lamp of its own. */
const HALL = 1;
const EYES = 1.55;
const ON_WALL = 1.5;
/** Beside the track. */
const ON_FLOOR = 1.2;
const DOWN = new THREE.Vector3(0, -1, 0);

/** Lights every lamp, or none, at once. The rest of the ride stands still. */
function light(ride: Ride, isLit: boolean, z: number): void {
  for (const hall of ride.tunnel.halls) hall.level = isLit ? 1 : 0;
  ride.tunnel.update(0, z);
}
function lookOfAnHour(ride: Ride, id: DaylightChapter, beat: Beat): LookOfAnHour {
  const { bounce, wall } = ride.tunnel.style, z = -HALL * HALL_LENGTH;
  const eye = new THREE.Vector3(0, EYES, z);
  const dots = (metres: number): Record<"wall" | "floor", Dot> => ({
    wall: { paint: lightOf(bounce.walls), at: new THREE.Vector3(-wall, ON_WALL, z - metres), normal: new THREE.Vector3(1, 0, 0), eye },
    floor: { paint: lightOf(bounce.floor), at: new THREE.Vector3(ON_FLOOR, 0, z - metres), normal: new THREE.Vector3(0, 1, 0), eye },
  });
  light(ride, false, z);
  // A time that has just been set is there at once.
  ride.daylight.setTime(id);
  ride.daylight.update(0, -(beat.hall + 0.5) * HALL_LENGTH, ride.camera);
  const unlit = LightOnPaper.of(ride, lightWay(HOURS[beat.hour]));
  const each = (of: "wall" | "floor") => Object.fromEntries(DISTANCES.map((metres) => [`${metres} m`, kept(unlit.seen(dots(metres)[of]))])) as Record<Distance, Rgb>;
  const near = dots(DISTANCES[0]);
  const told = { wall: each("wall"), floor: each("floor"), floorInSun: kept(unlit.seen(near.floor, { sun: {} })) };
  light(ride, true, z);
  const lit = LightOnPaper.of(ride, unlit.sun.way);
  return { ...told, underLamp: { wall: kept(lit.seen(near.wall)), floor: kept(lit.seen(near.floor)) } };
}
/** How bright the paint of a scene is where the scene stands, turned to whoever rides past. */
function brightnessOfScenes(ride: Ride): LookOfARide["scenes"] {
  const sights = ride.sights as unknown as readonly { hall: number; group: THREE.Group; point: THREE.Vector3 }[];
  return Object.fromEntries(sights.map(({ hall, group, point: at }) => {
    group.visible = true;
    const paint = paintOf(group), eye = new THREE.Vector3(0, EYES, at.z + 4), normal = new THREE.Vector3(eye.x - at.x, 0, eye.z - at.z).normalize();
    group.visible = false;
    const brightness = (isLit: boolean): number => {
      light(ride, isLit, eye.z);
      return rounded(lstarOf(LightOnPaper.of(ride, DOWN).seen({ paint, at, normal, eye })), 1);
    };
    return [`${hall}, ${at.x < 0 ? "left" : "right"}`, { unlit: brightness(false), lit: brightness(true) }];
  }));
}
/** What a ride that has just been loaded looks like. */
export function lookOfARide(ride: Ride, id: DaylightChapter): LookOfARide {
  const first = lookOfAnHour(ride, id, BEATS[id][0]), last = lookOfAnHour(ride, id, BEATS[id].at(-1)!);
  ride.daylight.setTime(id);
  ride.daylight.update(0, 0, ride.camera);
  return { first, last, scenes: brightnessOfScenes(ride) };
}
/** Of the three colours that things of gold have, as they are written in toys.ts, coins.ts and grown-ups.ts. */
const GOLDS = { "gold, brass": "#d8a848", "gold, coin": "#ffc83d", "gold, pale": "#f7cf7a" } as const;
/** As much light from everywhere as a thing gets that stands in a hall. */
const EVEN = 0.35;
/** Gold and ducks, in the same light everywhere. */
export async function lookOfPaints(): Promise<LookOfPaints> {
  const [gold, gloss] = (await Promise.all([toyMaterial("gold"), toyMaterial("gloss")])) as THREE.MeshStandardMaterial[];
  const all = [...Object.entries(GOLDS).map(([name, color]) => ({ name, color, material: gold! })), ...Object.entries(DUCK_COLORS).map(([name, color]) => ({ name: `duck, ${name}`, color, material: gloss! }))];
  const white: Rgb = [EVEN, EVEN, EVEN], light = LightOnPaper.even(EVEN);
  const eye = new THREE.Vector3(0, EYES, 0);
  return Object.fromEntries(all.map(({ name, color, material: { roughness, metalness } }) => {
    // Not quite straight on, as most of a round thing is.
    const dot: Dot = { paint: lightOf(color), at: new THREE.Vector3(0, EYES, -2), normal: new THREE.Vector3(0.3, 0.3, 0.9).normalize(), roughness, metalness, eye };
    return [name, { low: kept(light.seen(dot)), traced: kept(light.seen(dot, { around: white })) }];
  }));
}
