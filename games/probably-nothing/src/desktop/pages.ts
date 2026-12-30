// What can be opened on Envio OS besides the first screen itself. A page says what is on it and where: the first screen lays
// real buttons over the drawing, and the televisions in the game look where on the glass somebody has pressed.
import { isStill, type Quality, type Settings } from "../settings.ts";
import { DESKTOP, type Question, SETTINGS } from "../story/desktop-words.ts";
import { type Spot, tapeOf } from "./layout.ts";

export interface Press extends Spot {
  /** What it is called where it is only heard. */
  name: string;
  text: string;
  look: "button" | "choice" | "bar";
  /** Chosen, or as loud as that. Left out where nothing is chosen. */
  isOn?: boolean;
  press: () => void;
}
export interface Page {
  title: string;
  words: readonly { text: string; x: number; y: number; size: number; align: "left" | "center"; room?: number }[];
  presses: readonly Press[];
}
export interface Way {
  text: string;
  press: () => void;
}
export interface Size {
  width: number;
  height: number;
}

/** How loud a thing can be, beside not at all. */
const STEPS_OF_LOUD = 5;
const ROWS = 7;
const MOST_WIDE = 660;
/** Pixels that a finger needs, and a button with the space round it. */
const FINGER = 44;
const LEAST_ROW = FINGER + 4;
/** In a window narrower than this, what a row is about stands above it. */
const NARROW = 520;
const LABEL_ABOVE = 24;

const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(most, value));
/** The buttons at the foot of a page, side by side. */
function waysOut({ width, height }: Size, ways: readonly Way[], row: number): Press[] {
  const gap = 12;
  const wide = Math.min(260, (Math.min(width, MOST_WIDE) - 24 - gap * (ways.length - 1)) / ways.length);
  const left = (width - wide * ways.length - gap * (ways.length - 1)) / 2;
  return ways.map(({ text, press }, i) => ({ name: text, text, look: "button", x: left + i * (wide + gap), y: height - row - 7, width: wide, height: row, press }));
}

const settingsTop = (height: number) => tapeOf(height) + 5;
/** What the settings are drawn in: the window, or as much more below it as they need. */
export function settingsSize({ width, height }: Size): Size {
  return { width, height: Math.max(height, settingsTop(height) + ROWS * (LEAST_ROW + (width < NARROW ? LABEL_ABOVE : 0)) + FINGER + 14) };
}
/** `forget` is null where there is nothing to forget. */
export function settingsPage(size: Size, settings: Settings, change: (change: Partial<Settings>) => void, ways: readonly Way[], forget: (() => void) | null, title: string = DESKTOP.settings): Page {
  const { width, height } = size;
  const above = width < NARROW ? LABEL_ABOVE : 0;
  const top = settingsTop(height);
  const row = clamp((height - top - 14 - FINGER) / ROWS, LEAST_ROW + above, 78);
  const letters = above ? 20 : clamp(row * 0.46, 18, 26);
  const wide = Math.min(MOST_WIDE, width - 20);
  const left = (width - wide) / 2 + 4;
  const labels = above ? 0 : Math.min(200, wide * 0.36);
  const room = wide - labels - 8;
  const line = (index: number, label: string, choices: readonly { text: string; name: string; look: Press["look"]; isOn: boolean; to: Partial<Settings> }[], share = choices.length) => ({
    words: { text: label, x: left, y: top + index * row + (above || row) * 0.5 + letters * 0.35, size: letters, align: "left" as const, room: (labels || room) - 8 },
    presses: choices.map(({ to, ...choice }, i) => ({ ...choice, x: left + labels + (i * room) / share, y: top + index * row + above + 2, width: room / share - 4, height: row - above - 4, press: () => change(to) })),
  });
  const loud = (index: number, key: "music" | "effects" | "voices") => {
    const now = settings.isSilent ? 0 : Math.round(settings[key] * STEPS_OF_LOUD);
    return line(index, SETTINGS[key], Array.from({ length: STEPS_OF_LOUD + 1 }, (_, i) => ({ text: i === 0 ? SETTINGS.off : "", name: `${SETTINGS[key]}: ${i === 0 ? SETTINGS.off : `${i} of ${STEPS_OF_LOUD}`}`, look: i === 0 ? "choice" : "bar", isOn: i === 0 ? now === 0 : i <= now, to: { [key]: i / STEPS_OF_LOUD, isSilent: false } })));
  };
  const yesOrNo = (index: number, key: "isStill" | "hasSoftBackground" | "cueCard", isYes: boolean) =>
    line(index, SETTINGS[key], [true, false].map((value) => ({ text: value ? SETTINGS.yes : SETTINGS.no, name: `${SETTINGS[key]}: ${value ? SETTINGS.yes : SETTINGS.no}`, look: "choice", isOn: isYes === value, to: { [key]: value } })), 4);
  const qualities = (["auto", "low", "medium", "high"] as const).map((quality) => {
    const value: Quality | null = quality === "auto" ? null : quality;
    return { text: SETTINGS.qualities[quality], name: `${SETTINGS.quality}: ${SETTINGS.qualities[quality]}`, look: "choice" as const, isOn: settings.quality === value, to: { quality: value } };
  });
  const lines = [
    loud(0, "music"), loud(1, "effects"), loud(2, "voices"), line(3, SETTINGS.quality, qualities),
    yesOrNo(4, "isStill", settings.isStill ?? isStill()), yesOrNo(5, "hasSoftBackground", settings.hasSoftBackground), yesOrNo(6, "cueCard", settings.cueCard),
  ];
  // Beside the last row, which leaves half of its room free, and smaller than anything else.
  const small: Press[] = forget ? [{ name: SETTINGS.forget, text: SETTINGS.forget, look: "choice", x: left + labels + room * 0.62, y: top + (ROWS - 1) * row + above + 2, width: room * 0.38 - 4, height: row - above - 4, press: forget }] : [];
  return { title, words: lines.map(({ words }) => words), presses: [...lines.flatMap(({ presses }) => presses), ...small, ...waysOut(size, ways, clamp(height - top - ROWS * row - 14, FINGER, 52))] };
}

