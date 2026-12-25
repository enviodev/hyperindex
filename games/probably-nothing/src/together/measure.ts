import type { CardId } from "../collapse/cards.ts";
import type { RideId } from "./lamp-list.ts";

/** The few things worth counting, if anybody ever counts. None of them says who. */
export type Happening =
  | { what: "came-in"; through: "front-door" | "lamp" | "party" | "one-ride" | "today" }
  | { what: "finished-ride"; ride: RideId }
  | { what: "lit-lamp" }
  | { what: "kept-postcard" }
  | { what: "took-crate" }
  | { what: "got-card"; card: CardId }
  | { what: "shared-card"; card: CardId }
  | { what: "shared-box" };

/** The one place to count from. It does nothing, and nothing leaves the page. */
export function measure(_happening: Happening): void {}
