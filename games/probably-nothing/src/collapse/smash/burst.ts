import * as THREE from "three";
import { clamp, Random, smoothstep } from "../../engine/math.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { EASES } from "./pace.ts";
import { KNIT } from "../../world/toys.ts";
import type { Piece } from "../../world/tunnel.ts";
import { type Way, WHIP } from "./smashes.ts";

// Where every piece of the halls is while they come down. Each is given its whole way once, before it
// goes. After that its place depends on nothing but the time, so it can be shown forwards, backwards or
// standing still. Nothing here works out what bumps into what: `tumble.ts` does, where that is switched on.

/** Something that sends pieces off, in line space. */
export interface Blow {
  /** Seconds of the pieces. */
  at: number;
  from: THREE.Vector3;
  how: Way;
  /** Metres a second. */
  spreads: number;
  /** Metres. Whatever is further away stays. */
  within: number;
}
export interface Flight {
  leaves: number;
  /** Something has it, and nothing else can. */
  isTaken?: true;
  /** It is thrown: how it goes at first, and how it turns, a second. What it would knock into is in `tumble.ts`. */
  thrown?: { speed: THREE.Vector3; spin: THREE.Vector3 };
  /** It stands on the floor and falls over, and is heavy enough to push others away. */
  topples?: true;
  /** `t` is the seconds since it left. */
  place(t: number, into: THREE.Matrix4): void;
}
/** Where what goes up is taken along, in line space. */
export type Hook = Readonly<THREE.Vector3>;

const GRAVITY = 9.82;
/** The top of a rug. */
export const FLOOR = 0.09;
const HOPS = 3;
/** What is left of its speed upwards, and of its speed along, each time that something lands. */
const BOUNCE = 0.36;
const SLIDE = 0.5;

/** What lies down already, as long as it isn't up on something. */
const LIES: ReadonlySet<Piece> = new Set<Piece>(["yarnRails", "sleepers", "track", "floor", "rug", "feltFloor", "paperFloor", "runner", "denimRunner", "drift", "sticker", "peeledSticker"]);
const KNITTED: ReadonlySet<Piece> = new Set<Piece>(["knitBand", "knitBandWallHole", "knitBandRoofHole"]);
/** What stands on the floor and is too large to be thrown. It falls over. */
const TOPPLES: ReadonlySet<Piece> = new Set<Piece>([
  ...KNITTED, "plushArch", "arch", "column", "curtain", "tiedCurtain", "board", "doorFlap", "paper0", "paper1", "paper2", "paper3",
  "panel", "panelStar", "panelHoles", "panelDoor", "panelTorn", "panelWindow", "paperPanel", "paperPanelStar", "paperPanelWindow",
]);
/** What lies across the line overhead. It sails off flat. */
const SAILS: ReadonlySet<Piece> = new Set<Piece>([
  "quilt", "tornQuilt", "mintBlanket", "tornMintBlanket", "tartanBlanket", "tornTartanBlanket", "denimSheet", "tornDenimSheet", "awning", "tornAwning", "plainSheet", "tornPlainSheet",
  "quiltCorner", "mintCorner", "ginghamCorner", "clothCorner", "lid", "paperLid", "flap", "pencil", "lintel", "pediment", "longBook", "ruler", "bunting",
]);
/** As long as a hall. It comes down where it hangs. */
const DROPS: ReadonlySet<Piece> = new Set<Piece>(["string", "pole"]);

/**
 * How something small comes to rest, so that nothing ends up on a corner. `turns` are quarters: a cube may stop
 * after any of them, a plank after two, and what has a foot after four. What is flat or tall lies down after one.
 * `rest` is how high its origin is then, in metres.
 */
