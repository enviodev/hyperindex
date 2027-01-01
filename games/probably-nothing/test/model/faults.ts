import * as THREE from "three";
import type { Ride } from "../../src/ride/ride.ts";
import { JOB_LINES } from "../../src/story/job-lines.ts";
import type { Line } from "../../src/story/script.ts";
import type { JudgeId } from "./judges.ts";
import type { Glow, Recorder, Recording, SaidLine } from "./recording.ts";
import type { World } from "./world.ts";

/** Something that is made wrong on purpose, in a ride while it is played or in what was written down about one. */
export type Trial = { name: string } & ({ put: (world: World, ride: Ride) => void; at?: Partial<Recorder> } | { change: (recording: Recording) => Recording });
/** What a judge has to catch, by far and by a fifth over its limit, and what it mustn't: the same at four fifths of the limit. */
export interface Trials {
  gross: Trial;
  justOver: Trial;
  harmless: Trial;
}
/** A short piece of a ride, for whatever has to be put wrong while it is played: nothing else happens there. */
export const TRIED_AT = { ride: "genesis", player: "does it", screen: "computer", fromHall: 6, until: 9 } as const satisfies Recorder;

const A_SECOND = 30;
/** A recording in which nothing is wrong, however long it is. */
export function flawless(pictures = 900): Recording {
  const flat = (value: (picture: number) => number) => Float32Array.from({ length: pictures }, (_, picture) => value(picture));
  const none = flat(() => 0), nothing = flat(() => -1);
  return {
    ride: "nowhere", player: "does it", screen: "computer", isStill: false, isByKeys: false, seed: 1, pictures, isOver: true,
    channels: { second: flat((picture) => picture / A_SECOND), z: flat((picture) => -picture / 10), speed: flat(() => 3), hall: none, yaw: none, pitch: none, aside: none, fov: flat(() => 62), isDown: none, pointed: none, step: nothing, line: nothing, lit: none, isHeld: none, wavers: none, brakes: flat(() => 1), falls: none, happens: none },
    steps: [], jobs: [], longestStand: { seconds: 0, at: null }, glows: [], lines: [], sounds: [], touched: [], moved: [], missed: [], tellings: null, costs: { drawCalls: 0, triangles: 0 }, left: [],
    hashes: { place: "", view: "", lines: "", sounds: "", lights: "", all: "" },
  };
}
/** He says why at the 5th second and what to do at the 8th, and a step is done at each of these. */
const asked = (...doneAt: number[]) => (recording: Recording): Recording => {
  const { why, slip } = JOB_LINES["dao-bell"];
  return channel("step", (picture) => doneAt.filter((second) => picture / A_SECOND > second).length)(lines({ text: why }, { text: slip.what, from: 8.2 })(recording));
};
const channel = (name: keyof Recording["channels"], value: (picture: number) => number) => (recording: Recording): Recording => ({ ...recording, channels: { ...recording.channels, [name]: recording.channels[name].map((_, picture) => value(picture)) } });
const line = (more: Partial<SaidLine>): SaidLine => ({ who: "gm9", text: "Two pizzas.", piece: 0, kind: "story", from: 5, seconds: 3, stoppedAt: null, hall: 0, ...more });
const lines = (...said: Partial<SaidLine>[]) => (recording: Recording): Recording => ({ ...recording, lines: said.map(line) });
/** A lamp that goes up and down so many times a second. */
const wave = (rate: number, low: number, high: number) => (picture: number) => low + ((high - low) * (1 - Math.cos((picture / A_SECOND) * rate * Math.PI * 2))) / 2;
const glow = (rate: number) => (recording: Recording): Recording => ({ ...recording, glows: [{ name: "shade", kind: "face", levels: Float32Array.from({ length: recording.pictures }, (_, picture) => wave(rate, 0.5, 1)(picture)), colors: null } satisfies Glow] });
const telling = (seen: number, byWagon = 0) => (recording: Recording): Recording => ({ ...recording, tellings: [{ hall: 1, thing: "the scene of hall 1", looks: [2, 3, 4, 5].map((second) => ({ second, seen, byWagon })) }] });

