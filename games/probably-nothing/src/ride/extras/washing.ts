import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import type { RideId } from "../../together/rides.ts";
import { Crowd } from "../../world/assets.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { cord, cutOut, plain, scrap, Workbench } from "../../world/workshop.ts";
import type { LoadExtra } from "../extras.ts";
import { NEW_THINGS } from "../hall-book.ts";

/** Its name in the book of halls. */
const WHAT = "washing over the line";
/** Metres: how high the string is at the walls and in its middle, and how far apart three things hang on it. */
const STRING = { atWalls: 3.25, middle: 3.05, apart: 0.46, thick: 0.008 };
/** Metres before the wagon at which its draught gets there. Nearer, the washing is over the picture of an upright phone, and further off nobody would see it. */
const DRAUGHT = { from: 5.5, to: 8 };
/** Seconds and radians of it: away from the wagon, and to and fro until it hangs again. */
const SWINGS = { lasts: 2, up: 0.35, by: 0.95, swing: 2.6, apart: 0.12 };
/** Metres from the wagon within which it is drawn. */
const DRAWN = { ahead: 32, behind: 4 };

const OUTLINES = {
  cloth: [[-0.18, 0], [0.18, 0], [0.18, -0.46], [-0.18, -0.46]],
  sock: [[-0.08, 0], [0.08, 0], [0.08, -0.34], [0.22, -0.44], [0.2, -0.54], [-0.02, -0.54], [-0.08, -0.46]],
  shirt: [[-0.1, 0], [0.1, 0], [0.26, -0.14], [0.19, -0.24], [0.13, -0.19], [0.13, -0.52], [-0.13, -0.52], [-0.13, -0.19], [-0.19, -0.24], [-0.26, -0.14]],
} as const;
type Piece = readonly [outline: keyof typeof OUTLINES, color: string];
/** What was washed on each ride. There is always one sock too few. */
const WASHED: Partial<Record<RideId, readonly [Piece, Piece, Piece]>> = {
  dao: [["shirt", "#e8d8ae"], ["sock", "#d9483b"], ["shirt", "#4a72b8"]],
  jpegs: [["sock", "#f2bd3c"], ["shirt", "#ee9aa2"], ["sock", "#3f9c9a"]],
  peg: [["cloth", "#f3e3c3"], ["sock", "#4a86c5"], ["cloth", "#ee9aa2"]],
  merge: [["sock", "#5fa364"], ["shirt", "#ee8a35"], ["cloth", "#f3e3c3"]],
  halt: [["cloth", "#93a0de"], ["cloth", "#f3e3c3"], ["sock", "#d9483b"]],
  weekend: [["shirt", "#f3e3c3"], ["shirt", "#93a0de"], ["sock", "#f2bd3c"]],
  locks: [["shirt", "#4a86c5"], ["sock", "#ee9aa2"], ["cloth", "#f2bd3c"]],
};
/** How far it is from hanging down, so many seconds after the draught got to it. */
export function swingAt(since: number): number {
  const { lasts, up, by, swing } = SWINGS;
  if (since <= 0 || since >= lasts) return 0;
  const share = (since - up) / (lasts - up);
  return since < up ? by * smoothstep(0, up, since) : by * Math.cos((since - up) * swing * Math.PI / 2) * (1 - share) ** 2;
}
interface Line {
  z: number;
  /** Seconds since it was blown at, or null. */
  since: number | null;
  /** Nobody sees it by itself twice. */
  hasSwung: boolean;
}

/** Somebody lives here and has washed. The wagon pushes the air along before it, and everything on the string kicks its legs up. A whistle does it again. */
export const load: LoadExtra = async (ride, look) => {
  const pieces = WASHED[look as RideId];
  const lines: Line[] = (NEW_THINGS[look as RideId] ?? []).filter(({ what }) => what === WHAT).map(({ hall, into: [from, to] }) => ({ z: -hall * HALL_LENGTH - (from + to) / 2, since: null, hasSwung: false }));
  if (!pieces || lines.length === 0) return null;
  const wall = ride.tunnel.style.wall;
  const string = await new Workbench("washing line").add("knit", cord([[-wall, STRING.atWalls, 0], [0, STRING.middle, 0], [wall, STRING.atWalls, 0]], STRING.thick, 16), "#f3e3c3").glue();
  const washed = await Promise.all(pieces.map(([outline, color]) => new Workbench(`washed ${outline}`).add("knit", cutOut(new THREE.Shape(OUTLINES[outline].map(([x, y]) => new THREE.Vector2(x, y))), 0.014, 0.004), color).add("paint", plain(new THREE.BoxGeometry(0.025, 0.07, 0.03)), "#e8c79a").glue()));
  const group = new THREE.Group();
  group.name = WHAT;
  group.userData["extra"] = "washing";
  const crowds = [string, ...washed].map((model) => new Crowd({ parts: model.children.map((mesh) => mesh as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>) }, lines.length, false));
  group.add(...crowds.map((crowd) => crowd.group));
  ride.scene.add(group);
  const hangs = new THREE.Object3D();
  const isStill = () => ride.services.gfx.reducedMotion;
  const isNear = ({ z }: Line) => ride.z - z < DRAWN.ahead && ride.z - z > -DRAWN.behind;
  return {
    update(dt) {
      for (const crowd of crowds) crowd.begin();
      for (const line of lines.filter(isNear)) {
        const ahead = ride.z - line.z;
        if (line.since !== null) line.since += dt;
        else if (!line.hasSwung && !isStill() && ride.speed > 0 && !ride.fast && ahead > DRAUGHT.from && ahead < DRAUGHT.to && ride.attention.asks({ kind: "washing", id: WHAT, seconds: SWINGS.lasts })) [line.since, line.hasSwung] = [0, true];
        if (line.since !== null && line.since > SWINGS.lasts + 2 * SWINGS.apart) line.since = null;
        for (const [i, crowd] of crowds.entries()) {
          const aside = (i - 2) * STRING.apart, isString = i === 0;
          const sags = STRING.middle + (STRING.atWalls - STRING.middle) * clamp(Math.abs(aside) / wall, 0, 1) ** 2;
          hangs.position.set(isString ? 0 : aside, isString ? 0 : sags, line.z);
          hangs.rotation.x = isString || line.since === null ? 0 : swingAt(line.since - Math.abs(i - 2) * SWINGS.apart);
          hangs.updateMatrix();
          crowd.add(hangs.matrix);
        }
      }
      for (const crowd of crowds) crowd.end();
    },
    whistled() {
      if (!isStill()) for (const line of lines.filter(isNear)) line.since = 0;
    },
    dispose() {
      for (const crowd of crowds) crowd.dispose();
      for (const model of [string, ...washed]) scrap(model);
    },
  };
};
