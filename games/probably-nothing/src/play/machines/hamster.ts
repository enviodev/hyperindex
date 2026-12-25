import * as THREE from "three";
import { approach, clamp, smoothstep } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { cutOut, plain, put, Workbench } from "../../world/workshop.ts";

export const FUR = { back: "#dd9a4e", belly: "#fbf0d4", ear: "#c27f3f", nose: "#e98d86", ink: "#17120f" };
const DREAM_SECONDS = 2.6;
const LIES_DOWN_IN = 0.75;
/** Steps a second, at a full run. */
const STEPS = 3.4;

const ball = (radius: number, x: number, y: number, z: number, [wide, high, deep] = [1, 1, 1]) => put(plain(new THREE.SphereGeometry(radius, 20, 14).scale(wide!, high!, deep!), 0.2), x, y, z);

/** Its nose points along +x, and it stands on y = 0. Everything about it is round. Without a colour, its back has that of whoever draws it. */
export function addBody(bench: Workbench, fur?: string): Workbench {
  bench.add("felt", ball(0.07, -0.02, 0.078, 0, [1.25, 0.95, 0.95]), fur).add("felt", ball(0.056, 0.062, 0.093, 0, [1, 0.96, 0.98]), fur);
  bench.add("felt", ball(0.055, -0.012, 0.057, 0.022, [1.2, 0.85, 0.95]), FUR.belly).add("felt", ball(0.034, 0.083, 0.076, 0.022, [1, 0.8, 1]), FUR.belly);
  for (const side of [-1, 1]) bench.add("felt", ball(0.019, 0.046, 0.146, side * 0.034, [0.7, 1, 0.9]), FUR.ear);
  return bench.add("felt", ball(0.013, -0.108, 0.076, 0), FUR.belly).add("gloss", ball(0.009, 0.119, 0.092, 0), FUR.nose);
}
/** On both sides, so that it can be looked at from anywhere. */
export function addEyes(bench: Workbench, areOpen: boolean): Workbench {
  for (const side of [-1, 1]) {
    if (areOpen) bench.add("gloss", ball(0.0115, 0.085, 0.104, side * 0.046), FUR.ink);
    else bench.add("matt", put(plain(new THREE.TorusGeometry(0.012, 0.0032, 6, 14, Math.PI)), 0.085, 0.104, side * 0.05, { lean: Math.PI }), FUR.ink);
  }
  return bench;
}
const feet = (x: number) => new Workbench("hamster feet").add("felt", ball(0.018, 0, -0.012, 0.034, [1.5, 0.7, 1]), FUR.nose).add("felt", ball(0.018, 0, -0.012, -0.034, [1.5, 0.7, 1]), FUR.nose).glue().then((pair) => (pair.position.set(x, 0.022, 0), pair));
function letterZ(): THREE.BufferGeometry {
  const outline = [[-0.03, 0.036], [0.03, 0.036], [0.03, 0.02], [-0.006, -0.022], [0.03, -0.022], [0.03, -0.038], [-0.032, -0.038], [-0.032, -0.022], [0.004, 0.02], [-0.03, 0.02]];
  return cutOut(new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y))), 0.012, 0.002);
}

/** Runs for as long as it is wanted. Then it lies down, and it has never been so glad of anything. */
export class Hamster {
  readonly object = new THREE.Group();
  /** How hard it runs, 0 to 1. */
  pace = 1;
  private readonly lying = new THREE.Group();
  private readonly parts: { body: THREE.Group; open: THREE.Group; shut: THREE.Group; front: THREE.Group; back: THREE.Group; dream: THREE.Group };
  private asleepFor: number | null = null;
  private time: number;

  static async load(head = 0): Promise<Hamster> {
    const [main, open, shut, front, back, dream] = await Promise.all([addBody(new Workbench("hamster body"), FUR.back).glue(), addEyes(new Workbench("hamster eyes"), true).glue(), addEyes(new Workbench("hamster eyes shut"), false).glue(), feet(0.045), feet(-0.055), new Workbench("dream").add("paint", letterZ(), "#fff6dc", 0).glue()]);
    return new Hamster({ body: main, open, shut, front, back, dream }, head);
  }
  private constructor(parts: Hamster["parts"], head: number) {
    this.parts = parts;
    this.time = head;
    parts.shut.visible = parts.dream.visible = false;
    this.lying.add(parts.body, parts.open, parts.shut, parts.front, parts.back);
    this.object.add(this.lying, parts.dream);
    markMoving(this.object);
  }
  get isAsleep(): boolean {
    return this.asleepFor !== null;
  }
  sleep(): void {
    this.asleepFor ??= 0;
  }
  update(dt: number): void {
    const { lying, parts } = this;
    const { front, back, open, shut, dream } = parts;
    this.time += dt;
    if (this.asleepFor === null) {
      const phase = this.time * STEPS * Math.PI * 2;
      const { pace } = this;
      front.rotation.z = Math.sin(phase) * 0.75 * pace;
      back.rotation.z = Math.sin(phase + Math.PI * 0.8) * 0.75 * pace;
      lying.position.y = Math.abs(Math.sin(phase)) * 0.01 * pace;
      lying.rotation.z = Math.sin(phase + 0.6) * 0.05 * pace;
      return;
    }
    this.asleepFor += dt;
    // Down on its side with a bump, tummy to whoever is looking, and then only breath.
    const down = smoothstep(0, LIES_DOWN_IN, this.asleepFor);
    const bump = Math.sin(clamp((this.asleepFor - LIES_DOWN_IN * 0.72) / 0.3, 0, 1) * Math.PI);
    const breath = Math.sin((this.time * Math.PI * 2) / DREAM_SECONDS);
    lying.rotation.set(-0.75 * down, 0, approach(lying.rotation.z, 0, 8, dt));
    lying.position.y = 0.022 * down;
    lying.scale.set(1 + bump * 0.08, 1 - bump * 0.12 + breath * 0.035 * down, 1 + breath * 0.03 * down);
    for (const [pair, turn] of [[front, 0.5], [back, -0.5]] as const) pair.rotation.z = approach(pair.rotation.z, turn, 7, dt);
    shut.visible = down > 0.6;
    open.visible = !shut.visible;
    const part = ((this.asleepFor - LIES_DOWN_IN) / DREAM_SECONDS) % 1;
    dream.visible = this.asleepFor > LIES_DOWN_IN;
    dream.position.set(0.09 + Math.sin(part * 7) * 0.018, 0.14 + part * 0.2, 0.05);
    dream.scale.setScalar(Math.max(1e-3, Math.sin(clamp(part, 0, 1) * Math.PI)));
    // A letter still reads from left to right over somebody who is the other way round.
    dream.scale.x *= Math.sign(this.object.scale.x);
  }
}
