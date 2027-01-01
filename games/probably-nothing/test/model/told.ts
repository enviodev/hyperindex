import * as THREE from "three";
import type { RideLines } from "../../src/story/script.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { line as rail } from "../../src/world/line.ts";
import { nounOf, sentencesOf, shownBy, wordsOf } from "../shared/what-words-show.ts";
import { nameOf, Picture } from "./eye.ts";
import { type Moment, type Recorder, recordRide, type SaidLine, type Screen } from "./recording.ts";
import type { World } from "./world.ts";

/** What is told of, as a part of the picture: how high it is, and how much of it is in the picture. */
export interface Size {
  metres: number;
  high: number;
  inPicture: number;
}
export interface ToldOf {
  where: string;
  text: string;
  /** At the end of the first second, and at the last word. */
  first: Size;
  last: Size | null;
  /** The names of all that was in the picture meanwhile. Only if somebody `readsWords`. */
  seen: Set<string>;
  /** Whether what is told of was the largest scene there. */
  isAlone: boolean;
}
/** Shares of the height of the picture: a fingertip and a half to make it out, and two or three when all is said. */
export const SIZES: Record<Screen, { first: number; last: number }> = { computer: { first: 0.1, last: 0.22 }, phone: { first: 0.08, last: 0.14 } };
/** The same for somebody who stops at everything: nobody can know where they will stand still in the middle of a sentence. */
export const SIZES_ON_THE_WAY: typeof SIZES = { computer: { first: 0.12, last: 0.12 }, phone: { first: 0.06, last: 0.12 } };
export const IN_PICTURE = 0.5;
/** A room or a street has no edge of its own, so somebody who stands there is measured. */
const SOMEBODY = { high: 1.8, wide: 0.9 };
const LINES = 120;
/** Radians that a mouse turns the head by. Whoever hears of a thing points at it, and on a phone the picture goes there by itself. */
const TURNS_WITH_MOUSE = 0.42;
const LOOKS_EVERY = 0.5;
/** The eyes are still on it for that long after the word. */
const AFTER_WORD = 1;

type Entry = Pick<RideLines, "about" | "hall">;
interface Sights {
  sights: { hall: number; group: THREE.Group; pointIn(hall: number): THREE.Vector3 | null }[];
  people: { group: THREE.Group };
  told: { waiting: readonly RideLines[] };
}
const insideOf = (now: Pick<Moment, "ride">) => now.ride as unknown as Sights;
const isTold = ({ about }: Pick<RideLines, "about">): boolean => about === "scene" || Array.isArray(about);

function placeOf(now: Moment, { about, hall }: Entry): { at: THREE.Vector3; group: THREE.Object3D | null } {
  const sight = about === "scene" ? insideOf(now).sights.find((one) => one.pointIn(hall)) : undefined;
  // The wagon rides along it, and nobody ever has all of it before them.
  const isLong = sight && new THREE.Box3().setFromObject(sight.group).getSize(new THREE.Vector3()).z > HALL_LENGTH;
  return { at: sight?.pointIn(hall)?.clone() ?? new THREE.Vector3(Number(about![0]), Number(about![1]), -hall * HALL_LENGTH - Number(about![2])), group: isLong ? null : (sight?.group ?? null) };
}
/** The eyes of somebody who listens. */
function eyesOn({ ride, world }: Moment, at: THREE.Vector3): THREE.PerspectiveCamera {
  const eyes = ride.hands.camera.clone();
  eyes.matrixWorld.copy(ride.hands.camera.matrixWorld);
  const to = rail.toWorld(at, new THREE.Vector3()).applyMatrix4(eyes.matrixWorld.clone().invert());
  const turned = world.services.input.byTouch ? 0 : THREE.MathUtils.clamp(Math.atan2(-to.x, -to.z), -TURNS_WITH_MOUSE, TURNS_WITH_MOUSE);
  eyes.matrix.copy(eyes.matrixWorld).multiply(new THREE.Matrix4().makeRotationY(turned));
  eyes.matrixAutoUpdate = false;
  eyes.matrixWorld.copy(eyes.matrix);
  return eyes;
}
/** The same with half a picture more on every side, for what is cut off. */
function wider(eyes: THREE.PerspectiveCamera): THREE.PerspectiveCamera {
  const { aspect } = eyes;
  eyes.setViewOffset(1000 * aspect, 1000, -500 * aspect, -500, 2000 * aspect, 2000);
  return eyes;
}
function sizeOf(now: Moment, entry: Entry): Size {
  const { at, group } = placeOf(now, entry);
  let shown = group;
  if (!shown) {
    shown = new THREE.Mesh(new THREE.PlaneGeometry(SOMEBODY.wide, SOMEBODY.high), new THREE.MeshBasicMaterial());
    shown.position.copy(at).setY(SOMEBODY.high / 2);
    shown.updateMatrixWorld();
  }
  const eyes = eyesOn(now, at);
  const metres = new THREE.Vector3().setFromMatrixPosition(eyes.matrixWorld).distanceTo(rail.toWorld(at, new THREE.Vector3()));
  const picture = new Picture(shown, wider(eyes), { height: LINES * 2 });
  const [left, top, right, bottom] = [picture.width / 4, LINES / 2, (picture.width * 3) / 4, (LINES * 3) / 2];
  let [all, inside, from, until] = [0, 0, Infinity, -Infinity];
  for (const { x, y, seen } of picture.pixels()) {
    if (!seen) continue;
    all++;
    if (x < left || x >= right || y < top || y >= bottom) continue;
    inside++;
    [from, until] = [Math.min(from, y), Math.max(until, y + 1)];
  }
  return { metres, high: inside ? (until - from) / LINES : 0, inPicture: all ? inside / all : 0 };
}
const SOMEBODY_THERE = "somebody";
/** The names of everything in the picture, and which scene takes most of it. */
function lookRound(now: Moment, entry: Entry): { names: string[]; isAlone: boolean } {
  const { at, group } = placeOf(now, entry);
  const { sights, people } = insideOf(now);
  const under = (root: THREE.Object3D) => (mesh: THREE.Object3D): boolean => {
    for (let at: THREE.Object3D | null = mesh; at; at = at.parent) if (at === root) return true;
    return false;
  };
  const picture = new Picture(now.ride.scene, eyesOn(now, at), { height: LINES });
  const meshes = [...picture.counts];
  const pixels = (root: THREE.Object3D) => meshes.reduce((sum, [mesh, count]) => (under(root)(mesh) ? sum + count : sum), 0);
  const isSomebody = under(people.group);
  const names = meshes.map(([mesh]) => (isSomebody(mesh) ? SOMEBODY_THERE : nameOf(mesh)));
  const most = Math.max(...sights.map((sight) => pixels(sight.group)));
  return { names, isAlone: group === null || pixels(group) >= most };
}

