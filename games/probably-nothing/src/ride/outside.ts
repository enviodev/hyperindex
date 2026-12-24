import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import { FONTS, plateTexture, type TextLine } from "../engine/text.ts";
import { MORNING } from "../story/script.ts";
import { loadSky, loadSurface } from "../world/assets.ts";
import { hallLamps, HALL_LENGTH } from "../world/hall-light.ts";
import { besideTheLine, drift, snowField } from "../world/snow.ts";
import { beam, railsGeometry, sleepersGeometry } from "../world/surfaces.ts";
import type { Ending } from "./endings.ts";
import type { Ride } from "./ride.ts";
import { otherColor } from "./visitors.ts";

const wait = (seconds: number) => new Promise<void>((done) => setTimeout(done, seconds * 1000));
/** How far out of the mine the line goes. */
const OUT = 40;
const FOG_INSIDE = new THREE.Color("#050608");
const FOG_OUTSIDE = new THREE.Color("#a9a3ae");

const solid = (geometry: THREE.BufferGeometry, material: THREE.Material) => {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
};

const typed = (text: string, size = 31, weight = 400): TextLine => ({ text, size, weight, font: FONTS.typed });
/** Three sheets on a board by the line. */
const NOTICES: TextLine[][] = [
  [
    typed("WHAT WAS REAL", 50, 700),
    typed(" "),
    typed("Every hall number, date and hash."),
    typed("Every tag on every shelf."),
    typed("The graffiti. The price of gas."),
    typed("The dollar that wasn't, sale by sale."),
    typed("The withdrawals, and when they stopped."),
    typed("The base fee going to eight thousand."),
    typed("The fork. The cats. The yam."),
    typed(" "),
    typed("Read from the chain with HyperSync."),
    typed("Counted by indexers built with Envio."),
    typed("You made some of them. They work."),
  ],
  [
    typed("WHAT WE MADE UP", 50, 700),
    typed(" "),
    typed("The mine. The snow. GM-9. The year."),
    typed("Delegate Quorum. So far."),
    typed("Nobody has read those letters. Yet."),
    typed("The locks are being changed. Slowly."),
    typed(" "),
    typed("Ines and Lucía are invented."),
    typed("The Tuesdays are not. People send"),
    typed("money home like that every week."),
    typed(" "),
    typed("They are why it's worth"),
    typed("doing properly.", 31, 700),
  ],
  [
    typed("BEFORE YOU GO", 50, 700),
    typed(" "),
    typed("The twelve words are a real phrase"),
    typed("and everybody has them. NEVER send"),
    typed("anything to that wallet.", 31, 700),
    typed(" "),
    typed("Never type yours into any window"),
    typed("that will ask you first."),
    typed(" "),
    typed("The ledger's public. Go and read it."),
    typed("envio.dev", 40, 700),
    typed(" "),
    typed("SPACE takes you back in by the stove."),
  ],
];

/** The way out, some while after sunrise was due. */
export class Outside implements Ending {
  readonly stopShort = -(OUT - 13);
  private readonly sun = new THREE.DirectionalLight("#ffc890", 0);
  private readonly fill = new THREE.HemisphereLight("#8fb2e6", "#b9a8a0", 0);
  private readonly sky: THREE.DataTexture;
  private readonly materials: Record<"snow" | "rock" | "metal" | "planks", THREE.MeshStandardMaterial>;
  private out = 0;
  private home: (() => void) | null = null;

  static async load(): Promise<Outside> {
    const [snow, rock, metal, planks, sky] = await Promise.all([loadSurface("snow_02"), loadSurface("dark_rock_02"), loadSurface("rusty_metal_04"), loadSurface("weathered_planks"), loadSky("qwantani_moonrise_puresky")]);
    return new Outside({ snow, rock, metal, planks }, sky);
  }
  private constructor(materials: Record<"snow" | "rock" | "metal" | "planks", THREE.MeshStandardMaterial>, sky: THREE.DataTexture) {
    this.materials = materials;
    this.sky = sky;
  }

