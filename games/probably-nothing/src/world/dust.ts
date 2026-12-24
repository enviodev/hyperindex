import * as THREE from "three";
import type { Cart } from "./cart.ts";

const COUNT = 1400;
const BOX = new THREE.Vector3(7, 4.4, 16);

/** Motes that can only be seen where the light is. */
export class Dust {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  constructor() {
    const positions = new Float32Array(COUNT * 3);
    for (let i = 0; i < COUNT; i++) positions.set([Math.random() * BOX.x, Math.random() * BOX.y, Math.random() * BOX.z], i * 3);
    const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(positions, 3));
    this.points = new THREE.Points(
      geometry,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uTime: { value: 0 }, uEye: { value: new THREE.Vector3() }, uLamp: { value: new THREE.Vector3() }, uBeam: { value: new THREE.Vector3(0, 0, -1) }, uPower: { value: 1 }, uScale: { value: 700 }, uBox: { value: BOX } },
        vertexShader: /* glsl */ `
          uniform float uTime, uPower, uScale; uniform vec3 uEye, uLamp, uBeam, uBox; varying float vLight;
          void main() {
            vec3 seed = position;
            vec3 p = seed + vec3(sin(uTime * 0.23 + seed.z * 3.0) * 0.3, uTime * -0.03 + sin(uTime * 0.31 + seed.x * 5.0) * 0.12, cos(uTime * 0.19 + seed.y * 4.0) * 0.3);
            // The box of motes travels with the eye, and wraps.
            vec3 corner = vec3(-uBox.x * 0.5, 0.0, uEye.z - uBox.z + 0.5);
            p = corner + mod(p - corner, uBox);
            vec3 fromLamp = p - uLamp; float reach = length(fromLamp);
            float inside = smoothstep(0.965, 0.992, dot(fromLamp / reach, uBeam));
            vLight = (inside * 9.0 / (1.0 + reach * reach * 0.35) * uPower + 0.004) * smoothstep(0.0, 0.7, distance(p, uEye) - 0.25);
            vec4 view = viewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * view;
            gl_PointSize = clamp(uScale * (0.0035 + fract(seed.x * 91.7) * 0.004) / -view.z, 1.0, 7.0);
          }
        `,
        fragmentShader: /* glsl */ `
          varying float vLight;
          void main() { float r = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(vec3(1.0, 0.92, 0.78) * vLight * max(0.0, 1.0 - r * r) * 0.5, 1.0); }
        `,
      }),
    );
    this.points.frustumCulled = false;
  }
  update(dt: number, eye: THREE.Vector3, cart: Cart, height: number): void {
    const uniforms = this.points.material.uniforms;
    uniforms["uTime"]!.value += dt;
    uniforms["uEye"]!.value.copy(eye);
    uniforms["uLamp"]!.value.copy(cart.lampPosition);
    uniforms["uBeam"]!.value.copy(cart.lampDirection);
    uniforms["uPower"]!.value = cart.power;
    uniforms["uScale"]!.value = height;
  }
  dispose(): void {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
