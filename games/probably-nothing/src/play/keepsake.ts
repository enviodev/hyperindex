import * as THREE from "three";
import type { ChapterId } from "../../shared/chapters.ts";
import { KEEPSAKES } from "../cabin/furniture.ts";
import type { GameAudio } from "../engine/audio.ts";
import { clamp } from "../engine/math.ts";
import type { Wagon } from "../world/wagon.ts";
import { scrap } from "../world/workshop.ts";

const HOP = { seconds: 0.9, height: 0.55 };
/** Metres in front of the wagon's middle where a job is done, and so where its keepsake comes from. */
const FROM = new THREE.Vector3(0.15, 1.45, -2.7);

/** Something small from a job, for whoever did any of it themselves. It rides home on the shelf at the side. */
export class Souvenir {
  private readonly object: THREE.Object3D;
  private readonly wagon: Wagon;
  private readonly sounds: Pick<GameAudio, "tock">;
  private since: number | null = null;

  static async load(chapter: ChapterId, wagon: Wagon, sounds: Souvenir["sounds"]): Promise<Souvenir | null> {
    const kind = KEEPSAKES[chapter];
    return kind ? new Souvenir(wagon, sounds, await kind.make()) : null;
  }
  private constructor(wagon: Wagon, sounds: Souvenir["sounds"], object: THREE.Object3D) {
    this.wagon = wagon;
    this.sounds = sounds;
    this.object = object;
    object.visible = false;
    wagon.body.add(object);
  }
  /** Hops aboard, once. */
  comeAboard(): void {
    this.since ??= 0;
    this.object.visible = true;
  }
  update(dt: number): void {
    if (this.since === null || this.since >= HOP.seconds) return;
    this.since += dt;
    const t = clamp(this.since / HOP.seconds, 0, 1);
    const { object } = this;
    object.position.lerpVectors(FROM, this.wagon.anchors.shelf.position, t).y += Math.sin(t * Math.PI) * HOP.height;
    object.rotation.set((1 - t) * 6, 0.5, 0);
    if (t === 1) this.sounds.tock(4);
  }
  dispose(): void {
    scrap(this.object);
  }
}