interface Rest {
  turns: "any" | "halves" | "whole" | "liesDown";
  rest: number;
  /** Metres from its origin to its far end, if that swings wide of it. */
  long?: number;
}
const STANDS: Rest = { turns: "whole", rest: 0 };
const RESTS: Partial<Record<Piece, Rest>> = {
  cube: { turns: "any", rest: 0.32 }, looseCube: { turns: "any", rest: 0.31 }, digit: { turns: "any", rest: 0.22 }, brick: { turns: "halves", rest: 0.32 }, slab: { turns: "halves", rest: 0.155 },
  shelf: { turns: "halves", rest: 0.04 }, saggingShelf: { turns: "halves", rest: 0.04 }, plank: { turns: "halves", rest: 0.03 }, book: { turns: "halves", rest: 0.5 },
  dowel: { turns: "liesDown", rest: 0.055 }, domino: { turns: "liesDown", rest: 0.05 }, lollyStick: { turns: "liesDown", rest: 0.025 }, standingBook: { turns: "liesDown", rest: 0.08 }, key: { turns: "liesDown", rest: 0.05 },
  feltPatch: { turns: "liesDown", rest: 0.02 }, sticker: { turns: "liesDown", rest: 0.01 }, peeledSticker: { turns: "liesDown", rest: 0.05 }, looseYarn: { turns: "liesDown", rest: 0.05 }, cloud: { turns: "liesDown", rest: 0.05 },
  tag: { turns: "liesDown", rest: 0.01 }, date: { turns: "liesDown", rest: 0.02 }, lampshade: { turns: "liesDown", rest: 0.3, long: 1.4 }, lampBulb: { turns: "whole", rest: 0.15 }, bulb: { turns: "whole", rest: 0.05 }, tagBulb: { turns: "whole", rest: 0.03 },
  shortPencil: { turns: "whole", rest: 0.11 },
};

/** Round the driver's eyes: no piece comes nearer than this, in metres. */
const CLEAR = 1.5;
/** Of the wagon, from the middle of the line and from under the eyes. */
const WAGON = { wide: 1.1, long: 2.2, high: 1.6 };
/** Another way is looked for this often. */
const TRIES = 7;
const LOOKS = 26;

const distanceTo = ({ from }: Blow, at: THREE.Vector3): number => Math.hypot(at.x - from.x, at.z - from.z);
/** When the blow gets to it, in seconds of the pieces. */
export const leavesAt = (matrix: THREE.Matrix4, blow: Blow): number => blow.at + distanceTo(blow, new THREE.Vector3().setFromMatrixPosition(matrix)) / blow.spreads;

/** The whole way of one piece from where it is now, or null if this leaves it alone. `key` settles whatever is left to chance. */
export function flightOf(matrix: THREE.Matrix4, piece: Piece, key: number, blow: Blow, eye: THREE.Vector3, hook: Hook): Flight | null {
  const { from, how, within } = blow;
  const at = new THREE.Vector3().setFromMatrixPosition(matrix);
  if (how === "down") return { leaves: leavesAt(matrix, blow), place: LIES.has(piece) && at.y < 0.3 ? swingOpen(matrix.clone()) : dropThrough(matrix.clone(), new Random(key * 7919 + 13)) };
  if (how === "whipped") return CLOTH.has(piece) ? { leaves: blow.at, place: whipAway(matrix.clone(), new Random(key).range(0, 3)) } : null;
  if (LIES.has(piece) && at.y < 0.3 && (how !== "up" || piece === "track")) return null;
  const distance = distanceTo(blow, at);
  if (distance > within) return null;
  // What is beside the driver, or behind, would go through them.
  if (how === "up" && at.z > eye.z - CLEAR) return null;
  const random = new Random(key * 7919 + 13);
  const leaves = leavesAt(matrix, blow);
  const start = matrix.clone();
  if (how === "bulge") return at.y > HANGS || KNITTED.has(piece) || SAILS.has(piece) ? { leaves, place: bulge(start, at, from) } : null;
  if (how === "up") return { leaves, isTaken: true, place: goUp(start, piece, hook, random) };
  if (DROPS.has(piece)) return { leaves, place: drop(start, at) };
  const hangs = Math.abs(at.x) < 1 && at.y > HANGS;
  if (TOPPLES.has(piece) || (how === "together" && !hangs)) return { leaves, topples: true, place: topple(start, at, piece, how, from, eye, random) };
  if (SAILS.has(piece)) return { leaves, place: sail(start, at, piece, from, eye) };
  return { leaves, ...throwIt(start, at, piece, velocityFor(at, from, how, distance, random), eye, random) };
}

