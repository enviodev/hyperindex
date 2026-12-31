import * as THREE from "three";
import { clamp, Random, smoothstep } from "../../engine/math.ts";
import { Crowd } from "../../world/assets.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { board, put, scrap, Workbench } from "../../world/workshop.ts";
import type { LoadExtra } from "../extras.ts";
import { bookOf, isFree } from "../hall-book.ts";
import { sightHalls } from "../sights/index.ts";

/** Long rides with whole halls in which nothing comes along by itself. */
const RIDES_WITH_GAPS: readonly string[] = ["dao", "defi", "peg", "merge", "halt", "weekend", "head", "locks"];
/** Metres: how large a sheet is, where it may lie, from the middle of the line and from the beginning of its hall, and how high the floor is there. The hall keeps the floor further out for itself. */
const SHEET = { wide: 0.21, long: 0.3, thick: 0.004 };
const LIES = { x: [0.89, 0.95], into: [2.5, 9.2], y: 0.024, tries: 12 } as const;
/** A wagon pushes the air along before it: so many metres ahead a sheet feels it, and all of it at so many metres a second. */
const DRAUGHT = { ahead: 5, speed: 1.2 };
/**
 * What it does then, in seconds and radians: the end that the wagon comes to goes up, it comes down again on the air under it, and lies a little further round.
 * Less than 15 degrees, and without a sound, so it needn't ask whether it may.
 */
const SETTLES = { up: 0.35, lies: 2.4, tilt: 0.24, rocks: 5.2, turns: 0.2, slides: 0.05 };

export interface Paper {
  hall: number;
  x: number;
  z: number;
  turn: number;
  /** Seconds since it has felt a wagon, and how much of one. */
  felt: { since: number; share: number } | null;
}
/** How far up the end is that the wagon comes to, and how far round it lies: both are shares. */
export function settles(since: number): { up: number; round: number } {
  const { up, lies, rocks } = SETTLES;
  const down = clamp((since - up) / (lies - up), 0, 1);
  return { up: smoothstep(0, up, since) * (1 - down) ** 2 * Math.cos(down * rocks) ** 2, round: smoothstep(0, lies, since) };
}
/** In every hall that has no scene, one sheet of paper lies beside the track. It lifts a little as the wagon comes, and settles. */
export const load: LoadExtra = async (ride, look) => {
  if (!RIDES_WITH_GAPS.includes(look)) return null;
  const [taken, book] = [sightHalls(look), bookOf(look, {})];
  const papers: Paper[] = [];
  for (const hall of ride.tunnel.halls.keys()) {
    if (hall === 0 || taken.includes(hall) || ride.isClaimed(hall)) continue;
    const random = new Random(`a paper in ${look} ${hall}`);
    for (let i = 0; i < LIES.tries; i++) {
      const [side, x, into] = [random.pick([-1, 1] as const), random.range(...LIES.x), random.range(...LIES.into)];
      if (!isFree(book, { hall, side, into, x, radius: SHEET.long / 2, tall: 0.1 })) continue;
      papers.push({ hall, x: side * x, z: -hall * HALL_LENGTH - into, turn: random.range(-0.6, 0.6), felt: null });
      break;
    }
  }
  const sheet = await new Workbench("loose sheet of paper").add("paper", put(board(SHEET.wide, SHEET.thick, SHEET.long, 0.001), 0, 0, SHEET.long / 2), "#fff6e2").glue();
  const crowd = new Crowd({ parts: sheet.children.map((mesh) => mesh as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>) }, papers.length, false);
  crowd.group.userData["extra"] = "papers-in-the-draught";
  ride.scene.add(crowd.group);
  const lies = new THREE.Object3D();
  lies.rotation.order = "YXZ";
  return {
    update(dt) {
      crowd.begin();
      for (const paper of papers) {
        const ahead = ride.z - paper.z;
        if (paper.felt) paper.felt.since += dt;
        else if (ahead < DRAUGHT.ahead && ahead > 0 && ride.speed > 0 && !ride.services.gfx.reducedMotion) paper.felt = { since: 0, share: clamp(ride.speed / DRAUGHT.speed, 0, 1) };
        const { up, round } = settles(paper.felt?.since ?? 0);
        const share = paper.felt?.share ?? 0;
        const way = paper.x > 0 ? 1 : -1;
        lies.position.set(paper.x + way * SETTLES.slides * round * share, LIES.y, paper.z);
        lies.rotation.set(-SETTLES.tilt * up * share, paper.turn + way * SETTLES.turns * round * share, 0);
        lies.updateMatrix();
        crowd.add(lies.matrix);
      }
      crowd.end();
    },
    dispose() {
      crowd.dispose();
      scrap(sheet);
    },
  };
};
