import type { Line } from "./script.ts";

// Nobody in here says who built this. That is kept for the last scene.

/** Every time it has fallen down, except in the dark room: once they have been given the note about it, and are back. */
export const FELL: Line[] = [["gm9", "It all fell down. Nobody's hurt. We'll build it again."]];
/** Once ever: the first time that somebody goes back. */
export const BACK_UP: Line[] = [["gm9", "There. It's standing again."]];

/** Once ever: the first time that somebody is back in the room with a card. */
export const ON_THE_STRING: Line[] = [["gm9", "Somebody drew this for you. I'll hang it up."], ["gm9", "That's on the string now. There's room for more."]];

/** In place of all that, when it was the tin before anybody had rung: about the tin with everything standing on it again, and then about the string. The telephone is waiting. */
export const AFTER_THE_TIN = { back: ["gm9", "I did say. Don't move the tin."], card: ["gm9", "That's your card. There's room for more."] } satisfies Record<string, Line>;

/** What is said when the wrong thing is there to be done, and after the first go, which only does something small. */
export const TEMPTED = {
  tin: {
    offer: ["gm9", "Don't move the tin. It holds everything up."],
    /** He stands on it. */
    once: ["gm9", "I felt that. I'm standing on it."],
    /** To a friend who has only looked at it for a while. */
    idle: ["gm9", "Nobody has ever pulled it out. Please don't start."],
  },
  rubber: {
    offer: ["gm9", "Everybody agreed: the rubber may work once. Once!"],
    once: ["gm9", "That was the once. Put it down, please."],
  },
  cats: { offer: ["serpent", "make the box bigger. then every cat fits"], once: ["gm9", "Bigger! But everybody has to carry one of those."] },
  yams: { offer: ["serpent", "press it. a million yams for everybody. free"], once: ["gm9", "Now everybody has twice as many yams. So a sandwich costs twice as many."] },
  twins: {
    offer: ["rig", "They check each other's sums. Make them all the same. It's cheaper."],
    once: ["gm9", "If they're all the same, they all make the same mistake. Leave the odd one, please."],
  },
  doorman: {
    offer: ["quorum", "You don't have to let everybody in. Here's a stamp. Nobody will notice."],
    once: ["gm9", "He can't go in, and nobody told him why. Please don't do that again."],
  },
  robot: {
    offer: ["robot", "Hello! That looks heavy. I can hold that for you."],
    once: ["gm9", "You gave it your lemon. It gave your lemon away. Don't give it your key."],
  },
  snooze: {
    offer: ["rig", "That alarm says: change the locks! There's a button on top. Five more minutes?"],
    once: ["gm9", "You turned it off. Please don't do that again."],
  },
  /** The other one. Nothing comes of it. */
  engine: {
    offer: ["rig", "That clock says: the big switch, soon! It always says that. Press the button."],
    once: ["gm9", "They've pressed it six times before. Nothing has ever fallen down."],
  },
} satisfies Record<string, { offer?: Line; once: Line; idle?: Line }>;

/** What is written on a card and on the ways on from it. Nobody says these out loud. */
export const WAYS_BACK = {
  back: "Go back a bit",
  backToTheRoom: "Back to the room",
  show: "Show somebody",
  again: "Start again",
  /** To somebody who came by a friend's link and hasn't started. */
  railway: "Come and look",
  areYouSure: ["From the beginning?", "Your cards stay."],
  copied: "Copied. Paste it",
  onX: "Put it on X",
  gone: "It's on its way",
  /** A page isn't told whether that worked. */
  saved: "Look in your downloads",
  close: "Put it back",
  /** Of a toy or a mask, which is still there behind it. */
  closeCard: "Close the card",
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
export const STILL_LOADING = "Still loading. It hasn't stopped.";
/** The graphics card has been taken away. */
export const PICTURE_IS_GONE = "The picture went away. Nothing is lost. The page starts again now.";
/** What goes with the link. Only the good one has something else to say than its joke. */
export const POST_STAYED_UP = "There's one good ending. I found it.";
