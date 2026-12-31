import * as THREE from "three";

/** Corners that are nearer than half a millimetre to each other are the same. */
const SNAPS = 2000;
const known = new WeakMap<THREE.BufferGeometry, boolean>();
/** Whether it is a body that nobody can look into: each edge is used as often one way as the other. A single triangle that is turned round is enough to say no. */
export function isClosed(geometry: THREE.BufferGeometry): boolean {
  let closed = known.get(geometry);
  if (closed !== undefined) return closed;
  const { index, attributes: { position } } = geometry, corners = new Map<string, number>(), edges = new Map<string, number>();
  const cornerAt = (i: number): number => {
    const at = index?.getX(i) ?? i, place = [position!.getX(at), position!.getY(at), position!.getZ(at)].map((value) => Math.round(value * SNAPS)).join();
    let corner = corners.get(place);
    if (corner === undefined) corners.set(place, (corner = corners.size));
    return corner;
  };
  for (let i = 0, all = (index ?? position!).count; i < all; i += 3) {
    const triangle = [cornerAt(i), cornerAt(i + 1), cornerAt(i + 2)] as const;
    for (const [from, to] of [[triangle[0], triangle[1]], [triangle[1], triangle[2]], [triangle[2], triangle[0]]] as const) {
      if (from === to) continue;
      const edge = from < to ? `${from} ${to}` : `${to} ${from}`;
      edges.set(edge, (edges.get(edge) ?? 0) + (from < to ? 1 : -1));
    }
  }
  closed = edges.size > 0 && [...edges.values()].every((balance) => balance === 0);
  known.set(geometry, closed);
  return closed;
}

const oneSided = new WeakMap<THREE.Material, THREE.Material>();
/** The material for a shape: nobody ever sees the back of a closed one, so nothing works out how light falls on it. */
export function withoutBack<T extends THREE.Material>(geometry: THREE.BufferGeometry, material: T): T {
  if (material.side !== THREE.DoubleSide || !isClosed(geometry)) return material;
  const known = oneSided.get(material);
  if (known) return known as T;
  const copy = material.clone();
  // Its shadow stays as it is.
  [copy.side, copy.shadowSide] = [THREE.FrontSide, THREE.DoubleSide];
  // Three leaves these behind when it copies.
  copy.defines = { ...material.defines };
  copy.onBeforeCompile = material.onBeforeCompile;
  if (Object.hasOwn(material, "customProgramCacheKey")) copy.customProgramCacheKey = material.customProgramCacheKey;
  // Nobody else knows of it.
  material.addEventListener("dispose", () => copy.dispose());
  oneSided.set(material, copy);
  return copy;
}
