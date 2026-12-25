import * as RAPIER from "@dimforge/rapier3d-simd/rapier.js";
import { type Four, FRAMES, type Job, NUMBERS, type Placed, type Recording, STEPS, type Three, UNITS } from "./tumble-job.ts";

// Works out beforehand how thrown pieces knock into each other, away from the page, and hands back a recording.

const GRAVITY = 9.82;
const PIECE = { friction: 0.55, bounce: 0.28, slows: 0.1, turnsLess: 0.35, ballTurnsLess: 0.9, density: 1 };
/** Seconds that the blow goes on pushing. With one push, a tower of books only hops and stands there again. */
const PUSHED_FOR = 0.12;
/** Metres a second. The top of a falling wall is quicker, and would shoot whatever it hits over the roof. */
const FASTEST = { any: 9, up: 5 };
/** Metres that a piece may be pressed into the floor by a wall that falls on it. */
const SINKS = 0.09;
/** Round the driver's eyes: whatever comes nearer than `clear` is pushed off, and what gets nearer than `least` all the same is not to be seen. */
const EYES = { clear: 1.5, pushes: 5, least: 0.66 };
/** Its deck, as a ridge that nothing comes to lie on: from the middle of the line and from the wagon. */
const WAGON = { wide: 0.7, high: 1, from: -1.95, to: 1.76 };

const LIMIT = 32767;
const byte16 = (value: number): number => Math.max(-LIMIT, Math.min(LIMIT, Math.round(value)));
const vector = ([x, y, z]: Three) => ({ x, y, z });
const turned = ([x, y, z, w]: Four) => ({ x, y, z, w });
/** Metres from a place to the nearest edge of it, once it is there. */
function away({ shape, size }: Placed, at: RAPIER.Vector, { x: qx, y: qy, z: qz, w: qw }: RAPIER.Rotation, to: Three): number {
  // The place, as the piece sees it.
  const [dx, dy, dz] = [to[0] - at.x, to[1] - at.y, to[2] - at.z];
  const [tx, ty, tz] = [2 * (qz * dy - qy * dz), 2 * (qx * dz - qz * dx), 2 * (qy * dx - qx * dy)];
  const seen = [dx + qw * tx + (qz * ty - qy * tz), dy + qw * ty + (qx * tz - qz * tx), dz + qw * tz + (qy * tx - qx * ty)] as const;
  if ("ball" in shape) return Math.hypot(...seen.map((value, i) => value - shape.middle[i]! * size[i]!)) - shape.ball * size[0];
  return Math.min(...shape.boxes.map(({ middle, half }) => Math.hypot(...seen.map((value, i) => Math.max(0, Math.abs(value - middle[i]! * size[i]!) - half[i]! * size[i]!)))));
}

/** How high its lowest edge is, once it is there. */
function lowest({ shape, size }: Placed, at: RAPIER.Vector, { x, y, z, w }: RAPIER.Rotation): number {
  if ("ball" in shape) return at.y - shape.ball * size[0];
  const up = [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)];
  return at.y + Math.min(...shape.boxes.map(({ middle, half }) => up.reduce((sum, share, i) => sum + share * middle[i]! * size[i]! - Math.abs(share) * half[i]! * size[i]!, 0)));
}

