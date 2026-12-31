import { MORNING } from "../../story/script.ts";
import { Caught } from "../caught.ts";
import type { LoadExtra } from "../extras.ts";

/** What becomes of whatever is thrown at GM-9. ../surroundings.ts tells him of it. */
export const load: LoadExtra = async (ride) => {
  const { cart, services: { gfx, talk, save } } = ride;
  let hasSaidGoodbye = false;
  const caught = new Caught({
    gm9: cart.wagon.gm9, toys: ride.looseToys, camera: ride.camera, remembers: save,
    get isStill() { return gfx.reducedMotion; },
    get speed() { return ride.speed; },
    get isInTheMood() { return !ride.isQuiet && !ride.isStuck && !hasSaidGoodbye; },
  });
  ride.caught = caught;
  return {
    update(dt) {
      hasSaidGoodbye ||= talk.line !== null && MORNING.goodbye.includes(talk.line);
      caught.update(dt);
    },
    dispose: () => (ride.caught = null),
  };
};
