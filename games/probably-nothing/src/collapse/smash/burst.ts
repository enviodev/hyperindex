import * as THREE from "three";
import { clamp, Random, smoothstep } from "../../engine/math.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { EASES } from "./pace.ts";
import type { Piece } from "../../world/tunnel.ts";
import { type Way, WHIP } from "./smashes.ts";

// Where every piece of the halls is while they come down. Each is given its whole way once, before it
// goes. After that its place depends on nothing but the time, so it can be shown forwards, backwards or
// standing still. Nobody works out what bumps into what.

/** Something that sends pieces off, in line space. */
export interface Blow {
  /** Seconds of the pieces. */
  at: number;
  from: THREE.Vector3;
  how: Way;
  /** Metres a second. */
  spreads: number;
  /** In line space. What is nearer to the wagon than that stays. */
  beyond: number;
  /** Seconds after which whatever is thrown lies still. */
  settles: number;
}
export interface Flight {
  leaves: number;
  /** `t` is the seconds since it left. */
  place(t: number, into: THREE.Matrix4): void;
}
const GRAVITY = 9.82;
/** The top of a rug. */
const FLOOR = 0.09;
const HOPS = 2;
/** What is left of its speed upwards, and of its speed along, each time that something lands. */
const BOUNCE = 0.28;
const SLIDE = 0.5;

/** What lies down already, as long as it isn't up on something. */
const LIES: ReadonlySet<Piece> = new Set<Piece>(["yarnRails", "sleepers", "track", "floor", "rug", "feltFloor", "paperFloor", "runner", "denimRunner", "drift", "sticker", "peeledSticker", "ink"]);
const KNITTED: ReadonlySet<Piece> = new Set<Piece>(["knitBand", "knitBandWallHole", "knitBandRoofHole"]);
/** What goes from wall to wall, or lies across them: metres from its middle to its side. It is lifted over the driver and laid down beside the line. */
export const ACROSS: Partial<Record<Piece, number>> = {
  ...Object.fromEntries([...KNITTED].map((piece) => [piece, 2.95])), arch: 3.3, plushArch: 3.3, paper0: 6, paper1: 6, paper2: 6, paper3: 6,
  ...Object.fromEntries((["quilt", "tornQuilt", "mintBlanket", "tornMintBlanket", "tartanBlanket", "tornTartanBlanket", "denimSheet", "tornDenimSheet", "awning", "tornAwning", "plainSheet", "tornPlainSheet", "lid", "paperLid", "pencil", "lintel", "pediment", "bunting"] satisfies Piece[]).map((piece) => [piece, 3])),
  quiltCorner: 0.6, mintCorner: 0.6, ginghamCorner: 0.6, clothCorner: 0.6, flap: 0.6, longBook: 0.8, ruler: 3, string: 0.3, pole: 0.3,
};
/** Of those, what stands upright and has to lie down. */
const FALLS_FLAT: ReadonlySet<Piece> = new Set<Piece>(["arch", "plushArch"]);
/** What stands beside the line, and falls over outwards. */
export const TOPPLES: ReadonlySet<Piece> = new Set<Piece>([
  "column", "curtain", "tiedCurtain", "board", "doorFlap",
  "panel", "panelStar", "panelHoles", "panelDoor", "panelTorn", "panelWindow",
]);
/** Paper that is as large as a wall. It is folded up on its way down, or nothing else could be seen: metres from its middle to its end once it is small, whether it stands, and how high up it lies in the pile. */
export const FOLDS: ReadonlyMap<Piece, { half: number; stands: "across" | "along" | null; layer: number }> = new Map<Piece, { half: number; stands: "across" | "along" | null; layer: number }>([
  ...(["paper0", "paper1", "paper2", "paper3"] satisfies Piece[]).map((piece, i) => [piece, { half: 1.8, stands: "across", layer: i }] as const),
  ["paperLid", { half: 1.35, stands: null, layer: 4 }],
  ...(["paperPanel", "paperPanelStar", "paperPanelWindow"] satisfies Piece[]).map((piece, i) => [piece, { half: 0.7, stands: "along", layer: 5 + i }] as const),
]);
const FOLDED = { size: 0.3, seconds: 0.95, /** Metres from one layer to the next. */ layer: 0.055, /** What stands still where it was, as a share of the time. */ waits: 0.3 } as const;
/** The largest of what is thrown. These are what a heap is made of, and the rest lies on top. */
const HEAVY: ReadonlySet<Piece> = new Set<Piece>(["cube", "brick", "slab", "shelf", "saggingShelf", "plank", "book"]);
/** One heap on each side of a hall, in metres: where it begins beside the middle of the line, how wide and how long it is, and how high. Between them the ground is clear. */
const HEAP = { from: 2.4, wide: 3.8, long: 9.6, high: 1.15 } as const;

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
  feltPatch: { turns: "liesDown", rest: 0.02 }, feltFish: { turns: "liesDown", rest: 0.03 }, feltHeart: { turns: "liesDown", rest: 0.03 }, feltBolt: { turns: "liesDown", rest: 0.03 }, feltLeaf: { turns: "liesDown", rest: 0.03 }, sticker: { turns: "liesDown", rest: 0.01 }, peeledSticker: { turns: "liesDown", rest: 0.05 }, looseYarn: { turns: "liesDown", rest: 0.05 }, cloud: { turns: "liesDown", rest: 0.05 },
  tag: { turns: "liesDown", rest: 0.01 }, date: { turns: "liesDown", rest: 0.02 }, lampshade: { turns: "liesDown", rest: 0.3, long: 1.4 }, lampBulb: { turns: "whole", rest: 0.15 }, bulb: { turns: "whole", rest: 0.05 }, tagBulb: { turns: "whole", rest: 0.03 },
  shortPencil: { turns: "whole", rest: 0.11 },
};

