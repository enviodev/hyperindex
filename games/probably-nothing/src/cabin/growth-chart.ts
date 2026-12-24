import * as THREE from "three";
import type { ChapterId } from "../../shared/chapters.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";

/** In the order that they happened, which isn't the order they are ridden in. */
export const MARKS: readonly { ride: ChapterId; year: string; says: string }[] = [
  { ride: "genesis", year: "2015", says: "the first payment" },
  { ride: "dao", year: "2016", says: "the marble robbery" },
  { ride: "kitties", year: "2017", says: "so many cats" },
  { ride: "defi", year: "2020", says: "lemons go up" },
  { ride: "jpegs", year: "2022", says: "pictures. May" },
  { ride: "peg", year: "2022", says: "the paper dollar. still May" },
  { ride: "merge", year: "2022", says: "hamsters asleep" },
  { ride: "halt", year: "2022", says: "he wants his duck" },
  { ride: "weekend", year: "2023", says: "the bank was shut" },
  { ride: "letters", year: "2023", says: "secret post" },
  { ride: "locks", year: "2026", says: "TOOT" },
  { ride: "head", year: "2026", says: "now!!" },
];
export const CHART = { width: 0.25, height: 1.25 };
const DOTS = { width: 300, height: 1500 };

/** A paper strip that somebody has been measured against, except that it isn't them that has grown. */
export function growthChart(ridden: ReadonlySet<string>): THREE.Mesh {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [DOTS.width, DOTS.height];
  const context = canvas.getContext("2d")!;
  const write = (text: string, x: number, y: number, size: number, color: string) => {
    context.font = `400 ${size}px ${FONTS.hand}`;
    context.fillStyle = color;
    context.fillText(text, x, y, DOTS.width - x - 8);
  };
  context.fillStyle = "#fbf0d4";
  context.fillRect(0, 0, DOTS.width, DOTS.height);
  context.fillStyle = "#e9785f";
  context.fillRect(0, 0, 44, DOTS.height);
  context.fillStyle = "#fbf0d4";
  for (let y = 20; y < DOTS.height; y += 20) context.fillRect(0, y, y % 100 === 0 ? 34 : 18, 3);
  write("HOW BIG", 62, 62, 60, "#24407a");
  write("IT'S GOT", 62, 122, 60, "#24407a");
  for (const [i, { ride, year, says }] of MARKS.entries()) {
    if (!ridden.has(ride)) continue;
    const y = DOTS.height - 60 - i * 108;
    context.fillStyle = "#5a4a3c";
    context.save();
    context.translate(44, y);
    context.rotate(Math.sin(i * 7) * 0.02);
    context.fillRect(0, 0, 244, 4);
    context.restore();
    write(year, 60, y - 44, 44, "#c23f2d");
    write(says, 60, y - 10, 33, "#33271d");
  }
  const material = new THREE.MeshStandardMaterial({ map: canvasTexture(canvas), roughness: 0.95 });
  litByHalls(material);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(CHART.width, CHART.height), material);
  mesh.receiveShadow = true;
  return mesh;
}
