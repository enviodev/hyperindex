import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { line } from "../world/line.ts";
import { ACCUMULATE, COMBINE, drawnUniforms, FULLSCREEN_VERTEX, RADIANCE, SHRINK, SMOOTH, TRACE } from "./raytrace-shaders.ts";
import { writeSurface } from "./raytrace-surface.ts";

export interface RaytraceSettings {
  /** Rays a pixel (of the half-size image) for light that bounces, or 0 to draw the scene and its ink alone. And how many steps each may take. */
  rays: number;
  raySteps: number;
  /** Steps of the one ray that looks for a reflection. */
  mirrorSteps: number;
  /** Times the result is smoothed, each twice as wide as the last. */
  smoothing: number;
  /** Anti-aliasing of the scene itself. */
  samples: number;
}

/** What see-through things are put on while they are drawn apart from the rest. */
const SEE_THROUGH_LAYER = 30;
/** The height of a picture in which a line is a pixel wide to either side. */
const INK_HEIGHT = 900;
/** After a cut the first picture has to be right, so it gets the rays of this many frames. */
const FRAMES_AFTER_CUT = 8;
/** A jump longer than this in one frame, in metres, is a cut and not a movement. */
const JUMP = 2.5;

type Uniforms = Record<string, THREE.IUniform>;
const HALF_FLOAT = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter } as const;

/**
 * Traces rays through what is on the screen. Light that falls on a thing goes on to light the things
 * around it, corners get darker, and smooth surfaces mirror. Whatever glows is a lamp.
 */
export class Raytrace {
  /** How strong the bounced light, the reflections and the darkness of corners are. */
  bounce = 1.5;
  mirror = 1.35;
  occlusion = 0.9;
  /** For looking at one part of the result: 1 bounced light, 2 occlusion, 4 normals, 5 paint. */
  show = 0;
  /** How dark the lines round things are. */
  ink = 0.85;

  private readonly settings: RaytraceSettings;
  private readonly drawn: THREE.WebGLRenderTarget;
  private readonly shrunk: THREE.WebGLRenderTarget;
  private readonly radiance: THREE.WebGLRenderTarget;
  private readonly traced: THREE.WebGLRenderTarget;
  private accumulated: THREE.WebGLRenderTarget;
  private accumulatedBefore: THREE.WebGLRenderTarget;
  private readonly smoothed: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readonly shared: Uniforms;
  private readonly shrink: THREE.ShaderMaterial;
  private readonly gatherRadiance: THREE.ShaderMaterial;
  private readonly trace: THREE.ShaderMaterial;
  private readonly accumulate: THREE.ShaderMaterial;
  private readonly smooth: THREE.ShaderMaterial;
  private readonly combine: THREE.ShaderMaterial;
  private readonly quad = new FullScreenQuad();
  private historyIsGood = false;
  private frame = 0;
  private readonly cameraBefore = new THREE.Vector3();
  private readonly seen = new WeakMap<THREE.Object3D, { position: THREE.Vector3; box: THREE.Box3 | null }>();
  private readonly seeThrough: [THREE.Object3D, number][] = [];

