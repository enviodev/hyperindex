import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import { plateTexture } from "../engine/text.ts";
import type { Place, Services } from "../services.ts";
import { loadSky, loadSurface, place } from "../world/assets.ts";
import { hallLamps } from "../world/hall-light.ts";
import { besideTheLine, drift, snowField } from "../world/snow.ts";
import { archPath, beam, hallGeometry, floorGeometry, railsGeometry, sleepersGeometry } from "../world/surfaces.ts";

const FLAKES = 1400;

/** Where the game begins: a hole in a hillside, a lamp, and a sign. */
export class Mouth implements Place {
  readonly scene = new THREE.Scene();
  private readonly services: Services;
  private readonly lamp = new THREE.Group();
  private readonly flakes: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private time = 0;
  private entering = 0;
  private readonly look = { yaw: 0, pitch: 0 };
  private entered: (() => void) | null = null;

  static async load(services: Services): Promise<Mouth> {
    const [snow, rock, metal, planks, gravel, sky, lamp, sweep, boots, sign] = await Promise.all([
      loadSurface("snow_02"), loadSurface("dark_rock_02"), loadSurface("rusty_metal_04"), loadSurface("weathered_planks"), loadSurface("gravel_floor_02"),
      loadSky("snowy_hillside"), place("hanging_industrial_lamp", { scale: 1.1 }), place("wooden_crate_01", { height: 0.62 }), place("rubber_boots", { scale: 1.2 }), place("garden_gnome", { height: 0.42 }),
    ]);
    return new Mouth(services, { snow, rock, metal, planks, gravel }, sky, { lamp, crate: sweep, boots, gnome: sign });
  }

  private constructor(services: Services, materials: Record<"snow" | "rock" | "metal" | "planks" | "gravel", THREE.MeshStandardMaterial>, sky: THREE.Texture, models: Record<"lamp" | "crate" | "boots" | "gnome", THREE.Group>) {
    this.services = services;
    const { scene } = this;
    const { snow, rock, metal, planks, gravel } = materials;
    hallLamps.on = false;
    scene.background = sky;
    scene.backgroundIntensity = 0.075;
    scene.backgroundRotation.y = 2.6;
    scene.environment = sky;
    scene.environmentIntensity = 0.05;
    scene.fog = new THREE.FogExp2("#0b1018", 0.016);
    const solid = (geometry: THREE.BufferGeometry, material: THREE.Material) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = mesh.receiveShadow = true;
      scene.add(mesh);
      return mesh;
    };
    const moon = new THREE.DirectionalLight("#9db8e8", 0.55);
    moon.position.set(-16, 20, 18);
    moon.castShadow = true;
    moon.shadow.mapSize.setScalar(services.gfx.shadowSize);
    Object.assign(moon.shadow.camera, { left: -20, right: 20, top: 18, bottom: -12, near: 1, far: 70 });
    moon.shadow.normalBias = 0.05;
    scene.add(moon);

