import type * as THREE from "three";
import { approach } from "../engine/math.ts";
import type { Services } from "../services.ts";
import { cueCardLayout, type CueCardFrom } from "../world/cue-card.ts";
import type { Holding } from "./before-eyes.ts";

/** How anything is held up in a place of the game. `wordsFrom` is where the card with what is said comes into the picture there. */
export function holdingIn({ gfx, input, audio, talk, save, together }: Services, { scene, eyes, wordsFrom }: { scene: THREE.Scene; /** Placed before anything is held up, in every frame. */ eyes: THREE.PerspectiveCamera; wordsFrom: CueCardFrom }): Holding {
  let share = 0;
  let asked = performance.now();
  return {
    gfx, input, audio, scene, eyes, wordsFrom,
    fov: () => eyes.fov,
    speech: () => {
      const now = performance.now();
      const takes = save.data.cueCard && talk.busy ? cueCardLayout(input.size.width, input.size.height, wordsFrom).takes : 0;
      share = approach(share, takes, 6, Math.min(0.1, (now - asked) / 1000));
      asked = now;
      return share < 0.001 ? 0 : share;
    },
    address: together.addressToRead,
    linkTo: (id) => together.cardLink(id),
  };
}