/** Round the driver's eyes: no piece comes nearer than this, in metres. */
const CLEAR = 1.5;
/** Of the wagon, from the middle of the line and from under the eyes. */
const WAGON = { wide: 1.1, long: 2.2, high: 1.6 };
/** Another way is looked for this often. */
const TRIES = 7;
/** Seconds after which all of it lies still. What had to go high over the driver falls that much faster. */
export const LIES_AFTER = 1.75;
const LOOKS = 26;

const distanceTo = ({ from }: Blow, at: THREE.Vector3): number => Math.hypot(at.x - from.x, at.z - from.z);
/** When the blow gets to it, in seconds of the pieces. */
export const leavesAt = (matrix: THREE.Matrix4, blow: Blow): number => blow.at + distanceTo(blow, new THREE.Vector3().setFromMatrixPosition(matrix)) / blow.spreads;

/** An earlier blow has laid it down beside the line. Another one would put a wall up again. */
function isLaidDown({ elements }: THREE.Matrix4, piece: Piece): boolean {
  if (FOLDS.has(piece)) return Math.hypot(elements[0]!, elements[1]!, elements[2]!) < 0.9;
  const wide = ACROSS[piece];
  if (wide) return Math.abs(elements[12]!) >= HEAP.from + wide - 0.01;
  return TOPPLES.has(piece) && Math.abs(elements[5]!) < 0.5 * Math.hypot(elements[4]!, elements[5]!, elements[6]!);
}
/** The whole way of one piece from where it is now, or null if this leaves it alone. `key` settles whatever is left to chance. */
export function flightOf(matrix: THREE.Matrix4, piece: Piece, key: number, blow: Blow, eye: THREE.Vector3): Flight | null {
  const { from, how } = blow;
  const at = new THREE.Vector3().setFromMatrixPosition(matrix);
  if (piece === "ink" && at.y >= 0.3 && (how === "down" || (how === "aside" && at.z <= blow.beyond))) return { leaves: leavesAt(matrix, blow), place: vanish };
  if (how === "down") return { leaves: leavesAt(matrix, blow), place: LIES.has(piece) && at.y < 0.3 ? swingOpen(matrix.clone()) : dropThrough(matrix.clone(), new Random(key * 7919 + 13), { turns: ACROSS[piece] ? 0.15 : 1, waits: !FOLDS.has(piece) && at.y > eye.y && Math.abs(at.z - eye.z) < HALL_LENGTH / 2 && Math.abs(at.x) < (ACROSS[piece] ?? 0) + 2 ? OVERHEAD_WAITS : 0 }) };
  if (how === "whipped") return CLOTH.has(piece) ? { leaves: blow.at, place: whipAway(matrix.clone(), new Random(key).range(0, 3)) } : null;
  if ((LIES.has(piece) && at.y < 0.3) || at.z > blow.beyond) return null;
  if (how === "aside" && isLaidDown(matrix, piece)) return null;
  const random = new Random(key * 7919 + 13);
  const leaves = leavesAt(matrix, blow);
  const start = matrix.clone();
  const wide = ACROSS[piece];
  if (how === "bulge") return at.y > HANGS || wide ? { leaves, place: bulge(start, at, from) } : null;
  if (FOLDS.has(piece)) return { leaves, place: foldUp(start, at, piece, key, eye, random) };
  if (wide) return { leaves, place: layAside(start, at, piece, wide, key % 2 ? 1 : -1, eye, random) };
  if (TOPPLES.has(piece)) return { leaves, place: topple(start, at, random) };
  return { leaves, place: throwIt(start, at, piece, onHeap(at, piece, key, random), eye, blow.settles, random) };
}

