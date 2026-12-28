// The view comes closer to what somebody looks at, and never takes it away from under the pointer.
import * as THREE from "three";
import { expect, test } from "vitest";
import { Closer, type Frame, frameOf } from "../src/engine/closer.ts";

const PAPER = new THREE.Box3(new THREE.Vector3(0.4, 1.4, -2), new THREE.Vector3(0.62, 1.62, -1.99));

class Room {
  readonly closer = new Closer();
  readonly camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.1, 50);
  pointer = { x: 0.16, y: 0.02 };
  /** As much as the place under the pointer has moved away from it, at most, in halves of the picture. */
  slipped = 0;
  constructor() {
    this.look();
  }
  private look(): void {
    this.camera.position.set(0, 1.5, 0.95);
    this.camera.quaternion.identity();
    this.camera.fov = 62;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }
  get frame(): Frame {
    this.camera.updateMatrixWorld();
    return frameOf("paper", PAPER, this.camera)!;
  }
  live(seconds: number, { isCut = false } = {}): number {
    for (let left = seconds; left > 0; left -= 1 / 60) {
      const { frame, pointer } = this;
      const isOn = pointer.x > frame.left && pointer.x < frame.right && pointer.y > frame.bottom && pointer.y < frame.top;
      this.closer.update(1 / 60, { pointer, aspect: 16 / 9, under: isOn ? frame : null, find: () => frame, isFree: true, isCut });
      this.look();
      const place = new THREE.Vector3(pointer.x, pointer.y, 0.5).unproject(this.camera);
      this.closer.apply(this.camera);
      this.camera.updateMatrixWorld();
      place.project(this.camera);
      if (!this.closer.isPinned) this.slipped = Math.max(this.slipped, Math.hypot(place.x - pointer.x, place.y - pointer.y));
    }
    const { left, right, bottom, top } = this.frame;
    return Math.round(Math.max((right - left) / 2, (top - bottom) / 2) * 100) / 100;
  }
}

test("a pointer that rests on a paper has it come closer, keeps its place on it, and gets the room back when it goes", () => {
  const room = new Room();
  const [atFirst, atOnce, close] = [room.live(0.1), room.live(0.3), room.live(4)];
  room.pointer = { x: -0.5, y: 0 };
  const gone = room.live(4);
  expect({ atFirst, atOnce, isLarge: close > 0.25, gone, hasSlipped: room.slipped > 0.001 }).toEqual({ atFirst: 0.06, atOnce: 0.06, isLarge: true, gone: 0.06, hasSlipped: false });
});

test("a press brings it into the middle until the next one, and that one isn't undone by a pointer that still lies there", () => {
  const room = new Room();
  room.live(0.1);
  room.closer.pinTo("paper");
  room.live(4);
  const { left, right, bottom, top } = room.frame;
  room.closer.unpin();
  expect({ middle: [left + right, bottom + top].map((at) => Math.abs(at) < 0.02), after: room.live(5) }).toEqual({ middle: [true, true], after: 0.06 });
});

test("with less motion nothing moves by itself, and a press cuts to it", () => {
  const room = new Room();
  const resting = room.live(3, { isCut: true });
  room.closer.pinTo("paper");
  expect({ resting, isClose: room.live(0.1, { isCut: true }) > 0.25 }).toEqual({ resting: 0.06, isClose: true });
});

test("a finger that stays on something with words brings all of the words as close as they fit, and on anything else everything a little", () => {
  const widthOf = (on: "words" | "nothing") => {
    const room = new Room();
    for (let i = 0; i < 300; i++) {
      room.closer.update(1 / 60, { pointer: room.pointer, aspect: 16 / 9, under: null, find: () => null, isFree: false, isHeld: true, words: on === "words" ? room.frame : null, isCut: false });
      room.camera.quaternion.identity();
      room.camera.fov = 62;
      room.camera.updateProjectionMatrix();
      room.closer.apply(room.camera);
    }
    const { left, right } = room.frame;
    return Math.round((right - left) * 100) / 100;
  };
  expect({ words: widthOf("words"), nothing: widthOf("nothing") }).toEqual({ words: 0.62, nothing: 0.14 });
});

test("words at the edge of the picture come into it whole, although the finger stays at the edge", () => {
  const room = new Room();
  room.pointer = { x: 0.86, y: 0 };
  const paper = new THREE.Box3(new THREE.Vector3(2.4, 1.4, -2), new THREE.Vector3(3.1, 1.62, -1.99));
  for (let i = 0; i < 300; i++) {
    room.camera.updateMatrixWorld();
    room.closer.update(1 / 60, { pointer: room.pointer, aspect: 16 / 9, under: null, find: () => null, isFree: false, isHeld: true, words: frameOf("words", paper, room.camera), isCut: false });
    room.camera.quaternion.identity();
    room.camera.fov = 62;
    room.camera.updateProjectionMatrix();
    room.closer.apply(room.camera);
  }
  room.camera.updateMatrixWorld();
  const { left, right } = frameOf("words", paper, room.camera)!;
  expect({ isWhole: left > -1 && right < 1, isLarge: right - left > 0.3 }).toEqual({ isWhole: true, isLarge: true });
});
