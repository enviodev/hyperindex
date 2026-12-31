// Sounds come from where their things are, whichever way one looks.
import * as THREE from "three";
import { afterAll, expect, test } from "vitest";
import { GameAudio } from "../src/engine/audio.ts";
import { type Ear, heardFrom, type Point, towards } from "../src/engine/from-there.ts";
import { LINES } from "../src/ride/lines.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { line } from "../src/world/line.ts";
import { hear, listOfPaths, loudnessOf, onPaper, type PaperNode, RATE, whyNothingIsHeard } from "./heard.ts";
import { ALL_EFFECTS } from "./shared/how-loud.ts";

afterAll(() => line.off());
const HEADS = Array.from({ length: 24 }, (_, i) => (i / 24) * Math.PI * 2);
const degrees = THREE.MathUtils.radToDeg;
/** A camera on the line, `z` along it and turned to the left by `turn`, as it is drawn. */
const [eye, camera] = [new THREE.PerspectiveCamera(), new THREE.PerspectiveCamera()];
function lookFrom(z: number, turn: number, down = 0): THREE.PerspectiveCamera {
  eye.position.set(0, 1.35, z);
  eye.rotation.set(-down, turn, 0, "YXZ");
  line.seeThrough(eye, camera);
  return camera;
}
const column = (of: THREE.Camera, nth: number): Point => new THREE.Vector3().setFromMatrixColumn(of.matrixWorld, nth);
const earOf = (of: THREE.Camera): Ear => ({ position: column(of, 3), right: column(of, 0) });

test("a thing that is more than five degrees to the right in the picture is heard on the right, on every ride and wherever one looks", () => {
  const wrong: string[] = [];
  let looked = 0;
  for (const [ride, way] of Object.entries(LINES)) {
    line.lay(way);
    for (let hall = 0; hall < 6; hall++) for (const side of [-1, 1]) {
      const point = new THREE.Vector3(side * 1.72, 1.2, -hall * HALL_LENGTH - 6.4);
      const inWorld = line.toWorld(point);
      for (let ahead = 16; ahead >= -6; ahead -= 2) for (const head of HEADS) for (const down of [0, 0.5]) {
        const from = lookFrom(point.z + ahead, head, down);
        const seen = inWorld.clone().applyMatrix4(from.matrixWorldInverse);
        // Behind, it is on the side of the ear that is nearer to it.
        if (Math.abs(degrees(Math.atan2(seen.x, Math.abs(seen.z)))) <= 5) continue;
        looked++;
        const { pan } = heardFrom(inWorld, earOf(from));
        if (Math.sign(pan) !== Math.sign(seen.x)) wrong.push(`${ride}, hall ${hall}, ${ahead} m, head ${degrees(head)}`);
      }
    }
  }
  expect({ wrong: wrong.slice(0, 5), many: looked > 30_000 }).toEqual({ wrong: [], many: true });
});

test("what is far is soft and what is behind is dull, bit by bit", () => {
  const ear: Ear = { position: { x: 0, y: 1, z: 0 }, right: { x: 1, y: 0, z: 0 } };
  const at = (x: number, z: number) => {
    const { pan, volume, below, echo } = heardFrom({ x, y: 1, z }, ear);
    return [pan.toFixed(2), volume.toFixed(2), Math.round(below / 100) * 100, echo.toFixed(2)].join(" ");
  };
  expect({ ahead: at(0, -2), right: at(3, 0), left: at(-12, 0), behind: at(0, 3), far: at(0, -20), gone: at(0, -25) }).toEqual({
    ahead: "0.00 1.00 16000 0.39", right: "0.70 1.00 7500 0.41", left: "-0.70 0.25 7500 0.59", behind: "0.00 1.00 3500 0.41", far: "0.00 0.15 7500 0.75", gone: "0.00 0.00 6500 0.75",
  });
});

