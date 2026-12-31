import * as THREE from "three";
import { beforeAll, expect, test } from "vitest";
import type { Ride } from "../../src/ride/ride.ts";
import { RIDES } from "../../src/together/rides.ts";
import type { ChosenPieces, PiecesInSight } from "../../src/world/chosen-pieces.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { line } from "../../src/world/line.ts";
import type { PackedKind } from "../../src/world/packed-hall.ts";
import { openWorld, SCREENS, type World } from "./world.ts";

// The halls are drawn twice, dot by dot: once with all that stands in them, backs too, in whatever order it was loaded, and once as the graphics card gets them. The same
// piece has to be the nearest on every dot. Two that are in the same place have no order, and are told by name.

interface Crowd {
  standing: readonly PackedKind[];
  inLamplight: number;
  meshes: ChosenPieces["meshes"];
  group: THREE.Group;
  forLamps: readonly THREE.InstancedMesh[];
  copies: Record<"eye" | "lamps", { count: number; numbers: Float64Array; matrices: THREE.BufferAttribute }>;
}
interface Inside {
  sight: PiecesInSight;
  crowds: Map<unknown, Crowd>;
  farCrowds: Map<unknown, Crowd>;
  frames: Map<unknown, Crowd>;
}
const inside = (ride: Ride): Inside => ride.tunnel as unknown as Inside;
const crowdsOf = (ride: Ride): Crowd[] => [inside(ride).crowds, inside(ride).farCrowds, inside(ride).frames].flatMap((crowds) => [...crowds.values()]);

const [WIDE, HIGH] = [104, 225];
/** Metres. Nobody can tell which of two is before the other if they are nearer than this. */
const SAME = 2e-4;
/** Nothing is cut where it goes past the eye. */
const NEAR = 0.05;
class Picture {
  readonly who = new Float64Array(WIDE * HIGH);
  readonly nearness = new Float64Array(WIDE * HIGH);
  private readonly toPicture: THREE.Matrix4;
  constructor(camera: THREE.PerspectiveCamera) {
    this.toPicture = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  }
  draw(geometry: THREE.BufferGeometry, matrices: ArrayLike<number>, i: number, number: number, hasBack: boolean): void {
    const { index, attributes: { position } } = geometry, { elements: e } = this.toPicture, seen = new Float64Array(position!.count * 3);
    matrix.fromArray(matrices as number[], i * 16);
    for (let corner = 0; corner < position!.count; corner++) {
      line.toWorld(at.fromBufferAttribute(position!, corner).applyMatrix4(matrix), at);
      const deep = e[3]! * at.x + e[7]! * at.y + e[11]! * at.z + e[15]!;
      seen[corner * 3 + 2] = deep > NEAR ? 1 / deep : 0;
      seen[corner * 3] = ((e[0]! * at.x + e[4]! * at.y + e[8]! * at.z + e[12]!) / deep + 1) * 0.5 * WIDE;
      seen[corner * 3 + 1] = (1 - (e[1]! * at.x + e[5]! * at.y + e[9]! * at.z + e[13]!) / deep) * 0.5 * HIGH;
    }
    for (let corner = 0, all = (index ?? position!).count; corner < all; corner += 3) {
      const [a, b, c] = [0, 1, 2].map((one) => (index?.getX(corner + one) ?? corner + one) * 3) as [number, number, number];
      const [an, bn, cn] = [seen[a + 2]!, seen[b + 2]!, seen[c + 2]!];
      if (an === 0 || bn === 0 || cn === 0) continue;
      const [ax, ay, bx, by, cx, cy] = [seen[a]!, seen[a + 1]!, seen[b]!, seen[b + 1]!, seen[c]!, seen[c + 1]!];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (area === 0 || (area > 0 && !hasBack)) continue;
      const right = Math.min(WIDE - 1, Math.floor(Math.max(ax, bx, cx) - 0.5)), bottom = Math.min(HIGH - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
      for (let row = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)); row <= bottom; row++) for (let column = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5)); column <= right; column++) {
        const x = column + 0.5, y = row + 0.5, wa = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area, wb = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area, wc = 1 - wa - wb;
        if (wa < 0 || wb < 0 || wc < 0) continue;
        const near = wa * an + wb * bn + wc * cn, dot = row * WIDE + column;
        if (near <= this.nearness[dot]!) continue;
        this.nearness[dot] = near;
        this.who[dot] = number;
      }
    }
  }
}
const at = new THREE.Vector3();
const matrix = new THREE.Matrix4();

