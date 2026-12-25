// What the secret keeper asks: a toy about keeping secrets. It never asks for real words, and nothing here may ever have a field, a list or a microphone for them.

/** On its paper and said aloud, before anything else. */
export const FIRST_WORDS = "This is a game. Never tell me real words. I don't want them and there's nowhere to put them.";
/** Always there, and it costs nothing. */
export const NOT_NOW = "Not now";

export interface Choice {
  id: string;
  /** On the thing to press, or said when it is reached with keys. */
  does: string;
  isRight: boolean;
  /** What comes of it. After a wrong one everything is as it was, and one can try again at once. */
  then: string;
}
export interface Situation {
  id: "call" | "window" | "paper";
  happens: string;
  /** What it says itself. */
  asks: string;
  /** It is over once every right one has been done, in any order. */
  choices: readonly Choice[];
  /** What the secret keeper says then. */
  learnt: string;
}

/** In this order: who asks, what asks, and then where it goes. */
export const SITUATIONS: readonly Situation[] = [
  {
    id: "call",
    happens: "A banana rings like a telephone.",
    asks: "Hello, support here. Read me your secret words, quickly.",
    choices: [
      { id: "read", does: "Hold the paper to it", isRight: false, then: "The banana peels itself. Inside is a smaller banana, and it asks again." },
      { id: "hang-up", does: "Hang up", isRight: true, then: "Click. The duck eats the banana." },
    ],
    learnt: "Nobody honest ever asks. Not even me.",
  },
  {
    id: "window",
    happens: "A cardboard window drops down in front of you. It has a slot in it.",
    asks: "Something is broken! Put your secret words in here to be safe.",
    choices: [
      { id: "post", does: "Post the paper", isRight: false, then: "The paper comes out at the back as a hat. The duck puts it on and bows." },
      { id: "shut", does: "Shut the window", isRight: true, then: "It shuts. Behind it is only a wall." },
    ],
    learnt: "Safe things don't ask. Never type them anywhere.",
  },
  {
    id: "paper",
    happens: "Now there are two papers, folded, and four places to put them.",
    asks: "Where shall we live?",
    choices: [
      { id: "telephone", does: "Take a photo of one", isRight: false, then: "Now the picture is on the lamp, on the wagon and on the duck's tummy." },
      { id: "window-sill", does: "Put one in the window", isRight: false, then: "A pigeon reads it out, badly." },
      { id: "tin", does: "Put one in the biscuit tin", isRight: true, then: "The lid goes on. The duck sits on it." },
      { id: "grandma", does: "Take one to Grandma's", isRight: true, then: "Grandma puts it in the good drawer and asks nothing." },
    ],
    learnt: "On paper, in two places. Pictures go for walks.",
  },
];

/** Last, somebody who asks for something and may: whoever has only seen cheats is afraid of everything. */
export const HONEST_ONE = { asks: "Squeeze both my ears if you want me to nod.", then: "It nods. That's all it wanted.", learnt: "Some people may ask. They never need your words." };
