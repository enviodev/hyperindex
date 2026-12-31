import * as THREE from "three";
import type { Ride } from "../../src/ride/ride.ts";
import type { Stop } from "../../src/ride/stops.ts";
import { HALL_LENGTH, LAMP_HEIGHT, litByHalls } from "../../src/world/hall-light.ts";
import { line } from "../../src/world/line.ts";
import { distance, PARTS } from "../model/approved.ts";
import { Picture, shownMeshes } from "../model/eye.ts";
import { PICTURE, SCREENS, type World } from "../model/world.ts";
import { oklabOf, type Rgb } from "./lens-on-paper.ts";
import { drawnOn, paintAt } from "./paint.ts";

type ScreenId = keyof typeof SCREENS;
type PartOfPicture = (typeof PARTS)[number];
/** What is seen from one stop, on one screen. */
export interface LookOfAView {
  /** Of the picture, 0 to 1. */
  shares: Record<PartOfPicture, number>;
  /** The scenes that the wagon stands for, by their side, as if nothing stood before them. `x` and `y` are the middle, from the top left corner, and all three are shares of the picture. */
  scenes: Record<string, { x: number; y: number; high: number }>;
}
export interface LookOfAStop {
  /** Of each scene: metres off the middle of the line, above the floor and into its hall, and how far it is turned. */
  places: Record<string, { x: number; y: number; into: number; turn: number }>;
  /** The largest colours of the paint, in OKLab and before any light. Three are written down. More are looked at, for the third and the fourth easily change places. */
  colors: { wall: Rgb[]; floor: Rgb[]; scene: Rgb[] };
  /** All lamps at the eye, those of the halls and those beside the line: each has its strength over its distance squared. The torch isn't in it, which goes wherever somebody points, nor what patches of sun pass on, for those move. */
  light: { sum: number; color: Rgb; lamps: number; beam: string };
  computer: LookOfAView;
  phone: LookOfAView;
}
export interface LookOfAWay {
  fog: number;
  exposure: number;
  stops: Record<string, LookOfAStop>;
}

/** Dots of a picture from top to bottom: enough for shares of a hundredth. */
const HIGH = 120;
const rounded = (value: number, places = 3): number => Number(value.toFixed(places)) + 0;
type Sight = { hall: number; group: THREE.Group; point: THREE.Vector3 };
const sightsOf = (ride: Ride): readonly Sight[] => ride.sights as unknown as readonly Sight[];
/** The scenes that a stop is made for: two may stand face to face. */
const scenesAt = (ride: Ride, { id, kind }: Stop): Map<THREE.Object3D, string> => new Map(kind !== "scene" ? [] : sightsOf(ride).filter(({ hall }) => id === `scene ${hall}`).map(({ group, point }) => [group, point.x < 0 ? "left" : "right"]));

/** Somebody is always just saying something, for the card is up at most stops and lies before their scenes. Which words are on it makes no difference. */
const SAYING = { who: "gm9", name: "GM-9", text: "gm" } as const;
/** Seconds. A wagon that rolls up to a job takes 0.8 to 1.2 of them after it stands. */
const COMES_DOWN = 1.5;
/** Drives a wagon to one of its stops and lets the driver look where they do by themselves. Stops are gone to in their order, for some rides change on the way: the lamps of a hall in letters turn cold once somebody has passed the one before. */
async function standAt(world: World, ride: Ride, { z, kind }: Stop): Promise<void> {
  const { gfx, input, talk, cueCard } = world.services;
  ride.skipTo(Math.floor(-z / HALL_LENGTH));
  ride.z = z;
  // Held upright the picture is turned to a scene. Whoever wants less motion turns by themselves: here they do as the others would.
  ride.glanceAt = null;
  gfx.reducedMotion = false;
  await world.step(ride, PICTURE);
  // On an upright phone the eyes come down to what there is to do, and nobody looks at it before they are there.
  for (let seconds = 0; kind === "job" && ride.isNarrow && seconds < COMES_DOWN; seconds += PICTURE) await world.step(ride, PICTURE);
  gfx.reducedMotion = true;
  if (ride.glanceAt) ride.view.cutTo(ride.glanceAt);
  // Whoever borrows one of these gives it back once the wagon has gone past, and here it never does.
  for (const light of ride.borrowedLights) light.intensity = 0;
  await world.step(ride, PICTURE * 2);
  talk.hush();
  cueCard.say(SAYING);
  cueCard.update(PICTURE, gfx.camera, input.size, { focus: gfx.focus, from: "above", covered: 0, isPaused: false });
  ride.scene.updateMatrixWorld();
}

