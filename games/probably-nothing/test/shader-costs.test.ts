import * as THREE from "three";
import { beforeAll, expect, test } from "vitest";
import { materialsOf } from "../src/engine/count-costs.ts";
import { LENS_SHADER } from "../src/engine/gfx.ts";
import { Random } from "../src/engine/math.ts";
import { ACCUMULATE, COMBINE, RADIANCE, SHRINK, SMOOTH, TRACE } from "../src/engine/raytrace-shaders.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";
import { OUTSIDE_FRAGMENT, SHAFT_FRAGMENT, SUNLIGHT_FRAGMENT } from "../src/world/daylight-shaders.ts";
import { litByHalls } from "../src/world/hall-light.ts";
import { line, LINE_GLSL, lineUniforms } from "../src/world/line.ts";
import { Picture, readShader } from "./light/run-shader.ts";
import { comparedApart, type Defines, type Finished, finishedText, type LampCounts, mostReads, readFinished, type Reads, sourceOf, sumOf, takenForTwoThings } from "./light/shader-costs.ts";
import { openWorld, SCREENS } from "./model/world.ts";

// Most of what a phone does for a picture is done for each of its dots, and most of that is waiting for textures. Here every shader has a price: the most
// that one dot of it reads. A new rim, varnish or speck of dust changes a number below, and whoever adds it decides whether it is worth that.

/** As many as the ride with the most has. All of them are there all the time, and nearly all of them are out. */
const LAMPS: LampCounts = { hemispheres: 3, points: 9, pointShadows: 1, spots: 1, spotShadows: 1, suns: 1 };
/** In a hall there is no room, and paint is only looked up where a hall has been painted. */
const IN_A_HALL = ["uHubOn>0.5", "uPaintOn>0.5"];
/** The sun lies over the picture and not on things, and the only other lamp with a shadow is in the ending of the morning. */
const LAMPS_OUT = ["pointLight.color!=vec3(0.0)", "directionalLight.color!=vec3(0.0)"];
/** What the light of the halls takes: how the line lies, how bright each lamp is, and what the walls pass on. */
const OF_HALLS = /^(?:uLine|uHalls|uBounce\w+)$/;

interface Read {
  name: string;
  finished: Finished;
  isLitByHalls: boolean;
}
const materials: Read[] = [];
/** By the name of the thing. */
const refused = new Set<string>();
/** The furthest that the shaders are from what the game itself says about the line. */
const off: Record<string, { shader: number; back: number }> = {};
/** The table of the line, as a card reads it. */
class LineTable extends Picture {
  readonly size: number[];
  private readonly numbers: Float32Array;
  constructor({ image }: THREE.DataTexture) {
    super();
    [this.size, this.numbers] = [[image.width, image.height], image.data as unknown as Float32Array];
  }
  fetch([x, y]: readonly number[]): number[] {
    return [0, 1, 2, 3].map((i) => this.numbers[(x! + y! * this.size[0]!) * 4 + i]!);
  }
  sample(): never {
    throw new Error("Nobody reads between two of its numbers.");
  }
}
const DIRECTIONS = readShader(`${LINE_GLSL}
varying vec3 vWay; varying float vAt; layout(location = 1) out vec4 back;
void main() { vec4 turn = lineTurnAt(vAt); vec3 bent = lineTurned(turn, vWay); gl_FragColor = vec4(bent, 1.0); back = vec4(lineTurned(turnedBack(turn), bent), 1.0); }`);
/** Of all directions, and of all rides together. */
const PLACES = 10_000;
function furthestOff(random: Random, end: number): { shader: number; back: number } {
  const given = { uLine: new LineTable(lineUniforms.uLine.value), uLineOn: 1 }, way = new THREE.Vector3(), [bent, back] = [new THREE.Vector3(), new THREE.Vector3()];
  let furthest = { shader: 0, back: 0 };
  for (let i = 0; i < PLACES / RIDES.length; i++) {
    const at = random.range(end, 0);
    way.set(random.range(-1, 1), random.range(-1, 1), random.range(-1, 1)).normalize();
    const said = DIRECTIONS.run({ ...given, vWay: way.toArray(), vAt: at })!;
    bent.fromArray(said["gl_FragColor"] as number[]);
    back.fromArray(said["back"] as number[]);
    furthest = { shader: Math.max(furthest.shader, bent.distanceTo(way.clone().applyQuaternion(line.at(at).turn))), back: Math.max(furthest.back, back.distanceTo(way)) };
  }
  return furthest;
}
beforeAll(async () => {
  const world = await openWorld({ size: SCREENS.phone }), seen = new Set<string>(), random = new Random("which way");
  for (const id of RIDES) {
    world.startAgain({ size: SCREENS.phone });
    const ride = await world.ride(id);
    off[id] = furthestOff(random, ride.tunnel.endZ);
    for (const root of [ride.scene, ...(ride.sights as unknown as readonly { group: THREE.Group }[]).map(({ group }) => group)]) root.traverse((mesh) => {
      if (!(mesh instanceof THREE.Mesh || mesh instanceof THREE.Points || mesh instanceof THREE.Line)) return;
      for (const material of materialsOf(mesh)) {
        const source = sourceOf(material), { text, defines, isOurs } = source, key = text + JSON.stringify(defines);
        for (const wrong of takenForTwoThings(source)) refused.add(`${nameOf(mesh)}: ${wrong}`);
        if (seen.has(key)) continue;
        seen.add(key);
        materials.push({ name: nameOf(mesh), finished: readFinished(finishedText(text, defines, isOurs ? {} : LAMPS)), isLitByHalls: text.includes("uHalls") });
      }
    });
    ride.dispose();
  }
}, 120_000);
const nameOf = (node: THREE.Object3D | null): string => (node ? node.name || nameOf(node.parent) : "something without a name");
const lit = (change: (text: string) => string = (text) => text): Finished => {
  const material = new THREE.MeshStandardMaterial();
  litByHalls(material);
  const { text, defines } = sourceOf(material);
  return readFinished(change(finishedText(text, defines, LAMPS)));
};
const ofHalls = (reads: Reads): { halls: number; line: number } => ({ halls: sumOf(reads, (texture) => OF_HALLS.test(texture)), line: reads["uLine"] ?? 0 });

