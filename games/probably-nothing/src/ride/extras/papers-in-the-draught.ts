import * as THREE from "three";
import { clamp, Random, smoothstep } from "../../engine/math.ts";
import { Crowd } from "../../world/assets.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { plain, scrap, Workbench } from "../../world/workshop.ts";
import type { LoadExtra } from "../extras.ts";
import { bookOf, isFree } from "../hall-book.ts";
import { sightHalls } from "../sights/index.ts";

/** Long rides with whole halls in which nothing comes along by itself. */
const RIDES_WITH_GAPS: readonly string[] = ["dao", "defi", "peg", "merge", "halt", "weekend", "head", "locks"];
/** Metres: how large a sheet is, and where it may lie, from the middle of the line and from the beginning of its hall. The hall keeps the floor further out for itself. */
const SHEET = { wide: 0.24, long: 0.33, thick: 0.004 };
const LIES = { x: [0.9, 0.96], into: [1.5, 11.5] } as const;
/** So many lie in a hall, on either side, and one after another feels the wagon come. Each has one of as many stretches of it to itself. */
const IN_A_HALL = { many: 3, tries: 12 };
/** A wagon pushes the air along before it: so many metres ahead a sheet feels it, and all of it at so many metres a second. */
const DRAUGHT = { ahead: 6, speed: 1.2 };
/**
 * What it does then, in seconds and radians: the far end goes up, so that whoever comes sees the face of it, it comes down again on the air under it, and lies a little further round.
 * Less than 15 degrees and 3 cm, and without a sound, so it needn't ask whether it may.
 */
const SETTLES = { up: 0.35, lies: 2.4, tilt: 0.25, rocks: 5.2, turns: 0.2, slides: 0.028 };

const UP = new THREE.Vector3(0, 1, 0);
interface Paper {
  x: number;
  z: number;
  turn: number;
  /** As the floor slopes there. */
  slope: THREE.Quaternion;
  y: number;
  /** Seconds since it has felt a wagon, and how much of one. */
  felt: { since: number; share: number } | null;
}
/** Places on a sheet, from where it is held: `across` and `along` are shares of half its width and of its length. */
const ON_IT = [-1, 0, 1].flatMap((across) => [0, 0.5, 1].map((along) => new THREE.Vector3((across * SHEET.wide) / 2, 0, -along * SHEET.long)));
/** It lies as the floor slopes under its middle, and as high as it has to for no wave to come through it, before it has felt a wagon and after. */
function restsOn(floorAt: (x: number, into: number) => number, { x, into, turn }: { x: number; into: number; turn: number }): Pick<Paper, "slope" | "y"> {
  const middle = ON_IT[4]!.clone().applyAxisAngle(UP, turn).add(new THREE.Vector3(x, 0, -into)), step = 0.1;
  const slopes = (dx: number, dz: number): number => (floorAt(middle.x + dx, -middle.z - dz) - floorAt(middle.x - dx, -middle.z + dz)) / (2 * step);
  const slope = new THREE.Quaternion().setFromUnitVectors(UP, new THREE.Vector3(-slopes(step, 0), 1, -slopes(0, step)).normalize());
  const way = Math.sign(x);
  const heights = [0, 1].flatMap((round) => ON_IT.map((place) => {
    const at = place.clone().applyAxisAngle(UP, turn + way * SETTLES.turns * round).applyQuaternion(slope);
    return floorAt(x + way * SETTLES.slides * round + at.x, into - at.z) - at.y;
  }));
  return { slope, y: Math.max(...heights) + SHEET.thick };
}
/** How far up the far end is, and how far round it lies: both are shares. */
function settles(since: number): { up: number; round: number } {
  const { up, lies, rocks } = SETTLES;
  const down = clamp((since - up) / (lies - up), 0, 1);
  return { up: smoothstep(0, up, since) * (1 - down) ** 2 * Math.cos(down * rocks) ** 2, round: smoothstep(0, lies, since) };
}
/** In every hall that has no scene, a few sheets of paper lie beside the track. As the wagon comes they lift a little, the nearest first, and settle. */
export const load: LoadExtra = async (ride, look) => {
  if (!RIDES_WITH_GAPS.includes(look)) return null;
  const [taken, book] = [sightHalls(look), bookOf(look, {})];
  const papers: Paper[] = [];
  for (const hall of ride.tunnel.halls.keys()) {
    if (hall === 0 || taken.includes(hall)) continue;
    const random = new Random(`papers in ${look} ${hall}`);
    const [from, to] = LIES.into;
    for (let nth = 0; nth < IN_A_HALL.many; nth++)
      for (let i = 0; i < IN_A_HALL.tries; i++) {
        const [side, x, into] = [random.pick([-1, 1] as const), random.range(...LIES.x), from + ((nth + random.range(0.1, 0.9)) / IN_A_HALL.many) * (to - from)];
        if (!isFree(book, { hall, side, into, x, radius: SHEET.long / 2, tall: 0.1 })) continue;
        const turn = random.range(-0.6, 0.6);
        papers.push({ x: side * x, z: -hall * HALL_LENGTH - into, turn, ...restsOn(ride.tunnel.style.floorAt, { x: side * x, into, turn }), felt: null });
        break;
      }
  }
  const sheet = await new Workbench("loose sheet of paper").add("paper", plain(new THREE.BoxGeometry(SHEET.wide, SHEET.thick, SHEET.long).translate(0, 0, -SHEET.long / 2)), "#fff6e2").glue();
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
        lies.position.set(paper.x + way * SETTLES.slides * round * share, paper.y, paper.z);
        lies.rotation.set(SETTLES.tilt * up * share, paper.turn + way * SETTLES.turns * round * share, 0);
        lies.quaternion.premultiply(paper.slope);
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
