import * as THREE from "three";
import type { Person } from "../ride/rooms/people.ts";
import { DUCKS, scene } from "../ride/sights/scene.ts";
import { Label } from "../world/workshop.ts";

export const nameSign = (text: string, border: string) => new THREE.Group().add(new Label([{ text, size: 120, weight: 700 }], 0.42, 0.18, { background: "#fff6df", ink: "#5a2f4a", border }, 0.35).mesh);

/** She has a train to catch, too. */
export const inesWaves = scene({
  still: 1,
  make: async () => ({ name: nameSign("INES", "#e0566f") }),
  pose: (stage, { name }, time) => {
    const { side } = stage;
    const waves = 2.3 + Math.sin(time * 5) * 0.25;
    const ines: Person = { x: 0, z: 0.1, size: 1.45, turn: -side * 0.25, lean: Math.sin(time * 2.5) * 0.03, color: DUCKS.crab, arms: side > 0 ? [{ fore: 0.4, out: 0.1 }, { out: waves }] : [{ out: waves }, { fore: 0.4, out: 0.1 }] };
    stage.person(ines);
    stage.pin(name, ines, [0, 0.27, 0.4]);
  },
});
/** Before the shut shop, and he doesn't like to ask. */
export const asksForALoan = scene({
  still: 1,
  make: async () => ({ asks: nameSign("PLEASE", "#7d8fc4") }),
  pose: (stage, { asks: sign }, time) => {
    const asks = (Math.sin(time * 0.9) + 1) / 2;
    const { side } = stage;
    const duck: Person = { x: 0, z: 0.1, size: 1.4, turn: -side * 0.2, nods: 0.3 * (1 - asks), looks: -side * 0.3 * asks, color: DUCKS.coldStorage, arms: [{ fore: 0.9 + asks * 0.3, out: 0.1 }, { fore: 0.9 + asks * 0.3, out: 0.1 }] };
    stage.person(duck);
    stage.pin(sign, duck, [0, 0.27, 0.42]);
  },
});