  start(ride: Ride): void {
    const { scene, tunnel } = ride;
    const mouth = tunnel.endZ;
    const { snow, metal, planks } = this.materials;
    scene.background = this.sky;
    // Turned so the sun comes up at the end of the line.
    scene.backgroundRotation.y = scene.environmentRotation.y = SUN_AHEAD;
    this.sun.position.set(-9, 13, mouth - OUT - 40);
    this.sun.target.position.set(0, 0, mouth - OUT + 14);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.setScalar(2048);
    Object.assign(this.sun.shadow.camera, { left: -26, right: 26, top: 20, bottom: -14, near: 1, far: 110 });
    this.sun.shadow.normalBias = 0.05;
    scene.add(this.sun, this.sun.target, this.fill);

    scene.add(
      snowField(snow, { x: 0, z: mouth - 62, width: 190, depth: 128, step: 0.85 }, (x, z) => {
        const shore = smoothstep(mouth - 92, mouth - 122, z) * 5;
        const line = z > mouth - OUT - 5 ? besideTheLine(x, z) : drift(x, z) * 0.8 * smoothstep(0, 9, mouth - OUT - 5 - z) + besideTheLine(x, z) * (1 - smoothstep(0, 9, mouth - OUT - 5 - z));
        const cliffs = smoothstep(26, 90, Math.abs(x)) ** 2 * 17 * smoothstep(mouth - 118, mouth - 60, z);
        return line + cliffs - shore - 0.03;
      }),
    );
    for (let i = 0; i * HALL_LENGTH < OUT; i++) {
      const track = new THREE.Group();
      track.add(solid(railsGeometry(), metal), solid(sleepersGeometry(), planks));
      track.position.z = mouth - i * HALL_LENGTH;
      scene.add(track);
    }
    const stop = mouth - OUT;
    scene.add(solid(mergeGeometries([beam(1.9, 0.3, 0.3, 0, 0.86, stop), beam(0.24, 1.2, 0.24, -0.6, 0.5, stop - 0.1), beam(0.24, 1.2, 0.24, 0.6, 0.5, stop - 0.1)]), planks));

    const brass = plateTexture(
      [
        { text: "IT IS THE YEAR 2140.", size: 62 },
        { text: "The last bitcoin has been mined. It was a Tuesday. We checked.", size: 37, weight: 500 },
        { text: "What people chose to share is in here:", size: 37, weight: 500 },
        { text: "deeds, weddings, weather, the recipe for bread.", size: 37, weight: 500 },
        { text: "Nobody owns it. You don't have to ask.", size: 37, weight: 500 },
        { text: "Anybody can read it.", size: 62 },
      ],
      1024,
      500,
      { background: "#c9a25a", ink: "#241806", border: "#3b290c", wear: 0.12 },
    );
    const plaque = new THREE.Group();
    const face = solid(new THREE.PlaneGeometry(2, 0.977), new THREE.MeshStandardMaterial({ map: brass, metalness: 0.35, roughness: 0.42, envMapIntensity: 0.7, emissiveMap: brass, emissive: "#ffffff", emissiveIntensity: 0.14 }));
    face.position.set(0, 1.6, 0.05);
    plaque.add(face, solid(mergeGeometries([beam(2.12, 1.1, 0.07, 0, 1.6, 0), beam(0.14, 2.3, 0.14, -0.8, 1.05, -0.08), beam(0.14, 2.3, 0.14, 0.8, 1.05, -0.08)]), planks));
    plaque.position.set(-2.75, 0.1, stop + 7.4);
    plaque.rotation.y = 0.5;
    scene.add(plaque);

    const board = new THREE.Group();
    board.add(solid(mergeGeometries([beam(2.9, 1.4, 0.06, 0, 1.6, 0), beam(3.1, 0.1, 0.24, 0, 2.36, 0.04), beam(0.14, 2.6, 0.14, -1.25, 1.1, -0.1), beam(0.14, 2.6, 0.14, 1.25, 1.1, -0.1)]), planks));
    for (const [i, lines] of NOTICES.entries()) {
      const map = plateTexture(lines, 700, 940, { background: "#e8e0cb", ink: "#1f1a14", align: "left", wear: 0.12 }, i + 4);
      const sheet = solid(new THREE.PlaneGeometry(0.84, 1.128), new THREE.MeshStandardMaterial({ map, roughness: 0.9, emissiveMap: map, emissive: "#ffffff", emissiveIntensity: 0.24 }));
      sheet.position.set((i - 1) * 0.93, 1.61 + (i === 1 ? 0.02 : -0.01), 0.04);
      sheet.rotation.z = (i - 1) * -0.012;
      board.add(sheet);
    }
    board.position.set(2.95, 0.1, stop + 7.2);
    board.rotation.y = -0.55;
    scene.add(board);

    // A lamp for each of the people who came down. They were left on.
    const bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.075, 14, 10), new THREE.MeshBasicMaterial(), 26);
    const posts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 26; i++) {
      const side = i % 2 ? 1 : -1;
      const row = Math.floor(i / 2);
      const x = side * (2.25 + (row % 3) * 0.5 + (row > 6 ? 1.6 : 0));
      const z = mouth - 3 - row * 3.1 - (i % 2) * 0.8;
      const y = besideTheLine(x, z) + 0.85 + (i % 4) * 0.13;
      bulbs.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, y, z));
      bulbs.setColorAt(i, new THREE.Color(otherColor(i)).multiplyScalar(3.4));
      posts.push(beam(0.05, 1.3, 0.05, x, y - 0.72, z));
      if (i % 5 === 1) {
        const glow = new THREE.PointLight(otherColor(i), 1.3, 5, 2);
        glow.position.set(x, y, z);
        scene.add(glow);
      }
    }
    scene.add(bulbs, solid(mergeGeometries(posts), planks));
  }

  update(ride: Ride, dt: number): void {
    const { gfx, audio, input } = ride.services;
    const { scene } = ride;
    const after = ride.tunnel.endZ - ride.z;
    this.out = smoothstep(-34, 6, after);
    this.sun.intensity = 4.6 * smoothstep(-26, 2, after);
    this.fill.intensity = 1.15 * smoothstep(-14, 6, after);
    const fog = scene.fog as THREE.FogExp2;
    fog.color.lerpColors(FOG_INSIDE, FOG_OUTSIDE, smoothstep(-6, 5, after));
    fog.density = 0.012 - 0.0075 * smoothstep(-6, 5, after);
    if (after > 0 && scene.environment !== this.sky) scene.environment = this.sky;
    scene.environmentIntensity = after > 0 ? 0.7 * smoothstep(0, 5, after) : 0.16 * (1 - smoothstep(-12, 0, after));
    // Eyes take a moment, coming up.
    gfx.exposure = 1 - 0.12 * smoothstep(-2, 10, after) + 0.5 * smoothstep(-20, -2, after) * (1 - smoothstep(-2, 9, after));
    audio.setSpace(1 - this.out);
    audio.setWind(0.05 + 0.1 * smoothstep(-8, 4, after));
    ride.cart.power = approach(ride.cart.power, 1 - smoothstep(-6, 3, after), 8, dt);
    ride.headroom = clamp(after / 8, 0, 1);
    if (this.home && input.justPressed("fast")) this.home();
  }

  async arrive(ride: Ride): Promise<void> {
    const { talk, audio } = ride.services;
    while (talk.busy) await wait(0.2);
    await wait(2.6);
    await talk.say(MORNING.outside);
    await wait(1.8);
    ride.glanceAt = new THREE.Vector3(-2.75, 1.6, ride.tunnel.endZ - OUT + 7.4);
    await wait(1);
    await talk.say(MORNING.plaque);
    ride.glanceAt = null;
    await wait(2.6);
    await talk.say(MORNING.last);
    await wait(1.6);
    await talk.say(MORNING.reply);
    audio.confirm();
    await wait(2);
    ride.glanceAt = new THREE.Vector3(2.95, 1.55, ride.tunnel.endZ - OUT + 7.2);
    await wait(4);
    ride.glanceAt = null;
    await new Promise<void>((done) => {
      this.home = done;
      if (ride.services.save.data.finished === false) ride.services.save.data.finished = true;
      ride.services.save.write();
    });
  }
  dispose(): void {
    hallLamps.on = false;
  }
}
/** Turns the sky so that its sun is straight ahead and a little to the left. */
const SUN_AHEAD = 2.35;
