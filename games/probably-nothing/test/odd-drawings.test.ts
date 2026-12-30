// The drawings of the odd ones out, and what each does when it is found.
import { afterEach, expect, test, vi } from "vitest";
import { cutOutOdd, ODD_SIDE } from "../src/cabin/odd-drawings.ts";
import { type Pose, TURNS } from "../src/ride/odd-one.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";

afterEach(() => vi.unstubAllGlobals());

interface Box { left: number; top: number; right: number; bottom: number }
/** How far the crayon goes on the first sheet that is drawn on, and with how many colours. What is coloured in stays inside a clip, and has a line round it. */
function drawnOf(ride: RideId): Box & { colors: number } {
  const reach: Box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  const colors = new Set<unknown>();
  let sheets = 0;
  const makeSheet = () => {
    const isDrawing = sheets++ === 0;
    let points: [number, number][] = [];
    let clips = 0;
    const kept: number[] = [];
    const pen: Record<string, unknown> = {
      lineWidth: 1,
      getContext: () => pen,
      save: () => kept.push(clips),
      restore: () => (clips = kept.pop()!),
      clip: () => clips++,
      beginPath: () => (points = []),
      moveTo: (x: number, y: number) => points.push([x, y]),
      lineTo: (x: number, y: number) => points.push([x, y]),
      // Never further out than its ends and the point that it is drawn towards.
      quadraticCurveTo: (nearX: number, nearY: number, x: number, y: number) => points.push([nearX, nearY], [x, y]),
      stroke: () => {
        if (!isDrawing) return;
        colors.add(pen.strokeStyle);
        const half = (pen.lineWidth as number) / 2;
        if (clips === 0) for (const [x, y] of points) Object.assign(reach, { left: Math.min(reach.left, x - half), top: Math.min(reach.top, y - half), right: Math.max(reach.right, x + half), bottom: Math.max(reach.bottom, y + half) });
      },
    };
    pen.canvas = pen;
    for (const quiet of ["fill", "closePath", "translate", "rotate", "fillText", "fillRect", "drawImage"]) pen[quiet] = () => {};
    return pen;
  };
  vi.stubGlobal("document", { createElement: makeSheet });
  cutOutOdd(ride);
  return { ...reach, colors: colors.size };
}

/** What the scissors leave round it, in dots: it has to fit on the sheet as well. */
const WHITE_EDGE = 12;

test("every drawing fits on its sheet with its white edge, and fills it", () => {
  const wrong = RIDES.flatMap((ride) => {
    const { left, top, right, bottom, colors } = drawnOf(ride);
    const faults = [
      Math.min(left, top, ODD_SIDE - right, ODD_SIDE - bottom) < WHITE_EDGE && "is cut off",
      Math.max(right - left, bottom - top) < ODD_SIDE * 0.7 && "is small",
      Math.abs(left + right - ODD_SIDE) / 2 > ODD_SIDE * 0.08 && "is to one side",
      colors < 2 && "is all in one colour",
    ];
    return faults.filter(Boolean).map((fault) => `${ride} ${fault}: ${[left, top, right, bottom].map(Math.round).join()}`);
  });
  expect(wrong).toEqual([]);
});

const AT_REST: Required<Pose> = { x: 0, y: 0, turn: 0, roll: 0, wide: 1, tall: 1 };
/** Pictures in the 2.2 seconds that a turn takes. */
const PICTURES = 66;

test("what is found does something, ends as it began, and never jumps on the way", () => {
  const wrong = RIDES.flatMap((ride) => {
    const poses = Array.from({ length: PICTURES + 1 }, (_, i) => ({ ...AT_REST, ...TURNS[ride](i / PICTURES) }));
    // All the way round is where it was.
    const upright = (pose: Required<Pose>) => ({ ...pose, turn: Math.atan2(Math.sin(pose.turn), Math.cos(pose.turn)) });
    const away = (one: Required<Pose>, other: Required<Pose>) => Math.max(...Object.keys(AT_REST).map((key) => Math.abs(one[key as keyof Pose] - other[key as keyof Pose])));
    const steps = poses.slice(1).map((pose, i) => away(pose, poses[i]!));
    const faults = [
      Math.max(away(upright(poses[0]!), AT_REST), away(upright(poses.at(-1)!), AT_REST)) > 1e-6 && "doesn't end as it began",
      Math.max(...poses.map((pose) => away(pose, AT_REST))) < 0.05 && "does nothing",
      Math.max(...steps) > 0.35 && `jumps by ${Math.max(...steps).toFixed(2)}`,
    ];
    return faults.filter(Boolean).map((fault) => `${ride} ${fault}`);
  });
  expect(wrong).toEqual([]);
});