/** The same job gives the same recording, every time. */
export function tumble({ seconds, floor, eye, thrown, toppling, standing }: Job): Recording {
  const began = performance.now();
  const world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
  world.timestep = 1 / STEPS;
  const shaped = ({ shape, size }: Placed, body: RAPIER.RigidBody): void => {
    const colliders = "ball" in shape
      ? [RAPIER.ColliderDesc.ball(shape.ball * size[0]).setTranslation(...scaled(shape.middle, size))]
      : shape.boxes.map(({ middle, half }) => RAPIER.ColliderDesc.cuboid(...(scaled(half, size).map((value) => Math.max(0.008, value)) as [number, number, number])).setTranslation(...scaled(middle, size)));
    for (const collider of colliders) world.createCollider(collider.setFriction(PIECE.friction).setRestitution(PIECE.bounce).setDensity(PIECE.density), body);
  };
  const placed = (kind: RAPIER.RigidBodyDesc, piece: Placed): RAPIER.RigidBody => {
    const body = world.createRigidBody(kind.setTranslation(...piece.at).setRotation(turned(piece.turn)));
    shaped(piece, body);
    return body;
  };
  world.createCollider(RAPIER.ColliderDesc.cuboid(200, 1, 200).setTranslation(0, floor - 1, 0).setFriction(PIECE.friction).setRestitution(PIECE.bounce));
  const [slope, side] = [Math.atan2(WAGON.high, WAGON.wide), Math.hypot(WAGON.high, WAGON.wide) / 2];
  for (const way of [-1, 1])
    world.createCollider(RAPIER.ColliderDesc.cuboid(side, 0.05, (WAGON.to - WAGON.from) / 2).setTranslation((way * WAGON.wide) / 2, WAGON.high / 2, (WAGON.from + WAGON.to) / 2).setRotation({ x: 0, y: 0, z: Math.sin((-way * slope) / 2), w: Math.cos(slope / 2) }).setFriction(0));
  for (const piece of standing) placed(RAPIER.RigidBodyDesc.fixed(), piece);
  const falling = toppling.map((piece) => ({ ...piece, body: placed(RAPIER.RigidBodyDesc.kinematicPositionBased(), piece) }));
  // Asleep, each stays where it hangs or lies until something touches it, or until the blow is there.
  const flying = thrown.map((piece) => ({ ...piece, body: placed(RAPIER.RigidBodyDesc.dynamic().setLinearDamping(PIECE.slows).setAngularDamping("ball" in piece.shape ? PIECE.ballTurnsLess : PIECE.turnsLess).setSleeping(true), piece) }));

  const frames = Math.round(seconds * FRAMES) + 1;
  const places = new Int16Array(thrown.length * frames * NUMBERS);
  const spoilt = new Set<number>();
  const record = (frame: number): void => {
    for (const [i, piece] of flying.entries()) {
      const [at, turn] = [piece.body.translation(), piece.body.rotation()];
      places.set([at.x, at.y, at.z].map((value) => byte16(value * UNITS.metre)).concat([turn.x, turn.y, turn.z, turn.w].map((value) => byte16(value * UNITS.turn))), (i * frames + frame) * NUMBERS);
      if (Math.max(Math.abs(at.x), Math.abs(at.z)) * UNITS.metre > LIMIT || lowest(piece, at, turn) < floor - SINKS || away(piece, at, turn, eye) < EYES.least) spoilt.add(i);
    }
  };
  record(0);
  for (let frame = 1; frame < frames; frame++) {
    for (let step = (frame - 1) * (STEPS / FRAMES); step < frame * (STEPS / FRAMES); step++) {
      const now = step / STEPS;
      for (const { body, leaves, way } of falling) {
        const last = way.length / NUMBERS - 1;
        const then = (now + 1 / STEPS - leaves) * STEPS;
        if (then < 0 || then > last + 1) continue;
        const [x, y, z, qx, qy, qz, qw] = way.subarray(Math.min(last, Math.round(then)) * NUMBERS) as unknown as [number, number, number, number, number, number, number];
        body.setNextKinematicTranslation({ x, y, z });
        body.setNextKinematicRotation({ x: qx, y: qy, z: qz, w: qw });
      }
      for (const piece of flying) {
        const { body } = piece;
        if (now >= piece.leaves && now < piece.leaves + PUSHED_FOR) {
          body.setLinvel(vector(piece.speed), true);
          body.setAngvel(vector(piece.spin), true);
        }
        if (!body.isSleeping()) holdBack(body, eye);
      }
      world.step();
    }
    record(frame);
  }
  world.free();
  return { places, frames, spoilt: [...spoilt], milliseconds: performance.now() - began };
}
const scaled = (three: Three, size: Three): [number, number, number] => [three[0] * size[0], three[1] * size[1], three[2] * size[2]];
/** Neither too fast nor into anybody's face. */
function holdBack(body: RAPIER.RigidBody, eye: Three): void {
  const [at, speed] = [body.worldCom(), body.linvel()];
  const fast = Math.hypot(speed.x, speed.y, speed.z);
  const slower = Math.min(1, FASTEST.any / Math.max(fast, 1e-6));
  const y = Math.min(FASTEST.up, speed.y * slower);
  let [x, z] = [speed.x * slower, speed.z * slower];
  const [beside, ahead] = [at.x - eye[0], at.z - eye[2]];
  const near = Math.hypot(beside, at.y - eye[1], ahead);
  if (near < EYES.clear) {
    // To the side and never up, or it would hang in the air there.
    const level = Math.max(Math.hypot(beside, ahead), 1e-3);
    const more = (EYES.clear - near) * EYES.pushes - (x * beside + z * ahead) / level;
    if (more > 0) [x, z] = [x + (beside / level) * more, z + (ahead / level) * more];
  } else if (slower === 1 && y === speed.y) return;
  body.setLinvel({ x, y, z }, true);
}

/** Enough of a hall to have everything compiled before it is needed. */
const WARM_UP: Job = {
  seconds: 0.5, floor: 0, eye: [0, 1.7, 5], toppling: [], standing: [],
  thrown: Array.from({ length: 40 }, (_, i) => ({ shape: { boxes: [{ middle: [0, 0, 0], half: [0.2, 0.2, 0.2] }] }, size: [1, 1, 1], at: [(i % 4) * 0.45, 0.3 + (i >> 2) * 0.42, 0], turn: [0, 0, 0, 1], leaves: 0, speed: [0, 0, 1], spin: [1, 0, 0] })),
};
/** Only a worker has this. */
if ("importScripts" in globalThis) {
  const page = globalThis as unknown as { onmessage: ((event: MessageEvent<Job>) => void) | null; postMessage(message: "ready" | Recording, transfer?: Transferable[]): void };
  tumble(WARM_UP);
  page.onmessage = ({ data }) => {
    const recording = tumble(data);
    page.postMessage(recording, [recording.places.buffer]);
  };
  page.postMessage("ready");
}
