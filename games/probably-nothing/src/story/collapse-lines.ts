import type { Line } from "./script.ts";

// Nobody in here says who built this. That is kept for the last scene.

/** Every time it has fallen down, except in the dark room: once they have been given the note about it, and are back. */
export const FELL: Line[] = [["gm9", "Good morning. It fell down. The notebook's fine. It's only the railway."]];
/** Once ever: the first time that somebody goes back. */
export const BACK_UP: Line[] = [["gm9", "Right. From just before. It always goes back up."]];

/** Once ever: the first time that somebody is back in the room with a card. */
export const ON_THE_STRING: Line[] = [["gm9", "Somebody's drawn this. They seem to know what happened."], ["gm9", "That's gone on the string. There's room for more, I'm sorry to say."]];

/** What is said when the wrong thing is there to be done, and after the first go, which only does something small. */
export const TEMPTED = {
  tin: {
    once: ["gm9", "Don't move the tin. It's structural."],
    /** To a friend who has only looked at it for a while. */
    idle: ["gm9", "Nobody's ever pulled it out. I'd like to keep it that way."],
  },
  rubber: {
    offer: ["gm9", "The rubber works now, by the way. Enough people agreed to it. It's meant to be once."],
    once: ["gm9", "That's stayed out. That was the once. Put it down, would you?"],
  },
  cats: { offer: ["serpent", "ser make the box bigger. room for every cat"], once: ["gm9", "That's a size up. Everybody has to carry a copy of that, mind."] },
  yams: { offer: ["serpent", "ser press it. a million yams each. free"], once: ["gm9", "Now everybody's got twice as many. So everything costs twice as much."] },
  twins: {
    offer: ["nonce", "They check each other's sums, that lot. Swap the odd ones for the same, kid. It's cheaper."],
    once: ["gm9", "Lovely. Nearly all the same now. But if one's wrong, they're all wrong. Leave the last odd one in, would you?"],
  },
  doorman: {
    offer: ["quorum", "You needn't let every letter on, you know. There's a stamp for that. Nobody would notice one."],
    once: ["gm9", "That one's not going anywhere, and nobody told it why. Don't let him get a taste for it."],
  },
  robot: {
    offer: ["robot", "Hello! That looks heavy. I can hold that for you."],
    once: ["gm9", "The pipe asked for your lemon, and he gave it away. He does what anybody asks him. Hold on to your own key, would you?"],
  },
  snooze: {
    offer: ["nonce", "That's the alarm for changing the locks, kid. Button's on top. Five more minutes never hurt anybody."],
    once: ["gm9", "They always put the other one off, and it was all right last time. This isn't last time."],
  },
  /** The other one. Nothing comes of it. */
  engine: {
    offer: ["nonce", "Hear that? New engine soon, it says. It's been saying that for years. Button's on top."],
    once: ["gm9", "They put that off six times, and nothing fell down. It was only an engine."],
  },
} satisfies Record<string, { offer?: Line; once: Line; idle?: Line }>;

/** What is written on a card and on the ways on from it. Nobody says these out loud. */
export const WAYS_BACK = {
  back: "Go back a bit",
  backToTheRoom: "Back to the room",
  show: "Show somebody",
  again: "Start again",
  /** To somebody who came by a friend's link and hasn't started. */
  railway: "See the railway",
  areYouSure: ["From the beginning?", "Your cards stay."],
  copied: "Copied. Paste it",
  onX: "Put it on X",
  gone: "It's on its way",
  /** A page isn't told whether that worked. */
  saved: "Look in your downloads",
  close: "Put it back",
  score: (score: number) => `${score} out of 100.`,
  soFar: (score: number) => `${score} out of 100, so far.`,
  /** For somebody who can't see the places. */
  cards: (cards: number, of: number) => `${cards} of ${of} cards found.`,
  pretend: "Pretend.",
  really: "REALLY:",
};
/** Tied to the biscuit tin. */
export const ON_THE_TIN = "Don't move";
/** Read out, and written at the foot of an empty picture, when the next place can't be fetched. */
export const LINE_IS_DOWN = "The line is down. Trying again.";
/** What goes with the link. Only the good one has something else to say than its joke. */
export const POST_STAYED_UP = "There's one good ending. I found it.";
