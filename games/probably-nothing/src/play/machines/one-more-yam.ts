import * as THREE from "three";
import { ONE_MORE } from "../../collapse/smash/smashes.ts";
import { clamp } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { scrap } from "../../world/workshop.ts";
import { yamShape } from "./yam-button.ts";

/** The only one of its colour, or nobody would know which it was. */
const SKIN = "#ff9fc4";
const SIZE = 2.7;
/** Along the tray, from its middle: where it lies, and where it goes over the lip. */
const TRAY = { x: -0.8, y: 0.24, from: -1.2, lip: 1.75 };

/** What a whole lorry has brought. */
export class OneMoreYam {
  readonly group = new THREE.Group();
  private readonly before = new THREE.Vector3();

  static load = async (): Promise<OneMoreYam> => new OneMoreYam(await yamShape(SKIN));
  private constructor(yam: THREE.Group) {
    this.group.add(yam);
    this.group.scale.setScalar(SIZE);
    this.group.visible = false;
    markMoving(this.group);
  }
  /** `tray` carries it until it is over the lip, and then it is on its way to `beside`. All of it is in line space. */
  show(moment: number, tray: THREE.Matrix4, beside: THREE.Vector3): void {
    const { group, before } = this;
    group.visible = moment >= 4;
    if (!group.visible) return;
    const rolls = clamp((moment - ONE_MORE.rolls) / (ONE_MORE.falls - ONE_MORE.rolls), 0, 1) ** 1.7;
    before.set(TRAY.x, TRAY.y, TRAY.from + (TRAY.lip - TRAY.from) * rolls).applyMatrix4(tray);
    const falls = clamp((moment - ONE_MORE.falls) / (ONE_MORE.lands - ONE_MORE.falls), 0, 1);
    group.position.set(THREE.MathUtils.lerp(before.x, beside.x, falls), before.y + (beside.y - before.y) * falls ** 2, THREE.MathUtils.lerp(before.z, beside.z, falls));
    const landed = clamp((moment - ONE_MORE.lands) / 0.4, 0, 1);
    const flat = Math.sin(landed * Math.PI) * 0.3 * (1 - landed);
    group.scale.set(1 + flat * 0.5, 1 - flat, 1 + flat * 0.5).multiplyScalar(SIZE);
    group.rotation.set((rolls + falls) * Math.PI * 2, -0.25, 0.1 * landed, "YZX");
  }
  dispose(): void {
    this.group.removeFromParent();
    scrap(this.group);
  }
}
