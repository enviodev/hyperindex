import type { Seen, WholeGame } from "./driver.ts";
import { LOOK_LIMITS } from "./look-limits.ts";
import type { Spot, Thing } from "./probe.ts";

const { finger } = LOOK_LIMITS;
/** The handles that a passenger wants again and again. */
const HANDLES = ["go", "stop"];

/** A loose toy on the floor is somewhere else a moment later. */
const ROLLS_BY = /^toy-\d+$/;

/** Which handles are out of a finger's reach now. It reaches further than it is wide, so that half of one beside the edge still gets hold of it. */
export const handlesAway = ({ things, wagon }: Seen, { size }: WholeGame): Thing[] =>
  !wagon || wagon.isPaused ? [] : things.filter(({ id, x }) => HANDLES.includes(id) && (x < -finger / 2 || x > size.width + finger / 2));

/** Watches whether a finger can hit what it is after. Each fault is told once. */
export class Fingers {
  private readonly game: WholeGame;
  private readonly told = new Set<string>();
  constructor(game: WholeGame) {
    this.game = game;
  }
  look({ things, buttons }: Seen): { words: string; at: Spot }[] {
    const { hand, size } = this.game;
    if (hand !== "touch") return [];
    const wrong: { words: string; at: Spot }[] = [];
    const note = (key: string, words: string, at: Spot) => {
      if (this.told.has(key)) return;
      this.told.add(key);
      wrong.push({ words, at });
    };
    const apart = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);
    const seen = things.filter(({ isInPicture }) => isInPicture);
    for (const thing of seen.filter(({ isLit }) => isLit)) {
      const near = seen.find((other) => !other.isLit && !ROLLS_BY.test(other.id) && other !== thing && apart(other, thing) < finger);
      if (near) note(`${thing.id} ${near.id}`, `"${thing.id}" is lit, and "${near.id}" is only ${Math.round(apart(near, thing))} pixels away from it. A finger needs ${finger}.`, thing);
    }
    for (const [i, button] of buttons.entries()) {
      const near = buttons.slice(i + 1).find((other) => apart(other, button) < finger);
      if (near) note(`${button.text} ${near.text}`, `The buttons "${button.text}" and "${near.text}" are only ${Math.round(apart(near, button))} pixels apart. A finger needs ${finger}.`, button);
      if (button.x < finger / 2 || button.y < finger / 2 || button.x > size.width - finger / 2 || button.y > size.height - finger / 2) note(`edge ${button.text}`, `The button "${button.text}" is at the edge of the picture, and half a finger is beside it.`, button);
    }
    return wrong;
  }
}
