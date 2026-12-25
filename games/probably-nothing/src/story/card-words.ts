/** What is written on a card and on the buttons of one. Nobody says these out loud. */
export const ON_A_CARD = {
  pretend: "Pretend.",
  really: "REALLY",
  madeBy: "Made by us at Envio.",
  /** On the wrapper. */
  pull: "Pull",
  share: "Share",
  learnMore: "Learn more",
  readMore: (page: string) => `Read more: ${page}`,
  turnBack: "Turn it back",
  onX: "Post on X",
  copyLink: "Copy link",
  save: "Save picture",
  /** On a phone, which has a menu for it. */
  send: "Send picture",
  /** The choices of where to share it go, and the first buttons are back. */
  closeChoices: "Close",
  /** The picture hasn't come yet. */
  oneMoment: "One moment",
  copied: "Copied",
  saved: "Saved. Look in your downloads",
  /** A page isn't told where a phone's menu sent it. */
  gone: "It's on its way",
  noPicture: "No picture. Press again",
  areYouSure: ["From the beginning?", "Your cards stay."],
  yes: "Yes, start again",
  no: "No",
  outOf: (score: number) => [String(score), "out of 100"] as const,
  /** Of a picture that somebody took of themselves. */
  photo: (mask: string) => `A picture from the mirror. You and the duck, with this on: ${mask}.`,
} as const;
/** Below a card that a link led to. */
export const ARRIVAL = {
  play: "Play",
  openBox: "Open the box",
  loading: "Loading",
  again: "Try again",
  from: "From Probably Nothing, a toy train back in time. Free, no coin, no sign-in.",
} as const;
