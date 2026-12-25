import type { Line } from "./script.ts";

/** Said about lamps that belong to other people. Nobody's name is in it: those are only ever printed, since a voice can't know them. */
export const TOGETHER: Record<
  "parcel" | "opened" | "cameHome" | "firstLamp" | "afterLocks" | "morning" | "staysBehind" | "comesFirst" | "somebodyIsThere" | "ringForLight" | "theyLeft" | "leavingNow" | "crate",
  Line[]
> = {
  /** A link brought a lamp, and it waits in the room. */
  parcel: [["gm9", "There's a parcel for you. It's warm. Somebody's lit a lamp and thought of you. Press the string."]],
  opened: [["gm9", "I don't read other people's post. But there's a name on the tag. It'll ride along with you, if that's all right."]],
  /** The player's own lamp, in somebody else's link. */
  cameHome: [["gm9", "That's your lamp. Yours. It's been all round, and it's come home. Look at the tag. Look how many hands."]],
  /** Once, after the first ride. */
  firstLamp: [["gm9", "That one on the shelf's yours. Press it, and you get a link that lights one for a friend. It's free. It isn't that sort of railway."]],
  afterLocks: [["gm9", "You saw what one lamp did, on its own. If there's somebody you'd light one for, it's on the shelf. No hurry. It keeps."]],
  /** After the end, when there is a child to say it. */
  morning: [["child", "You can give your lamp to somebody. You still have it after. That's how lamps work."]],
  /** In `locks`, before the whistle. */
  staysBehind: [["gm9", "Your friend's lamp's waiting at the station, this once. It says it'll come if you ring."]],
  comesFirst: [["gm9", "There's one well out in front. I know that lamp. That's the one you were sent."]],
  /** On a ride with somebody else on the line, right now. */
  somebodyIsThere: [["gm9", "There's another wagon on this line. An actual person. Give them a toot, they'll hear it."]],
  ringForLight: [["gm9", "Lamp's low. Blow the whistle. There's somebody close enough to light it for you."]],
  theyLeft: [["gm9", "That's one gone home for tea. We carry on."]],
  leavingNow: [["gm9", "Your friend's wagon's on the line. The door goes to theirs, if you want to catch up."]],
  /** Beside the crate with the player's own indexer in it. */
  crate: [["gm9", "That's yours, you know. Not a model of one. It'll run on your own table, with nobody's name on it but yours."]],
};

/** On the signs of the shelf, and what they say once something was pressed. */
export const SLIPS = {
  ownLamp: "Light one for a friend",
  postcard: "Send a postcard",
  whistle: "Ride together",
  lampCopied: "Link copied. Send it to one friend. Your lamp is in it.",
  partyCopied: "Link copied. Send it to a friend, then take the door. They come in on your ride. Up to eight of you.",
  cardSaved: "The card is in your downloads.",
  shared: "Sent.",
  notSent: "Not sent. The lamp stays lit.",
} as const;

/** On the paper that comes up when the browser won't copy a link by itself. */
export const COPY_NOTE = { title: "A link for a friend", copy: "Copy the link", copied: "Copied", close: "Put it away" } as const;

export const DOOR = {
  tagline: "A toy railway through things that people really did.",
  /** Under the button. */
  promise: "Free. Best with sound.",
  play: "Play",
  playLamp: "Come in. Somebody lit you a lamp",
  playParty: "Come in. Your friend is on the line",
  /** From a card: whoever sent it pressed the wrong thing. */
  playCard: "Come in. Don't touch anything.",
  /** From a link to today's box. */
  playToday: "Open today's box",
  /** Under it, in place of the promise. */
  todayPromise: "One question, the same for everybody. Three goes.",
  /** From a link to a day: the day goes after it. */
  playDay: "Come in. It's still going on in there:",
  /** The same, when that day isn't on the tape and the one next to it is. */
  playOtherDay: "Come in. There's always",
  maker: "Made by Envio, who read blockchains for a living.",
  loading: "Waking the radio. It's slow in the mornings.",
  stillLoading: "Still coming. The hamsters are up.",
  failed: "The door is stuck. Check your connection, then press the button again.",
} as const;
