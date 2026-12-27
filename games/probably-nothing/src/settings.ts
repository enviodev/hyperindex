// What somebody has chosen about how the game looks and sounds. The first screen has it before the game is there, so nothing heavy is imported here.
import { SAVE_KEY } from "./together/last-time.ts";

const QUALITIES = ["low", "medium", "high"] as const;
export type Quality = (typeof QUALITIES)[number];
export interface Settings {
  /** 0 to 1. */
  music: number;
  effects: number;
  voices: number;
  /** Nothing is to be heard for now. How loud each was, it still knows. */
  isSilent: boolean;
  /** Null is whatever this machine can manage. */
  quality: Quality | null;
  /** Null is whatever the system asks for. */
  isStill: boolean | null;
  /** What is far from where one looks is blurred. */
  hasSoftBackground: boolean;
  /** What is said comes up on a card as well. */
  cueCard: boolean;
}
export const USUAL: Settings = { music: 0.7, effects: 0.8, voices: 0.9, isSilent: false, quality: null, isStill: null, hasSoftBackground: true, cueCard: true };

const isVolume = (value: unknown) => typeof value === "number" && value >= 0 && value <= 1;
const isSwitch = (value: unknown) => typeof value === "boolean";
export const SETTING_LOOKS_RIGHT: Record<keyof Settings, (value: unknown) => boolean> = {
  music: isVolume, effects: isVolume, voices: isVolume, isSilent: isSwitch, hasSoftBackground: isSwitch, cueCard: isSwitch,
  quality: (value) => value === null || QUALITIES.some((quality) => quality === value),
  isStill: (value) => value === null || isSwitch(value),
};

/** How loud each is in the end, 0 to 1. */
export const volumesOf = ({ music, effects, voices, isSilent }: Settings): [music: number, effects: number, voices: number] => (isSilent ? [0, 0, 0] : [music, effects, voices]);

function stored(): Record<string, unknown> {
  try {
    const found: unknown = JSON.parse(localStorage.getItem(SAVE_KEY) ?? "{}");
    return typeof found === "object" && found !== null ? (found as Record<string, unknown>) : {};
  } catch {
    // Private browsing, a sandbox, or half a save.
    return {};
  }
}
export function settingsHere(): Settings {
  const there = stored();
  return Object.fromEntries(Object.entries(USUAL).map(([name, usual]) => [name, SETTING_LOOKS_RIGHT[name as keyof Settings](there[name]) ? there[name] : usual])) as unknown as Settings;
}
/** Leaves everything else in the save as it is. */
export function keepSettings(change: Partial<Settings>): void {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({ ...stored(), ...change }));
  } catch {
    // As above.
  }
}

let chosen: Settings["isStill"] = null;
/** Asked for once: every picture wants to know, and to ask took a third of its time. */
let system: MediaQueryList | null = null;
/** Nothing is to sway, flicker or fly: by the settings, or else by the system. */
export const isStill = (): boolean => chosen ?? (system ??= matchMedia("(prefers-reduced-motion: reduce)")).matches;
/** The class is for the style sheets. */
export function setStill(still: Settings["isStill"]): void {
  chosen = still;
  document.documentElement.classList.toggle("is-still", isStill());
}