  constructor(settings: RaytraceSettings, canRenderFloats: boolean) {
    this.settings = settings;
    this.drawn = new THREE.WebGLRenderTarget(1, 1, { ...HALF_FLOAT, count: 3, samples: settings.samples, depthBuffer: true, depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType) });
    for (const texture of this.drawn.textures.slice(1)) texture.type = THREE.UnsignedByteType;
    this.shrunk = new THREE.WebGLRenderTarget(1, 1, { count: 2, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.shrunk.textures[0]!.format = THREE.RedFormat;
    this.shrunk.textures[0]!.type = canRenderFloats ? THREE.FloatType : THREE.HalfFloatType;
    this.radiance = new THREE.WebGLRenderTarget(1, 1, { ...HALF_FLOAT, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true });
    const target = (count: number) => new THREE.WebGLRenderTarget(1, 1, { ...HALF_FLOAT, count });
    this.traced = target(2);
    this.accumulated = target(3);
    this.accumulatedBefore = target(3);
    this.smoothed = [target(2), target(2)];

    const [color, surface, paint] = this.drawn.textures;
    const [halfDepth, halfSurface] = this.shrunk.textures;
    this.shared = {
      uLens: { value: new THREE.Vector2() },
      uNearFar: { value: new THREE.Vector2() },
      uCameraWorld: { value: new THREE.Matrix4() },
      uPreviousView: { value: new THREE.Matrix4() },
      uPreviousLens: { value: new THREE.Vector2() },
      uMovingFrom: { value: new THREE.Vector3() },
      uMovingTo: { value: new THREE.Vector3() },
      uMovingFrame: { value: new THREE.Matrix4() },
      uMovingBack: { value: new THREE.Matrix4() },
      uHistory: { value: 0 },
    };
    const pass = (fragmentShader: string, uniforms: Uniforms, defines: Record<string, number> = {}) =>
      new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: FULLSCREEN_VERTEX, fragmentShader, defines, uniforms: { ...this.shared, ...uniforms }, depthTest: false, depthWrite: false, blending: THREE.NoBlending });
    const from = (texture: THREE.Texture | null = null): THREE.IUniform => ({ value: texture });
    this.shrink = pass(SHRINK, { tDepth: from(this.drawn.depthTexture), tSurface: from(surface) });
    this.gatherRadiance = pass(RADIANCE, { tColor: from(color), tPaint: from(paint), tDepth: from(halfDepth), tBounced: from() });
    this.trace = pass(
      TRACE,
      { tDepth: from(halfDepth), tSurface: from(halfSurface), tRadiance: from(this.radiance.texture), uFrame: { value: 0 } },
      { RAYS: settings.rays, RAY_STEPS: settings.raySteps, MIRROR_STEPS: settings.mirrorSteps },
    );
    this.accumulate = pass(ACCUMULATE, {
      ...{ tDepth: from(halfDepth), tSurface: from(halfSurface), tPaint: from(paint), tBounced: from(this.traced.textures[0]), tMirrored: from(this.traced.textures[1]) },
      ...{ tLastBounced: from(), tLastMirrored: from(), tLastMemory: from(), uLongest: { value: 14 }, uLongestMoving: { value: 3 } },
    });
    this.smooth = pass(SMOOTH, { tDepth: from(halfDepth), tSurface: from(halfSurface), tBounced: from(), tMirrored: from(), uStride: { value: 1 } });
    this.combine = pass(COMBINE, {
      ...{ tColor: from(color), tDepth: from(this.drawn.depthTexture), tSurface: from(surface), tPaint: from(paint) },
      ...{ tHalfDepth: from(halfDepth), tHalfSurface: from(halfSurface), tBounced: from(), tMirrored: from() },
      ...{ uFog: { value: new THREE.Vector3() }, uBounce: { value: 1 }, uMirror: { value: 1 }, uOcclusion: { value: 1 }, uShow: { value: 0 }, uInk: { value: 1 }, uInkPixels: { value: 1 } },
    }, settings.rays > 0 ? { TRACED: 1 } : {});
    // WebGL only writes depth when it also tests it.
    this.combine.depthTest = this.combine.depthWrite = true;
    this.combine.depthFunc = THREE.AlwaysDepth;
  }

  get depthTexture(): THREE.DepthTexture {
    return this.drawn.depthTexture!;
  }

  /** What everything is made of: see raytrace-surface.ts. */
  get paintTexture(): THREE.Texture {
    return this.drawn.textures[2]!;
  }

  setSize(width: number, height: number): void {
    this.drawn.setSize(width, height);
    this.combine.uniforms["uInkPixels"]!.value = height / INK_HEIGHT;
    if (this.settings.rays === 0) return;
    const [halfWidth, halfHeight] = [Math.ceil(width / 2), Math.ceil(height / 2)];
    for (const target of [this.shrunk, this.radiance, this.traced, this.accumulated, this.accumulatedBefore, ...this.smoothed]) target.setSize(halfWidth, halfHeight);
    this.forget();
  }
  /** What was on the screen says nothing about what comes next. */
  forget(): void {
    this.historyIsGood = false;
  }

  /** Draws the scene into `target`, which must have a depth buffer. */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, target: THREE.WebGLRenderTarget): void {
    this.setSeeThroughAside(scene);
    this.drawSolid(renderer, scene, camera);

    this.look(scene, camera);
    const { uniforms } = this.combine;
    if (this.settings.rays > 0) {
      this.draw(renderer, this.shrink, this.shrunk);
      const times = this.historyIsGood ? 1 : FRAMES_AFTER_CUT;
      let lit = this.accumulated;
      for (let i = 0; i < times; i++) {
        lit = this.traceOnce(renderer);
        this.shared["uHistory"]!.value = 1;
      }
      uniforms["tBounced"]!.value = lit.textures[0];
      uniforms["tMirrored"]!.value = lit.textures[1];
    }
    this.remember(camera);
    this.historyIsGood = true;
    uniforms["uInk"]!.value = this.ink;
    uniforms["uBounce"]!.value = this.bounce;
    uniforms["uMirror"]!.value = this.mirror;
    uniforms["uOcclusion"]!.value = this.occlusion;
    uniforms["uShow"]!.value = this.show;
    const { fog } = scene;
    if (fog instanceof THREE.FogExp2) uniforms["uFog"]!.value.set(fog.density, 0, 0);
    else uniforms["uFog"]!.value.set(0, fog?.near ?? 0, fog?.far ?? 0);
    this.draw(renderer, this.combine, target);

    const [color, surface, paint] = this.drawn.textures;
    drawnUniforms.tDrawnColor.value = color!;
    drawnUniforms.tDrawnDepth.value = this.depthTexture;
    drawnUniforms.tDrawnSurface.value = surface!;
    drawnUniforms.tDrawnPaint.value = paint!;
    drawnUniforms.uLens.value.copy(this.shared["uLens"]!.value);
    drawnUniforms.uNearFar.value.copy(this.shared["uNearFar"]!.value);
    drawnUniforms.uFog.value.copy(uniforms["uFog"]!.value);
    this.drawSeeThrough(renderer, scene, camera, target);
  }

  private drawSolid(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    const { background } = scene;
    const { autoClear } = renderer;
    // As raytrace-surface.ts keeps it, and endlessly far away.
    const behind = background instanceof THREE.Color ? background.clone() : new THREE.Color(0);
    behind.multiplyScalar(4);
    behind.multiplyScalar(1 / (1 + Math.max(behind.r, behind.g, behind.b)));
    renderer.setRenderTarget(this.drawn);
    renderer.clear();
    // Three multiplies the colour by the alpha first, and here that is the distance: all of it would be black.
    const gl = renderer.getContext() as WebGL2RenderingContext;
    gl.clearBufferfv(gl.COLOR, 0, [behind.r, behind.g, behind.b, 0]);
    renderer.autoClear = false;
    if (background instanceof THREE.Color) scene.background = null;
    renderer.render(scene, camera);
    scene.background = background;
    renderer.autoClear = autoClear;
  }

  /**
   * Has every shader of a scene ready before it is first drawn, so that nothing stops the game in the
   * middle of it. Things that are hidden count too.
   */
  async compile(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): Promise<void> {
    scene.traverse((object) => {
      const { material } = object as { material?: THREE.Material | THREE.Material[] };
      object.receiveShadow = true;
      for (const one of material ? [material].flat() : []) if (!one.transparent) writeSurface(one);
    });
    // Which shader a material gets depends on where it is drawn.
    renderer.setRenderTarget(this.drawn);
    const compiled = renderer.compileAsync(scene, camera);
    renderer.setRenderTarget(null);
    await compiled;
  }

  private traceOnce(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
    this.gatherRadiance.uniforms["tBounced"]!.value = this.accumulated.textures[0];
    this.draw(renderer, this.gatherRadiance, this.radiance);
    this.trace.uniforms["uFrame"]!.value = this.frame;
    // Any stretch of the sequence is as even as any other, and floats run out of digits.
    this.frame = (this.frame + 1) % 1024;
    this.draw(renderer, this.trace, this.traced);

    [this.accumulated, this.accumulatedBefore] = [this.accumulatedBefore, this.accumulated];
    for (const [i, name] of ["tLastBounced", "tLastMirrored", "tLastMemory"].entries()) this.accumulate.uniforms[name]!.value = this.accumulatedBefore.textures[i];
    this.draw(renderer, this.accumulate, this.accumulated);

    let source = this.accumulated;
    for (let i = 0; i < this.settings.smoothing; i++) {
      this.smooth.uniforms["tBounced"]!.value = source.textures[0];
      this.smooth.uniforms["tMirrored"]!.value = source.textures[1];
      this.smooth.uniforms["uStride"]!.value = 1 << i;
      source = this.smoothed[i % 2]!;
      this.draw(renderer, this.smooth, source);
    }
    return source;
  }

  private draw(renderer: THREE.WebGLRenderer, material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget): void {
    this.quad.material = material;
    renderer.setRenderTarget(target);
    this.quad.render(renderer);
  }

  /** Dust and beams are light in the air. No ray should take them for a wall. */
  private setSeeThroughAside(scene: THREE.Scene): void {
    this.seeThrough.length = 0;
    scene.traverseVisible((object) => {
      if (object instanceof THREE.Light) object.layers.enable(SEE_THROUGH_LAYER);
      const { material } = object as { material?: THREE.Material | THREE.Material[] };
      if (!material) return;
      // The sun is outside. Whatever took no shadow would have it through the wall.
      object.receiveShadow = true;
      const materials = Array.isArray(material) ? material : [material];
      if (materials.some((one) => one.transparent)) {
        if (!object.layers.test(this.defaultLayers)) return;
        this.seeThrough.push([object, object.layers.mask]);
        object.layers.set(SEE_THROUGH_LAYER);
      } else materials.forEach(writeSurface);
    });
  }
  private readonly defaultLayers = new THREE.Layers();

  private drawSeeThrough(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, target: THREE.WebGLRenderTarget): void {
    const { autoClear, shadowMap } = renderer;
    const { autoUpdate } = shadowMap;
    const { background, matrixWorldAutoUpdate, onBeforeRender } = scene;
    const { mask } = camera.layers;
    renderer.autoClear = shadowMap.autoUpdate = false;
    scene.background = null;
    // Nothing has moved since the solid things were drawn, and the lamps are where the line took them.
    scene.matrixWorldAutoUpdate = false;
    scene.onBeforeRender = () => {};
    camera.layers.set(SEE_THROUGH_LAYER);
    renderer.setRenderTarget(target);
    if (this.seeThrough.length > 0) renderer.render(scene, camera);
    renderer.autoClear = autoClear;
    shadowMap.autoUpdate = autoUpdate;
    Object.assign(scene, { background, matrixWorldAutoUpdate, onBeforeRender });
    camera.layers.mask = mask;
    for (const [object, layers] of this.seeThrough) object.layers.mask = layers;
  }

  private look(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    const { shared } = this;
    const { elements } = camera.projectionMatrixInverse;
    shared["uLens"]!.value.set(elements[0], elements[5]);
    shared["uNearFar"]!.value.set(camera.near, camera.far);
    shared["uCameraWorld"]!.value.copy(camera.matrixWorld);
    const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    if (eye.distanceTo(this.cameraBefore) > JUMP) this.forget();
    this.cameraBefore.copy(eye);
    this.findWhatMoves(scene, eye);
    if (!this.historyIsGood) {
      this.remember(camera);
      shared["uMovingBack"]!.value.identity();
    }
    shared["uHistory"]!.value = this.historyIsGood ? 1 : 0;
  }
  private remember(camera: THREE.PerspectiveCamera): void {
    this.shared["uPreviousView"]!.value.copy(camera.matrixWorldInverse);
    this.shared["uPreviousLens"]!.value.copy(this.shared["uLens"]!.value);
  }

  /**
   * The cart fills the bottom of the picture and moves with the eye. Taken for a part of the mine, its
   * light would trail behind it. One box around the nearest thing that moves is enough to tell. The
   * box goes along the bends with it: things are where they were modelled, and are drawn where the
   * line takes them.
   */
  private findWhatMoves(scene: THREE.Scene, eye: THREE.Vector3): void {
    const { uMovingFrom, uMovingTo, uMovingFrame, uMovingBack } = this.shared;
    uMovingFrom!.value.setScalar(0);
    uMovingTo!.value.setScalar(0);
    let nearest = 12;
    for (const object of scene.children) {
      const position = new THREE.Vector3().setFromMatrixPosition(object.matrixWorld);
      const before = this.seen.get(object);
      if (!before) {
        this.seen.set(object, { position, box: null });
        continue;
      }
      const was = before.position.clone();
      const moved = position.distanceTo(was);
      before.position.copy(position);
      if (moved < 0.002 || moved > JUMP) continue;
      before.box ??= solidBox(object).translate(position.clone().negate());
      if (before.box.isEmpty()) continue;
      const frameAt = ({ x, y, z }: THREE.Vector3) => (object.userData["unbent"] ? new THREE.Matrix4().makeTranslation(x, y, z) : line.frame(z).multiply(new THREE.Matrix4().makeTranslation(x, y, 0)));
      const toFrame = frameAt(position).invert();
      const distance = before.box.distanceToPoint(eye.clone().applyMatrix4(toFrame));
      if (distance >= nearest) continue;
      nearest = distance;
      uMovingFrame!.value.copy(toFrame);
      uMovingBack!.value.multiplyMatrices(frameAt(was), toFrame);
      // Not what it stands on.
      uMovingFrom!.value.copy(before.box.min).y += 0.04;
      uMovingTo!.value.copy(before.box.max);
    }
  }

  dispose(): void {
    this.depthTexture.dispose();
    for (const target of [this.drawn, this.shrunk, this.radiance, this.traced, this.accumulated, this.accumulatedBefore, ...this.smoothed]) target.dispose();
    for (const material of [this.shrink, this.gatherRadiance, this.trace, this.accumulate, this.smooth, this.combine]) material.dispose();
    this.quad.dispose();
  }
}

function solidBox(object: THREE.Object3D): THREE.Box3 {
  const box = new THREE.Box3();
  object.traverse((node) => {
    if (!(node instanceof THREE.Mesh) || node instanceof THREE.InstancedMesh || (node.material as THREE.Material).transparent) return;
    if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
    box.union(node.geometry.boundingBox!.clone().applyMatrix4(node.matrixWorld));
  });
  return box;
}