/** What lies under everything else, as a cloth does on a table. */
const CLOTH: ReadonlySet<Piece> = new Set<Piece>(["feltFloor", "drift"]);
const WAVES = 0.16;
/** From under everything, along the line. */
function whipAway(start: THREE.Matrix4, late: number): Flight["place"] {
  const z = start.elements[14]!;
  return (t, into) => {
    const share = Math.min(1, t / WHIP.seconds);
    into.copy(start).elements[14] = z - WHIP.metres * EASES.heavy(share);
    into.elements[13]! += WAVES * Math.sin(share * Math.PI) * (0.5 + 0.5 * Math.sin(late + t * 9));
  };
}

const TRAPDOOR = { seconds: 0.5, opensBy: 1.45 };
/** The floor of every hall is one trapdoor, with its hinge at the far end. */
function swingOpen(start: THREE.Matrix4): Flight["place"] {
  const hinge = -Math.ceil(-start.elements[14]! / HALL_LENGTH + 1e-3) * HALL_LENGTH;
  const [turn, back] = [new THREE.Matrix4(), new THREE.Matrix4().makeTranslation(0, 0, -hinge)];
  return (t, into) => {
    turn.makeRotationX(TRAPDOOR.opensBy * Math.min(1, t / TRAPDOOR.seconds) ** 2).multiply(back);
    into.makeTranslation(0, 0, hinge).multiply(turn).multiply(start);
  };
}
/** By then it is under the floor of the room, wherever that is. */
const LOWEST = -40;
/** For a moment it hasn't looked down yet. */
function dropThrough(start: THREE.Matrix4, random: Random): Flight["place"] {
  const [at, turn, size] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
  start.decompose(at, turn, size);
  const axis = new THREE.Vector3(random.range(-1, 1), random.range(-0.3, 0.3), random.range(-1, 1)).normalize();
  const [late, spins] = [random.range(0.08, 0.3), random.range(0.4, 1.6)];
  const [place, turned] = [new THREE.Vector3(), new THREE.Quaternion()];
  return (t, into) => {
    const falls = Math.max(0, t - late);
    place.copy(at).setY(Math.max(LOWEST, at.y - (GRAVITY / 2) * falls * falls));
    into.compose(place, turned.setFromAxisAngle(axis, spins * falls).multiply(turn), size);
  };
}

/** Metres. Higher than this, it hangs from the roof. */
const HANGS = 2.3;
const BULGE = { up: 1.7, along: 8, seconds: 1 };
function bulge(start: THREE.Matrix4, { z }: THREE.Vector3, from: THREE.Vector3): Flight["place"] {
  const up = BULGE.up * Math.exp(-(((z - from.z) / BULGE.along) ** 2));
  return (t, into) => void (into.copy(start).elements[13]! += up * smoothstep(0, BULGE.seconds, t));
}

