import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { approach, clamp } from "../engine/math.ts";
import { FONTS, plateTexture } from "../engine/text.ts";
import { loadSurface, place } from "./assets.ts";
import { Printer } from "./printer.ts";
import { Screen } from "./screen.ts";
import { beam, GAUGE, RAIL_TOP } from "./surfaces.ts";

const LAMP_COLOR = new THREE.Color("#fff0d6");
const LAMP_BRIGHTNESS = 900;
const HALF_ANGLE = 0.2;

/** The picture on its television. */
export const TUBE = { width: 0.262, height: 0.197 };

/** A dial with a needle. */
class Gauge {
  readonly group = new THREE.Group();
  private readonly needle: THREE.Mesh;
  private shown = 0;
  value = 0;
  constructor(label: string, low: string, high: string, brass: THREE.Material) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#e7dec6";
    context.fillRect(0, 0, 256, 256);
    context.strokeStyle = context.fillStyle = "#211c16";
    context.translate(128, 142);
    for (let i = 0; i <= 20; i++) {
      const angle = Math.PI * 1.2 - (i / 20) * Math.PI * 1.4;
      const long = i % 5 === 0;
      context.lineWidth = long ? 5 : 2;
      context.strokeStyle = i < 4 ? "#a3281c" : "#211c16";
      context.beginPath();
      context.moveTo(Math.cos(angle) * 96, -Math.sin(angle) * 96);
      context.lineTo(Math.cos(angle) * (long ? 74 : 84), -Math.sin(angle) * (long ? 74 : 84));
      context.stroke();
    }
    context.textAlign = "center";
    context.font = `600 25px ${FONTS.sign}`;
    context.fillText(label, 0, 46);
    context.font = `600 20px ${FONTS.sign}`;
    context.fillText(low, -66, 78);
    context.fillText(high, 66, 78);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    const face = new THREE.Mesh(new THREE.CircleGeometry(0.052, 32), new THREE.MeshStandardMaterial({ map, roughness: 0.6, emissiveMap: map, emissive: "#ffcf8c", emissiveIntensity: 0.32 }));
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.054, 0.006, 10, 36), brass);
    this.needle = new THREE.Mesh(new THREE.BoxGeometry(0.0022, 0.046, 0.002).translate(0, 0.017, 0), new THREE.MeshStandardMaterial({ color: "#7c1b12", roughness: 0.5 }));
    this.needle.position.set(0, -0.006, 0.005);
    const boss = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.006, 14).rotateX(Math.PI / 2), brass);
    boss.position.set(0, -0.006, 0.006);
    this.group.add(face, rim, this.needle, boss);
  }
  update(dt: number, tremble = 0): void {
    this.shown = approach(this.shown, this.value, 5, dt);
    this.needle.rotation.z = Math.PI * 0.7 - clamp(this.shown + (Math.random() - 0.5) * tremble, 0, 1) * Math.PI * 1.4;
  }
}

/** A small electric rail cart with a very good lamp. */
export class Cart {
  readonly group = new THREE.Group();
  /** What the driver sits in: sways a little, unlike the rails. */
  readonly body = new THREE.Group();
  readonly light: THREE.SpotLight;
  readonly screen = new Screen(640, 480, { ...TUBE, bulge: 0.018 });
  readonly printer: Printer;
  readonly charge: Gauge;
  readonly speed: Gauge;
  /** Where the radio's voices come from. */
  readonly radio = new THREE.Object3D();
  readonly eye = new THREE.Vector3(0, 1.72, 0.55);
  private readonly head = new THREE.Group();
  private readonly lampWorld = new THREE.Vector3();
  private readonly target = new THREE.Vector3(0, 1.4, -12);
  private readonly shaft: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly wheels: THREE.Mesh[] = [];
  private readonly lens: THREE.MeshBasicMaterial;
  private readonly tubeLight = new THREE.PointLight("#ffb055", 0.16, 1.6, 2);
  private time = 0;
  /** 0 to 1: how strong the lamp burns. */
  power = 1;
  private shownPower = 0;