/** Colours of paint with how many dots each of them has. */
class Colors {
  private readonly counts = new Map<string, { color: Rgb; dots: number }>();
  add({ r, g, b }: THREE.Color): void {
    const color = oklabOf([r, g, b]), key = color.map((part) => part.toFixed(3)).join();
    const known = this.counts.get(key);
    if (known) known.dots++;
    else this.counts.set(key, { color, dots: 1 });
  }
  /** Shades of one colour are one: whatever is near the one with the most dots goes into its mean, and so on with what is left. */
  get largest(): Rgb[] {
    let left = [...this.counts.values()].sort((one, other) => other.dots - one.dots);
    const found: { mean: Rgb; dots: number }[] = [];
    while (left.length > 0 && found.length < 8) {
      const { color } = left[0]!;
      const near = left.filter((one) => distance(one.color, color) < SAME_COLOR), dots = near.reduce((sum, one) => sum + one.dots, 0);
      found.push({ mean: [0, 1, 2].map((i) => rounded(near.reduce((sum, one) => sum + one.color[i]! * one.dots, 0) / dots)) as unknown as Rgb, dots });
      left = left.filter((one) => !near.includes(one));
    }
    return found.sort((one, other) => other.dots - one.dots).slice(0, 6).map(({ mean }) => mean);
  }
}
const SAME_COLOR = 0.08;
/** Metres above the floor below which something of a hall is its floor. */
const FLOOR = 0.12;

/** Where a scene is and how high, by its corners, if nothing stood before it: what hides it is in the shares. Dots would only find something thin now and then. */
function boxOf(scene: THREE.Object3D, camera: THREE.PerspectiveCamera): LookOfAView["scenes"][string] | null {
  const box = new THREE.Box2(), [point, spot, matrix] = [new THREE.Vector3(), new THREE.Vector2(), new THREE.Matrix4()];
  for (const { mesh, isBent } of shownMeshes(scene)) {
    if ([mesh.material].flat().every(({ transparent, visible }) => transparent || !visible)) continue;
    const position = mesh.geometry.getAttribute("position");
    for (let instance = 0; instance < (mesh instanceof THREE.InstancedMesh ? mesh.count : 1); instance++) {
      matrix.copy(mesh.matrixWorld);
      if (mesh instanceof THREE.InstancedMesh) matrix.multiply(new THREE.Matrix4().fromArray(mesh.instanceMatrix.array, instance * 16));
      for (let i = 0; i < position.count; i++) {
        point.fromBufferAttribute(position, i).applyMatrix4(matrix);
        if (isBent) line.toWorld(point, point);
        point.applyMatrix4(camera.matrixWorldInverse);
        if (point.z > -camera.near) continue;
        point.applyMatrix4(camera.projectionMatrix);
        box.expandByPoint(spot.set((point.x + 1) / 2, (1 - point.y) / 2));
      }
    }
  }
  box.intersect(new THREE.Box2(new THREE.Vector2(0, 0), new THREE.Vector2(1, 1)));
  if (box.isEmpty()) return null;
  const { x, y } = box.getCenter(spot);
  return { x: rounded(x), y: rounded(y), high: rounded(box.max.y - box.min.y) };
}

function viewFrom(world: World, ride: Ride, scenes: ReadonlyMap<THREE.Object3D, string>, colors: LookColors | null): LookOfAView {
  const { gfx: { camera }, cueCard } = world.services;
  const roots = new Map<THREE.Object3D, PartOfPicture>([[ride.tunnel.group, "hall"], [ride.cart.group, "wagon"], [cueCard.group, "card"], [ride.people.group, "ducks"], [(ride.life as unknown as { troupe: { group: THREE.Group } }).troupe.group, "ducks"], ...sightsOf(ride).map(({ group }) => [group, "scene"] as const)]);
  const kinds = new Map<THREE.Object3D, { part: PartOfPicture; side: string | undefined }>();
  const kindOf = (mesh: THREE.Object3D) => {
    let kind = kinds.get(mesh);
    if (kind) return kind;
    let at: THREE.Object3D | null = mesh;
    while (at && !roots.has(at)) at = at.parent;
    kinds.set(mesh, (kind = { part: at ? roots.get(at)! : "things", side: at ? scenes.get(at) : undefined }));
    return kind;
  };
  const picture = new Picture(ride.scene, camera, { height: HIGH });
  const dots = Object.fromEntries(PARTS.map((part) => [part, 0])) as Record<PartOfPicture, number>;
  const drawn = new Map<THREE.Mesh, Map<number, THREE.Color>>();
  const [paint, matrix, corner] = [new THREE.Color(), new THREE.Matrix4(), new THREE.Vector3()];
  for (const { seen } of picture.pixels()) {
    if (!seen) {
      dots.outside++;
      continue;
    }
    const { mesh, instance, triangle } = seen, { part, side } = kindOf(mesh);
    dots[part]++;
    if (!colors || !(side || part === "hall")) continue;
    const { index, attributes: { position } } = mesh.geometry, first = index?.getX(triangle * 3) ?? triangle * 3;
    let known = drawn.get(mesh);
    if (!known) drawn.set(mesh, (known = new Map()));
    let onIt = known.get(triangle);
    if (!onIt) known.set(triangle, (onIt = drawnOn(mesh, triangle)));
    paintAt(mesh, instance, first, paint, onIt);
    if (side) colors.scene.add(paint);
    else {
      matrix.copy(mesh.matrixWorld);
      if (mesh instanceof THREE.InstancedMesh) matrix.multiply(new THREE.Matrix4().fromArray(mesh.instanceMatrix.array, instance * 16));
      colors[corner.fromBufferAttribute(position!, first).applyMatrix4(matrix).y < FLOOR ? "floor" : "wall"].add(paint);
    }
  }
  const { width, height } = picture, all = width * height;
  return {
    shares: Object.fromEntries(PARTS.map((part) => [part, rounded(dots[part] / all)])) as Record<PartOfPicture, number>,
    scenes: Object.fromEntries([...scenes].sort(([, one], [, other]) => one.localeCompare(other)).flatMap(([group, side]) => {
      const box = boxOf(group, camera);
      return box ? [[side, box]] : [];
    })),
  };
}
type LookColors = Record<"wall" | "floor" | "scene", Colors>;