/** With what it was written on. */
const vanish: Flight["place"] = (_, into) => void into.makeScale(0, 0, 0);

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
/** Seconds that what is right over the driver goes on hanging there, or it would come down on them. */
const OVERHEAD_WAITS = 1.5;
/** For a moment it hasn't looked down yet. What is wide hardly turns. */
function dropThrough(start: THREE.Matrix4, random: Random, { turns, waits }: { turns: number; waits: number }): Flight["place"] {
  const [at, turn, size] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
  start.decompose(at, turn, size);
  const axis = new THREE.Vector3(random.range(-1, 1), random.range(-0.3, 0.3), random.range(-1, 1)).normalize();
  const [late, spins] = [waits + random.range(0.08, 0.3), random.range(0.4, 1.6) * turns];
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

const LIFTED = { seconds: 1.1, high: 0.9, overTheEyes: 3.6, near: 9, /** What is left of the height of wool. */ knitted: 0.15, /** Radians. */ flat: Math.PI / 2 - 0.04 };
/** Over whoever sits there, to one side, and down. Cloth ends up in folds, and what is stiff lies flat. */
function layAside(start: THREE.Matrix4, at: THREE.Vector3, piece: Piece, wide: number, side: number, eye: THREE.Vector3, random: Random): Flight["place"] {
  const [turn, size] = [new THREE.Quaternion(), new THREE.Vector3()];
  start.decompose(new THREE.Vector3(), turn, size);
  const [isWool, isStiff] = [KNITTED.has(piece), FALLS_FLAT.has(piece)];
  const to = Math.abs(at.x) > 1 ? Math.sign(at.x) : side;
  const goes = to * (Math.max(0, HEAP.from + wide - to * at.x) + random.range(0, 0.3));
  const lies = isWool || isStiff ? at.y : FLOOR + random.range(0, 0.25);
  // Whatever still hangs down at its sides has to get over the driver as well.
  const nearness = 1 - smoothstep(HALL_LENGTH / 2, LIFTED.near, Math.abs(at.z - eye.z));
  const high = LIFTED.high + (LIFTED.overTheEyes - LIFTED.high) * nearness;
  // Away from the driver, or it would come down on them.
  const falls = (at.z < eye.z ? -1 : 1) * LIFTED.flat;
  const seconds = LIFTED.seconds * random.range(0.95, 1.1);
  const [place, turned, sized, over] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3(), new THREE.Quaternion()];
  return (t, into) => {
    const share = Math.min(1, t / seconds);
    const down = share ** 2.4;
    place.set(at.x + goes * smoothstep(0.24 * nearness, 0.92, share), at.y + (lies - at.y) * down + high * 4 * share * (1 - share), at.z);
    over.setFromAxisAngle(ALONG_X, isStiff ? falls * down : 0);
    into.compose(place, turned.copy(turn).premultiply(over), sized.set(size.x * (isWool ? 1 - 0.2 * down : 1), size.y * (isWool ? 1 - (1 - LIFTED.knitted) * down : 1), size.z));
  };
}

/** To its own side, over whoever sits there, smaller and smaller, and flat onto the pile of its hall. */
function foldUp(start: THREE.Matrix4, at: THREE.Vector3, piece: Piece, key: number, eye: THREE.Vector3, random: Random): Flight["place"] {
  const [turn, size] = [new THREE.Quaternion(), new THREE.Vector3()];
  start.decompose(new THREE.Vector3(), turn, size);
  const { half, stands, layer } = FOLDS.get(piece)!;
  const side = Math.abs(at.x) > 1 ? Math.sign(at.x) : key % 2 ? 1 : -1;
  const hall = (Math.floor(at.z / HALL_LENGTH) + 0.5) * HALL_LENGTH;
  // What stands along the line lies down outwards, from its foot. What stands across it lies down from there too, away from the driver.
  const away = hall < eye.z ? -1 : 1;
  const lies = new THREE.Vector3(side * (HEAP.from + 0.2 + (stands === "along" ? 0 : half)), FLOOR + (layer + 0.5) * FOLDED.layer, hall + (stands === "across" ? -away * 0.85 : 0) + random.range(-0.12, 0.12));
  const flat = new THREE.Quaternion().setFromAxisAngle(stands === "along" ? ALONG_Z : ALONG_X, stands === "along" ? -side * QUARTER : stands === "across" ? away * QUARTER : 0);
  const skewed = new THREE.Quaternion().setFromAxisAngle(ALONG_Y, random.range(-0.14, 0.14)).multiply(flat);
  const nearness = 1 - smoothstep(HALL_LENGTH / 2, LIFTED.near, Math.abs(at.z - eye.z));
  const high = LIFTED.high + (LIFTED.overTheEyes - LIFTED.high) * nearness * (stands === "along" ? 0 : 1);
  const seconds = FOLDED.seconds * random.range(0.95, 1.1);
  const [place, turned, sized] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
  return (t, into) => {
    const share = Math.min(1, t / seconds);
    const goes = smoothstep(FOLDED.waits * nearness, 1, share);
    place.lerpVectors(at, lies, goes).setY(at.y + (lies.y - at.y) * share ** 2.4 + high * 4 * share * (1 - share));
    into.compose(place, turned.identity().slerp(skewed, share ** 2).multiply(turn), sized.copy(size).multiplyScalar(1 - (1 - FOLDED.size) * smoothstep(0, 1, share)));
  };
}

