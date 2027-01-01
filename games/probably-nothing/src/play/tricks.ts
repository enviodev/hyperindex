import type { GameAudio } from "../engine/audio.ts";
import { clamp, smoothstep } from "../engine/math.ts";
import { type JokeThing, JOKE_THINGS } from "../world/joke-things.ts";

/** How something on a shelf is moved from where it stands: metres along the shelf, up and towards the hall, radians, and shares of its own width and height. Its lowest point is on its board whichever way it is turned, and `y` is how far it is above that. */
export interface TrickPose {
  x: number;
  y: number;
  z: number;
  /** Forwards, round, and to a side. */
  tilt: number;
  turn: number;
  lean: number;
  wide: number;
  tall: number;
}
export interface Trick {
  kind: TrickKind;
  seconds: number;
  /** From 0 to 1. It begins and ends where it stood. */
  at(share: number): TrickPose;
  /** The same, but it moves only so much of the way. */
  smaller(by: number): Trick;
}
/** Of the share of its time that has gone, and of the seconds. */
type Move = (share: number, seconds: number) => Partial<TrickPose>;

const HOME: TrickPose = { x: 0, y: 0, z: 0, tilt: 0, turn: 0, lean: 0, wide: 1, tall: 1 };
const arc = (share: number): number => Math.sin(clamp(share, 0, 1) * Math.PI);
const wave = (share: number, times: number): number => Math.sin(share * times * 2 * Math.PI);
/** Goes there, stays, and comes back. */
const there = (seconds: number, from: number, until: number, back: number): number => smoothstep(0, from, seconds) * (1 - smoothstep(until, back, seconds));
/** Comes to rest at both of its ends. */
const settles = (share: number): number => smoothstep(0, 0.12, share) * (1 - share) ** 1.5;

const KINDS = {
  /** What everything does that isn't a joke. */
  hops: { seconds: 0.55, move: (share) => ({ y: arc(share) * 0.1, lean: wave(share, 1) * 0.16 }) },
  /** It pours. */
  tips: { seconds: 1.1, move: (_, seconds) => ({ lean: -0.7 * there(seconds, 0.4, 0.65, 1.1) }) },
  spins: { seconds: 1.2, move: (share) => ({ turn: 4 * Math.PI * (1 - (1 - share) ** 3), lean: 0.12 * wave(share, 3) * settles(share) }) },
  /** Nobody is in it. */
  turnsRound: { seconds: 1.8, move: (share) => ({ turn: 2 * Math.PI * smoothstep(0, 1, share) }) },
  rocks: { seconds: 1, move: (share) => ({ lean: 0.4 * wave(share, 1.5) * (1 - share) }) },
  snaps: { seconds: 0.6, move: (_, seconds) => (seconds < 0.1 ? { tall: 1 - 0.28 * arc(seconds / 0.1), wide: 1 + 0.12 * arc(seconds / 0.1) } : { y: 0.14 * arc((seconds - 0.1) / 0.4) }) },
  /** The chain is too short. */
  isHeldBack: { seconds: 0.7, move: (_, seconds) => ({ z: 0.05 * there(seconds, 0.15, 0.4, 0.7), lean: 0.1 * (seconds > 0.15 ? wave((seconds - 0.15) / 0.55, 2) * (1 - (seconds - 0.15) / 0.55) : 0) }) },
  shivers: { seconds: 0.8, move: (share) => ({ lean: 0.12 * wave(share, 9) * (1 - share), x: 0.022 * wave(share, 9) * (1 - share), y: 0.012 * Math.abs(wave(share, 9)) * (1 - share) }) },
  breathes: { seconds: 1.2, move: (share) => ({ tall: 1 - 0.14 * wave(share, 1) ** 2, wide: 1 + 0.1 * wave(share, 1) ** 2 }) },
  marches: { seconds: 1, move: (share) => ({ y: 0.03 * Math.abs(wave(share, 2)), lean: 0.12 * wave(share, 2), turn: 0.12 * wave(share, 1) }) },
  bows: { seconds: 0.9, move: (_, seconds) => ({ tilt: 0.45 * there(seconds, 0.35, 0.5, 0.9) }) },
  /** Nothing is in it, and that takes a while. */
  isLate: { seconds: 1.3, move: (_, seconds) => ({ y: 0.05 * arc((seconds - 0.9) / 0.4) }) },
  /** It is a rock. */
  doesNothing: { seconds: 0.5, move: () => ({}) },
} as const satisfies Record<string, { seconds: number; move: Move }>;
export type TrickKind = keyof typeof KINDS;

