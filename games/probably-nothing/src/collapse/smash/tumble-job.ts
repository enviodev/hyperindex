// What the page and the worker of `tumble.ts` tell each other. It holds nothing of the engine, or that would be in the page as well.
// All places are metres from the wagon in line space, and all times are seconds of the pieces from the blow on.

export type Three = readonly [x: number, y: number, z: number];
export type Four = readonly [x: number, y: number, z: number, w: number];
export interface Box {
  middle: Three;
  half: Three;
}
/** What a kind of piece is as far as others can feel it, before it is sized. */
export type Shape = { ball: number; middle: Three } | { boxes: readonly Box[] };
export interface Placed {
  shape: Shape;
  size: Three;
  at: Three;
  turn: Four;
}
export interface Thrown extends Placed {
  leaves: number;
  speed: Three;
  spin: Three;
}
/** It goes its own way, whatever is in it: `NUMBERS` for its place and its turn, `STEPS` times a second. */
export interface Toppling extends Placed {
  leaves: number;
  way: Float32Array;
}
export interface Job {
  seconds: number;
  /** How high the floor is. */
  floor: number;
  eye: Three;
  thrown: readonly Thrown[];
  toppling: readonly Toppling[];
  standing: readonly Placed[];
}
export interface Recording {
  /** `NUMBERS` for a piece, one piece after the other, `FRAMES` times a second. */
  places: Int16Array;
  frames: number;
  /** Pieces that came too close to the driver, or that ended up where nothing can lie. */
  spoilt: readonly number[];
  /** That it took. */
  milliseconds: number;
}
/** A second, and how many of them are kept. */
export const STEPS = 60;
export const FRAMES = 30;
/** For one piece at one moment: where it is, and how it is turned. */
export const NUMBERS = 7;
/** What a metre is in the recording, and the most that a part of a turn can be. */
export const UNITS = { metre: 500, turn: 32767 } as const;
