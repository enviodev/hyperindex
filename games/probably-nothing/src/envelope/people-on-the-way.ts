import * as THREE from "three";
import { type At, DUCKS, onPinned, type Player, scene } from "../ride/sights/scene.ts";
import { Label } from "../world/workshop.ts";

export const nameSign = (text: string, border: string) => new THREE.Group().add(new Label([{ text, size: 120, weight: 700 }], 0.42, 0.18, { background: "#fff6df", ink: "#5a2f4a", border }, 0.35).mesh);

/** A name that a duck a metre tall holds against its chest, and where on its upper edge the wings are: they get no further. */
const HELD = { at: [0, 0.31, 0.375], pose: { tilt: -0.35 }, edge: [0.2, 0.075] } as const satisfies { at: At; pose: object; edge: readonly [number, number] };
const holdsIt = (hand: -1 | 1) => ({ to: onPinned([hand * HELD.edge[0], HELD.edge[1], 0], HELD.at, HELD.pose) });

/** She has a train to catch, too. */
export const inesWaves = scene({
  still: 1,
  make: async () => ({ name: nameSign("INES", "#e0566f") }),
  pose: (stage, { name }, time) => {
    const { side } = stage;
    const waves = 2.3 + Math.sin(time * 5) * 0.25;
    const ines: Player = { x: 0, z: 0.1, size: 1.45, turn: -side * 0.25, lean: Math.sin(time * 2.5) * 0.03, color: DUCKS.crab, arms: side > 0 ? [holdsIt(-1), { out: waves }] : [{ out: waves }, holdsIt(1)] };
    stage.person(ines);
    stage.pin(name, ines, HELD.at, HELD.pose);
  },
});
/** Before the shut shop, and he doesn't like to ask. */
export const asksForALoan = scene({
  still: 1,
  make: async () => ({ asks: nameSign("PLEASE", "#7d8fc4") }),
  pose: (stage, { asks: sign }, time) => {
    const asks = (Math.sin(time * 0.9) + 1) / 2;
    const { side } = stage;
    const duck: Player = { x: 0, z: 0.1, size: 1.4, turn: -side * 0.2, nods: 0.3 * (1 - asks), looks: -side * 0.3 * asks, color: DUCKS.coldStorage, arms: [holdsIt(-1), holdsIt(1)] };
    stage.person(duck);
    stage.pin(sign, duck, HELD.at, HELD.pose);
  },
});
