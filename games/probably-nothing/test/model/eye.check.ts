import * as THREE from "three";
import { expect, test } from "vitest";
import { nameOf, Picture } from "./eye.ts";
import { openPage } from "./page.ts";

openPage({ width: 100, height: 100, isTouched: false });

const box = (name: string, size: number, x: number, z: number) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size, size, size), new THREE.MeshStandardMaterial());
  mesh.position.set(x, 0, z);
  mesh.name = name;
  return mesh;
};
const pictureOf = (...things: THREE.Object3D[]) => {
  const scene = new THREE.Scene().add(...things);
  scene.updateMatrixWorld();
  return new Picture(scene, new THREE.PerspectiveCamera(90, 1, 0.1, 100), { height: 96 });
};

test("the nearest solid thing is seen, as large as geometry says, and what is see-through hides nothing", () => {
  const glass = box("glass", 1, 0, -1.5);
  glass.material = new THREE.MeshStandardMaterial({ transparent: true });
  // Its front is 4 m away and 2 m wide, in a view that is 8 m wide there: a quarter of it, both ways.
  const picture = pictureOf(box("behind", 20, 0, -30), box("before", 2, 0, -5), glass);
  const before = picture.at(48, 48)!;
  expect({ middle: nameOf(before.mesh), metres: before.metres.toFixed(2), corner: picture.at(40, 40)!.mesh.name, edge: picture.at(1, 1), share: picture.shareOf(({ name }) => name === "before") }).toEqual({ middle: "before", metres: "4.00", corner: "before", edge: null, share: 0.25 * 0.25 });
});

test("words are as large as they look, and are hidden by what stands before them", () => {
  const sheet = document.createElement("canvas");
  Object.assign(sheet, { width: 200, height: 100 });
  const pen = sheet.getContext("2d")!;
  pen.fillStyle = "#ffffff";
  pen.fillRect(0, 0, 200, 100);
  Object.assign(pen, { fillStyle: "#000000", font: '400 50px "Patrick Hand"', textAlign: "center", textBaseline: "middle" });
  pen.fillText("HELLO", 100, 50);
  const paper = new THREE.Mesh(new THREE.PlaneGeometry(4, 2), new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(sheet) }));
  paper.position.z = -5;
  const [open] = pictureOf(paper).letterings;
  // The left half of the paper, and a little more, is behind it.
  const [hidden] = pictureOf(paper, box("in the way", 2, -0.9, -3)).letterings;
  // Letters half as high as a sheet of 2 m, 5 m away: a tenth of the picture.
  expect({ text: open!.text, high: Math.round(open!.high), at: open!.at, share: open!.share, facing: open!.facing.toFixed(2), ground: open!.ground, hidden: hidden!.share }).toEqual({ text: "HELLO", high: 10, at: { x: 48, y: 48 }, share: 1, facing: "1.00", ground: "#ffffff", hidden: 0.4 });
});
