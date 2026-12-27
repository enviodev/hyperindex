import * as THREE from "three";
import { expect, test } from "vitest";
import { Crowd } from "../src/world/assets.ts";
import { block, plainBlock } from "../src/world/toys.ts";

test("a crowd throws a shadow only from where the lamp and the sun can show it", () => {
  const crowd = new Crowd({ parts: [{ geometry: new THREE.BoxGeometry(), material: new THREE.MeshStandardMaterial() }] }, 4);
  const [mesh] = crowd.meshes as [THREE.InstancedMesh];
  const add = (many: number) => Array.from({ length: many }, () => crowd.add(new THREE.Matrix4()));
  crowd.begin();
  add(2), crowd.endOfLamplight(), add(3), crowd.endOfSunlight(), add(4);
  crowd.end();
  const countFor = (camera: THREE.Camera) => {
    mesh.onBeforeShadow(null!, null!, null!, camera, null!, null!, null!);
    const { count } = mesh;
    mesh.onAfterShadow(null!, null!, null!, camera, null!, null!, null!);
    return count;
  };
  expect({ lamp: countFor(new THREE.PerspectiveCamera()), sun: countFor(new THREE.OrthographicCamera()), eye: mesh.count }).toEqual({ lamp: 2, sun: 5, eye: 9 });
});

test("from far away a round block is a plain box of the same size, and what is no box stays as it is", () => {
  const round = block(0.6, 0.4, 1.2, 0.09).translate(0, 0.2, 0);
  const plain = plainBlock(round)!;
  const sizeOf = (geometry: THREE.BufferGeometry) => (geometry.computeBoundingBox(), geometry.boundingBox!.getSize(new THREE.Vector3()).toArray().map((value) => Math.round(value * 100) / 100));
  const trianglesOf = (geometry: THREE.BufferGeometry) => (geometry.index ?? geometry.getAttribute("position")).count / 3;
  expect({ round: trianglesOf(round), plain: trianglesOf(plain), size: sizeOf(plain), ball: plainBlock(new THREE.SphereGeometry()) }).toEqual({ round: 108, plain: 12, size: [0.6, 0.4, 1.2], ball: null });
});