/** Which geometries had a material with two sides before their backs were taken away. */
const hadBack = ({ material }: THREE.Mesh<THREE.BufferGeometry, THREE.Material>) => material.side === THREE.DoubleSide || material.shadowSide === THREE.DoubleSide;
function drawnTwice(ride: Ride, camera: THREE.PerspectiveCamera): { wrong: number; ties: Set<string> } {
  const [all, chosen] = [new Picture(camera), new Picture(camera)], names = new Map<number, string>(), crowds = crowdsOf(ride);
  for (const { standing, meshes, group } of crowds) for (const { matrices, count, firstNumber } of standing) for (let i = 0; i < count; i++) {
    names.set(firstNumber + i, group.name);
    for (const mesh of meshes) all.draw(mesh.geometry, matrices, i, firstNumber + i, hadBack(mesh));
  }
  const inOrder = [...crowds].sort((one, other) => one.meshes[0]!.renderOrder - other.meshes[0]!.renderOrder);
  for (const { copies: { eye }, meshes } of inOrder) for (let i = 0; i < eye.count; i++) for (const mesh of meshes) chosen.draw(mesh.geometry, eye.matrices.array, i, eye.numbers[i]!, mesh.material.side === THREE.DoubleSide);
  const ties = new Set<string>();
  let wrong = 0;
  for (let dot = 0; dot < WIDE * HIGH; dot++) {
    // At the very edge of a body its back may stick out by a hair, so only pieces are compared.
    if (all.who[dot] === chosen.who[dot]) continue;
    if (all.who[dot] === 0 || chosen.who[dot] === 0 || Math.abs(1 / all.nearness[dot]! - 1 / chosen.nearness[dot]!) > SAME) wrong++;
    else ties.add([names.get(all.who[dot]!), names.get(chosen.who[dot]!)].sort().join(" and "));
  }
  return { wrong, ties };
}
/** Corners in the light of the torch whose piece throws no shadow in it. */
function shadowsLeftOut(ride: Ride): number {
  const { light } = ride.cart, from = new THREE.Vector3().setFromMatrixPosition(light.matrixWorld), way = new THREE.Vector3().setFromMatrixPosition(light.target.matrixWorld).sub(from).normalize();
  let missed = 0;
  for (const { standing, inLamplight, forLamps, copies: { lamps }, meshes } of crowdsOf(ride)) {
    if (forLamps.length === 0) continue;
    const there = new Set(lamps.numbers.subarray(0, lamps.count));
    for (const { matrices, count, firstNumber } of standing.slice(0, inLamplight)) for (let i = 0; i < count; i++) {
      if (there.has(firstNumber + i)) continue;
      matrix.fromArray(matrices, i * 16);
      const isLit = meshes.some(({ geometry: { attributes: { position } } }) => {
        for (let corner = 0; corner < position!.count; corner++) {
          line.toWorld(at.fromBufferAttribute(position!, corner).applyMatrix4(matrix), at).sub(from);
          if (at.length() < 45 && at.angleTo(way) < light.angle) return true;
        }
        return false;
      });
      if (isLit) missed++;
    }
  }
  return missed;
}

