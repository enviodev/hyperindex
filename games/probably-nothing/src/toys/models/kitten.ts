import * as THREE from "three";
import type { Where } from "../soft-body.ts";
import { blink, hold, INK, SoftToy, SUNLIT } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

/** Half of a kitten from the bottom up: how far out, and how high. */
const EGG = [[0, 0], [0.036, 0.001], [0.0445, 0.012], [0.0445, 0.034], [0.0395, 0.066], [0.036, 0.1], [0.03, 0.126], [0.018, 0.1365], [0, 0.139]] as const;
const DEEP = 0.86;
interface Coat {
  fur: string;
  stripes: string;
  belly: string;
}
const ORANGE: Coat = { fur: "#ffca78", stripes: "#c98a3c", belly: "#fff3f0" };
const GREY: Coat = { fur: "#868fb4", stripes: "#474a68", belly: "#d9e0ff" };

/** Where the fur is at that height, so far round from the front. */
function onFur(height: number, round: number, over = 0): Where {
  const i = Math.max(1, EGG.findIndex(([, up]) => up >= height));
  const [below, above] = [EGG[i - 1]!, EGG[i]!];
  const radius = THREE.MathUtils.lerp(below[0], above[0], (height - below[1]) / (above[1] - below[1])) + over;
  return [Math.sin(round) * radius, height, Math.cos(round) * radius * DEEP];
}

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("felt");
  const kitten = (name: string, [x, y, z]: Where, size: number, { fur, stripes, belly }: Coat, turn: number, isSmall = false) => {
    const place = new THREE.Matrix4().makeTranslation(x, y, z).multiply(new THREE.Matrix4().makeRotationY(turn)).scale(new THREE.Vector3(size, size, size));
    const add = (geometry: THREE.BufferGeometry, color: THREE.ColorRepresentation, stuff: "felt" | "gloss" = "felt") => toy.add(geometry.applyMatrix4(place), color, undefined, { stuff });
    const ball = (radii: Where, color: string, at: Where, around: number, lean = 0) => add(new THREE.SphereGeometry(1, around, Math.round(around * 0.6)).scale(...radii).rotateZ(lean).translate(...at), color);
    toy.on(name, [x, y, z]);
    add(new THREE.LatheGeometry(EGG.map(([out, up]) => new THREE.Vector2(out, up)), isSmall ? 10 : 20).scale(1, 1, DEEP), fur);
    ball([0.025, 0.036, 0.008], belly, [0, 0.04, onFur(0.04, 0)[2] - 0.0035], isSmall ? 6 : 11);
    for (const side of [-1, 1]) {
      add(new THREE.LatheGeometry([[0.0135, 0], [0.0095, 0.0125], [0.0035, 0.0205], [0, 0.0215]].map(([out, up]) => new THREE.Vector2(out, up)), isSmall ? 5 : 10).scale(1, 1, 0.55).rotateZ(side * -0.36).translate(side * 0.0205, 0.1235, -0.002), fur);
      if (!isSmall) ball([0.0135, 0.0095, 0.016], fur, [side * 0.0385, 0.009, 0.018], 7);
      ball([0.0115, 0.009, 0.012], fur, [side * 0.0125, 0.009, 0.038], isSmall ? 5 : 7);
      // Stripes go round from the sides and stop before the belly.
      for (const [height, from, to] of [[0.03, 0.95, 1.7], [0.05, 0.85, 1.75], [0.07, 0.95, 1.7]] as const) {
        const path = [0, 0.5, 1].map((t) => new THREE.Vector3(...onFur(height + 0.005 * Math.sin(t * Math.PI), side * (from + (to - from) * t), -0.0004)));
        add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(path), isSmall ? 2 : 3, isSmall ? 0.004 : 0.0036, 3), stripes);
      }
    }
    for (const round of [-0.32, 0, 0.32]) add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([0.118, 0.126, 0.133].map((height) => new THREE.Vector3(...onFur(height, round * (height > 0.13 ? 1.4 : 1), -0.0002)))), 2, 0.003, 3), stripes);
    const mouth = onFur(0.088, 0)[2];
    ball([0.0052, 0.0036, 0.004], INK, [0, 0.0905, mouth + 0.001], isSmall ? 4 : 6);
    if (!isSmall) for (const side of [-1, 1]) add(new THREE.BoxGeometry(0.0052, 0.0086, 0.0025).translate(side * 0.0027, 0.0815, onFur(0.082, 0)[2] + 0.0005), SUNLIT.white);
    toy.on(`${name} eyes`, new THREE.Vector3(0, 0.106, 0.03).applyMatrix4(place).toArray() as unknown as Where, name);
    for (const side of [-1, 1]) {
      const [ex, ey, ez] = [side * 0.0225, 0.107, 0.0235];
      /** The front of a ball as far as an angle, looking a little to the other one. */
      const cap = (radius: number, wide: number, color: THREE.ColorRepresentation, up = 0, aside = 0) => add(new THREE.SphereGeometry(radius, isSmall ? 8 : 15, wide > 1 ? (isSmall ? 2 : 3) : 1, 0, Math.PI * 2, 0, wide).rotateX(Math.PI / 2 - up).rotateY(side * 0.12 + aside).translate(ex, ey, ez), color, "gloss");
      cap(0.0158, 2.6, SUNLIT.white);
      cap(0.0161, 0.72, "#f0892e");
      cap(0.0164, 0.5, INK);
      if (!isSmall) cap(0.0167, 0.2, SUNLIT.white, 0.3, -0.28);
    }
  };
  const [left, right] = [-0.0535, 0.0535];
  kitten("orange", [left, 0, 0], 1, ORANGE, 0.12);
  kitten("grey", [right, 0, 0], 1, GREY, -0.12);
  // Behind their backs they hold tails.
  toy.on("orange").strand([[left - 0.012, 0.012, -0.034], [left + 0.02, 0.014, -0.05], [-0.012, 0.03, -0.05], [0.006, 0.052, -0.05], [-0.006, 0.072, -0.05]], (along) => 0.0072 - along * 0.002, ORANGE.fur, { segments: 6, sides: 5 });
  toy.on("grey").strand([[right + 0.012, 0.012, -0.034], [right - 0.02, 0.014, -0.05], [0.012, 0.03, -0.05], [-0.006, 0.052, -0.046], [0.006, 0.072, -0.05]], (along) => 0.0072 - along * 0.002, GREY.fur, { segments: 6, sides: 5 });
  // One's fur and the other one's stripes, and then the other way round.
  const small = ["orange and grey", "grey and orange"] as const;
  kitten(small[0], [0, 0, 0.03], 0.5, { ...ORANGE, stripes: GREY.stripes }, 0, true);
  kitten(small[1], [0, 0, 0.03], 0.5, { ...GREY, stripes: ORANGE.stripes }, 0, true);

  let [born, was] = [0, 0];
  return toy.finish((joint, { life, trick }) => {
    if (trick > 0 && was === 0) born++;
    was = trick;
    const pushed = hold(trick, 0.02, 2.7, 0.3);
    joint("orange").position.x += 0.002 * pushed;
    joint("grey").position.x -= 0.002 * pushed;
    joint("orange").rotation.z = -0.1 * pushed;
    joint("grey").rotation.z = 0.1 * pushed;
    for (const name of ["orange", "grey"]) joint(`${name} eyes`).scale.y = blink(life + (name === "grey" ? 1.7 : 0));
    const comes = hold(trick, 0.35, 2.6, 0.3);
    for (const [i, name] of small.entries()) joint(name).scale.setScalar(Math.max(0.001, i === (born + 1) % 2 ? comes : 0));
    for (const name of small) joint(name).position.z += 0.028 * comes;
  }, { seconds: 2.8, still: 1.4, isStill });
};