/** Taken along by whatever hangs there. A small thing sticks to it. An arch of blanket is pulled together until it hangs over it like a towel, its broad side to the driver. */
const TAKEN = { seconds: 0.7, ball: 0.75, sways: 0.09 };
const TOWEL = { wide: 0.21, deep: 0.8, high: [0.68, 1.08], top: 4.05, beside: 0.5, turn: 0.75, /** Radians for each metre beside the middle: its ends fall apart. */ fans: 0.42 } as const;
const BAND = HALL_LENGTH / KNIT.bands;
/** How it hangs in the end, from the hook. */
function towel(random: Random): { toAt: THREE.Vector3; toTurn: THREE.Quaternion; toSize: THREE.Vector3 } {
  const beside = random.range(-TOWEL.beside, TOWEL.beside);
  const toSize = new THREE.Vector3(TOWEL.wide, random.range(...TOWEL.high), TOWEL.deep);
  const toTurn = new THREE.Quaternion().setFromAxisAngle(UP, QUARTER + random.range(-TOWEL.turn, TOWEL.turn));
  const fans = new THREE.Quaternion().setFromAxisAngle(ALONG, beside * TOWEL.fans);
  // A band begins at its near end, and is to hang by its middle.
  const toAt = new THREE.Vector3(0, 0, (BAND * TOWEL.deep) / 2).applyQuaternion(toTurn).add(new THREE.Vector3(beside, -TOWEL.top * toSize.y, random.range(-0.2, 0.2))).applyQuaternion(fans);
  return { toAt, toTurn: toTurn.premultiply(fans), toSize };
}
function goUp(start: THREE.Matrix4, piece: Piece, hook: Hook, random: Random): Flight["place"] {
  const [at, turn, size] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
  start.decompose(at, turn, size);
  const { toAt, toTurn, toSize } = KNITTED.has(piece)
    ? towel(random)
    : { toAt: new THREE.Vector3(random.range(-1, 1), random.range(-1, 1), random.range(-1, 1)).normalize().multiplyScalar(TAKEN.ball * random.range(0.7, 1)), toTurn: turn, toSize: size };
  const [place, turned, sized, swing] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3(), new THREE.Quaternion()];
  const late = random.range(0, 1);
  return (t, into) => {
    const share = smoothstep(0, TAKEN.seconds, t);
    swing.setFromAxisAngle(ALONG, share * TAKEN.sways * Math.sin(t * 3 - late));
    place.copy(toAt).applyQuaternion(swing).add(hook).lerp(at, 1 - share);
    into.compose(place, turned.slerpQuaternions(turn, toTurn, share).premultiply(swing), sized.lerpVectors(size, toSize, share));
  };
}

function drop(start: THREE.Matrix4, { y }: THREE.Vector3): Flight["place"] {
  return (t, into) => void (into.copy(start).elements[13] = Math.max(FLOOR, y - (GRAVITY / 2) * t * t));
}

const FALLS_OVER = { seconds: 0.8, atOnce: 0.5, flat: Math.PI / 2, /** One arch comes to lie on the next, and never in the same place. */ onTheNext: Math.PI / 2 - 0.075, back: 0.055, backSeconds: 0.34, knitted: 0.08 };
/** What goes across the line falls along it, away from the blow, and what stands beside the line falls outwards. */
function topple(start: THREE.Matrix4, { x, z }: THREE.Vector3, piece: Piece, how: Way, from: THREE.Vector3, eye: THREE.Vector3, random: Random): Flight["place"] {
  const isAcross = Math.abs(x) < 1;
  const isAlong = isAcross || how === "together";
  const seconds = how === "together" ? FALLS_OVER.atOnce : FALLS_OVER.seconds * random.range(0.94, 1.06);
  const goal = (isAlong && how !== "together" ? FALLS_OVER.onTheNext : FALLS_OVER.flat) * (how === "together" || (isAlong && z > from.z) || (!isAlong && x < 0) ? 1 : -1);
  const slides = isAcross ? pastTheEyes(z, piece, eye, goal > 0) : 0;
  const flattest = KNITTED.has(piece) ? FALLS_OVER.knitted : 1;
  const [turn, there, back] = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()];
  return (t, into) => {
    const down = Math.min(1, t / seconds) ** 2.6;
    const hop = clamp((t - seconds) / FALLS_OVER.backSeconds, 0, 1);
    const angle = goal * (down - FALLS_OVER.back * 4 * hop * (1 - hop));
    if (isAlong) turn.makeRotationX(angle);
    else turn.makeRotationZ(angle);
    const px = isAlong ? 0 : x;
    there.makeTranslation(px, 0, z + slides * smoothstep(0, seconds * 0.7, t)).multiply(turn).multiply(back.makeScale(1, 1, 1 - down * (1 - flattest)));
    into.multiplyMatrices(there.multiply(back.makeTranslation(-px, 0, -z)), start);
  };
}

