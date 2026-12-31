import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { isStill } from "../settings.ts";

/** Mostly paint: bare metal shows only what is around it, and that is the dark. */
const painted = (color: string) => new THREE.MeshStandardMaterial({ color, metalness: 0.25, roughness: 0.35, emissive: color, emissiveIntensity: 0 });
/** How brightly it shines by itself when it is wide awake. */
const SHINES = 0.32;
/** What it shines by while it has nothing to do, and once somebody has called. */
const LIGHT = { waits: new THREE.Color("#ffcf7d"), helps: new THREE.Color("#ffb21f") };
/** How much more of it there is then. */
const GLADLY = 0.4;

/**
 * A dilution refrigerator, the gold chandelier a superconducting quantum computer hangs from: plates
 * getting smaller and colder on the way down, rods, coils of cable, and a can at the bottom.
 */
export class Machine {
  readonly group = new THREE.Group();
  private readonly gold = painted("#d9a441");
  private readonly copper = painted("#b5653a");
  private readonly steel = painted("#9aa0a3");
  private readonly glow: THREE.PointLight;
  private time = 0;
  /** 0 to 1. */
  awake = 0;
  /** 0 to 1: how glad it is of something to do. */
  warmth = 0;

  constructor() {
    this.group.name = "the machine";
    const { gold, copper, steel } = this;
    const add = (parts: THREE.BufferGeometry[], material: THREE.Material) => {
      const mesh = new THREE.Mesh(mergeGeometries(parts), material);
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
    };
    const levels = [
      { y: 0, r: 1.02 }, { y: -0.52, r: 0.92 }, { y: -0.98, r: 0.8 }, { y: -1.4, r: 0.68 }, { y: -1.78, r: 0.56 }, { y: -2.12, r: 0.44 },
    ];
    const plates: THREE.BufferGeometry[] = [];
    const rods: THREE.BufferGeometry[] = [];
    const wires: THREE.BufferGeometry[] = [];
    for (const [i, { y, r }] of levels.entries()) {
      plates.push(new THREE.CylinderGeometry(r, r, 0.045, 56).translate(0, y, 0), new THREE.TorusGeometry(r, 0.018, 8, 56).rotateX(Math.PI / 2).translate(0, y, 0));
      for (let bolt = 0; bolt < 18; bolt++) {
        const angle = (bolt / 18) * Math.PI * 2;
        plates.push(new THREE.CylinderGeometry(0.014, 0.014, 0.075, 6).translate(Math.cos(angle) * r * 0.9, y, Math.sin(angle) * r * 0.9));
      }
      const next = levels[i + 1];
      if (!next) continue;
      const drop = y - next.y;
      for (let rod = 0; rod < 6; rod++) {
        const angle = (rod / 6) * Math.PI * 2 + i * 0.3;
        rods.push(new THREE.CylinderGeometry(0.02, 0.02, drop, 10).translate(Math.cos(angle) * next.r * 0.8, y - drop / 2, Math.sin(angle) * next.r * 0.8));
      }
      // The signal lines loop once between plates, so the cold can't pull them tight.
      for (let line = 0; line < 14; line++) {
        const angle = (line / 14) * Math.PI * 2 + i;
        const reach = next.r * (0.35 + (line % 3) * 0.12);
        const points = [0, 0.3, 0.5, 0.7, 1].map((t, k) => {
          const swell = k === 2 ? 0.13 : k === 1 || k === 3 ? 0.08 : 0;
          return new THREE.Vector3(Math.cos(angle + (k === 2 ? 0.2 : 0)) * (reach + swell), y - drop * t, Math.sin(angle + (k === 2 ? 0.2 : 0)) * (reach + swell));
        });
        wires.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 14, 0.0075, 5));
      }
    }
    for (let i = 0; i < 9; i++) wires.push(new THREE.TorusGeometry(0.15 + (i % 2) * 0.03, 0.011, 6, 30).rotateX(Math.PI / 2).translate(0.2, -0.62 - i * 0.032, 0.1));
    // One mesh for each metal: every other one would be another draw.
    add([...plates, new THREE.CylinderGeometry(0.21, 0.19, 0.5, 40).translate(0, -2.42, 0), new THREE.CylinderGeometry(0.06, 0.02, 0.16, 20).translate(0, -2.75, 0)], gold);
    add([...rods, new THREE.CylinderGeometry(0.16, 0.16, 1.4, 20).translate(0, 0.7, 0), new THREE.CylinderGeometry(0.05, 0.05, 1.4, 12).translate(0.45, 0.7, 0.2), new THREE.CylinderGeometry(0.05, 0.05, 1.4, 12).translate(-0.4, 0.7, -0.3)], steel);
    add(wires, copper);
    this.glow = new THREE.PointLight(LIGHT.waits, 0, 7, 2);
    this.glow.position.set(0, -1.6, 1.7);
    this.group.add(this.glow);
  }

  update(dt: number): void {
    this.time += dt;
    // Every second beat of the sound, which has 84 a minute, and never more than a swell. Where things shouldn't move, it holds its breath.
    const breath = isStill() ? 0.5 : 0.5 + 0.5 * Math.sin(this.time * (42 / 60) * Math.PI * 2);
    const gladly = 1 + this.warmth * GLADLY;
    this.glow.color.lerpColors(LIGHT.waits, LIGHT.helps, this.warmth);
    this.glow.intensity = this.awake * (3 + breath * 2.2) * gladly;
    for (const material of [this.gold, this.copper, this.steel]) material.emissiveIntensity = this.awake * SHINES * gladly;
    this.group.scale.y = 1 + breath * 0.004 * this.awake;
  }
}