test("nothing jumps while the wagon rolls and the head turns, and what is heard is never long behind what is seen", () => {
  const DT = 1 / 60;
  const most = { pan: 0, decibels: 0, behind: 0 };
  // Where scenes stand, and ducks.
  for (const x of [-3, -1.72, 1.72, 3]) for (const starts of HEADS) for (const turns of [-Math.PI / 2, 0, Math.PI / 2]) {
    const earAt = (seconds: number): Ear => ({ position: { x: 0, y: 1.35, z: -3 * seconds }, right: { x: Math.cos(starts + turns * seconds), y: 0, z: -Math.sin(starts + turns * seconds) } });
    const point = { x, y: 1.2, z: -16 };
    const heard = [heardFrom(point, earAt(0))];
    for (let i = 1; i < 7.3 / DT; i++) {
      const now = heardFrom(point, earAt(i * DT));
      heard.push(towards(heard[i - 1]!, now, DT));
      const [was, is] = [heard[Math.max(0, i - 6)]!, heard[i]!];
      most.pan = Math.max(most.pan, Math.abs(is.pan - was.pan));
      most.decibels = Math.max(most.decibels, Math.abs(20 * Math.log10(is.volume / was.volume)));
      most.behind = Math.max(most.behind, Math.abs(is.pan - now.pan));
    }
  }
  expect({ pan: most.pan <= 0.15, decibels: most.decibels <= 3, behind: most.behind < 0.35 }).toEqual({ pan: true, decibels: true, behind: true });
});

/** Rendering takes its time. */
const FEWER_HEADS = HEADS.filter((_, i) => i % 3 === 0);
/** Something that rings in one place after the other, all round one who stands at the middle of the world. */
const roundAbout = (angle: number, metres = 3) => new THREE.Vector3(Math.sin(angle) * metres, 1.35, -Math.cos(angle) * metres);
const atRest = new THREE.PerspectiveCamera();
atRest.position.y = 1.35;
atRest.updateMatrixWorld();

test.skipIf(whyNothingIsHeard)("on a single speaker nothing is lost, and in front of one everything is as loud as it ever was", async () => {
  const each = 1;
  const heard = await hear(GameAudio, (FEWER_HEADS.length + 1) * each, (audio, at) => {
    audio.setVolume(0, 1, 0);
    audio.plate();
    for (const [i, angle] of FEWER_HEADS.entries()) at((i + 1) * each, () => (audio.listensFrom(atRest), audio.from(roundAbout(angle), () => audio.plate())));
  }, { isDry: true });
  const [left, right] = heard as [Float32Array, Float32Array];
  const both = left.map((sample, i) => sample + right[i]!);
  const levelOf = (samples: Float32Array, i: number) => loudnessOf([samples], i * each, (i + 1) * each).most;
  const [plain, ahead, ...round] = Array.from({ length: FEWER_HEADS.length + 1 }, (_, i) => levelOf(both, i));
  const louderRight = FEWER_HEADS.map((angle, i) => [Math.sin(angle), levelOf(right, i + 1) - levelOf(left, i + 1)] as const).filter(([side]) => Math.abs(side) > 0.08);
  expect({
    isLost: round.map((level) => ahead! - level).filter((lost) => lost > 1.5), aheadIsAsEver: Math.abs(plain! - ahead!) < 0.3,
    wrongSide: louderRight.filter(([side, louder]) => Math.sign(side) !== Math.sign(louder)).length, atTheSide: louderRight.some(([side, louder]) => side > 0.99 && louder > 9),
  }).toEqual({ isLost: [], aheadIsAsEver: true, wrongSide: 0, atTheSide: true });
}, 60_000);

test.skipIf(whyNothingIsHeard)("a voice is as loud whichever way one looks, and comes from where whoever speaks sits", async () => {
  const each = 1.2;
  const heard = await hear(GameAudio, FEWER_HEADS.length * each, (audio, at) => {
    audio.setVolume(0, 0, 1);
    const recording = audio.context.createBuffer(1, RATE, RATE);
    recording.copyToChannel(Float32Array.from({ length: RATE }, (_, i) => Math.sin((i / RATE) * 2 * Math.PI * 1000) * 0.4), 0);
    audio.sits("telephone", () => roundAbout(0.5));
    const head = new THREE.PerspectiveCamera();
    head.position.y = 1.35;
    for (const [i, turn] of FEWER_HEADS.entries()) at(i * each, () => {
      head.rotation.y = turn;
      head.updateMatrixWorld();
      audio.listensFrom(head);
      audio.speak(recording, 0, 1, "telephone", 0);
    });
  }, { isDry: true });
  const levels = FEWER_HEADS.map((_, i) => loudnessOf(heard, i * each, (i + 1) * each).most);
  const sideOf = (i: number) => loudnessOf([heard[1]!], i * each, (i + 1) * each).most - loudnessOf([heard[0]!], i * each, (i + 1) * each).most;
  expect({ isEven: Math.max(...levels) - Math.min(...levels) < 0.5, ahead: Math.sign(sideOf(0)), turnedToTheRight: Math.sign(sideOf(6)), turnedToTheLeft: Math.sign(sideOf(1)) }).toEqual({ isEven: true, ahead: 1, turnedToTheRight: -1, turnedToTheLeft: 1 });
}, 60_000);

