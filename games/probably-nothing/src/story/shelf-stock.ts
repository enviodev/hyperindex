import type { TargetKind } from "../../shared/types.ts";
import type { RideId } from "../together/rides.ts";
import type { JokeThing } from "../world/joke-things.ts";

/** What stands on the shelves of each ride without a tag, so that every ride has a shelf of its own. Nothing in here has a joke on the same ride: two of a thing, and nobody knows which one is meant. */
export const SHELF_STOCK: Record<RideId, readonly JokeThing[]> = {
  // A bedroom with a computer in it that is never off.
  genesis: ["graphicsCard", "fan", "mug", "lightbulb", "tradingCards", "slippers", "bread", "pulledPlug", "abacus", "jamJar"],
  // The room of a club, and somebody has been in it.
  dao: ["teapot", "scales", "abacus", "stepladder", "padlock", "typewriter", "handMirror", "cookieJar", "toyHouse", "glasses"],
  // What cats like, and what they came in.
  kitties: ["knitting", "emptyBox", "basket", "postParcel", "partyHat", "gift", "popcorn", "mug", "lemonade", "stepladder"],
  // A farm, and its kitchen.
  defi: ["jamJar", "basket", "bread", "whisk", "beanstalk", "croissant", "emptyJar", "scales", "teapot", "icedTea"],
  // An artist's corner.
  jpegs: ["camera", "scissors", "toyRobot", "trumpet", "duck", "eraser", "handMirror", "snowGlobe", "toyCar", "windowCurtains"],
  // Somebody's home, late in the evening.
  peg: ["slippers", "teapot", "lightbulb", "knitting", "coin", "toyHouse", "glasses", "torch", "calculator", "drawer"],
  // A workshop.
  merge: ["stepladder", "toyRobot", "torch", "calculator", "trophy", "magnifier", "abacus", "trumpet", "laptop", "mug"],
  // An office on an island, left in a hurry.
  halt: ["sunshade", "laptop", "calculator", "emptyBox", "bossChair", "drawer", "scroll", "coin", "doormat", "mug"],
  // A bank.
  weekend: ["calculator", "keysOnHook", "stamp", "scales", "pocketWatch", "typewriter", "coinBed", "lifebelt", "bread", "toyBoat"],
  // Everything for writing to somebody, and for finding out what somebody wrote.
  letters: ["postParcel", "typewriter", "binoculars", "padlock", "toyTelephone", "camera", "glasses", "drawer", "pocketWatch", "paintPot"],
  // A street with shops.
  head: ["croissant", "toyCar", "scissors", "gift", "icedTea", "camera", "cookieJar", "fan", "toyBoat", "lightSwitch"],
  // A hall with a front door.
  locks: ["binoculars", "windowCurtains", "torch", "toyHouse", "lightSwitch", "scissors", "swag", "eraser", "stepladder", "mug"],
  // Breakfast, and then a party.
  morning: ["teapot", "croissant", "jamJar", "partyHat", "toyBoat", "sunshade", "popcorn", "trumpet", "knitting", "trophy"],
};

/** What a ride is about, and so there may be many of it. */
export const OWN_KIND: Partial<Record<RideId, TargetKind>> = { kitties: "kitty", letters: "letter", head: "blob", morning: "blob" };