  static async load(shadowSize: number): Promise<Cart> {
    const [metal, green, planks, searchlight, radio, television, toolbox] = await Promise.all([
      loadSurface("rusty_metal_04"),
      loadSurface("green_metal_rust"),
      loadSurface("weathered_planks"),
      place("portable_searchlight", { scale: 1.35 }),
      place("vintage_radio_transceiver", { scale: 1.15, only: (material) => material === "vintage_radio_transceiver" }),
      place("Television_01", { scale: 0.66 }),
      place("metal_toolbox", { scale: 0.8 }),
    ]);
    return new Cart(shadowSize, { metal, green, planks }, { searchlight, radio, television, toolbox });
  }

  private constructor(shadowSize: number, materials: Record<"metal" | "green" | "planks", THREE.MeshStandardMaterial>, models: Record<"searchlight" | "radio" | "television" | "toolbox", THREE.Group>) {
    const { metal, green, planks } = materials;
    const brass = new THREE.MeshStandardMaterial({ color: "#b08a4a", metalness: 1, roughness: 0.34 });
    const solid = (geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D = this.body) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };
    this.group.add(this.body);

    for (const z of [-0.62, 0.62]) {
      const parts: THREE.BufferGeometry[] = [new THREE.CylinderGeometry(0.03, 0.03, GAUGE + 0.2, 12).rotateZ(Math.PI / 2)];
      for (const side of [-1, 1]) {
        parts.push(new THREE.CylinderGeometry(0.17, 0.17, 0.07, 28).rotateZ(Math.PI / 2).translate((side * GAUGE) / 2, 0, 0));
        parts.push(new THREE.CylinderGeometry(0.205, 0.205, 0.02, 28).rotateZ(Math.PI / 2).translate(side * (GAUGE / 2 - 0.045), 0, 0));
        // Spokes, so it can be seen to turn.
        for (let i = 0; i < 5; i++) parts.push(new THREE.BoxGeometry(0.085, 0.27, 0.03).rotateX((i * Math.PI) / 5).translate((side * GAUGE) / 2, 0, 0));
      }
      const wheel = solid(mergeGeometries(parts.map((part) => part.toNonIndexed())), metal, this.group);
      wheel.position.set(0, RAIL_TOP + 0.17, z);
      this.wheels.push(wheel);
    }
    const y = 0.5;
    solid(mergeGeometries([beam(1.24, 0.08, 2.1, 0, y, 0), beam(0.09, 0.14, 2.14, -0.6, y, 0), beam(0.09, 0.14, 2.14, 0.6, y, 0)]), metal);
    solid(mergeGeometries([beam(1.26, 0.44, 0.05, 0, y + 0.27, -1.03), beam(0.05, 0.3, 1.3, -0.62, y + 0.2, -0.4), beam(0.05, 0.3, 1.3, 0.62, y + 0.2, -0.4)]), green);
    // The shelf across the front that everything is bolted to.
    solid(mergeGeometries([0, 1, 2].map((i) => beam(1.42, 0.035, 0.155, 0, y + 0.42, -0.99 + i * 0.16))), planks);
    solid(mergeGeometries([beam(0.05, 0.36, 0.05, -0.6, y + 0.22, -0.66), beam(0.05, 0.36, 0.05, 0.6, y + 0.22, -0.66)]), metal);
    const top = y + 0.438;

    models.television.position.set(0.02, top, -0.86);
    this.screen.mesh.position.set(-0.024, top + 0.171, -0.69);
    this.body.add(models.television);
    this.body.add(this.screen.mesh);
    this.tubeLight.position.set(0, top + 0.25, -0.4);
    this.body.add(this.tubeLight);

    models.radio.position.set(-0.5, top, -0.82);
    models.radio.rotation.y = 0.42;
    this.body.add(models.radio);
    this.radio.position.copy(models.radio.position);
    this.body.add(this.radio);
    models.toolbox.position.set(0.4, y + 0.05, 0.75);
    models.toolbox.rotation.y = 0.5;
    this.body.add(models.toolbox);

    this.printer = new Printer(green, 0.3);
    this.printer.group.position.set(0.5, top, -0.68);
    this.printer.group.rotation.y = -0.4;
    this.body.add(this.printer.group);

