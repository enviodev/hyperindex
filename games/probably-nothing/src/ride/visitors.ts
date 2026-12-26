import * as THREE from "three";

const OTHERS = ["#ffd08a", "#ff9a6b", "#ffe9c4", "#f7a8b8", "#b7e3a1", "#9fd6ff", "#ffcf4d", "#d9b8ff", "#ffb347", "#8fe0c8"];
export const otherColor = (i: number) => OTHERS[((i % OTHERS.length) + OTHERS.length) % OTHERS.length]!;

/** Metres before the eye: a lamp is out by the first and all there from the second. One that rushes past close by is a flash, and there are six of them in a second. */
const FADES = { from: 3, to: 8 };

/** Lamps of the others on the railway: a point, a halo, and the light they leave behind. */
export class Visitors {
  readonly mesh: THREE.InstancedMesh;
  private readonly people: { x: number; y: number; z: number; speed: number; goal: number; color: THREE.Color; phase: number }[] = [];
  private time = 0;
  constructor(limit: number) {
    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `varying vec2 vUv; varying vec3 vColor; void main() { vec4 seen = viewMatrix * instanceMatrix * vec4(position, 1.0); vUv = uv; vColor = instanceColor * smoothstep(${FADES.from.toFixed(1)}, ${FADES.to.toFixed(1)}, -seen.z); gl_Position = projectionMatrix * seen; }`,
      fragmentShader: /* glsl */ `varying vec2 vUv; varying vec3 vColor; void main() { float r = length(vUv - 0.5) * 2.0; gl_FragColor = vec4(vColor * (pow(max(0.0, 1.0 - r), 3.0) * 0.8 + smoothstep(0.12, 0.03, r) * 7.0), 1.0); }`,
    });
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), material, limit);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(limit * 3), 3);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
  }
  get count(): number {
    return this.people.length;
  }
  add(x: number, y: number, z: number, goal: number, speed: number, color: string): void {
    if (this.people.length >= this.mesh.instanceMatrix.count) return;
    this.people.push({ x, y, z, goal, speed, color: new THREE.Color(color), phase: Math.random() * 6 });
  }
  update(dt: number, camera: THREE.Camera): void {
    this.time += dt;
    const scale = new THREE.Vector3(1.5, 1.5, 1.5);
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    for (const [i, person] of this.people.entries()) {
      const left = person.goal - person.z;
      const step = Math.sign(left) * Math.min(Math.abs(left), person.speed * dt);
      person.z += step;
      const walking = Math.abs(step) > 1e-4 ? 1 : 0.15;
      position.set(person.x + Math.sin(this.time * 2.2 + person.phase) * 0.05 * walking, person.y + Math.abs(Math.sin(this.time * 4.4 + person.phase)) * 0.05 * walking, person.z);
      this.mesh.setMatrixAt(i, matrix.compose(position, camera.quaternion, scale));
      this.mesh.instanceColor!.setXYZ(i, person.color.r * 0.7, person.color.g * 0.7, person.color.b * 0.7);
    }
    this.mesh.count = this.people.length;
    this.mesh.instanceMatrix.needsUpdate = this.mesh.instanceColor!.needsUpdate = true;
  }
  dispose(): void {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.ShaderMaterial).dispose();
  }
}
