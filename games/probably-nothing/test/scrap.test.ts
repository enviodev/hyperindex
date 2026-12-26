// A ride is left many times, and whatever `scrap` forgets stays on the graphics card each time.
import * as THREE from "three";
import { expect, test } from "vitest";
import { Label, scrap } from "../src/world/workshop.ts";
import { paperOnly } from "./paper-only.ts";

test("scrap frees the shape of everything that is drawn, and what the bones of a skin are written in", () => {
  const skin = new THREE.SkinnedMesh(new THREE.BufferGeometry());
  skin.bind(new THREE.Skeleton([new THREE.Bone()]));
  const bones = skin.skeleton.computeBoneTexture().boneTexture!;
  const drawn = { mesh: new THREE.Mesh(), line: new THREE.Line(), points: new THREE.Points(), skin };
  const freed: string[] = [];
  for (const [name, { geometry }] of Object.entries(drawn)) geometry.addEventListener("dispose", () => freed.push(name));
  bones.addEventListener("dispose", () => freed.push("bones"));
  scrap(new THREE.Group().add(new THREE.Group().add(...Object.values(drawn))));
  expect(freed).toEqual(["mesh", "line", "points", "skin", "bones"]);
});
test("scrap frees what is written on a label, which nobody else has", () => {
  paperOnly();
  const { mesh } = new Label([{ text: "POST", size: 22 }], 0.13, 0.09, { background: "#fff", ink: "#000" });
  const freed: string[] = [];
  for (const [name, held] of Object.entries({ shape: mesh.geometry, picture: mesh.material.map!, material: mesh.material })) held.addEventListener("dispose", () => freed.push(name));
  scrap(new THREE.Group().add(mesh));
  expect(freed).toEqual(["shape", "picture", "material"]);
});
