import type { Official } from "./official.ts";

/** Who has to be asked, and who is told about it. Only a company can be linked or named in a post: a person can't be, and there is no field for it. */
export type Nod = {
  sources: readonly string[];
  /** The day the sources were last read. */
  checked: string;
  /** Who said yes and when, or why nobody has to be asked. Null while a yes is missing. */
  yes: string | null;
  /** What to know before asking. Players download this one: what they needn't read goes into before-asking.ts. */
  caution?: string;
} & (
  | {
      kind: "company";
      official: Official;
      /** False takes the account out of the ready-made post. The link stays. */
      isTagged: boolean;
    }
  | { kind: "person" | "nobody"; to: string }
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

export const waitsForYes = ({ isOn, nod }: Plaything): boolean => isOn && nod.yes === null;
