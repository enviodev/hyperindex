import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BeadMaze } from "../src/play/machines/bead-maze.ts";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
const silent = new Proxy({}, { get: () => () => {} }) as MachineSounds;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const run = (maze: BeadMaze, seconds: number) => {
  for (let time = 0; time < seconds; time += DT) maze.update(DT);
};
const wire = ({ grips: [grip] }: BeadMaze) => {
  if (grip?.verb !== "pull") throw new Error("nothing to slide");
  return grip;
};
/** Slides it to where it is right in front of a door. */
const slideTo = (maze: BeadMaze, door: number) => {
  const { path, onMove } = wire(maze);
  const before = -0.6 + door * 0.375;
  const shares = Array.from({ length: 401 }, (_, i) => i / 400);
  const off = (t: number) => Math.hypot(path(t).x - before, path(t).y - 0.115);
  onMove!(shares.reduce((best, t) => (off(t) < off(best) ? t : best)));
};

test("a wrong door opens and shuts again, and the right one takes all three", async () => {
  const maze = await BeadMaze.load(silent);
  maze.open();
  const seen: object[] = [];
  const look = () => seen.push({ open: maze.openDoors, home: maze.home, isDelivered: maze.isDelivered });
  for (const door of [0, 1, 2, 3]) {
    slideTo(maze, door);
    run(maze, 1.2);
    look();
    run(maze, 1.5);
  }
  look();
  wire(maze).onMove!(1);
  wire(maze).onDone();
  run(maze, 0.6);
  look();
  run(maze, 4.6);
  look();
  expect({ seen, isOver: maze.isOver }).toEqual({
    seen: [
      ...[0, 1, 2, 3].map((door) => ({ open: [door], home: 0, isDelivered: false })),
      { open: [], home: 0, isDelivered: false },
      { open: [4], home: 0, isDelivered: true },
      { open: [], home: 3, isDelivered: true },
    ],
    isOver: true,
  });
});

test("let go of on a hill, it rolls back to the last door it has passed", async () => {
  const maze = await BeadMaze.load(silent);
  maze.open();
  const { path, onMove, rest } = wire(maze);
  const rolls = [0.05, 0.3, 0.55, 0.7, 0.9].map((t) => {
    onMove!(t);
    const { x } = path(rest!());
    return { isBehind: rest!() <= t, door: Math.round((x + 0.6) / 0.375) + 0 };
  });
  expect(rolls).toEqual([-1, 0, 1, 2, 3].map((door) => ({ isBehind: true, door })));
});

test("everybody looks as long as something is on the wire, and left alone all of them are home", async () => {
  const maze = await BeadMaze.load(silent);
  maze.open();
  wire(maze).onMove!(0.4);
  run(maze, 0.5);
  const peeking = maze.peeking;
  maze.finish();
  run(maze, 1);
  expect({ peeking, home: maze.home, after: maze.peeking, isOver: maze.isOver, next: maze.next }).toEqual({ peeking: 5, home: 3, after: 0, isOver: true, next: null });
});