/** Where the shaders look up how bright the lamp of each hall is. */
function lampsOfHalls(): THREE.DataTexture {
  const material = new THREE.MeshStandardMaterial(), shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: "", fragmentShader: "" };
  litByHalls(material);
  material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
  return shader.uniforms["uHalls"]!.value as THREE.DataTexture;
}
/** With every lamp lit, for in which order that happens is no part of the look. */
function lightAt(ride: Ride, eye: THREE.Vector3): LookOfAStop["light"] {
  for (const hall of ride.tunnel.halls) hall.level = 1;
  ride.tunnel.update(0, eye.z);
  const sum = new THREE.Color(0, 0, 0), at = new THREE.Vector3(), own = Math.floor(-eye.z / HALL_LENGTH);
  let lamps = 0;
  const add = (color: THREE.Color, strength: number, metres: number) => {
    if (strength <= 0) return;
    lamps++;
    sum.add(color.multiplyScalar(strength / Math.max(0.35, metres ** 2)));
  };
  // Every surface is lit by the lamps of three halls, which are no lights of three.
  const { data, width } = lampsOfHalls().image as { data: Float32Array; width: number };
  for (const hall of [own - 1, own, own + 1]) {
    const [r, g, b] = data.subarray((((hall % width) + width) % width) * 4), most = Math.max(r!, g!, b!, 1e-9);
    add(new THREE.Color(r! / most, g! / most, b! / most), most > 1e-9 ? most : 0, at.set(0, LAMP_HEIGHT, -(hall + 0.5) * HALL_LENGTH).distanceTo(eye));
  }
  const passedOn = (ride as unknown as { splashes: { group: THREE.Group } }).splashes.group;
  ride.scene.traverseVisible((node) => {
    if (!(node instanceof THREE.PointLight) || node.parent === passedOn) return;
    const metres = at.setFromMatrixPosition(node.matrixWorld).distanceTo(eye);
    if (node.distance === 0 || metres < node.distance) add(node.color.clone(), node.intensity, metres);
  });
  const most = Math.max(sum.r, sum.g, sum.b, 1e-9), hall = ride.tunnel.halls[Math.max(0, own)];
  const plan = hall && (ride.tunnel as unknown as { built: Map<unknown, { plan: { beam: string } }> }).built.get(hall)?.plan;
  return { sum: rounded(sum.r * 0.2126 + sum.g * 0.7152 + sum.b * 0.0722, 2), color: oklabOf([sum.r / most, sum.g / most, sum.b / most]).map((part) => rounded(part)) as unknown as Rgb, lamps, beam: plan?.beam ?? "none" };
}

/** What a ride looks like from each of its stops, or from some of them. `change` is told once it is loaded, and what it does to the ride is there at every stop. It gives back how to undo that: paint belongs to everybody. */
export async function lookOfStops(world: World, id: string, { only, change }: { only?: readonly string[]; change?: (ride: Ride) => () => void } = {}): Promise<LookOfAWay> {
  const looks: Record<string, Partial<LookOfAStop>> = {};
  let of = { fog: 0, exposure: 0 };
  for (const screen of Object.keys(SCREENS) as ScreenId[]) {
    world.startAgain({ size: { ...SCREENS[screen], isStill: true } });
    const ride = await world.ride(id);
    of = { fog: rounded((ride.scene.fog as THREE.FogExp2).density, 4), exposure: rounded(world.services.gfx.exposure) };
    const undo = change?.(ride);
    for (const stop of ride.stops) {
      if (only && !only.includes(stop.id)) continue;
      await standAt(world, ride, stop);
      const look = (looks[stop.id] ??= {}), scenes = scenesAt(ride, stop);
      const isFirst = look.colors === undefined, colors: LookColors = { wall: new Colors(), floor: new Colors(), scene: new Colors() };
      look[screen] = viewFrom(world, ride, scenes, isFirst ? colors : null);
      if (!isFirst) continue;
      look.places = Object.fromEntries([...scenes].map(([{ position: { x, y, z }, rotation }, side]) => [side, { x: rounded(x), y: rounded(y), into: rounded(-z - stop.hall * HALL_LENGTH), turn: rounded(rotation.y) }]));
      look.colors = { wall: colors.wall.largest, floor: colors.floor.largest, scene: colors.scene.largest };
      look.light = lightAt(ride, new THREE.Vector3(0, 1.55, stop.z));
    }
    undo?.();
    ride.dispose();
  }
  return { ...of, stops: looks as Record<string, LookOfAStop> };
}
