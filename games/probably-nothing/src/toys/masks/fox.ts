import * as THREE from "three";
import { plain } from "../../world/workshop.ts";
import type { MakeToy } from "../toy-model.ts";
import { MaskBench, NEARLY_BLACK, thatNods, WHITE, type Where } from "./mask-bench.ts";

const [LIGHT, MIDDLE, DEEP, DARK, GREY] = ["#ff8a55", "#fb661f", "#dd4a0c", "#5c1c08", "#d3dcea"];

/** The right half, in thousandths of a metre: the left is the same, turned over. */
const AT = {
  crown: [21, 127, 70], tip: [76, 187, 44], ear: [92, 136, 38], temple: [86, 100, 46], brow: [45, 100, 74], bridge: [24, 100, 86],
  corner: [21, 66, 92], lid: [37, 80, 83], outer: [62, 70, 70], cheek: [95, 56, 40], jaw: [76, 17, 48], pad: [45, 33, 82], nose: [10, 43, 112], chin: [18, 5, 92], under: [9, 1, 94], tooth: [9, 21, 110],
} as const satisfies Record<string, Where>;
type Corner = keyof typeof AT;
const FACETS: readonly (readonly [color: THREE.ColorRepresentation, ...corners: Corner[]])[] = [
  [MIDDLE, "crown", "tip", "brow"], [MIDDLE, "crown", "brow", "bridge"], [DARK, "tip", "ear", "temple", "brow"],
  [MIDDLE, "bridge", "brow", "lid", "corner"], [DEEP, "brow", "temple", "outer", "lid"],
  [LIGHT, "temple", "cheek", "outer"], [LIGHT, "outer", "cheek", "pad"], [MIDDLE, "corner", "outer", "pad"], [DEEP, "cheek", "jaw", "pad"],
  // One looks through the dark ones.
  [NEARLY_BLACK, "corner", "lid", "outer"], [MIDDLE, "bridge", "corner", "nose"], [MIDDLE, "corner", "pad", "nose"], [WHITE, "nose", "pad", "chin"], [WHITE, "nose", "chin", "under", "tooth"],
];
const ROUND: readonly Corner[] = ["crown", "tip", "ear", "temple", "cheek", "jaw", "pad", "chin", "under"];
const at = (corner: Corner, side: number, back = 0): Where => [(AT[corner][0] * side) / 1000, AT[corner][1] / 1000, AT[corner][2] / 1000 - back];

/** An orange fox out of large flat pieces of painted wood. The dark ones are its eyes. */
export const make: MakeToy = async (bench, isStill) => {
  const mask = new MaskBench(bench);
  const facet = (color: THREE.ColorRepresentation, corners: readonly Where[]) => {
    const points = corners.slice(2).flatMap((corner, i) => [corners[0]!, corners[i + 1]!, corner]);
    const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(points.flat(), 3));
    geometry.computeVertexNormals();
    mask.add(plain(geometry), color, [0, 0, 0]);
  };
  for (const side of [1, -1]) {
    /** Every facet is named clockwise as it is on the right. */
    const facing = (corners: readonly Where[]) => (side > 0 ? corners.toReversed() : corners);
    for (const [color, ...corners] of FACETS) facet(color, facing(corners.map((corner) => at(corner, side))));
    for (const [i, corner] of ROUND.slice(0, -1).entries()) {
      const next = ROUND[i + 1]!;
      facet(DEEP, facing([at(corner, side), at(corner, side, 0.016), at(next, side, 0.016), at(next, side)]));
    }
    // As thick as a finger, and dark behind.
    facet(DARK, facing([...ROUND.map((corner) => at(corner, side, 0.016)), [0, 0.001, 0.078], [0, 0.127, 0.054]]).toReversed());
  }
  facet(LIGHT, [at("crown", 1), at("crown", -1), at("bridge", -1), at("nose", -1), at("nose", 1), at("bridge", 1)]);
  facet(DEEP, [at("crown", -1), at("crown", 1), at("crown", 1, 0.016), at("crown", -1, 0.016)]);
  facet(GREY, [at("tooth", 1), at("tooth", -1), at("under", -1), at("under", 1)]);
  facet(DEEP, [at("under", 1), at("under", -1), at("under", -1, 0.016), at("under", 1, 0.016)]);
  // Its nose.
  mask.add(plain(new THREE.ExtrudeGeometry(new THREE.Shape([[-0.0095, 0.012], [-0.0145, 0], [-0.009, -0.0105], [0.009, -0.0105], [0.0145, 0], [0.0095, 0.012]].map(([x, y]) => new THREE.Vector2(x, y))), { depth: 0.006, bevelSize: 0.0012, bevelThickness: 0.0012, bevelSegments: 1 })), DARK, [0, 0.034, 0.109]);
  return thatNods(await mask.glue(), isStill);
};