/** What a source goes through on its way out that has a side. */
const sidesOf = (source: PaperNode): PaperNode[] => [...new Set(listOfPaths(source, 0).flatMap(({ nodes }) => nodes.filter(({ kind }) => kind === "StereoPanner")))];
async function openPaper() {
  const paper = onPaper();
  const audio = new GameAudio(paper.context);
  await audio.whenToysSound;
  const begun = (plays: () => void): PaperNode[] => {
    const before = paper.sources.length;
    plays();
    return paper.sources.slice(before);
  };
  return { paper, audio, begun };
}

test("whatever is played in from() is heard from there, all of it, and what comes after isn't", async () => {
  const { paper, audio, begun } = await openPaper();
  const placeless: string[] = [];
  for (const { name, plays, ends } of ALL_EFFECTS) {
    // What goes on and on is part of the ride.
    if (ends) continue;
    paper.clock.now += 5;
    audio.listensFrom(atRest);
    const sources = begun(() => audio.from(roundAbout(1), () => void plays(audio)));
    if (sources.length === 0 || sources.some((source) => sidesOf(source).length !== 1)) placeless.push(name);
  }
  const [after] = begun(() => {
    try {
      audio.from(roundAbout(1), () => {
        throw new Error("a scene is broken");
      });
    } catch {}
    audio.pop();
  });
  // The wheels are under whoever hears them. And a lamp of a hall, and what is heard from the far end of the line or from everywhere at once.
  expect({ placeless, after: sidesOf(after!).length }).toEqual({ placeless: ["railJoint", "coldLamp", "toot 2", "giantStep 1", "giantStep 2", "giantStep 3", "giantStep 4", "giantCreak", "giantBreath", "stomp"], after: 0 });
});

test("a place goes along with its thing, is given back, and without a camera there is none", async () => {
  const { paper, audio, begun } = await openPaper();
  const sideOf = (source: PaperNode) => sidesOf(source)[0]?.setting("pan").valueAt(paper.clock.now + 0.5).toFixed(2) ?? "nowhere";
  const goOn = (seconds: number) => {
    for (let i = 0; i < seconds * 30; i++) {
      paper.clock.now += 1 / 30;
      audio.listensFrom(atRest);
    }
  };
  const thing = roundAbout(Math.PI / 2);
  const popFrom = (point: Point) => begun(() => audio.from(point, () => audio.pop()))[0]!;
  const unheard = sideOf(popFrom(thing));
  audio.listensFrom(atRest);
  const pop = popFrom(thing);
  const atFirst = sideOf(pop);
  thing.x *= -1;
  goOn(2);
  const later = sideOf(pop);
  const isTheSame = sidesOf(popFrom(thing))[0] === sidesOf(pop)[0];
  const others = Array.from({ length: 11 }, (_, i) => sidesOf(popFrom(roundAbout(i)))[0]!);
  goOn(0.5);
  // All are out by now, and the thing was the first of them.
  const takes = sidesOf(popFrom(roundAbout(2)))[0] === sidesOf(pop)[0];
  goOn(4);
  thing.x = 0;
  const left = sideOf(others[3]! && popFrom(thing));
  paper.clock.now += 2;
  expect({ unheard, atFirst, later, isTheSame, others: new Set(others).size, takes, left, withoutACamera: sideOf(popFrom(thing)) }).toEqual({ unheard: "nowhere", atFirst: "0.70", later: "-0.70", isTheSame: true, others: 11, takes: true, left: "0.00", withoutACamera: "nowhere" });
});

test("what goes on by itself holds back on a quiet ride in every place as well", async () => {
  const { paper, audio, begun } = await openPaper();
  const levels = [false, true].map((isQuiet) => {
    audio.setQuiet(isQuiet);
    paper.clock.now += 5;
    audio.listensFrom(atRest);
    const [plate, pop] = begun(() => audio.from(roundAbout(0), () => (audio.plate(), audio.pop()))).filter((_, i) => i === 0 || i === 4);
    return [plate!, pop!].map((source) => listOfPaths(source, paper.clock.now + 0.02).reduce((sum, { nodes }) => sum + nodes.filter(({ kind }) => kind === "Gain").slice(1).reduce((product, node) => product * node.setting("gain").valueAt(paper.clock.now + 0.02), 1), 0));
  });
  expect(levels[1]!.map((level, i) => (level / levels[0]![i]!).toFixed(2))).toEqual(["0.71", "1.00"]);
});