/** Nobody loses anything by one press. */
export function askingPage(size: Size, question: Question, yes: () => void, no: () => void): Page {
  const { width, height } = size;
  const letters = clamp(height * 0.07, 22, 34);
  return {
    title: question.title,
    words: [question.title, ...question.says].map((text, i) => ({ text, x: width / 2, y: height * 0.32 + i * letters * 1.6, size: letters * (i ? 1 : 1.5), align: "center" })),
    presses: waysOut({ width, height: height * 0.8 }, [{ text: question.yes, press: yes }, { text: question.no, press: no }], 56),
  };
}

/** Squares to choose from, such as years, months and days. */
export function gridPage(size: Size, { title, asks, problem, cells, columns }: { title: string; asks: string; problem: string; cells: readonly { label: string; press: (() => void) | null; column: number; row: number }[]; columns: number }, ways: readonly Way[]): Page {
  const { width, height } = size;
  const top = tapeOf(height) + 46;
  const wide = Math.min(MOST_WIDE, width - 20);
  const left = (width - wide) / 2;
  const foot = 52;
  const rows = Math.max(1, ...cells.map(({ row }) => row + 1));
  const [across, down] = [wide / columns, Math.min(66, (height - top - foot - 38) / rows)];
  const spot = (column: number, row: number) => ({ x: left + column * across + 3, y: top + row * down + 3, width: across - 6, height: down - 6 });
  const small = { size: 21, align: "center" as const };
  return {
    title,
    words: [
      { ...small, text: asks, x: width / 2, y: top - 16 },
      ...cells.filter(({ press }) => !press).map(({ label, column, row }) => ({ ...small, size: 15, text: label, x: left + (column + 0.5) * across, y: top + (row + 0.5) * down + 5 })),
      ...(problem ? [{ ...small, size: 18, text: problem, x: width / 2, y: height - foot - 18 }] : []),
    ],
    presses: [
      ...cells.flatMap(({ label, press, column, row }) => (press ? [{ ...spot(column, row), name: label, text: label, look: "button" as const, press }] : [])),
      ...waysOut(size, ways, foot - 8),
    ],
  };
}