test("the two halves of every shader mean the same by the same name, or a graphics card refuses it", () => {
  expect([...refused]).toEqual([]);
});
test("the light of the halls takes twenty reads a dot, and two of them say how the line lies", () => {
  const tooDear = materials.filter(({ isLitByHalls }) => isLitByHalls).map(({ name, finished }) => ({ name, ...ofHalls(mostReads(finished, { never: IN_A_HALL })) })).filter(({ halls, line }) => halls > 20 || line > 2);
  expect({ many: materials.length > 40, tooDear }).toEqual({ many: true, tooDear: [] });
});
test("whatever is asked of the line again is noticed", () => {
  // As it was: each direction had the line read for itself, and there are nine of them with a lamp over each of four scenes.
  const again = (turn: string) => `lineTurned(${turn},`, turn = "lineTurnAt(vHallPosition.z)";
  const asked = lit((text) => text.replace(/vec4 turnHere = [^;]+;/, "").replaceAll(again("turnBack"), again(`turnedBack(${turn})`)).replaceAll(again("turnHere"), again(turn)));
  expect([ofHalls(mostReads(lit(), { never: IN_A_HALL })), ofHalls(mostReads(asked, { never: IN_A_HALL }))]).toEqual([{ halls: 20, line: 2 }, { halls: 36, line: 18 }]);
});
test("light goes the way that the line lies, there and back, on every ride", () => {
  // The game goes round between two places of the table, and a card goes straight: that is less than rounding, or a lamp and its light would part.
  expect(Object.entries(off as Record<RideId, { shader: number; back: number }>).filter(([, { shader, back }]) => !(shader < 1e-6 && back < 1e-6))).toEqual([]);
});

const passes: Record<string, [text: string, defines?: Defines]> = {
  "smaller": [SHRINK], "what shines": [RADIANCE], "rays, medium": [TRACE, { RAYS: 2, RAY_STEPS: 8, MIRROR_STEPS: 10 }], "rays, high": [TRACE, { RAYS: 4, RAY_STEPS: 10, MIRROR_STEPS: 18 }],
  "what is remembered": [ACCUMULATE], "smoothed": [SMOOTH], "put together with ink, low": [COMBINE], "put together with ink, traced": [COMBINE, { TRACED: 1 }], "lens": [LENS_SHADER.fragmentShader],
  "the wood": [OUTSIDE_FRAGMENT], "a shaft of light, low": [SHAFT_FRAGMENT, { STEPS: 8 }], "a shaft of light, medium": [SHAFT_FRAGMENT, { STEPS: 9, SEES_SHADOWS: "" }], "a shaft of light, high": [SHAFT_FRAGMENT, { STEPS: 16, SEES_SHADOWS: "" }],
  "a patch of sun, low": [SUNLIGHT_FRAGMENT], "a patch of sun": [SUNLIGHT_FRAGMENT, { SEES_SHADOWS: "" }],
};
test("every pass costs what is written down", () => {
  expect(Object.fromEntries(Object.entries(passes).map(([name, [text, defines]]) => [name, sumOf(mostReads(readFinished(finishedText(text, defines))))]))).toEqual({
    "smaller": 5, "what shines": 4, "rays, medium": 138, "rays, high": 302, "what is remembered": 38, "smoothed": 40, "put together with ink, low": 24, "put together with ink, traced": 40, "lens": 2,
    "the wood": 14, "a shaft of light, low": 30, "a shaft of light, medium": 33, "a shaft of light, high": 54, "a patch of sun, low": 10, "a patch of sun": 8,
  });
});
test("so does the dearest thing of all rides, and a lamp that is out costs nothing", () => {
  const dearest = (never: readonly string[]) => Math.max(...materials.map(({ finished }) => sumOf(mostReads(finished, { never }))));
  const plain = lit(), out = mostReads(plain, { never: [...IN_A_HALL, ...LAMPS_OUT] });
  expect({ allLit: dearest(IN_A_HALL), asItIs: dearest([...IN_A_HALL, ...LAMPS_OUT]), aWall: sumOf(out), ofLampsThatAreOut: sumOf(out, (texture) => /^(?:point|directional)ShadowMap$/.test(texture)) }).toEqual({ allLit: 40, asItIs: 33, aWall: 28, ofLampsThatAreOut: 0 });
});