/** Everything that is told of by itself on a ride. */
export async function toldOn(world: World, recorder: Recorder, { readsWords = false }: { readsWords?: boolean } = {}): Promise<ToldOf[]> {
  const found = new Map<string, ToldOf>();
  let waiting: (Entry & { text: string })[] = [];
  let lookedAt = -Infinity;
  let last: { entry: Entry & { text: string }; line: SaidLine } | null = null;
  const { lines } = await recordRide(world, {
    ...recorder,
    put: (inWorld, ride) => {
      recorder.put?.(inWorld, ride);
      waiting = insideOf({ ride }).told.waiting.filter(isTold).flatMap(({ lines, about, hall }) => lines.map(([, text]) => ({ text, about, hall })));
    },
    each: (now) => {
      const { line, second } = now;
      const entry = line && waiting.find(({ text }) => text === line.text);
      if (line && entry) last = { entry, line };
      if (!last || second > last.line.from + last.line.seconds + AFTER_WORD) return;
      const { entry: of, line: said } = last;
      let one = found.get(said.text);
      if (!one && second - said.from >= Math.min(1, said.seconds / 2)) found.set(said.text, (one = { where: `${recorder.ride}, hall ${of.hall}`, text: said.text, first: sizeOf(now, of), last: null, seen: new Set(), isAlone: false }));
      if (one && !one.last && second - said.from >= said.seconds - 0.05) one.last = sizeOf(now, of);
      if (!one || !readsWords || second - lookedAt < LOOKS_EVERY) return;
      lookedAt = second;
      const { names, isAlone } = lookRound(now, of);
      for (const name of names) one.seen.add(name);
      one.isAlone ||= isAlone;
    },
  });
  for (const { text } of lines) if (waiting.some((one) => one.text === text) && !found.has(text)) throw new Error(`"${text}" was over before anybody could look.`);
  return [...found.values()];
}
/** Whatever is too small for a newcomer to know what he means, or out of the picture. */
export const tooSmall = (told: readonly ToldOf[], { first: atFirst, last: atLast }: { first: number; last: number }): string[] =>
  told.flatMap(({ where, text, first, last }) => {
    const says = (when: string, { metres, high, inPicture }: Size, limit: number) => (high >= limit && inPicture >= IN_PICTURE ? [] : [`${where}, "${text}": at the ${when} it is ${high.toFixed(3)} of the picture where ${limit} is the least, ${Math.round(inPicture * 100)}% of it is in the picture, ${metres.toFixed(1)} m away`]);
    return [...says("first word", first, atFirst), ...(last ? says("last word", last, atLast) : [`${where}, "${text}": it was never said to the end`])];
  });
/** Whatever is named and can't be seen, and whoever is spoken of as he, she, it or they and nobody knows who that is. */
export const outOfSight = (told: readonly ToldOf[]): string[] =>
  told.flatMap(({ where, text, seen, isAlone }) => {
    const names = [...seen];
    const missing = wordsOf(text).flatMap((word) => {
      const noun = nounOf(word);
      const shows = noun && shownBy(noun, where.replace(", hall", ""));
      const isThere = !shows || (shows === SOMEBODY_THERE ? names.includes(SOMEBODY_THERE) : typeof shows !== "object" || names.some((name) => shows.thing.test(name)));
      return isThere ? [] : [`${where}, "${text}": nobody sees "${word}"`];
    });
    const sentences = sentencesOf(text);
    const nobody = sentences.filter((sentence, i) => /^(he|she|it|they)\b/i.test(sentence) && !isAlone && !(i > 0 && wordsOf(sentences[i - 1]!).some((word) => nounOf(word))));
    return [...missing, ...nobody.map((sentence) => `${where}: nobody knows who "${sentence}" is about`)];
  });