let world: World;
beforeAll(async () => void (world = await openWorld({ size: SCREENS.phone })), 60_000);
function eyeAt(z: number, turned: number, view: number): THREE.PerspectiveCamera {
  const [driver, camera] = [0, 1].map(() => new THREE.PerspectiveCamera(view, 832 / 1802, 0.03, 900)) as [THREE.PerspectiveCamera, THREE.PerspectiveCamera];
  driver.position.set(0, 1.72, z + 0.55);
  driver.rotation.set(-0.09, turned, 0, "YXZ");
  line.seeThrough(driver, camera);
  return camera;
}
function roll(ride: Ride, z: number, dt: number, aside: number): void {
  ride.tunnel.update(dt, z);
  ride.cart.update(dt, z, 0, new THREE.Vector3(aside, 1.3, z - 7));
  ride.scene.updateMatrixWorld();
  ride.scene.onBeforeRender(null!, null!, null!, null!, null!, null!);
}
const VIEWS = [84, 78, 62, 40];
/** What stands in the same place as something else, wherever somebody looks. It was so before, and now another one of the two is seen. */
const IN_THE_SAME_PLACE: readonly string[] = [];

test("the same piece is the nearest on every dot of every ride, and no caster in the torch's light is left out", async () => {
  const wrong: string[] = [], ties = new Set<string>();
  for (const id of RIDES) {
    const ride = await world.ride(id);
    const say = (where: string, camera: THREE.PerspectiveCamera) => {
      inside(ride).sight.update(camera);
      const seen = drawnTwice(ride, camera), shadows = shadowsLeftOut(ride);
      for (const tie of seen.ties) ties.add(tie);
      if (seen.wrong + shadows > 0) wrong.push(`${id}, ${where}: ${seen.wrong} dots and ${shadows} shadows`);
    };
    for (const { index } of ride.tunnel.halls) {
      const z = -(index + 0.5) * HALL_LENGTH;
      roll(ride, z, 0, (index % 3) - 1);
      for (let i = 0; i < 2; i++) say(`hall ${index}, turn ${(index * 5 + i * 6) % 12}`, eyeAt(z, (((index * 5 + i * 6) % 12) * Math.PI) / 6, VIEWS[(index + i) % 4]!));
    }
    // The head turns at three radians a second, thirty pictures a second. Every picture is chosen for, and every third looked at.
    for (let picture = 0; picture < 30; picture++) {
      const z = -(3.5 + picture * 0.01) * HALL_LENGTH, camera = eyeAt(z, picture * 0.1, 78 - picture);
      roll(ride, z, 1 / 30, Math.sin(picture / 5) * 2);
      inside(ride).sight.update(camera);
      if (picture % 5 === 4) say(`picture ${picture} of the sweep`, camera);
    }
    ride.dispose();
  }
  if (process.env["SHOW"]) console.log(wrong.slice(0, 40), ties);
  expect({ wrong, ties: [...ties].sort() }).toEqual({ wrong: [], ties: [...IN_THE_SAME_PLACE] });
});

test("it is seen when pieces are told too small, or a choice is kept for too long, and not when it is kept as long as it may be", async () => {
  const ride = await world.ride("genesis"), z = -4.5 * HALL_LENGTH, { sight } = inside(ride), choose = (degrees: number) => {
    roll(ride, z, 0, 0);
    sight.showAll();
    sight.update(eyeAt(z, 0, 78));
    return drawnTwice(ride, eyeAt(z, THREE.MathUtils.degToRad(degrees), 78)).wrong;
  };
  // Eight tenths of what a choice is good for, and what is beyond the margin and a small piece more.
  const [little, long] = [choose(0.8 * 0.8), choose(6)];
  for (const { standing } of crowdsOf(ride)) for (const { spheres } of standing) for (let i = 3; i < spheres!.length; i += 4) spheres![i] = -0.6;
  const small = choose(0);
  ride.dispose();
  expect({ little, long: long > 0, small: small > 0 }).toEqual({ little: 0, long: true, small: true });
});