/** Calls something after every step of a ride. */
function afterEach(ride: Ride, then: (seconds: number) => void): void {
  const { update } = ride;
  let seconds = 0;
  ride.update = (dt) => {
    update.call(ride, dt);
    then((seconds += dt));
  };
}
const withStep = (step: number) => (_: World, ride: Ride) => afterEach(ride, (seconds) => void (seconds > 5 && seconds < 5 + 1.5 / A_SECOND && (ride.speed = Math.max(0, ride.speed - step))));
const inside = (ride: Ride) => ride as unknown as { told: { say(lines: Line[], isAboutThing: boolean): void }; sights: { hall: number; group: THREE.Group }[]; camera: THREE.PerspectiveCamera };
const SAID: Line = ["gm9", "This train goes back in time. Shall we go and look?"];
/** A lamp that hangs where the eyes are. */
const lampAt = (rate: number) => (_: World, ride: Ride) => {
  const lamp = new THREE.PointLight("#ffffff", 4);
  lamp.name = "a lamp on trial";
  ride.scene.add(lamp);
  afterEach(ride, (seconds) => {
    lamp.position.copy(ride.camera.position).add(new THREE.Vector3(0, 1, 0));
    lamp.intensity = wave(rate, 20, 80)(seconds * A_SECOND);
  });
};
/** Something new beside the line that goes there and back. */
const swinging = (metres: number) => (_: World, ride: Ride) => {
  const group = new THREE.Group();
  group.userData["extra"] = "a swing on trial";
  group.add(new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshStandardMaterial()));
  group.position.set(1.5, 1, ride.z - 6);
  ride.scene.add(group);
  let isThere = false;
  afterEach(ride, () => void (group.position.x += (isThere = !isThere) ? metres : -metres));
  scrapWith(ride, group);
};
/** A board across the scene that is told of next, so wide. */
const boardBefore = (hall: number, width: number) => (_: World, ride: Ride) => {
  const sight = inside(ride).sights.find((one) => one.hall === hall)!;
  const board = new THREE.Mesh(new THREE.BoxGeometry(width, 6, 0.05), new THREE.MeshStandardMaterial());
  board.name = "a board on trial";
  ride.scene.add(board);
  afterEach(ride, () => {
    const eye = ride.camera.position;
    board.position.lerpVectors(eye, sight.group.position, 0.45).setY(1.5);
    board.lookAt(eye.x, 1.5, eye.z);
  });
  scrapWith(ride, board);
};
/** A box beside the line that hangs on nothing: for ./places.late.ts, which judges where things are. */
export const floating = (metres: number) => (_: World, ride: Ride) => {
  const box = new THREE.Mesh(new THREE.BoxGeometry(metres, metres, metres), new THREE.MeshStandardMaterial());
  box.name = "a box on trial";
  box.position.set(1.05, 2.5, ride.z - 5);
  ride.scene.add(box);
  scrapWith(ride, box);
};
function scrapWith(ride: Ride, root: THREE.Object3D): void {
  const { dispose } = ride;
  ride.dispose = () => {
    root.traverse((node) => node instanceof THREE.Mesh && node.geometry.dispose());
    dispose.call(ride);
  };
}
/** Something that a ride has made, with a picture on it, and what of it is thrown away. */
const forgets = (what: { shape: boolean; picture: boolean }) => (_: World, ride: Ride) => {
  const map = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map }));
  mesh.name = "a box on trial";
  ride.scene.add(mesh);
  const { dispose } = ride;
  ride.dispose = () => {
    if (!what.shape) mesh.geometry.dispose();
    if (!what.picture) map.dispose();
    dispose.call(ride);
  };
};
/** A button before the wagon that squeaks, and jumps after so many seconds, if at all. */
const button = (showsAfter: number | null) => (world: World, ride: Ride) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), new THREE.MeshStandardMaterial());
  let since: number | null = null;
  const grip = { id: "a button on trial", verb: "press" as const, on: ride.scene, object: mesh, radius: 0.3, enabled: true, owner: "nobody" as const, onPress: () => void (world.services.audio.squeak(1), (since = 0)) };
  mesh.position.set(0.5, 1.3, ride.z - 3);
  ride.scene.add(mesh);
  ride.hands.add(grip);
  ride.brakes.set("trial", 0);
  afterEach(ride, (seconds) => {
    if (since !== null && showsAfter !== null && (since += 1 / A_SECOND) > showsAfter) mesh.position.y = 1.5;
    if (seconds > 3 && seconds < 3 + 1.5 / A_SECOND) (ride.hands as unknown as { take(what: typeof grip): void }).take(grip);
  });
  scrapWith(ride, mesh);
};