/** What goes across the line: how high it is open, and how high it is altogether. */
const WAY_THROUGH: Partial<Record<Piece, readonly [open: number, high: number]>> = {
  knitBand: [4.3, 4.6], knitBandWallHole: [4.3, 4.6], knitBandRoofHole: [4.3, 4.6], arch: [3, 3.3], plushArch: [3.4, 4], paper0: [3.9, 6], paper1: [3.9, 6], paper2: [3.9, 6], paper3: [3.9, 6],
};
const MISSES = 0.85;
/** Its feet slide until its top comes down either behind the driver, who then sits in the middle of it, or in front of them. */
function pastTheEyes(z: number, piece: Piece, eye: THREE.Vector3, isTowards: boolean): number {
  const ahead = eye.z - z;
  const way = WAY_THROUGH[piece];
  if (!way || ahead > 0 !== isTowards) return 0;
  const [behind, before] = [way[0] - MISSES, way[1] + MISSES].map((radius) => Math.sqrt(radius ** 2 - eye.y ** 2)) as [number, number];
  const far = Math.abs(ahead);
  if (far <= behind || far >= before) return 0;
  return Math.sign(ahead) * (far - behind < before - far ? far - behind : far - before);
}

/** Metres along the line. A roof is as long as its hall. */
const LONG = { roof: HALL_LENGTH + 0.5, other: 1.4 };
const ROOFS: ReadonlySet<Piece> = new Set<Piece>(["quilt", "tornQuilt", "mintBlanket", "tornMintBlanket", "tartanBlanket", "tornTartanBlanket", "denimSheet", "tornDenimSheet", "awning", "tornAwning", "plainSheet", "tornPlainSheet"]);
const SAILS_AT = { up: 3.4, along: 8 };
/** Off like a blanket from a bed. By the time that it is as low as the driver's head, it is somewhere else. */
function sail(start: THREE.Matrix4, at: THREE.Vector3, piece: Piece, from: THREE.Vector3, eye: THREE.Vector3): Flight["place"] {
  const fallsFor = (height: number) => (SAILS_AT.up + Math.sqrt(SAILS_AT.up ** 2 + 2 * GRAVITY * Math.max(0, at.y - height))) / GRAVITY;
  const half = (ROOFS.has(piece) ? LONG.roof : LONG.other) / 2 + MISSES;
  // A roof begins at the near end of its hall.
  const ahead = at.z - eye.z - (ROOFS.has(piece) ? HALL_LENGTH / 2 : 0);
  const covers = Math.abs(ahead) < half + SAILS_AT.along * fallsFor(FLOOR);
  const goes = Math.sign(covers ? ahead : at.z - from.z) || 1;
  const along = goes * Math.max(SAILS_AT.along, (half - Math.abs(ahead)) / fallsFor(eye.y + MISSES));
  const lands = fallsFor(FLOOR);
  return (t, into) => {
    into.copy(start);
    into.elements[13] = Math.max(FLOOR, at.y + SAILS_AT.up * t - (GRAVITY / 2) * t * t);
    into.elements[14] = at.z + along * Math.min(t, lands);
  };
}

function velocityFor(at: THREE.Vector3, from: THREE.Vector3, how: Way, distance: number, random: Random): THREE.Vector3 {
  const aside = Math.sign(at.x - from.x) || 1;
  const ahead = at.z > from.z ? 1 : -1;
  const nearer = 0.35 + 0.65 * Math.exp(-distance / 16);
  if (how === "aside") return new THREE.Vector3(aside * random.range(2.2, 4), random.range(1, 2.6), ahead * random.range(0, 0.8));
  if (how === "away") return new THREE.Vector3(aside * random.range(0, 0.9), random.range(3, 5.4) * (0.6 + 0.4 * nearer), ahead * random.range(1.4, 4) * nearer);
  const out = new THREE.Vector3(at.x - from.x, 0, at.z - from.z).normalize().multiplyScalar(random.range(3, 6) * nearer);
  return out.setY(random.range(2.2, 4.8) * nearer);
}