const all = <Kind extends TrickKind, Name extends JokeThing>(kind: Kind, ...names: Name[]): Record<Name, Kind> => Object.fromEntries(names.map((name) => [name, kind])) as Record<Name, Kind>;
/** What each joke does once it has been read. Whoever adds one has to say. */
export const TRICKS = {
  ...all("tips", "teapot", "icedTea", "lemonade", "mug", "jamJar", "paintPot", "basket", "popcorn", "yamSalad", "brokenPot"),
  ...all("spins", "twoCoins", "coin", "coinBed", "dice", "tooth", "trophy", "partyHat", "lifebelt", "fan", "eraser", "crown"),
  ...all("rocks", "moon", "beanbag", "penguin", "cookieJar", "piggyBank", "snowGlobe", "toyBoat", "elephant", "scales", "bananas", "yams", "sunshade", "hamsterWheel"),
  ...all("snaps", "mousetrap", "scissors", "openSafe", "bigButton", "camera", "stamp", "gavel", "whisk", "tradingCards", "lightSwitch", "keysOnHook"),
  ...all("shivers", "pulledPlug", "toyRobot", "graphicsCard", "typewriter", "lightbulb", "toyTelephone", "laptop", "calculator", "coinTap", "rocket"),
  ...all("breathes", "swag", "knitting", "slippers", "gift", "bread", "croissant", "windowCurtains", "postParcel", "beanstalk", "alpacaSocks", "doormat"),
  ...all("marches", "toyDog", "stepladder", "shorts", "toyHouse", "toyBank", "bat", "queuePosts", "toyCar", "smileyBills", "abacus", "alarmClock", "duck"),
  ...all("bows", "ballotBox", "scroll", "calendar", "glasses", "magnifier", "binoculars", "handMirror", "twoBooks", "trumpet", "torch", "drawer", "floorboard", "pocketWatch", "padlock", "yellowPad", "newspaper"),
  ...all("isLate", "emptyBox", "emptyJar"),
  ...all("turnsRound", "bossChair"),
  ...all("isHeldBack", "penOnChain"),
  ...all("doesNothing", "petRock"),
} satisfies Record<JokeThing, TrickKind>;

const nameOf = new Map<unknown, JokeThing>((Object.keys(JOKE_THINGS) as JokeThing[]).map((name) => [JOKE_THINGS[name], name]));
/** On rides on which nobody laughs it moves half as far, and nothing spins. */
const QUIET = { size: 0.5, insteadOf: { spins: "bows", turnsRound: "bows" } as Partial<Record<TrickKind, TrickKind>> };
/** What something on a shelf does, by what it is: one of `JOKE_THINGS` or anything else. */
export function trickOf(thing: unknown, { isQuiet = false }: { isQuiet?: boolean } = {}): Trick {
  const name = nameOf.get(thing), usual: TrickKind = name ? TRICKS[name] : "hops";
  const kind = (isQuiet && QUIET.insteadOf[usual]) || usual, { seconds, move }: { seconds: number; move: Move } = KINDS[kind];
  const sized = (size: number): Trick => ({
    kind, seconds, smaller: (by) => sized(size * by),
    at: (share) => {
      const by = { ...HOME, ...(share > 0 && share < 1 ? move(share, share * seconds) : {}) };
      return { x: by.x * size, y: by.y * size, z: by.z * size, tilt: by.tilt * size, turn: by.turn * size, lean: by.lean * size, wide: 1 + (by.wide - 1) * size, tall: 1 + (by.tall - 1) * size };
    },
  });
  return sized(isQuiet ? QUIET.size : 1);
}
/** Softer than what is heard when something has been read. Most make no sound at all. */
export function soundOfTrick({ kind }: Trick, audio: Pick<GameAudio, "impact" | "tock" | "pop">): void {
  if (kind === "tips") audio.impact(0.25, 0.9, "glass");
  if (kind === "spins" || kind === "turnsRound") audio.tock(4, 0.3);
  if (kind === "snaps" || kind === "isHeldBack") audio.pop(1, 0.3);
}