const NO_SMALLER_ONES = "This picture has no smaller ones that a card could choose from.", BY_ITS_HOLE = "A hole looks up or to a side as a whole, and its picture ends with it.";
/** Where the dots beside one may go another way, and why that does no harm. */
const HARMLESS: Record<string, string> = {
  "getPointShadow: texture(shadowMap) if viewSpaceZ-shadowCameraFar<=0.0&&viewSpaceZ-shadowCameraNear>=0.0": NO_SMALLER_ONES,
  "getShadow: texture(shadowMap) if frustumTest": NO_SMALLER_ONES,
  "main: getPointShadow if (directLight.visible&&receiveShadow)": NO_SMALLER_ONES,
  "main: getShadow if (directLight.visible&&receiveShadow)": NO_SMALLER_ONES,
  "main: hallBounceAt if after level.r+level.g+level.b<0.001": NO_SMALLER_ONES,
  "main: hallBounceAt if fairyLevel.r+fairyLevel.g+fairyLevel.b>0.001": NO_SMALLER_ONES,
  "main: RE_Direct_Physical if after level.r+level.g+level.b<0.001": "Only where one hall ends and the next begins, which is an arch: there a step of light may be a dot sharper.",
  "main: dFdx(vWorld) if vPlace.y<0.5": "The upper half of the picture is branches and the lower one ferns, and no leaf goes from one to the other.",
  "main: dFdy(vWorld) if vPlace.y<0.5": "The same.",
  "main: drawnMetres if brightest>0.002": NO_SMALLER_ONES,
  "main: inkAt if after depth>800.0": NO_SMALLER_ONES,
  "main: texture(tBounced) if uHistory>0.5&&all(lessThan(abs(then.xy-0.5),vec2(0.5)))": NO_SMALLER_ONES,
  "main: texture(tColor) if after depth>800.0": NO_SMALLER_ONES,
  "main: texture(tPaint) if after depth>800.0": NO_SMALLER_ONES,
  "main: texture(uNoise) if after light<0.004": NO_SMALLER_ONES,
  "main: sunReaches if vSize.w>0.5": NO_SMALLER_ONES,
  "sunReaches: texture(uSunShadow) if after any(greaterThan(abs(at-0.5),vec3(0.5)))": NO_SMALLER_ONES,
  "unshaded: texture(uSunShadow) if after any(greaterThan(abs(place-0.5),vec3(0.49)))": NO_SMALLER_ONES,
  "main: unshadedAt if sun>0.01&&lit>0.0": NO_SMALLER_ONES,
  "unshadedAt: texture(uSunShadow) if after any(greaterThan(abs(at-0.5),vec3(0.49)))": NO_SMALLER_ONES,
  "main: unshaded if depth>14.0": "So far off the shadow has faded, and whoever is beside it has none.",
  "main: layer if after side==0.0": BY_ITS_HOLE,
  "main: layer if side==0.0": BY_ITS_HOLE,
  "main: layer if house>0.0": "It is mixed in from nothing.",
  "main: layer if noHouse>0.0": "It is mixed in from nothing.",
  "main: layer if overhead>0.0": "It is mixed in from nothing.",
  "main: texture2D(uLeafShadow) if way.y<0.0": "It is mixed in from nothing.",
  "main: texture2D(uGlyphs) if mark>-0.5&&!(isOnlyInFront&&vBoxNormal.z<-0.5)": "A letter keeps off the edges of its block, and a block has one letter.",
};
test("nothing compares a dot with one that has gone another way, unless there is a reason why it may", () => {
  const all = [...materials.map(({ finished }) => finished), ...Object.values(passes).map(([text, defines]) => readFinished(finishedText(text, defines)))];
  const found = new Set(all.flatMap(comparedApart));
  expect([...found].sort()).toEqual(Object.keys(HARMLESS).sort());
});
test("a lamp that is asked by its light, and not by itself, is found", () => {
  const before = new Set(comparedApart(lit())), byItsLight = lit((text) => text.replace(/if\s*\(\s*pointLight\.color\s*!=/, "if ( directLight.color !="));
  expect(comparedApart(byItsLight).filter((one) => !before.has(one))).toEqual(["main: RE_Direct_Physical if directLight.color!=vec3(0.0)"]);
});
