import type { Official } from "./official.ts";

/** Who is told about it. A company is only named: nothing of its own is copied, so it isn't asked. A living person is never named, and there is no kind for one. */
export type Nod = {
  sources: readonly string[];
  /** The day the sources were last read. */
  checked: string;
} & (
  | {
      kind: "company";
      official: Official;
      /** False takes the account out of the ready-made post. The link stays. */
      isTagged: boolean;
    }
  | { kind: "nobody"; /** Why nobody has to be told. */ why: string }
);

/** A toy or a mask, with every word about it. */
export interface Plaything<Id extends string = string> {
  /** Also its address, so it is never used again for something else. */
  id: Id;
  name: string;
  /** For whoever builds it, and for whoever cannot see it. */
  looks: string;
  /** What a press on it does, and what a mask does once it is on. With less motion, it happens as one still change. */
  trick: string;
  /** `drawing` says what to draw, and is read to whoever cannot see it. */
  card: { title: string; story: string; really: string; drawing: string };
  /** What somebody says when they show it. Several, so that a company isn't sent the same sentence by everybody. */
  share: readonly [string, string, string, string];
  nod: Nod;
  /** Off, it is gone from the ride, the room, the hooks and the pages. */
  isOn: boolean;
}
