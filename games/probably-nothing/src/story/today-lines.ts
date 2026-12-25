/** What today's box and the machine say about it. They are written down only: nobody reads them out, so nothing needs recording. */
export const TODAY = {
  choose: "Tap the one you think it is. 3 goes.",
  again: (hint: string, left: number) => `${hint} ${left === 1 ? "One go left." : `${left} goes left.`}`,
  reading: "Let me look...",
  eachIs: (things: number) => (things === 1 ? "Each one is one thing somebody did" : `Each one is ${things.toLocaleString("en-US")} things people did`),
  /** The boxes were empty. */
  nothing: "Nothing in them. Honest.",
  shown: "That was the last go. It was this one.",
  /** How many have been opened, ever. Never how many in a row, and never one that was missed. */
  opened: (count: number) => (count === 1 ? "Your first box. There's a new one every day." : `You've opened ${count}. There's a new one every day.`),
  show: "Show somebody",
  keep: "Keep the picture",
  copied: "Copied. Now paste it somewhere.",
  shared: "Sent.",
  saved: "Look in your downloads.",
} as const;
