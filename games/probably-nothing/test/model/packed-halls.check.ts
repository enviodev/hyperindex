import * as THREE from "three";
import { beforeAll, expect, test } from "vitest";
import { RIDES } from "../../src/together/rides.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { type HallPlan, poseMatrix } from "../../src/world/hall-plan.ts";
import type { Hall, Tunnel } from "../../src/world/tunnel.ts";
import { openWorld, type World } from "./world.ts";

// Halls are packed once, and every picture takes from them what is in it. Without an eye it takes everything, and that has to be what the plans of the halls say,
// number by number and in their order: the halls that the lamp reaches first, for theirs are the near shapes.

type Kind = object | string;
interface Inside {
  crowds: Map<Kind, { meshes: THREE.InstancedMesh[] }>;
  farCrowds: Map<Kind, { meshes: THREE.InstancedMesh[] }>;
  frames: Map<Kind, { meshes: THREE.InstancedMesh[] }>;
  entrance: Hall;
  /** What is kept of an earlier time may be out of date, so it isn't asked. */
  buildAgain(hall: Hall): HallPlan;
}
interface Numbers {
  matrices: number[];
  colors: number[];
  extras: number[];
}
const LOOKS_BACK = { false: 2, true: 7 } as const;
const [AHEAD, IN_LAMPLIGHT, PICTURES] = [7, 2, 8];
/** They shine, and are worked out again for every picture. */
const GLOWS = new Set<Kind>(["bulb", "lampBulb", "tagBulb"]);