    const board = solid(beam(0.3, 0.14, 0.025), green);
    board.position.set(-0.43, top + 0.02, -0.52);
    board.rotation.set(-0.62, 0.2, 0);
    this.charge = new Gauge("LAMP", "LOW", "FULL", brass);
    this.speed = new Gauge("SPEED", "STOP", "SYNC", brass);
    for (const [i, gauge] of [this.charge, this.speed].entries()) {
      gauge.group.position.set(-0.072 + i * 0.144, 0, 0.016);
      board.add(gauge.group);
    }
    const plate = (lines: Parameters<typeof plateTexture>[0], width: number, height: number) => {
      const map = plateTexture(lines, Math.round(width * 2600), Math.round(height * 2600), { background: "#a98d57", ink: "#1b1409", border: "#1b1409", wear: 0.5 });
      return solid(new THREE.PlaneGeometry(width, height), new THREE.MeshStandardMaterial({ map, metalness: 0.55, roughness: 0.42, emissiveMap: map, emissive: "#ffcf8c", emissiveIntensity: 0.1 }));
    };
    const controls = plate([{ text: "HOLD THE LIGHT ON A THING TO READ IT", size: 32 }, { text: "SPACE  FAST        ESC  BRAKE", size: 29 }], 0.3, 0.052);
    controls.position.set(-0.034, top + 0.028, -0.52);
    controls.rotation.x = -0.75;
    const maker = plate([{ text: "ENVOY No. 9", size: 44 }], 0.16, 0.034);
    maker.position.set(-0.024, top + 0.312, -0.694);

    // The lamp stands on a post at the driver's right shoulder, so shadows fall where they can be seen.
    solid(new THREE.CylinderGeometry(0.02, 0.024, 1.32, 12).translate(0.69, y + 0.62, -1.02), metal);
    const yoke = solid(new THREE.TorusGeometry(0.125, 0.011, 8, 24, Math.PI).rotateX(Math.PI), metal);
    yoke.position.set(0.69, y + 1.41, -1.02);
    this.head.position.set(0.69, y + 1.42, -1.02);
    this.body.add(this.head);
    models.searchlight.position.y = -0.12;
    models.searchlight.rotation.y = Math.PI;
    this.head.add(models.searchlight);
    this.lens = new THREE.MeshBasicMaterial({ color: "#000" });
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.075, 24).rotateY(Math.PI), this.lens);
    lens.position.z = -0.176;
    this.head.add(lens);

    this.light = new THREE.SpotLight(LAMP_COLOR, LAMP_BRIGHTNESS, 70, HALF_ANGLE * 1.55, 0.75, 2);
    this.light.castShadow = true;
    this.light.shadow.mapSize.setScalar(shadowSize);
    this.light.shadow.camera.near = 0.25;
    this.light.shadow.camera.far = 45;
    this.light.shadow.bias = -0.0006;
    this.light.shadow.normalBias = 0.02;
    this.light.shadow.radius = 2.2;
    this.light.map = lampCookie();
    this.head.add(this.light);
    this.light.position.z = -0.2;

    const length = 17;
    const cone = new THREE.CylinderGeometry(0.07, Math.tan(HALF_ANGLE) * length, length, 40, 1, true);
    cone.translate(0, -length / 2, 0).rotateX(Math.PI / 2).translate(0, 0, -0.17);
    this.shaft = new THREE.Mesh(cone, beamMaterial());
    this.head.add(this.shaft);
  }

  setShadowSize(size: number): void {
    const { shadow } = this.light;
    shadow.mapSize.setScalar(size);
    shadow.map?.dispose();
    shadow.map = null;
  }
  /** The light has to sit outside the cart, or three won't find its target. */
  addTo(scene: THREE.Scene): void {
    scene.add(this.group, this.light.target);
  }

  update(dt: number, z: number, speed: number, aimAt: THREE.Vector3): void {
    this.time += dt;
    this.group.position.set(0, 0, z);
    for (const wheel of this.wheels) wheel.rotation.x -= (speed * dt) / 0.17;
    // Rail joints, and a chassis that has seen better days.
    const run = clamp(speed / 6, 0, 1.5);
    this.body.rotation.z = Math.sin(this.time * 2.1) * 0.0045 * run;
    this.body.rotation.x = Math.sin(this.time * 3.3) * 0.002 * run;
    this.body.position.y = Math.max(0, Math.sin(z * 0.97)) ** 14 * 0.006 * run;
    this.group.updateMatrixWorld(true);

    this.target.lerp(aimAt, 1 - Math.exp(-14 * dt));
    this.head.getWorldPosition(this.lampWorld);
    this.head.lookAt(this.lampWorld.x * 2 - this.target.x, this.lampWorld.y * 2 - this.target.y, this.lampWorld.z * 2 - this.target.z);
    this.light.target.position.copy(this.target);
    this.shownPower = approach(this.shownPower, this.power, 6, dt);
    // Turned down for things close by, the way a hand would do it.
    const near = clamp((this.lampWorld.distanceTo(this.target) / 11) ** 1.6, 0.14, 1.35);
    this.light.intensity = LAMP_BRIGHTNESS * this.shownPower * near;
    this.shaft.material.uniforms["uPower"]!.value = this.shownPower;
    this.shaft.material.uniforms["uTime"]!.value = this.time;
    this.lens.color.copy(LAMP_COLOR).multiplyScalar(6 * this.shownPower);
    this.printer.update(dt);
    this.charge.update(dt);
    this.speed.value = clamp(speed / 14, 0, 1);
    this.speed.update(dt, 0.015 * run);
  }

  /** How squarely the lamp falls on a point: 1 in the middle of the beam, 0 outside it. */
  lights(point: THREE.Vector3): number {
    const to = point.clone().sub(this.lampWorld);
    const distance = to.length();
    const angle = to.divideScalar(distance).angleTo(this.target.clone().sub(this.lampWorld).normalize());
    return clamp(1 - angle / (HALF_ANGLE * 0.62 + 0.12 / distance), 0, 1);
  }
  get lampPosition(): THREE.Vector3 {
    return this.lampWorld;
  }
  get lampDirection(): THREE.Vector3 {
    return this.target.clone().sub(this.lampWorld).normalize();
  }

  dispose(): void {
    this.screen.dispose();
    this.printer.dispose();
    this.light.shadow.map?.dispose();
    this.light.map?.dispose();
    this.shaft.geometry.dispose();
  }
}

