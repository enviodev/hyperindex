import * as THREE from "three";
import { plain } from "../../world/workshop.ts";
import type { MaskBench, Where } from "./mask-bench.ts";

// Round plastic beads that somebody has laid on a board and ironed. One bead is one dot of the picture, and beads
// of one colour that touch have run together into one piece. So the dots are exact, and no corner is sharp.

type Dot = readonly [x: number, y: number];
/** In shares of a bead: how round a corner is, and how far a colour keeps away from the next one. */
const ROUND = 0.36;
const GAP = 0.035;

/** Every bead of one colour that touches the others by a side, as "x,y". */
function piecesOf(rows: readonly string[]): { key: string; beads: ReadonlySet<string> }[] {
  const seen = new Set<string>();
  const pieces: { key: string; beads: ReadonlySet<string> }[] = [];
  for (const [y, row] of rows.entries()) for (const [x, key] of [...row].entries()) {
    if (key === "." || seen.has(`${x},${y}`)) continue;
    const beads = new Set([`${x},${y}`]);
    for (const bead of beads) {
      const [bx, by] = bead.split(",").map(Number) as [number, number];
      for (const [nx, ny] of [[bx + 1, by], [bx - 1, by], [bx, by + 1], [bx, by - 1]] as const) if (rows[ny]?.[nx] === key) beads.add(`${nx},${ny}`);
    }
    for (const bead of beads) seen.add(bead);
    pieces.push({ key, beads });
  }
  return pieces;
}
/** Once round every edge of a piece, with the piece on the left. Only the corners are kept. */
function edgesOf(beads: ReadonlySet<string>): Dot[][] {
  const next = new Map<string, Dot[]>();
  const has = (x: number, y: number) => beads.has(`${x},${y}`);
  const side = (from: Dot, to: Dot) => next.set(from.join(), [...(next.get(from.join()) ?? []), to]);
  for (const bead of beads) {
    const [x, y] = bead.split(",").map(Number) as [number, number];
    if (!has(x, y + 1)) side([x, y + 1], [x + 1, y + 1]);
    if (!has(x + 1, y)) side([x + 1, y + 1], [x + 1, y]);
    if (!has(x, y - 1)) side([x + 1, y], [x, y]);
    if (!has(x - 1, y)) side([x, y], [x, y + 1]);
  }
  const rounds: Dot[][] = [];
  while (next.size > 0) {
    const [start] = next.keys();
    const round: Dot[] = [];
    let at = start!.split(",").map(Number) as unknown as Dot;
    let way: Dot = [0, 0];
    do {
      const ways = next.get(at.join())!;
      // Where two beads touch at a corner only, it stays with the one it came along.
      const to = ways.length > 1 ? ways.find(([x, y]) => x - at[0] === way[1] && y - at[1] === -way[0])! : ways[0]!;
      if (ways.length > 1) next.set(at.join(), ways.filter((other) => other !== to));
      else next.delete(at.join());
      const goes: Dot = [to[0] - at[0], to[1] - at[1]];
      if (goes[0] !== way[0] || goes[1] !== way[1]) round.push(at);
      [at, way] = [to, goes];
    } while (at.join() !== start);
    const [first, second] = round as [Dot, Dot];
    if (Math.sign(second[0] - first[0]) === way[0] && Math.sign(second[1] - first[1]) === way[1]) round.shift();
    rounds.push(round);
  }
  return rounds;
}
const unit = ([ax, ay]: Dot, [bx, by]: Dot): Dot => [Math.sign(bx - ax), Math.sign(by - ay)];
/** With every corner taken off, a bit further in than the beads go. In beads, with y upwards. */
function softened(round: readonly Dot[], cuts: number): THREE.Vector2[] {
  return round.flatMap((corner, i) => {
    const [from, to] = [round.at(i - 1)!, round[(i + 1) % round.length]!];
    const [came, goes] = [unit(from, corner), unit(corner, to)];
    // The piece is on the left, and y still goes down.
    const [x, y] = [corner[0] + (came[1] + goes[1]) * GAP, corner[1] - (came[0] + goes[0]) * GAP];
    const reach = Math.min(ROUND, Math.hypot(corner[0] - from[0], corner[1] - from[1]) / 2, Math.hypot(to[0] - corner[0], to[1] - corner[1]) / 2);
    const [start, end] = [[x - came[0] * reach, y - came[1] * reach], [x + goes[0] * reach, y + goes[1] * reach]] as const;
    return Array.from({ length: cuts + 1 }, (_, step) => {
      const t = step / cuts;
      const on = (axis: 0 | 1) => (1 - t) ** 2 * start[axis] + 2 * t * (1 - t) * [x, y][axis]! + t ** 2 * end[axis];
      return new THREE.Vector2(on(0), -on(1));
    });
  });
}
/** Its front and its sides. Nobody sees the back of a piece that lies on others. */
function block(rounds: readonly THREE.Vector2[][], depth: number): THREE.BufferGeometry {
  const isOutside = (points: THREE.Vector2[]) => THREE.ShapeUtils.area(points) > 0;
  const outline = rounds.find(isOutside)!;
  const holes = rounds.filter((points) => points !== outline);
  const all = [outline, ...holes].flat();
  const corners: number[] = THREE.ShapeUtils.triangulateShape(outline, holes).flatMap((three) => three.flatMap((i) => [all[i!]!.x, all[i!]!.y, depth]));
  for (const points of rounds) for (const [i, a] of points.entries()) {
    const b = points[(i + 1) % points.length]!;
    corners.push(a.x, a.y, 0, b.x, b.y, 0, b.x, b.y, depth, a.x, a.y, 0, b.x, b.y, depth, a.x, a.y, depth);
  }
  const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(corners, 3));
  geometry.computeVertexNormals();
  return geometry;
}

/** Lays a picture of beads down with the middle of its lower edge at `at`. `bead` is how wide one is in metres, and `cuts` how many a corner is rounded in. */
export function ironed(mask: MaskBench, { rows, colors, bead, at: [x, y, z], depth = bead * 0.9, tilt = 0, cuts = 2 }: { rows: readonly string[]; colors: Readonly<Record<string, THREE.ColorRepresentation>>; bead: number; at: Where; depth?: number; tilt?: number; cuts?: number }): void {
  const across = rows[0]!.length;
  const lay = (beads: ReadonlySet<string>, color: THREE.ColorRepresentation, deep: number) =>
    mask.add(plain(block(edgesOf(beads).map((round) => softened(round, cuts)), deep / bead).translate(-across / 2, rows.length, 0).scale(bead, bead, bead)), color, [x, y, z], { tilt });
  for (const { key, beads } of piecesOf(rows)) lay(beads, colors[key]!, depth);
}
