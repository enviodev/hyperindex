import type { GameAudio } from "./audio.ts";

/**
 * How loud everything in the game is meant to be: the one place where sounds are weighed against each other. All of it is in LUFS
 * at the usual settings, in the hall of the first ride, with its echo. For what sounds once it is the loudest 400 ms.
 * The gains beside each sound in audio.ts come from here: `node scripts/set-loudness.ts` says which gain meets its target,
 * and test/loudness.test.ts holds them to it.
 */
type Role =
  /** The player did it just now. */
  | "hand"
  /** Something beside the line does it by itself. */
  | "world"
  /** It wants to be noticed. */
  | "signal"
  | "giant";
interface Level {
  role: Role;
  target: number;
  /** How it is asked for as a rule. */
  plays: (audio: GameAudio) => unknown;
  /** Goes on until somebody ends it. */
  ends?: (audio: GameAudio) => void;
}

type Method = { [Name in keyof GameAudio]: GameAudio[Name] extends (...given: never[]) => unknown ? Name : never }[keyof GameAudio];
/** Voices and songs have their numbers below, and the rest makes no sound of its own. */
type NoEffect = "speak" | "voiceLoudness" | "play" | "stop" | "musicBox" | "gateMusic" | "hushMusic" | "setHash" | "setVolume" | "setRoom" | "prepareRooms" | "setQuiet" | "update" | "wake" | "note" | "from" | "listensFrom" | "sits" | "setWheels" | "wheelIs";
/** A new effect that isn't in here doesn't compile. */
export const EFFECTS: Record<Exclude<Method, NoEffect>, readonly Level[]> = {
  // ---- What goes on all the time ----
  setCart: [{ role: "world", target: -36, plays: (audio) => audio.setCart(3), ends: (audio) => audio.setCart(0) }],
  setWind: [{ role: "world", target: -46, plays: (audio) => audio.setWind(0.0625), ends: (audio) => audio.setWind(0) }],
  setRigs: [{ role: "world", target: -31, plays: (audio) => audio.setRigs(0.3), ends: (audio) => audio.setRigs(0) }],
  setSteam: [{ role: "world", target: -34, plays: (audio) => audio.setSteam(0.22), ends: (audio) => audio.setSteam(0) }],
  cryo: [{ role: "world", target: -40, plays: (audio) => audio.cryo(0.16), ends: (audio) => audio.cryo(0) }],
  hum: [{ role: "world", target: -30, plays: (audio) => audio.hum(1), ends: (audio) => audio.hum(0) }],
  // ---- Under the wagon and beside it ----
  railJoint: [{ role: "world", target: -33, plays: (audio) => audio.railJoint() }],
  coldLamp: [{ role: "world", target: -31, plays: (audio) => audio.coldLamp() }],
  plate: [{ role: "world", target: -28, plays: (audio) => audio.plate() }],
  meow: [{ role: "world", target: -28, plays: (audio) => audio.meow() }],
  bell: [{ role: "world", target: -28, plays: (audio) => audio.bell() }],
  creak: [{ role: "world", target: -30, plays: (audio) => audio.creak() }],
  squeak: [{ role: "world", target: -27, plays: (audio) => audio.squeak() }],
  rattle: [{ role: "world", target: -31, plays: (audio) => audio.rattle(12, 0.7, "wood") }],
  door: [{ role: "world", target: -27, plays: (audio) => audio.door(1.2) }],
  brake: [{ role: "world", target: -30, plays: (audio) => audio.brake() }],
  // ---- What the player did ----
  key: [{ role: "hand", target: -30, plays: (audio) => audio.key() }],
  pickUp: [{ role: "hand", target: -28, plays: (audio) => audio.pickUp() }],
  read: [{ role: "hand", target: -28, plays: (audio) => audio.read(0) }],
  clunk: [{ role: "hand", target: -26, plays: (audio) => audio.clunk() }],
  denied: [{ role: "hand", target: -27, plays: (audio) => audio.denied() }],
  confirm: [{ role: "hand", target: -26, plays: (audio) => audio.confirm() }],
  scrape: [{ role: "hand", target: -30, plays: (audio) => audio.scrape() }],
  unfold: [{ role: "hand", target: -29, plays: (audio) => audio.unfold() }],
  tock: [{ role: "hand", target: -27, plays: (audio) => audio.tock() }],
  boing: [{ role: "hand", target: -26, plays: (audio) => audio.boing() }],
  pop: [{ role: "hand", target: -26, plays: (audio) => audio.pop() }],
  ratchet: [{ role: "hand", target: -28, plays: (audio) => audio.ratchet(0.5) }],
  impact: [{ role: "hand", target: -28, plays: (audio) => audio.impact(0.2, 4) }],
  hit: [{ role: "hand", target: -27, plays: (audio) => audio.hit("wood", 0.7, 1) }],
  thump: [{ role: "hand", target: -26, plays: (audio) => audio.thump() }],
  tear: [{ role: "hand", target: -26, plays: (audio) => audio.tear() }],
  tape: [{ role: "hand", target: -27, plays: (audio) => audio.tape() }],
  /** What the printer strikes in 400 ms. */
  strike: [{ role: "hand", target: -34, plays: (audio) => Array.from({ length: 11 }, () => audio.strike()) }],
  // ---- What wants to be noticed ----
  ring: [{ role: "signal", target: -22, plays: (audio) => audio.ring() }],
  toot: [
    { role: "signal", target: -21, plays: (audio) => audio.toot() },
    // Somebody answers from the other end of the line.
    { role: "signal", target: -30, plays: (audio) => audio.toot(0.6, 1) },
  ],
  kettle: [{ role: "signal", target: -22, plays: (audio) => audio.kettle(0.8) }],
  fanfare: [{ role: "signal", target: -21, plays: (audio) => audio.fanfare() }],
  horn: [{ role: "signal", target: -24, plays: (audio) => audio.horn() }],
  powerDown: [{ role: "signal", target: -24, plays: (audio) => audio.powerDown() }],
  // ---- Somebody enormous ----
  giantStep: [
    { role: "giant", target: -30, plays: (audio) => audio.giantStep(0.15) },
    { role: "giant", target: -24, plays: (audio) => audio.giantStep(0.3) },
    { role: "giant", target: -17, plays: (audio) => audio.giantStep(0.55) },
    { role: "giant", target: -10, plays: (audio) => audio.giantStep(0.9) },
  ],
  giantCreak: [{ role: "giant", target: -27, plays: (audio) => audio.giantCreak() }],
  giantBreath: [{ role: "giant", target: -24, plays: (audio) => audio.giantBreath() }],
  stomp: [{ role: "giant", target: -16, plays: (audio) => audio.stomp() }],
  roll: [{ role: "giant", target: -20, plays: (audio) => audio.roll() }],
  // ---- Ducks that sing ----
  quack: [{ role: "world", target: -27, plays: (audio) => audio.quack(audio.note(4)) }],
};

/**
 * Of a whole line. Games for something held in a hand are advised to be at -18, give or take 2, all in all, and never over a peak of -1:
 * http://gameaudiopodcast.com/ASWG-R001.pdf, page 6
 */
export const VOICE = -17;
/** Of a whole song: where it leads, and while somebody speaks. */
export const MUSIC = { leads: -25, underAVoice: -35 } as const;
/** LUFS that nobody notices in a single sound, and that everything keeps to. */
export const GIVE_OR_TAKE = 1.5;