const FALLS_OVER = { seconds: 0.8, flat: Math.PI / 2, back: 0.055, backSeconds: 0.34 };
/** What stands beside the line falls outwards. */
function topple(start: THREE.Matrix4, { x }: THREE.Vector3, random: Random): Flight["place"] {
  const seconds = FALLS_OVER.seconds * random.range(0.94, 1.06);
  const goal = x < 0 ? FALLS_OVER.flat : -FALLS_OVER.flat;
  const [turn, back] = [new THREE.Matrix4(), new THREE.Matrix4().makeTranslation(-x, 0, 0)];
  return (t, into) => {
    const hop = clamp((t - seconds) / FALLS_OVER.backSeconds, 0, 1);
    const angle = goal * (Math.min(1, t / seconds) ** 2.6 - FALLS_OVER.back * 4 * hop * (1 - hop));
    into.makeTranslation(x, 0, 0).multiply(turn.makeRotationZ(angle)).multiply(back).multiply(start);
  };
}

/** Where something ends up, as the middle of its foot: on its own side, large things at the bottom and small ones on top of those. */
function onHeap(at: THREE.Vector3, piece: Piece, key: number, random: Random): THREE.Vector3 {
  const side = Math.abs(at.x) > 0.3 ? Math.sign(at.x) : key % 2 ? 1 : -1;
  const [angle, out] = [random.range(0, Math.PI * 2), Math.sqrt(random.range(0, 0.85))];
  const middle = (Math.floor(at.z / HALL_LENGTH) + 0.5) * HALL_LENGTH;
  const high = HEAP.high * (1 - out ** 2);
  return new THREE.Vector3(side * (HEAP.from + (HEAP.wide / 2) * (1 + Math.cos(angle) * out)), HEAVY.has(piece) ? high * random.range(0, 0.8) : high, middle + (HEAP.long / 2) * Math.sin(angle) * out);
}

/** Up in an arc, down where it is to lie, and a few hops on the way, each lower and shorter than the one before. */
function throwIt(start: THREE.Matrix4, at: THREE.Vector3, piece: Piece, lies: THREE.Vector3, eye: THREE.Vector3, settles: number, random: Random): Flight["place"] {
  const [turn, size] = [new THREE.Quaternion(), new THREE.Vector3()];
  start.decompose(new THREE.Vector3(), turn, size);
  const { turns, rest: high, long = 0 } = RESTS[piece] ?? STANDS;
  const clear = CLEAR + long;
  const velocity = new THREE.Vector3(0, random.range(1, 2.2) * Math.min(1, settles / LIES_AFTER) ** 2, 0);
  const rest = FLOOR + lies.y + high * (turns === "liesDown" ? size.z : size.y);
  /** When it lands, for the first time and after each hop. */
  const lands = new Float64Array(HOPS + 1);
  const plan = () => {
    // What lies lower than that has to get up there first.
    velocity.y = Math.max(velocity.y, Math.sqrt(2 * GRAVITY * Math.max(0, rest + 0.2 - at.y)));
    const speed = Math.sqrt(velocity.y ** 2 + 2 * GRAVITY * (at.y - rest));
    lands[0] = (velocity.y + speed) / GRAVITY;
    for (let hop = 1; hop <= HOPS; hop++) lands[hop] = lands[hop - 1]! + (2 * speed * BOUNCE ** hop) / GRAVITY;
    // So fast that it stops where it is to lie.
    const seconds = gone(Infinity);
    [velocity.x, velocity.z] = [(lies.x - at.x) / seconds, (lies.z - at.z) / seconds];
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
    velocity.y += 0.5;
    lies.x += Math.sign(lies.x) * 0.3;
    lies.z += (Math.sign(lies.z - eye.z) || -1) * 0.8;
    plan();
  }
  const { axis, angle } = spinOf(turn, velocity, turns, random);
  const all = gone(Infinity);
  const hurry = Math.max(1, lands[HOPS]! / settles);
  const [place, turned] = [new THREE.Vector3(), new THREE.Quaternion()];
  return (since, into) => {
    const t = since * hurry;
    const along = gone(t);
    place.set(at.x + velocity.x * along, heightAt(t), at.z + velocity.z * along);
    into.compose(place, turned.setFromAxisAngle(axis, (angle * along) / all).multiply(turn), size);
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
const [ALONG_X, ALONG_Y, ALONG_Z] = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
