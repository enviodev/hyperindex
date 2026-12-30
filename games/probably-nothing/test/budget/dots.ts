import * as THREE from "three";
import { materialsOf, partsOf } from "../../src/engine/count-costs.ts";
import { line } from "../../src/world/line.ts";
import { shownMeshes } from "../model/eye.ts";

/** Dots of the picture from top to bottom: enough to count with, and nobody looks at it. */
const HIGH = 160;
/** Metres of the line between two places at which it is asked where it goes. */
const EVERY = 0.1;
const isSolid = ({ visible, transparent, colorWrite }: THREE.Material): boolean => visible && !transparent && colorWrite;

/**
 * How often a dot of the picture is worked out, on average, before the nearest thing is on it. Things are drawn in the order that three draws them:
 * by material, then from the nearest, and those of a crowd in their own order. What stands behind something that was drawn already costs nothing.
 */
export function timesWorkedOut(scene: THREE.Object3D, camera: THREE.PerspectiveCamera): number {
  const wide = Math.round(HIGH * camera.aspect), nearness = new Float32Array(wide * HIGH);
  const { elements } = camera.projectionMatrix, view = camera.matrixWorld.clone().invert();
  const [focalX, focalY] = [(elements[0]! * wide) / 2, (elements[5]! * HIGH) / 2];
  const bends = new Map<number, readonly number[]>();
  /** From a slice across the straight line to what the eye has before it. */
  const bendAt = (slice: number): readonly number[] => {
    let bend = bends.get(slice);
    if (!bend) bends.set(slice, (bend = line.frame(slice * EVERY, new THREE.Matrix4()).premultiply(view).elements));
    return bend;
  };
  let worked = 0;
  const bent = new Map([...shownMeshes(scene)].map(({ mesh, isBent }) => [mesh, isBent]));
  const [middle, matrix, sphere] = [new THREE.Vector3(), new THREE.Matrix4(), new THREE.Sphere()];
  const parts = [...partsOf(scene)].filter(({ mesh }) => mesh instanceof THREE.Mesh && materialsOf(mesh).some(isSolid)).map((part) => ({ ...part, material: materialsOf(part.mesh)[0]!, deep: -middle.setFromMatrixPosition(part.mesh.matrixWorld).applyMatrix4(view).z }));
  parts.sort((a, b) => a.mesh.renderOrder - b.mesh.renderOrder || a.material.id - b.material.id || a.deep - b.deep || a.mesh.id - b.mesh.id);
  for (const { mesh, many, material } of parts) {
    const { index, attributes: { position }, drawRange } = mesh.geometry, isBent = line.on && bent.get(mesh as THREE.Mesh) === true;
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    const corners = Math.min(index?.count ?? position!.count, drawRange.start + drawRange.count);
    const seen = new Float32Array(position!.count * 3), points = position!.array, stride = position instanceof THREE.InterleavedBufferAttribute ? 0 : 3;
    if (stride === 0) throw new Error("Nobody has said yet how to read a shape whose numbers are mixed. Say so in test/budget/dots.ts.");
    for (let one = 0; one < many; one++) {
      if (mesh instanceof THREE.InstancedMesh) matrix.fromArray(mesh.instanceMatrix.array, one * 16).premultiply(mesh.matrixWorld);
      else matrix.copy(mesh.matrixWorld);
      sphere.copy(mesh.geometry.boundingSphere!).applyMatrix4(matrix);
      if (!(sphere.radius > 0)) continue;
      if (sphere.radius < 9) {
        (isBent ? line.toWorld(sphere.center, sphere.center) : sphere.center).applyMatrix4(view);
        const { x, y, z } = sphere.center, reach = sphere.radius * 1.6;
        if (z > reach || Math.abs(x) * focalX > (-z * wide) / 2 + reach * focalX * 1.2 || Math.abs(y) * focalY > (-z * HIGH) / 2 + reach * focalY * 1.2) continue;
      }
      const m = matrix.elements, flips = matrix.determinant() < 0;
      const straight = view.elements;
      for (let i = 0; i < seen.length; i += 3) {
        const [px, py, pz] = [points[i]!, points[i + 1]!, points[i + 2]!];
        const x = m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!, y = m[1]! * px + m[5]! * py + m[9]! * pz + m[13]!, z = m[2]! * px + m[6]! * py + m[10]! * pz + m[14]!;
        const slice = Math.round(z / EVERY), b = isBent ? bendAt(slice) : straight, rest = isBent ? z - slice * EVERY : z;
        const deep = -(b[2]! * x + b[6]! * y + b[10]! * rest + b[14]!);
        // Nothing here is cut where it goes past the eye: what is so near is the wagon.
        seen[i + 2] = deep > 0.05 ? 1 / deep : 0;
        seen[i] = wide / 2 + (b[0]! * x + b[4]! * y + b[8]! * rest + b[12]!) * seen[i + 2]! * focalX;
        seen[i + 1] = HIGH / 2 - (b[1]! * x + b[5]! * y + b[9]! * rest + b[13]!) * seen[i + 2]! * focalY;
      }
      for (let corner = drawRange.start; corner + 2 < corners; corner += 3) {
        const a = (index?.getX(corner) ?? corner) * 3, b = (index?.getX(corner + 1) ?? corner + 1) * 3, c = (index?.getX(corner + 2) ?? corner + 2) * 3;
        const [an, bn, cn] = [seen[a + 2]!, seen[b + 2]!, seen[c + 2]!];
        if (an === 0 || bn === 0 || cn === 0) continue;
        const [ax, ay, bx, by, cx, cy] = [seen[a]!, seen[a + 1]!, seen[b]!, seen[b + 1]!, seen[c]!, seen[c + 1]!];
        const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        if (area === 0 || (material.side !== THREE.DoubleSide && area > 0 !== (flips !== (material.side === THREE.BackSide)))) continue;
        const right = Math.min(wide - 1, Math.floor(Math.max(ax, bx, cx) - 0.5)), bottom = Math.min(HIGH - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
        for (let row = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)); row <= bottom; row++) for (let column = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5)); column <= right; column++) {
          const x = column + 0.5, y = row + 0.5, wa = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area, wb = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area, wc = 1 - wa - wb;
          if (wa < 0 || wb < 0 || wc < 0) continue;
          const near = wa * an + wb * bn + wc * cn, dot = row * wide + column;
          if (near <= nearness[dot]!) continue;
          nearness[dot] = near;
          worked++;
        }
      }
    }
  }
  return worked / nearness.reduce((sum, near) => sum + Number(near > 0), 0);
}