/** No judge without its three: the type asks for them. At least one of each is put into a ride that is being played, so that the recorder is on trial with it, unless all that a judge does is to put two lists side by side. */
export const TRIALS: Record<JudgeId, Trials> = {
  "no-jolt": {
    gross: { name: "stops dead at 3 m/s", put: withStep(3) },
    justOver: { name: "brakes with 1.44 m/s2", change: channel("speed", (picture) => Math.max(0, 3 - Math.max(0, picture - 300) * (1.44 / A_SECOND))) },
    harmless: { name: "brakes with 1.2 m/s2, which is allowed", change: channel("speed", (picture) => Math.max(0, 3 - Math.max(0, picture - 300) * (1.2 / A_SECOND))) },
  },
  "no-lurch": {
    gross: { name: "the view turns round in a second", put: (_, ride) => afterEach(ride, (seconds) => void (seconds > 5 && ride.hands.camera.rotateY(Math.PI * (seconds - 5)))) },
    justOver: { name: "7.2 degrees a second up", change: channel("pitch", (picture) => Math.min(20, picture * (7.2 / A_SECOND))) },
    harmless: { name: "21 degrees a second to a side, which is allowed", change: channel("yaw", (picture) => Math.min(60, picture * (21 / A_SECOND))) },
  },
  "looks-ahead": {
    gross: { name: "looks back for as long as it rolls", put: (_, ride) => afterEach(ride, () => void ((ride as unknown as { view: { look: { yaw: number } } }).view.look.yaw = Math.PI)) },
    justOver: { name: "80 degrees to a side for 0.48 s", change: channel("aside", (picture) => (picture >= 100 && picture < 115 ? 80 : 0)) },
    harmless: { name: "80 degrees to a side for 0.32 s, and 70 for as long as it likes", change: channel("aside", (picture) => (picture >= 100 && picture < 110 ? 80 : 70)) },
  },
  "story-unbroken": {
    gross: {
      name: "silence in the middle of a line",
      put: ({ services: { talk } }, ride) => afterEach(ride, (seconds) => {
        if (seconds > 3 && seconds < 3 + 1.5 / A_SECOND) inside(ride).told.say([SAID], false);
        if (seconds > 4.5 && seconds < 4.5 + 1.5 / A_SECOND) talk.hush();
      }),
    },
    justOver: { name: "0.3 s before its end", change: lines({ stoppedAt: 7.7 }) },
    harmless: { name: "0.2 s before its end", change: lines({ stoppedAt: 7.8 }) },
  },
  quiet: {
    gross: {
      name: "one line right after the other",
      put: (_, ride) => afterEach(ride, (seconds) => {
        if (seconds > 2 && seconds < 2 + 1.5 / A_SECOND) for (const said of [SAID, ["gm9", "So, was it nothing?"]] as Line[]) inside(ride).told.say([said], false);
      }),
    },
    justOver: { name: "a job, 2.9 s after a line of the story", change: lines({}, { piece: 1, kind: "other", from: 8 + 2.9 }) },
    harmless: {
      name: "a second line of the same piece at once, the next piece 3.6 s later, a job that goes on after 1.6 s, and an answer to what was done while it was asked for",
      change: (recording) => ({
        ...lines({}, { from: 8.2, seconds: 2 }, { piece: 1, kind: "other", from: 13.8, seconds: 2 }, { piece: 2, kind: "other", from: 17.4, seconds: 3 }, { piece: 3, kind: "other", from: 20.8 })(recording),
        touched: [{ id: "plug", second: 17.6, hall: 1, owner: null, sounds: [], showsAfter: 0.2 }],
      }),
    },
  },
  "one-voice": {
    gross: { name: "two at once", put: ({ services: { voices } }, ride) => afterEach(ride, (seconds) => void (seconds > 3 && seconds < 3 + 2.5 / A_SECOND && voices.say(SAID, 1))) },
    justOver: { name: "one begins 0.1 s before the other has done", change: lines({}, { from: 7.9 }) },
    harmless: { name: "one begins in the picture in which the other has done", change: lines({}, { from: 7.97 }) },
  },
  "calm-lamps": {
    gross: { name: "a lamp at 3 Hz", put: lampAt(3) },
    justOver: { name: "all lamps at 1.2 Hz", change: channel("wavers", wave(1.2, 0, 0.12)) },
    harmless: { name: "a lamp at 0.8 Hz", put: lampAt(0.8) },
  },
  "calm-light": {
    gross: { name: "a lamp at 3 Hz", put: lampAt(3) },
    justOver: { name: "a shade at 1.2 Hz", change: glow(1.2) },
    harmless: { name: "a shade at 0.8 Hz", change: glow(0.8) },
  },
  "nothing-left": {
    gross: { name: "a box that nobody throws away", put: forgets({ shape: true, picture: true }) },
    justOver: { name: "only its picture is forgotten", put: forgets({ shape: false, picture: true }) },
    harmless: { name: "a box that is thrown away", put: forgets({ shape: false, picture: false }) },
  },
  "always-something": {
    gross: { name: "somebody holds the wagon for ever", put: (_, ride) => void ride.brakes.set("trial", 0), at: { until: 16 } },
    justOver: { name: "12 s of nothing", change: channel("speed", (picture) => (picture > 60 && picture <= 60 + 12 * A_SECOND ? 0 : 3)) },
    harmless: { name: "8 s of nothing", change: channel("speed", (picture) => (picture > 60 && picture <= 60 + 8 * A_SECOND ? 0 : 3)) },
  },
  "asked-in-time": {
    gross: { name: "told how after two things are done", change: asked(6, 7) },
    justOver: { name: "told how just after it is done", change: asked(8.1) },
    harmless: { name: "done as soon as it has been said", change: asked(8.3) },
  },
  payoff: {
    gross: { name: "a button that only squeaks", put: button(null) },
    justOver: { name: "a button that jumps after 1.2 s", put: button(1.2) },
    harmless: { name: "a button that jumps after 0.8 s", put: button(0.8) },
  },
  "less-motion": {
    gross: { name: "a swing of 40 cm", put: swinging(0.4), at: { isStill: true } },
    justOver: { name: "a swing of 2.4 cm", put: swinging(0.024), at: { isStill: true } },
    harmless: { name: "a swing of 1.6 cm", put: swinging(0.016), at: { isStill: true } },
  },
  covered: {
    gross: { name: "a board across a scene", put: boardBefore(6, 6), at: { isLookedAt: true } },
    justOver: { name: "70% of it is seen", change: telling(0.7) },
    harmless: { name: "80% of it is seen, and the wagon hides 8%", change: telling(0.8, 0.08) },
  },
  costs: {
    gross: { name: "600 more things", put: (_, ride) => ride.scene.add(...Array.from({ length: 600 }, () => new THREE.Mesh(SMALL, new THREE.MeshStandardMaterial()).translateZ(ride.z - 8))) },
    justOver: { name: "a fifth more than a phone can draw", change: (recording) => ({ ...recording, screen: "phone", costs: { drawCalls: 200, triangles: 1_260_000 * 1.2 } }) },
    harmless: { name: "four fifths of what a phone can draw", change: (recording) => ({ ...recording, screen: "phone", costs: { drawCalls: 284, triangles: 1_260_000 * 0.8 } }) },
  },
};
const SMALL = new THREE.BoxGeometry(0.05, 0.05, 0.05);
