import * as THREE from "three";
import { shownMeshes } from "../model/eye.ts";
import { paperOf } from "../model/recording-canvas.ts";

const scratch = new THREE.Color();
/** The colour that a corner of a thing is painted, in linear light: of its material, of the one of many that it is, and of its own part. What is drawn on it is only in it if somebody says so. */
export function paintAt(mesh: THREE.Mesh, instance: number, corner: number, into: THREE.Color, drawn?: THREE.Color): THREE.Color {
  const { color, vertexColors } = [mesh.material].flat()[0] as THREE.MeshStandardMaterial;
  into.copy(color ?? scratch.set("#fff"));
  if (mesh instanceof THREE.InstancedMesh && mesh.instanceColor) into.multiply(scratch.fromArray(mesh.instanceColor.array, instance * 3));
  if (drawn) into.multiply(drawn);
  const { attributes } = mesh.geometry;
  const [colors, own] = [attributes["color"], attributes["aOwn"]];
  if (vertexColors && colors) into.multiply(scratch.fromBufferAttribute(colors as THREE.BufferAttribute, corner));
  if (own) into.lerp(scratch.fromBufferAttribute(own as THREE.BufferAttribute, corner), 1 - own.getW(corner));
  return into;
}

/** What a canvas of the recorder has been filled with, the last on top. It keeps them to itself. */
interface Fills {
  width: number;
  height: number;
  filled: readonly { color: string | null; left: number; right: number; top: number; bottom: number }[];
}
const isSeeThrough = (color: string): boolean => /^(rgb|hsl)a?\(.*[,/]\s*(0|0?\.\d+)\s*\)$/.test(color) || (color.startsWith("#") && (color.length === 5 || color.length === 9));
/** So many places along each side of a triangle. */
const LOOKS = 5;
/** What is drawn on one triangle of a thing, on average: its plain fills, without letters, lines, pictures and shades. White where nobody has filled anything. */
export function drawnOn(mesh: THREE.Mesh, triangle: number): THREE.Color {
  const { map } = [mesh.material].flat()[0] as THREE.MeshStandardMaterial, { index, attributes: { uv } } = mesh.geometry, paper = paperOf(map?.image) as unknown as Fills | null;
  const sum = new THREE.Color(0, 0, 0);
  if (!paper || !uv || !map) return sum.set("#fff");
  map.updateMatrix();
  const corners = [0, 1, 2].map((corner) => new THREE.Vector2().fromBufferAttribute(uv as THREE.BufferAttribute, index?.getX(triangle * 3 + corner) ?? triangle * 3 + corner)) as [THREE.Vector2, THREE.Vector2, THREE.Vector2];
  let looks = 0;
  for (let i = 0; i < LOOKS; i++) for (let j = 0; i + j < LOOKS; j++) {
    const [a, b] = [(i + 1 / 3) / LOOKS, (j + 1 / 3) / LOOKS], spot = new THREE.Vector2().addScaledVector(corners[0], a).addScaledVector(corners[1], b).addScaledVector(corners[2], 1 - a - b).applyMatrix3(map.matrix);
    const x = (spot.x - Math.floor(spot.x)) * paper.width, up = spot.y - Math.floor(spot.y), y = (map.flipY ? 1 - up : up) * paper.height;
    const fill = paper.filled.findLast(({ color, left, right, top, bottom }) => color !== null && !isSeeThrough(color) && x >= left && x <= right && y >= top && y <= bottom);
    sum.add(scratch.set(fill?.color ?? "#fff"));
    looks++;
  }
  return sum.multiplyScalar(1 / looks);
}
const isPainted = (mesh: THREE.Mesh): boolean => [mesh.material].flat()[0] instanceof THREE.MeshStandardMaterial;
/** The mean of all paint on something, by how large its triangles are. */
export function paintOf(root: THREE.Object3D): readonly [red: number, green: number, blue: number] {
  const [sum, paint, matrix, triangle] = [new THREE.Color(0, 0, 0), new THREE.Color(), new THREE.Matrix4(), new THREE.Triangle()];
  let area = 0;
  root.updateMatrixWorld();
  for (const { mesh } of shownMeshes(root)) {
    if (!isPainted(mesh)) continue;
    const { index, attributes: { position } } = mesh.geometry;
    const corner = (i: number) => index?.getX(i) ?? i, corners = index?.count ?? position!.count;
    for (let instance = 0; instance < (mesh instanceof THREE.InstancedMesh ? mesh.count : 1); instance++) {
      matrix.copy(mesh.matrixWorld);
      if (mesh instanceof THREE.InstancedMesh) matrix.multiply(new THREE.Matrix4().fromArray(mesh.instanceMatrix.array, instance * 16));
      for (let i = 0; i < corners; i += 3) {
        triangle.setFromAttributeAndIndices(position!, corner(i), corner(i + 1), corner(i + 2));
        for (const point of [triangle.a, triangle.b, triangle.c]) point.applyMatrix4(matrix);
        const size = triangle.getArea();
        paintAt(mesh, instance, corner(i), paint);
        sum.r += paint.r * size;
        sum.g += paint.g * size;
        sum.b += paint.b * size;
        area += size;
      }
    }
  }
  return [sum.r / area, sum.g / area, sum.b / area];
}