    const cliff = (x: number) => 5.7 + Math.sin(x * 0.42) * 0.5 + Math.sin(x * 1.3 + 2) * 0.22 + smoothstep(5, 26, Math.abs(x)) * 6;
    scene.add(
      snowField(snow, { x: 0, z: 24, width: 120, depth: 49, step: 0.55 }, (x, z) => besideTheLine(x, z, 1.9) + smoothstep(3, 0, z) * smoothstep(3.6, 7, Math.abs(x)) * 2.1),
      snowField(snow, { x: 0, z: -39, width: 170, depth: 78.6, step: 1.1 }, (x, z) => cliff(x) + 0.1 + smoothstep(0, -60, z) * 26 + drift(x, z) * 0.9 * smoothstep(0, -6, z)),
    );
    const face = new THREE.Shape();
    face.moveTo(-60, -1);
    for (let x = -60; x <= 60; x += 0.8) face.lineTo(x, cliff(x) + 0.25);
    face.lineTo(60, -1);
    face.holes.push(archPath(0, 0.97));
    const geometry = new THREE.ShapeGeometry(face);
    const uv = geometry.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 3.4, uv.getY(i) / 3.4);
    solid(geometry, rock);
    solid(hallGeometry(0.12), rock);
    solid(floorGeometry(0.07), gravel);
    const back = solid(new THREE.ShapeGeometry(new THREE.Shape(archPath(0, 1.1).getPoints())), new THREE.MeshBasicMaterial({ color: "#000" }));
    back.position.z = -12.6;
    for (const z of [0, 13, 26]) {
      const track = new THREE.Group();
      track.add(new THREE.Mesh(railsGeometry(), metal), new THREE.Mesh(sleepersGeometry(), planks));
      for (const child of track.children) child.receiveShadow = child.castShadow = true;
      track.position.z = z;
      scene.add(track);
    }
    solid(
      mergeGeometries([
        beam(0.34, 3.7, 0.36, -2.55, 1.85, 0.24), beam(0.34, 3.7, 0.36, 2.55, 1.85, 0.24), beam(6.1, 0.4, 0.4, 0, 3.85, 0.26),
        beam(0.22, 1.5, 0.2, -1.95, 3.2, 0.24).rotateZ(0), beam(5.4, 0.86, 0.09, 0, 4.72, 0.4), beam(0.16, 1.4, 0.16, -2, 4.55, 0.3), beam(0.16, 1.4, 0.16, 2, 4.55, 0.3),
      ]),
      planks,
    );
    const lettering = (lines: Parameters<typeof plateTexture>[0], width: number, height: number, x: number, y: number, z: number, look: Parameters<typeof plateTexture>[3], tilt = 0) => {
      const map = plateTexture(lines, 1024, Math.round((1024 * height) / width), look, Math.abs(x) + y);
      const plate = solid(new THREE.PlaneGeometry(width, height), new THREE.MeshStandardMaterial({ map, roughness: 0.5 }));
      plate.position.set(x, y, z);
      plate.rotation.z = tilt;
    };
    const enamel = { background: "#17352c", ink: "#ece5cf", border: "#ece5cf", wear: 1 };
    lettering([{ text: "PROBABLY NOTHING", size: 118 }], 5, 0.68, 0, 4.72, 0.45, { ...enamel, wear: 0.8 });
    lettering([{ text: "PUBLIC LEDGER", size: 110 }, { text: "Mind your head. Do your own research.", size: 58, weight: 500 }], 1.5, 0.4, -4.1, 2.1, 0.12, { background: "#ddd6c2", ink: "#1f1c18", border: "#1f1c18", wear: 1 }, 0.03);
    lettering([{ text: "CLICK THE LAMP", size: 118 }, { text: "TO COME IN OUT OF THE COLD", size: 60, weight: 500 }], 1.1, 0.32, 4, 2.15, 0.12, { background: "#8d1f16", ink: "#f1e6cf", border: "#f1e6cf", wear: 0.8 }, -0.02);

    models.crate.position.set(3.75, 0.14, 1.2);
    models.crate.rotation.y = 0.5;
    models.gnome.position.set(3.7, 0.76, 1.2);
    models.gnome.rotation.y = -0.4;
    models.boots.position.set(-3, 0.12, 1);
    models.boots.rotation.y = 0.4;
    scene.add(models.crate, models.gnome, models.boots);

    const top = new THREE.Box3().setFromObject(models.lamp).max.y;
    models.lamp.position.y = -top;
    this.lamp.add(models.lamp);
    this.lamp.position.set(0, 3.66, 0.3);
    scene.add(this.lamp);
    const light = new THREE.SpotLight("#ffc070", 210, 26, 1.18, 0.8, 2);
    light.position.set(0, -top * 0.8, 0.1);
    light.target.position.set(0, -4, 1.2);
    light.castShadow = true;
    light.shadow.mapSize.setScalar(services.gfx.shadowSize);
    light.shadow.camera.near = 0.35;
    light.shadow.normalBias = 0.03;
    this.lamp.add(light, light.target);
    const spill = new THREE.PointLight("#ffbf78", 7, 9, 2);
    spill.position.set(0, 4.6, 2.2);
    scene.add(spill);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.07, 16, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 5.6, 2.6) }));
    bulb.position.set(0, -top * 0.86, 0);
    this.lamp.add(bulb);

    const seeds = new Float32Array(FLAKES * 3).map(() => Math.random());
    this.flakes = new THREE.Points(
      new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(seeds, 3)),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { uTime: { value: 0 }, uScale: { value: 700 }, uLamp: { value: new THREE.Vector3(0, 3.1, 0.6) } },
        vertexShader: /* glsl */ `
          uniform float uTime, uScale; uniform vec3 uLamp; varying vec3 vLight;
          void main() {
            vec3 p = vec3((position.x - 0.5) * 26.0, 0.0, position.z * 24.0 + 0.4);
            p.y = mod(position.y * 11.0 - uTime * (0.45 + position.x * 0.4), 11.0);
            p.x += sin(uTime * 0.6 + position.z * 40.0) * 0.5 + uTime * 0.12 - floor((uTime * 0.12 + p.x) / 26.0 + 0.5) * 26.0;
            vec4 view = viewMatrix * vec4(p, 1.0);
            float d = distance(p, uLamp);
            vLight = vec3(0.10, 0.13, 0.19) + vec3(1.0, 0.7, 0.4) * 5.0 / (1.0 + d * d);
            gl_Position = projectionMatrix * view;
            gl_PointSize = clamp(uScale * 0.032 / max(0.4, -view.z), 1.0, 14.0);
          }
        `,
        fragmentShader: /* glsl */ `varying vec3 vLight; void main() { float r = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(vLight, smoothstep(1.0, 0.2, r) * 0.7); }`,
      }),
    );
    this.flakes.frustumCulled = false;
    scene.add(this.flakes);
    services.gfx.camera.fov = 48;
    services.gfx.camera.updateProjectionMatrix();
    services.gfx.grey = 0;
    services.audio.setSpace(0.1);
    services.audio.setWind(0.16);
  }

  /** Resolves once the player has walked in. */
  enter(): Promise<void> {
    return new Promise((done) => (this.entered = done));
  }

  update(dt: number): void {
    const { gfx, input, audio } = this.services;
    this.time += dt;
    this.lamp.rotation.set(Math.sin(this.time * 1.1) * 0.03, 0, Math.sin(this.time * 0.83 + 1) * 0.055);
    const uniforms = this.flakes.material.uniforms;
    uniforms["uTime"]!.value = this.time;
    uniforms["uScale"]!.value = gfx.renderer.domElement.height;
    if ((input.justPressed("press") || input.justPressed("fast") || input.justPressed("skip")) && this.entering === 0 && this.entered) {
      this.entering = 0.001;
      audio.confirm();
      void gfx.fadeTo(0, 2.6).then(() => this.entered?.());
    }
    if (this.entering > 0) this.entering += dt;
    const walk = smoothstep(0, 3, this.entering);
    this.look.yaw = approach(this.look.yaw, -input.aim.x * 0.12, 2, dt);
    this.look.pitch = approach(this.look.pitch, input.aim.y * 0.06, 2, dt);
    const { camera } = gfx;
    const narrow = clamp(1.4 / camera.aspect, 1, 2.1);
    const step = gfx.reducedMotion ? 0 : Math.abs(Math.sin(this.entering * 4.6)) * 0.035 * (walk > 0 ? 1 : 0);
    camera.position.set(1.1 * (1 - walk) + Math.sin(this.time * 0.21) * 0.06, 1.72 + step, (10.6 - walk * 7.4) * narrow);
    camera.rotation.set(0.1 + this.look.pitch - walk * 0.1, 0.09 * (1 - walk) + this.look.yaw, 0, "YXZ");
    camera.updateMatrixWorld();
  }
  dispose(): void {
    this.flakes.geometry.dispose();
    this.flakes.material.dispose();
  }
}