/** The pattern an old reflector throws: a hot middle, faint rings, and a scratch. */
function lampCookie(): THREE.Texture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d")!;
  const image = context.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [u, v] = [x / size - 0.5, y / size - 0.5];
      const r = Math.hypot(u, v) * 2;
      const angle = Math.atan2(v, u);
      const rings = 0.05 * Math.sin(r * 34 + Math.sin(angle * 3) * 0.8) + 0.04 * Math.sin(angle * 7 + r * 5);
      let level = 0.13 * (1 - Math.min(1, r)) + (r < 0.66 ? 0.62 + 0.38 * (1 - r / 0.66) ** 1.5 + rings : 0.62 * Math.max(0, 1 - (r - 0.66) / 0.08));
      level = clamp(level * (r > 0.98 ? 0 : 1), 0, 1);
      image.data.set([255 * level, 250 * level, 238 * level, 255], (y * size + x) * 4);
    }
  }
  context.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** The part of the beam that hits dust. */
function beamMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: { uPower: { value: 1 }, uTime: { value: 0 }, uColor: { value: LAMP_COLOR } },
    vertexShader: /* glsl */ `
      varying vec3 vNormal2, vView, vWorld; varying float vAlong;
      void main() {
        vAlong = -position.z / 17.0;
        vec4 view = modelViewMatrix * vec4(position, 1.0);
        vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
        vNormal2 = normalize(normalMatrix * normal); vView = normalize(-view.xyz);
        gl_Position = projectionMatrix * view;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uPower, uTime; uniform vec3 uColor;
      varying vec3 vNormal2, vView, vWorld; varying float vAlong;
      float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9, 78.2, 37.7))) * 43758.5); }
      float noise(vec3 p) {
        vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
      }
      void main() {
        float facing = abs(dot(normalize(vNormal2), normalize(vView)));
        float haze = 0.45 + 0.75 * noise(vWorld * 1.3 + vec3(uTime * 0.12, uTime * 0.05, 0.0));
        float fall = pow(1.0 - clamp(vAlong, 0.0, 1.0), 2.4) * smoothstep(0.0, 0.05, vAlong);
        gl_FragColor = vec4(uColor * uPower * haze * fall * pow(facing, 1.6) * 0.085, 1.0);
      }
    `,
  });
}
