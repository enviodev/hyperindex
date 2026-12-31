import type { GameAudio } from "../engine/audio.ts";
import { clamp } from "../engine/math.ts";
import type { MadeOf } from "../engine/toy-sounds.ts";

/** What hands ask of the sounds. */
export interface HandAudio extends Pick<GameAudio, "key" | "pop" | "boing" | "ratchet"> {
  /** Something made of this is struck. It begins `later` seconds from now, and what is higher than `below` hertz is left out. */
  hit?(madeOf: MadeOf, volume: number, pitch: number, how?: { later?: number; below?: number }): void;
}
/** What a press sounds like: a dial, a key or a page, a button of a toy, or nothing, because the thing itself answers at once. */
export type Click = "key" | "button" | "quiet";

/** Fingers close round it, and brush over it once they have it. */
const TAKEN = { volume: 0.35, pitch: 1.12, brushesAfter: 0.045 };
/** Kilograms from which on it doesn't come at once. The brush is heard first, then its weight, so many times lower. */
const HEAVY = { from: 1.2, after: 0.06, lower: 2 ** (-3 / 12) };
/** Hertz above which a hand swallows the sound of what is in it. */
const SWALLOWED_ABOVE = 2600;
/** How each is struck, so that all of them are about as loud in a hand as src/engine/loudness.ts wants it. */
const STRUCK: Record<MadeOf, { volume: number; pitch: number; below: number }> = {
  wood: { volume: 1, pitch: 1, below: SWALLOWED_ABOVE },
  box: { volume: 0.8, pitch: 1, below: SWALLOWED_ABOVE },
  // It rings on.
  brass: { volume: 0.35, pitch: 1, below: SWALLOWED_ABOVE },
  felt: { volume: 0.85, pitch: 1, below: SWALLOWED_ABOVE },
  // As low as felt, and as short. In a hand it is a duck, and a duck is small.
  rubber: { volume: 1, pitch: 1.5, below: SWALLOWED_ABOVE },
  // Nothing would be left of these two under a hand.
  glass: { volume: 1, pitch: 1, below: 7000 },
  paper: { volume: 0.6, pitch: 1, below: 7000 },
};
/** Skin on a thing: cloth, quick and soft. */
const BRUSH = { madeOf: "felt", volume: 0.12, pitch: 2.1 } as const;
/** It comes down on wood, which answers a moment later. */
const LANDED = { volume: 0.7, wood: 0.35, woodAfter: 0.012 };
/** A handle is held already, so it is heard less: when a hand closes on it, and when it can go no further. */
const HANDLE = { taken: 0.18, pitch: 1.25, stopped: 0.8 };
const BUTTON = { pitch: 0.8, volume: 0.85 };

const isHeavy = (mass: number) => mass > HEAVY.from;
/** Somebody has this in the hand now. */
export function taken(audio: HandAudio, madeOf: MadeOf, mass: number): void {
  const { volume, pitch, below } = STRUCK[madeOf];
  audio.hit?.(madeOf, TAKEN.volume * volume, TAKEN.pitch * pitch * (isHeavy(mass) ? HEAVY.lower : 1), { below, later: isHeavy(mass) ? HEAVY.after : 0 });
  audio.hit?.(BRUSH.madeOf, BRUSH.volume, BRUSH.pitch, { later: isHeavy(mass) ? 0 : TAKEN.brushesAfter });
}
/** It has come down in its place. */
export const landed = (audio: HandAudio, madeOf: MadeOf, mass: number): void => comeDown(audio, madeOf, mass, 1);
/** Nobody wanted it there, and it is back where it stood. */
export const putBack = (audio: HandAudio, madeOf: MadeOf, mass: number): void => comeDown(audio, madeOf, mass, 0.5);
function comeDown(audio: HandAudio, madeOf: MadeOf, mass: number, share: number): void {
  const { volume, wood, woodAfter } = LANDED;
  audio.hit?.(madeOf, volume * STRUCK[madeOf].volume * share, STRUCK[madeOf].pitch * (isHeavy(mass) ? HEAVY.lower : 1));
  // As with everything that falls: heavy is low.
  audio.hit?.("box", wood * share, clamp((0.2 / mass) ** (1 / 3), 0.5, 1.9), { later: woodAfter });
}
export function tookHandle(audio: HandAudio, madeOf: MadeOf): void {
  const { volume, pitch, below } = STRUCK[madeOf];
  audio.hit?.(madeOf, HANDLE.taken * volume, HANDLE.pitch * pitch, { below });
}
/** It has gone all the way, and knocks against whatever holds it. A sheet or a cloth has nothing to knock with. */
export function handleStopped(audio: HandAudio, madeOf: MadeOf): void {
  if (madeOf === "paper" || madeOf === "felt") tookHandle(audio, madeOf);
  else comeDown(audio, madeOf, 0.2, HANDLE.stopped);
}
export function clicked(audio: HandAudio, click: Click): void {
  if (click === "key") audio.key();
  if (click === "button") audio.pop(BUTTON.pitch, BUTTON.volume);
}