/** Everything that stands in the halls that are to be seen, by its kind, as the plans have it. */
function planned(tunnel: Tunnel, z: number, isLookingBack: boolean, plans: Map<Hall, HallPlan>): Map<string, Numbers> {
  const { buildAgain, entrance, crowds, farCrowds } = tunnel as unknown as Inside, numbers = new Map<string, Numbers>(), names = namesOf(tunnel);
  const first = Math.floor(-z / HALL_LENGTH) - LOOKS_BACK[`${isLookingBack}`], wagon = Math.floor(-z / HALL_LENGTH);
  const halls = [...(first < 0 ? [entrance] : []), ...tunnel.halls.filter(({ index }) => index >= first && index <= wagon + AHEAD)];
  const planOf = (hall: Hall): HallPlan => plans.get(hall) ?? plans.set(hall, buildAgain.call(tunnel, hall)).get(hall)!;
  const isNear = ({ index }: Hall) => index >= wagon - 1 && index <= wagon + IN_LAMPLIGHT;
  const add = (crowd: { meshes: THREE.InstancedMesh[] } | undefined, matrix: THREE.Matrix4, color: THREE.Color, extra: readonly number[]) => {
    const name = names.get(crowd!)!, into = numbers.get(name) ?? { matrices: [], colors: [], extras: [] };
    into.matrices.push(...matrix.elements.map(Math.fround));
    into.colors.push(...color.toArray().map(Math.fround));
    if (crowd!.meshes[0]!.geometry.hasAttribute("aExtra")) into.extras.push(...extra.map(Math.fround));
    numbers.set(name, into);
  };
  const { frames } = tunnel as unknown as Inside, white = new THREE.Color("#fff");
  for (const hall of [...halls.filter(isNear), ...halls.filter((hall) => !isNear(hall))]) {
    for (const { part, matrix, color, extra } of planOf(hall).placed) add((!isNear(hall) && farCrowds.get(part)) || crowds.get(part), matrix, color, extra);
    for (const { thing, matrix, color, bay: { side }, position: { x, y, z }, picture } of hall.records) {
      if (thing) add(crowds.get(thing), matrix, color, [-1, 0.2]);
      else {
        add(frames.get("frame"), matrix, white, []);
        add(frames.get("picture"), poseMatrix(x - side * 0.045, y, z, { turn: (-side * Math.PI) / 2, size: 1.1 }), white, [(picture % PICTURES) / PICTURES, Math.floor(picture / PICTURES) / PICTURES, 1 / PICTURES, 1 / PICTURES]);
      }
    }
  }
  return numbers;
}
const namesOf = (tunnel: Tunnel): Map<object, string> => {
  const { crowds, farCrowds, frames } = tunnel as unknown as Inside, kinds = [...crowds.keys()];
  return new Map([...[...crowds].map(([kind, crowd]) => [crowd, `${kinds.indexOf(kind)} ${JSON.stringify(kind).slice(0, 60)}`] as const), ...[...farCrowds].map(([kind, crowd]) => [crowd, `${kinds.indexOf(kind)} far off`] as const), ...[...frames].map(([name, crowd]) => [crowd, String(name)] as const)]);
};
/** The same, as the graphics card gets it. */
function drawn(tunnel: Tunnel): Map<string, Numbers> {
  const { crowds, farCrowds, frames } = tunnel as unknown as Inside, names = namesOf(tunnel), numbers = new Map<string, Numbers>();
  for (const [kind, crowd] of [...crowds, ...farCrowds, ...frames]) for (const { count, instanceMatrix, instanceColor, geometry } of GLOWS.has(kind) ? [] : crowd.meshes) {
    if (count === 0) continue;
    const extra = geometry.getAttribute("aExtra") as THREE.BufferAttribute | undefined;
    numbers.set(names.get(crowd)!, { matrices: [...instanceMatrix.array.slice(0, count * 16)], colors: [...instanceColor!.array.slice(0, count * 3)], extras: extra ? [...extra.array.slice(0, count * extra.itemSize)] : [] });
  }
  return numbers;
}
/** Where the two aren't the same. */
function differences(tunnel: Tunnel, z: number, isLookingBack: boolean, plans: Map<Hall, HallPlan>): string[] {
  tunnel.update(0, z, isLookingBack);
  const [plan, card] = [planned(tunnel, z, isLookingBack, plans), drawn(tunnel)];
  return [...new Set([...plan.keys(), ...card.keys()])].flatMap((name) => {
    const [one, other] = [plan.get(name), card.get(name)];
    const isSame = one && other && (["matrices", "colors", "extras"] as const).every((part) => one[part].length === other[part].length && one[part].every((value, i) => Object.is(value, other[part][i])));
    return isSame ? [] : [`hall ${Math.floor(-z / HALL_LENGTH)}${isLookingBack ? ", looking back" : ""}: ${name}`];
  });
}

let world: World;
beforeAll(async () => void (world = await openWorld()), 60_000);

test("what is packed is what the plans of the halls say, on every ride and both ways, and after halls have changed", async () => {
  const wrong: string[] = [];
  for (const id of RIDES) {
    const ride = await world.ride(id), { tunnel } = ride, look = async (when: string, from = tunnel.halls) => {
      // A hall that is built again may ask for something that nobody on this ride has had yet.
      for (const { index } of tunnel.halls) tunnel.update(0, -(index + 0.5) * HALL_LENGTH);
      await world.settle(20);
      const plans = new Map<Hall, HallPlan>();
      for (const { index } of from) for (const isLookingBack of [false, true]) wrong.push(...differences(tunnel, -(index + 0.5) * HALL_LENGTH, isLookingBack, plans).map((which) => `${id}, ${when}, ${which}`));
    };
    await look("as it was loaded");
    tunnel.claim(2, 3);
    await look("claimed", [tunnel.halls[2]!]);
    tunnel.walk([4]);
    await look("walked in", [tunnel.halls[4]!]);
    tunnel.pin({ title: "A", text: "b", color: "pink" }, 1);
    await look("with a note", [tunnel.halls[1]!]);
    tunnel.halls[5]!.open = true;
    await look("opened", [tunnel.halls[5]!]);
    ride.dispose();
  }
  expect(wrong).toEqual([]);
});
