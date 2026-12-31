import * as THREE from "three";
import { expect, test } from "vitest";
import { Crowd } from "../src/world/assets.ts";
import { loadPart } from "../src/world/toys.ts";
import { block, plainBlock } from "../src/world/toy-shapes.ts";
import { paperOnly } from "./paper-only.ts";

const trianglesOf = (geometry: THREE.BufferGeometry) => (geometry.index ?? geometry.getAttribute("position")).count / 3;

test("a crowd that only the lamp gives a shadow has none in the sun, and the eye sees all of it", () => {
  const countsOf = (shadow: true | "lamp") => {
    const crowd = new Crowd({ parts: [{ geometry: new THREE.BoxGeometry(), material: new THREE.MeshStandardMaterial() }] }, 4, shadow), [mesh] = crowd.meshes as [THREE.InstancedMesh];
    crowd.begin();
    for (let i = 0; i < 9; i++) crowd.add(new THREE.Matrix4());
    crowd.end();
    const countFor = (camera: THREE.Camera) => {
      mesh.onBeforeShadow(null!, null!, null!, camera, null!, null!, null!);
      const { count } = mesh;
      mesh.onAfterShadow(null!, null!, null!, camera, null!, null!, null!);
      return count;
    };
    return { lamp: countFor(new THREE.PerspectiveCamera()), sun: countFor(new THREE.OrthographicCamera()), eye: mesh.count };
  };
  expect([countsOf(true), countsOf("lamp")]).toEqual([{ lamp: 9, sun: 9, eye: 9 }, { lamp: 9, sun: 0, eye: 9 }]);
});

test("from far away a round block is a plain box of the same size, and what is no box stays as it is", () => {
  const round = block(0.6, 0.4, 1.2, 0.09).translate(0, 0.2, 0);
  const plain = plainBlock(round)!;
  const sizeOf = (geometry: THREE.BufferGeometry) => (geometry.computeBoundingBox(), geometry.boundingBox!.getSize(new THREE.Vector3()).toArray().map((value) => Math.round(value * 100) / 100));
  expect({ round: trianglesOf(round), plain: trianglesOf(plain), size: sizeOf(plain), ball: plainBlock(new THREE.SphereGeometry()) }).toEqual({ round: 108, plain: 12, size: [0.6, 0.4, 1.2], ball: null });
});

test("no toy on a shelf costs more than three thousand triangles, for there are dozens of them", async () => {
  paperOnly();
  const toys = ["chocolateCoin", "alarmClock", "till", "trunk", "laptop", "pictureFrame", "wetFloorSign", "coins"] as const;
  const costs = await Promise.all(toys.map(async (id) => ({ id, triangles: trianglesOf((await loadPart(id)).parts[0]!.geometry) })));
  expect(costs.filter(({ triangles }) => triangles > 3000)).toEqual([]);
});
