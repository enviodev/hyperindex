import * as THREE from "three";
import { clamp, smoothstep } from "../engine/math.ts";
import type { Lamp } from "./lamp-code.ts";
import { Lantern, paperTag, tagLines, toyMaterial } from "./lantern.ts";
import type { Thing } from "./shelf.ts";

const SIZE = 0.3;
const OPENS_IN = 1.1;
const RISES_IN = 1.4;
const WAITS = 2.5;

/** Brown paper, red string, and light coming out at the corners. A friend's lamp is in it. */
export class Parcel {
  /** Stands on its own foot. */
  readonly group = new THREE.Group();
  readonly thing: Thing;
  onOpened: (() => void) | null = null;
  private readonly lantern: Lantern;
  private readonly flaps: THREE.Group[] = [];
  private readonly string = new THREE.Group();
  private readonly tag: THREE.Mesh;
  private readonly glow: THREE.MeshBasicMaterial;
  private time = 0;
  /** Seconds since the string was pressed. */
  private since: number | null = null;
  private hasTold = false;

  constructor(lamp: Lamp) {
    const paper = toyMaterial({ color: "#b98a52", roughness: 0.95, side: THREE.DoubleSide });
    const red = toyMaterial({ color: "#c0392b", roughness: 0.7 });
    const add = (geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };
    add(new THREE.BoxGeometry(SIZE, 0.008, SIZE), paper, this.group).position.y = 0.004;
    for (let i = 0; i < 4; i++) {
      const wall = new THREE.Group();
      wall.rotation.y = (i * Math.PI) / 2;
      const side = add(new THREE.PlaneGeometry(SIZE, SIZE * 0.8), paper, wall);
      side.position.set(0, SIZE * 0.4, SIZE / 2);
      const flap = new THREE.Group();
      flap.position.set(0, SIZE * 0.8, SIZE / 2);
      const lid = add(new THREE.PlaneGeometry(SIZE, SIZE / 2).rotateX(-Math.PI / 2), paper, flap);
      // One above the other, or they'd flicker.
      lid.position.set(0, i * 0.0012, -SIZE / 4);
      wall.add(flap);
      this.flaps.push(flap);
      this.group.add(wall);
    }
    for (const turn of [0, Math.PI / 2]) {
      const loop = add(new THREE.BoxGeometry(0.014, SIZE * 0.8 + 0.018, SIZE + 0.014), red, this.string);
      loop.position.y = SIZE * 0.4;
      loop.rotation.y = turn;
    }
    for (const side of [-1, 1]) {
      const bow = add(new THREE.TorusGeometry(0.035, 0.008, 8, 20), red, this.string);
      bow.position.set(side * 0.034, SIZE * 0.8 + 0.032, 0);
      bow.rotation.set(0.5, side * 0.4, side * 0.5);
    }
    this.group.add(this.string);
    this.lantern = new Lantern(lamp);
    this.lantern.group.position.y = 0.02;
    this.lantern.group.scale.setScalar(0.01);
    this.group.add(this.lantern.group);
    this.glow = new THREE.MeshBasicMaterial({ color: "#ffcf8a" });
    const inside = new THREE.Mesh(new THREE.BoxGeometry(SIZE * 0.92, SIZE * 0.7, SIZE * 0.92), this.glow);
    inside.position.y = SIZE * 0.36;
    this.string.add(inside);
    this.tag = paperTag(tagLines(lamp), 0.34);
    this.tag.position.set(0.03, SIZE * 0.44, SIZE / 2 + 0.03);
    this.tag.rotation.set(-0.1, 0.05, -0.06);
    this.group.add(this.tag);
    this.thing = { id: "parcel", object: this.string, radius: 0.24, isThere: () => this.since === null, press: () => void (this.since = 0) };
  }
  get isOpened(): boolean {
    return this.since !== null;
  }
  update(dt: number): void {
    this.time += dt;
    this.glow.color.set("#ffcf8a").multiplyScalar(0.75 + Math.sin(this.time * 2.1) * 0.2);
    if (this.since === null) {
      // Somebody ought to look at it.
      this.group.rotation.z = Math.sin(this.time * 21) * 0.02 * smoothstep(0.86, 1, Math.sin(this.time * 0.9));
      return;
    }
    this.since += dt;
    const open = smoothstep(0, 1, clamp(this.since / OPENS_IN, 0, 1));
    const risen = smoothstep(0, 1, clamp((this.since - OPENS_IN * 0.6) / RISES_IN, 0, 1));
    this.group.rotation.z = 0;
    this.string.visible = open < 0.12;
    this.string.scale.setScalar(1 + open);
    for (const flap of this.flaps) flap.rotation.x = open * 2.5;
    // It waits to be looked at, and then it is on the shelf instead.
    const gone = smoothstep(0, 1, clamp(this.since - OPENS_IN - RISES_IN - WAITS, 0, 1));
    this.lantern.group.visible = gone < 1;
    this.lantern.group.scale.setScalar((0.2 + risen * 1.05) * (1 - gone * 0.99));
    this.lantern.group.position.y = 0.02 + risen * (SIZE + 0.05) + Math.sin(this.time * 1.6) * 0.012 * risen;
    this.lantern.group.rotation.y = risen * 2.4;
    this.lantern.brighten(risen * (1 + Math.sin(this.time * 5) * 0.06));
    if (this.hasTold || gone < 1) return;
    this.hasTold = true;
    this.onOpened?.();
  }
  dispose(): void {
    this.lantern.dispose();
    this.group.traverse((node) => {
      if (node instanceof THREE.Mesh) node.geometry.dispose();
    });
  }
}
