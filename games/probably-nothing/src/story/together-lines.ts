import type { Line } from "./script.ts";

/** Beside the crate with the player's own indexer in it. */
export const CRATE: Line[] = [["gm9", "That's your machine. It really works. You can take it home."]];

/** On the note under the postcard, and what it says once somebody has pressed it. */
export const SLIPS = {
  postcard: "Send a postcard",
  cardSaved: "The card is in your downloads.",
  shared: "Sent.",
  notSent: "Not sent. It's still here.",
} as const;

/** On the paper that comes up when the browser won't copy a link by itself. */
export const COPY_NOTE = { title: "A link for a friend", /** This page may not open another one. */ blocked: "This page can't open another one. Here is its address.", copy: "Copy the link", copied: "Copied", close: "Put it away" } as const;
