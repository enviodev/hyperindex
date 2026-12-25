import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { edgeFor } from "../src/toys/mask-on.ts";
import { type StopLayout, STOPS_BEFORE, stopLayout } from "../src/toys/mask-stop.ts";
import { type Pencil, VIEWS } from "../src/toys/mask-views.ts";
import { MASKS } from "../src/toys/masks.ts";
import { wearOnDuck } from "../src/toys/on-the-duck.ts";
import { AT_THE_STOP, inTheMirror } from "../src/toys/stop-words.ts";

/** A metre on the board, in pixels, where the wagon stops. */
const metreAt = (width: number, height: number): number => {
  const fov = 62 + Math.max(0, Math.min(16, (1.5 - width / height) * 14));
  return height / (2 * Math.tan((fov * Math.PI) / 360) * STOPS_BEFORE);
};
const closest = ({ pegs }: StopLayout): number => Math.min(...pegs.flatMap((a, i) => pegs.slice(i + 1).map((b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)))));

describe("the dressing-up corner", () => {
  it.each([[1280, 720], [390, 844]])("fits into a picture of %i by %i, with every hook as wide as a finger", (width, height) => {
    const layout = stopLayout(width < height, MASKS.length);
    const metre = metreAt(width, height);
    expect({
      hooks: layout.pegs.length,
      fits: layout.width * metre <= width && layout.height * metre <= height,
      isAsWideAsAFinger: closest(layout) * metre >= 44,
      isOnTheBoard: layout.pegs.every(({ x, y }) => Math.abs(x) < layout.width / 2 && Math.abs(y) < layout.height / 2),
    }).toEqual({ hooks: 8, fits: true, isAsWideAsAFinger: true, isOnTheBoard: true });
  });

  it("sits on the same place of the duck however she is made, turned, carried or as large", () => {
    const body = () => new THREE.Mesh(new THREE.BoxGeometry(0.6, 1, 0.8).translate(0, 0.5, 0));
    const carried = new THREE.Group().add(new THREE.Group().add(body()));
    carried.position.set(3, 1, -2);
    carried.rotation.y = 0.35;
    carried.scale.setScalar(0.16);
    const worn = [new THREE.Group().add(body()), carried].map((duck) => wearOnDuck(duck, new THREE.Group(), false));
    const place = (mask: THREE.Object3D) => [...mask.position.toArray(), mask.scale.x].map((metres) => Number(metres.toFixed(3)));
    expect([place(worn[1]!), place(worn[0]!).every(Number.isFinite)]).toEqual([place(worn[0]!), true]);
  });

  it("tells whoever can't see the mirror what is in it, without a long dash", () => {
    const told = [...MASKS.map(inTheMirror), ...Object.values(AT_THE_STOP)];
    expect(told.filter((text) => text.length < 6 || /[\u2013\u2014]/.test(text))).toEqual(["Go on"]);
  });
});

/** Writes down where it draws, and draws nothing. */
function pretendPencil(): { pencil: Pencil; strokes: number } {
  const counted = { strokes: 0 };
  const pencil = new Proxy({}, {
    get: (_, name) => {
      if (name === "measureText") return () => ({ width: 100 });
      if (name === "createRadialGradient") return () => ({ addColorStop: () => {} });
      return (...numbers: unknown[]) => {
        if (numbers.some((number) => typeof number === "number" && !Number.isFinite(number))) throw new Error(`${String(name)}(${numbers.join(", ")})`);
        if (name === "ellipse" && ((numbers[2] as number) < 0 || (numbers[3] as number) < 0)) throw new Error("An ellipse smaller than nothing");
        counted.strokes++;
      };
    },
    set: () => true,
  }) as unknown as Pencil;
  return Object.assign(counted, { pencil });
}

describe("the ride through a mask", () => {
  it("has an edge for every mask but the bare face, and a trick for each", () => {
    const [width, height] = [390, 844];
    const size = { width, height, edge: edgeFor(width, height) };
    const drawnBy = (draw: (pencil: Pencil) => void) => {
      const sheet = pretendPencil();
      draw(sheet.pencil);
      return sheet.strokes;
    };
    const seen = MASKS.map(({ id }) => {
      const { draw, seconds } = VIEWS[id];
      const moments = Array.from({ length: 40 }, (_, i) => drawnBy((pencil) => draw(pencil, size, (i / 40) * seconds)));
      return { id, hasEdge: drawnBy((pencil) => draw(pencil, size, null)) > 0, hasTrick: moments.some((strokes) => strokes > 0), isShort: seconds < 10 };
    });
    expect(seen).toEqual(MASKS.map(({ id }) => ({ id, hasEdge: id !== "me", hasTrick: true, isShort: true })));
  });
});