/** Up in an arc, down, and a few hops, each lower and shorter than the one before. */
function throwIt(start: THREE.Matrix4, at: THREE.Vector3, piece: Piece, velocity: THREE.Vector3, eye: THREE.Vector3, random: Random): Required<Pick<Flight, "thrown" | "place">> {
  const [turn, size] = [new THREE.Quaternion(), new THREE.Vector3()];
  start.decompose(new THREE.Vector3(), turn, size);
  const { turns, rest: high, long = 0 } = RESTS[piece] ?? STANDS;
  const clear = CLEAR + long;
  const rest = FLOOR + high * (turns === "liesDown" ? size.z : size.y);
  /** When it lands, for the first time and after each hop. */
  const lands = new Float64Array(HOPS + 1);
  const plan = () => {
    const drop_ = Math.max(0, at.y - rest);
    const speed = Math.sqrt(velocity.y ** 2 + 2 * GRAVITY * drop_);
    lands[0] = (velocity.y + speed) / GRAVITY;
    for (let hop = 1; hop <= HOPS; hop++) lands[hop] = lands[hop - 1]! + (2 * speed * BOUNCE ** hop) / GRAVITY;
  };
  /** Seconds of going along that it has had: after every landing they count for less. */
  const gone = (t: number): number => {
    let sum = Math.min(t, lands[0]!);
    for (let hop = 1; hop <= HOPS && t > lands[hop - 1]!; hop++) sum += (Math.min(t, lands[hop]!) - lands[hop - 1]!) * SLIDE ** hop;
    return sum;
  };
  const heightAt = (t: number): number => {
    if (t < lands[0]!) return at.y + velocity.y * t - (GRAVITY / 2) * t * t;
    for (let hop = 1; hop <= HOPS; hop++) if (t < lands[hop]!) return rest + (GRAVITY / 2) * (t - lands[hop - 1]!) * (lands[hop]! - t);
    return rest;
  };
  const isInTheWay = (): boolean => {
    const before = Math.hypot(at.x - eye.x, at.y - eye.y, at.z - eye.z);
    for (let look = 1; look <= LOOKS; look++) {
      const t = (look / LOOKS) * lands[HOPS]!;
      const along = gone(t);
      const [x, y, z] = [at.x + velocity.x * along - eye.x, heightAt(t), at.z + velocity.z * along - eye.z];
      if (Math.hypot(x, y - eye.y, z) < Math.min(clear, before - 0.02) || (Math.abs(x) < WAGON.wide && Math.abs(z) < WAGON.long && y < WAGON.high && at.y > WAGON.high)) return true;
    }
    return false;
  };
  plan();
  for (let i = 0; i < TRIES && isInTheWay(); i++) {
    velocity.x += (Math.sign(at.x - eye.x) || 1) * 1.1;
    velocity.y += 0.5;
    velocity.z += (Math.sign(at.z - eye.z) || -1) * 0.5;
    plan();
  }
  const { axis, angle } = spinOf(turn, velocity, turns, random);
  const all = gone(Infinity);
  const [place, turned] = [new THREE.Vector3(), new THREE.Quaternion()];
  return {
    thrown: { speed: velocity, spin: axis.clone().multiplyScalar(angle / all) },
    place(t, into) {
      const along = gone(t);
      place.set(at.x + velocity.x * along, heightAt(t), at.z + velocity.z * along);
      into.compose(place, turned.setFromAxisAngle(axis, (angle * along) / all).multiply(turn), size);
    },
  };
}
const QUARTER = Math.PI / 2;
/** Head over heels the way it flies, but about one of its own edges, or it wouldn't be flat when it stops. */
function spinOf(turn: THREE.Quaternion, velocity: THREE.Vector3, turns: Rest["turns"], random: Random): { axis: THREE.Vector3; angle: number } {
  const over = new THREE.Vector3(velocity.z, 0, -velocity.x);
  const [across, along] = [new THREE.Vector3(1, 0, 0).applyQuaternion(turn), new THREE.Vector3(0, 0, 1).applyQuaternion(turn)];
  const axis = turns === "liesDown" || Math.abs(over.dot(across)) > Math.abs(over.dot(along)) ? across : along;
  if (axis.dot(over) < 0) axis.negate();
  const quarters = { any: random.int(1, 5), halves: random.pick([2, 2, 4]), whole: random.pick([4, 4, 0]), liesDown: random.pick([1, 5]) }[turns];
  return { axis, angle: quarters * QUARTER };
}
const UP = new THREE.Vector3(0, 1, 0);
const ALONG = new THREE.Vector3(0, 0, 1);
