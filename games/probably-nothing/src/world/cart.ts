import * as THREE from "three";
import { approach, clamp } from "../engine/math.ts";
import type { Screen } from "./screen.ts";
import { line } from "./line.ts";
import { TUBE, Wagon } from "./wagon.ts";

export { TUBE };

const LAMP_COLOR = new THREE.Color("#fff0d6");
const LAMP_BRIGHTNESS = 420;
const HALF_ANGLE = 0.2;
/** From the middle of the torch to its glass. */
const LENS_AHEAD = 0.2;

/** The wagon with somebody in it, and a very good torch. */
export class Cart {
  readonly wagon: Wagon;
  readonly group: THREE.Group;
  /** What the driver sits in: sways a little, unlike the track. */
  readonly body: THREE.Group;
  readonly light: THREE.SpotLight;
  readonly screen: Screen;
  /** Where the lamp is and which way it shines, in the world, after the line has bent it there. What is lit is worked out from these. */
  readonly lampInWorld = new THREE.Vector3();
  readonly beamInWorld = new THREE.Vector3(0, 0, -1);
  readonly eye = new THREE.Vector3(0, 1.72, 0.55);
  private readonly target = new THREE.Vector3(0, 1.4, -12);
  private readonly shaft: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly tubeLight = new THREE.PointLight("#ffb055", 0.16, 1.6, 2);
  private time = 0;
  /** 0 to 1: how strong the lamp burns. */
  power = 1;
  private shownPower = 0;
  /** Radians the wagon leans over when a wheel is missing: down at the front, and to the left. */
  readonly tip = { forward: 0, left: 0 };
  /** What the torch shines at when somebody else has it, in line space. */
  aimsAt: THREE.Vector3 | null = null;
  private readonly keptAt: THREE.Vector3;

  static async load(shadowSize: number, usesTouch: boolean): Promise<Cart> {
    return new Cart(shadowSize, await Wagon.load(usesTouch));
  }

  private constructor(shadowSize: number, wagon: Wagon) {
    this.wagon = wagon;
    this.group = wagon.group;
    this.body = wagon.body;
    this.screen = wagon.screen;
    this.keptAt = wagon.lamp.position.clone();
    this.tubeLight.position.set(0, 1.12, -0.36);
    this.body.add(this.tubeLight);

    this.light = new THREE.SpotLight(LAMP_COLOR, LAMP_BRIGHTNESS, 70, HALF_ANGLE * 1.55, 0.75, 2);
    this.light.castShadow = true;
    this.light.shadow.mapSize.setScalar(shadowSize);
    this.light.shadow.camera.near = 0.25;
    this.light.shadow.camera.far = 45;
    this.light.shadow.bias = -0.0006;
    this.light.shadow.normalBias = 0.02;
    this.light.shadow.radius = 2.2;
    this.light.map = lampCookie();
    this.light.position.z = -LENS_AHEAD;
    wagon.lamp.add(this.light);

    const length = 17;
    const cone = new THREE.CylinderGeometry(0.085, Math.tan(HALF_ANGLE) * length, length, 40, 1, true).translate(0, -length / 2, 0).rotateX(-Math.PI / 2);
    this.shaft = new THREE.Mesh(cone, beamMaterial());
    // Light goes straight on where the line turns.
    this.shaft.userData["unbent"] = true;
  }

  get charge(): { value: number } {
    return this.wagon.charge;
  }

  setShadowSize(size: number): void {
    const { shadow } = this.light;
    shadow.mapSize.setScalar(size);
    shadow.map?.dispose();
    shadow.map = null;
  }
  /** The light's target has to be in the scene itself, or three won't find it. */
  addTo(scene: THREE.Scene): void {
    scene.add(this.group, this.light.target, this.shaft);
  }

  /** The torch goes over to somebody else's hand, light and all. `share` is how far it is, from 0 to 1. */
  handTo(palm: THREE.Object3D, share: number): void {
    const { lamp } = this.wagon;
    this.body.worldToLocal(palm.getWorldPosition(lamp.position));
    lamp.position.lerpVectors(this.keptAt, lamp.position.clone(), share);
    lamp.position.y += Math.sin(share * Math.PI) * 0.22;
  }
  /** `z` and `aimAt` are in line space. */
  update(dt: number, z: number, speed: number, aimAt: THREE.Vector3): void {
    this.time += dt;
    this.group.position.set(0, 0, z);
    this.wagon.update(dt, speed);
    this.body.rotation.x -= this.tip.forward;
    this.body.rotation.z += this.tip.left;
    this.group.updateMatrixWorld(true);

    this.target.lerp(this.aimsAt ?? aimAt, 1 - Math.exp(-14 * dt));
    this.light.target.position.copy(this.target);
    this.pointLamp();

    this.shownPower = approach(this.shownPower, this.power, 6, dt);
    // Turned down for things close by, the way a hand would do it.
    const near = clamp((this.lampInWorld.distanceTo(line.toWorld(this.target)) / 11) ** 1.6, 0.06, 1.35);
    this.light.intensity = LAMP_BRIGHTNESS * this.shownPower * near;
    this.shaft.material.uniforms["uPower"]!.value = this.shownPower;
    this.shaft.material.uniforms["uTime"]!.value = this.time;
    this.wagon.lensColor = LAMP_COLOR.clone().multiplyScalar(6 * this.shownPower);
  }

  /** Turns the torch so that what is seen of it, once bent, shines at what is lit. */
  private pointLamp(): void {
    const { lamp } = this.wagon;
    const handle = lamp.getWorldPosition(new THREE.Vector3());
    const at = line.toWorld(this.target);
    const beam = at.clone().sub(line.toWorld(handle)).normalize();
    const { turn } = line.at(handle.z);
    const ahead = beam.applyQuaternion(turn.invert());
    lamp.lookAt(handle.clone().sub(ahead));
    lamp.updateWorldMatrix(false, true);
    line.toWorld(this.light.getWorldPosition(this.lampInWorld), this.lampInWorld);
    this.beamInWorld.copy(at).sub(this.lampInWorld).normalize();
    this.shaft.position.copy(this.lampInWorld);
    this.shaft.lookAt(at);
  }

  /** How squarely the lamp falls on a point of line space: 1 in the middle of the beam, 0 outside it. */
  lights(point: THREE.Vector3): number {
    const to = line.toWorld(point).sub(this.lampInWorld);
    const distance = to.length();
    const angle = to.divideScalar(distance).angleTo(this.beamInWorld);
    return clamp(1 - angle / (HALF_ANGLE * 0.62 + 0.12 / distance), 0, 1);
  }

  dispose(): void {
    this.wagon.dispose();
    this.light.shadow.map?.dispose();
    this.light.map?.dispose();
    this.shaft.geometry.dispose();
    this.shaft.material.dispose();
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
        vAlong = position.z / 17.0;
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
