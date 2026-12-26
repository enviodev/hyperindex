import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { Backend } from "../../data/backend.ts";
import { GameAudio } from "../../engine/audio.ts";
import { Gfx, type Quality } from "../../engine/gfx.ts";
import { DoormanDesk } from "../../play/machines/doorman-desk.ts";
import { Cart } from "../../world/cart.ts";
import { DESK } from "../../cabin/floor-plan.ts";
import { ceiling, desk, shell } from "../../cabin/furniture.ts";
import { place } from "../../world/assets.ts";
import { Daylight } from "../../world/daylight.ts";
import { sunnySide } from "../../world/daylight-hours.ts";
import { Dust } from "../../world/dust.ts";
import { cornerLight, hallLamps, HALL_LENGTH } from "../../world/hall-light.ts";
import { SplashLights } from "../../world/splash-lights.ts";
import type { StyleId } from "../../world/looks.ts";
import type { RideId } from "../../together/lamp-list.ts";
import { type Piece, Tunnel } from "../../world/tunnel.ts";
import type { PosedModel } from "./posed-model.ts";
import { PackedAway } from "../packed-away.ts";
import { EYE, Smash } from "./smash.ts";
import { type GiantPart, type Place, type Poses, SMASHES, type SmashId } from "./smashes.ts";
import { THE_GIANT } from "./the-giant.ts";
import { TOYS } from "./toys.ts";

// One part of the somebody, or one whole smash, in a real hall with the real sun, from the wagon.
// Only for whoever builds them: `gallery.html?part=foot&pose=toesUp&turn=90` and `gallery.html?smash=cats&at=5.4`.
// `&without=giant` leaves its shade, and takes it out of the picture: what is different then is what there is of it to
// see. `gallery.html?giant=beside` is all of it at once, next to a hall, and `&shade=1` stands it in front of the sun.

const POSES: { readonly [Part in GiantPart]: readonly [Poses[Part], ...Poses[Part][]] } = {
  foot: ["stands", "toesUp"],
  rightHand: ["flat", "open", "pinches", "hooks", "scoops", "fist", "pushes"],
  leftHand: ["flat", "open", "pinches", "hooks", "scoops", "fist", "pushes"],
  rightHandInRoom: ["flat", "open", "pinches", "hooks", "scoops", "fist", "pushes"],
  leftHandInRoom: ["flat", "noThumb", "drawnThumb", "open", "pinches", "hooks", "scoops", "fist", "pushes"],
  figure: ["over", "low"],
  pigeon: ["stands"],
  ball: ["round"],
  magnet: ["hangs", "holds1", "holds2", "holds3", "holds4", "holds5"],
  cloth: ["hangs"],
  armShadow: ["lies"],
  eraser: ["whole"],
  crayon: ["whole"],
  removalBox: ["open", "shut", "taped"],
  pins: ["stand", "struck"],
};
/** Where each is looked at, from the wagon, and how high the driver looks. */
const STANDS: Readonly<Record<GiantPart, Place & { eyesAt: number }>> = {
  foot: { x: 0.3, y: 0, z: 14, eyesAt: 3 },
  rightHand: { x: 0, y: 4.4, z: 9, tilt: 1.35, eyesAt: 1.9 },
  leftHand: { x: 0, y: 4.4, z: 9, tilt: 1.35, eyesAt: 1.9 },
  rightHandInRoom: { x: 0, y: 3, z: 5, tilt: 1.35, eyesAt: 1.7 },
  leftHandInRoom: { x: 0, y: 3, z: 5, tilt: 1.35, eyesAt: 1.7 },
  figure: { x: 0, y: 5, z: 26, eyesAt: 5 },
  pigeon: { x: 0, y: 0.2, z: 4.6, eyesAt: 1.6 },
  ball: { x: 0, y: 1.25, z: 4.6, eyesAt: 1.4 },
  magnet: { x: 0, y: 1.7, z: 4.8, eyesAt: 1.8 },
  cloth: { x: 0, y: 3.6, z: 8, eyesAt: 2 },
  armShadow: { x: 0, y: 0, z: 6, eyesAt: 1.4 },
  eraser: { x: 0, y: 1.6, z: 2, eyesAt: 1.6 },
  crayon: { x: 0, y: 1.3, z: 2, eyesAt: 1.6 },
  removalBox: { x: 0, y: 0.8, z: 2.6, eyesAt: 1.2 },
  pins: { x: 0, y: 0.1, z: 4.6, eyesAt: 1.2 },
};
/** The wagon stands in the fourth hall. */
const HALL = { blocks: 8, wagonZ: -3 * HALL_LENGTH - 2 } as const;
type Look = { ride: Exclude<RideId, "morning">; style: StyleId };
const WOOL: Look = { ride: "kitties", style: "wool" };
/** Where each of them happens. The shoebox has no halls, and neither has the paper. */
const HALLS: Record<Exclude<SmashId, "words" | "rubber">, Look> = {
  cats: WOOL, yams: { ride: "defi", style: "market" }, twins: { ride: "merge", style: "winter" },
  doorman: { ride: "letters", style: "cutouts" }, robot: { ride: "head", style: "unfinished" }, snooze: { ride: "locks", style: "lightsOn" },
};
/** How high the eyes are of whoever sits there. */
const IN_THE_ROOM = 1.5;
const EYES_IN_ROOM = { z: 0.95 };
/** Seconds after which every head has turned. */
const LONG_ENOUGH = 9;
/** Above whatever is looked at, the blanket is open. */
const HOLE = { width: 3.4, height: 3.4, y: 4.2 };
const ROOF: ReadonlySet<Piece> = new Set<Piece>(["knitBand", "knitBandWallHole", "knitBandRoofHole", "string"]);
/** Pictures it takes until light and shadow have settled. */
const SETTLES = 10;

const isPart = (name: string): name is GiantPart => name in POSES;
const isSmash = (name: string): name is SmashId => name in SMASHES;

/** Everything of a ride but the ride. */
async function stage({ ride, style }: Look) {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "position: fixed; inset: 0; margin: 0; width: 100vw; height: 100vh";
  document.body.append(canvas);
  const gfx = new Gfx(canvas);
  gfx.setQuality((new URLSearchParams(location.search).get("quality") ?? "high") as Quality, true);
  const { blocks } = await (await Backend.connect()).level(ride);
  const [tunnel, cart, daylight] = await Promise.all([Tunnel.load(blocks.slice(0, HALL.blocks), style, sunnySide(ride)), Cart.load(gfx.shadowSize, false), Daylight.load(gfx, ride)]);
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2("#2b1a2c", 0.028);
  scene.background = new THREE.Color("#ffd99a");
  scene.environment = new THREE.PMREMGenerator(gfx.renderer).fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.05;
  const [dust, splashes] = [new Dust(), new SplashLights(tunnel.style.bounce.floor)];
  hallLamps.clear();
  hallLamps.on = true;
  scene.add(tunnel.group, dust.points, splashes.group, cornerLight());
  cart.addTo(scene);
  cart.power = 0;
  daylight.setOpenings(tunnel.openings);
  daylight.addTo(scene);
  gfx.setScene(scene);
  gfx.hasLens = false;
  const { camera } = gfx;
  /** Moves nothing by itself: it is drawn until it has settled, and then again when something changes. */
  const show = (lookAt: THREE.Vector3, leadEyes?: (camera: THREE.PerspectiveCamera) => void): void => {
    const dt = 1 / 20;
    camera.position.copy(cart.eye).setZ(cart.eye.z + HALL.wagonZ);
    if (!tunnel.group.visible) camera.position.y = IN_THE_ROOM;
    camera.lookAt(lookAt);
    leadEyes?.(camera);
    cart.update(dt, HALL.wagonZ, 0, lookAt);
    tunnel.update(dt, HALL.wagonZ);
    daylight.update(dt, HALL.wagonZ, camera);
    splashes.update(dt, daylight, camera.position);
    dust.update(dt, camera.position, cart, canvas.height);
    gfx.advance(dt);
    gfx.render(dt);
  };
  /** Everything has been rubbed out. */
  const rubOut = () => {
    tunnel.group.visible = cart.group.visible = cart.light.visible = dust.points.visible = false;
    scene.background = new THREE.Color("#f4ead0");
    scene.environmentIntensity = 0.2;
  };
  return { gfx, scene, tunnel, daylight, show, rubOut };
}
type Stage = Awaited<ReturnType<typeof stage>>;

function choice(name: string, options: readonly string[], chosen: string): HTMLSelectElement {
  const select = document.createElement("select");
  select.title = name;
  for (const option of options) select.append(new Option(option, option, false, option === chosen));
  return select;
}
function slider(name: string, most: number, step: number, value: number): HTMLInputElement {
  return Object.assign(document.createElement("input"), { type: "range", title: name, min: "0", max: `${most}`, step: `${step}`, value: `${value}` });
}
function controls(...inputs: HTMLElement[]): HTMLOutputElement {
  const bar = document.createElement("form");
  bar.style.cssText = "position: fixed; left: 12px; right: 12px; bottom: 10px; display: flex; gap: 10px; align-items: center; font: 16px 'Patrick Hand', cursive; color: #fff";
  const says = document.createElement("output");
  bar.append(...inputs, says);
  for (const input of inputs) if (input instanceof HTMLInputElement) input.style.flex = "1";
  document.body.append(bar);
  return says;
}
/** Draws while there is something new to see. */
function keepDrawing(draw: () => void): () => void {
  let left = 0;
  const next = () => {
    draw();
    document.body.dataset["settled"] = `${--left <= 0}`;
    if (left > 0) requestAnimationFrame(next);
  };
  return () => {
    if (left <= 0) requestAnimationFrame(next);
    left = SETTLES;
    document.body.dataset["settled"] = "false";
  };
}

async function showPart({ scene, tunnel, daylight, show }: Stage, part: GiantPart, query: URLSearchParams): Promise<void> {
  const model = (await { ...THE_GIANT, ...TOYS }[part]()) as PosedModel<string>;
  scene.add(model.object);
  const { x, y, z, tilt = 0, eyesAt } = STANDS[part];
  const at = new THREE.Vector3(x, y, HALL.wagonZ - z);
  model.object.position.copy(at);
  const gone = new THREE.Matrix4().makeTranslation(0, -99, 0);
  const forest = daylight.forestAllRound();
  forest.object.visible = true;
  forest.placeAt(HALL.wagonZ, 0);
  scene.add(forest.object);
  // Nobody ever sees the head but in the open.
  const isOpen = part === "figure";
  if (isOpen) {
    scene.fog = new THREE.FogExp2(forest.air, 0.028);
    daylight.sunSide = 12;
  }
  daylight.setOpenings(isOpen ? [] : [...tunnel.openings, { hall: 3, side: 0, x: 0, y: HOLE.y, z: at.z, width: HOLE.width, height: HOLE.height }]);
  tunnel.falls = (matrix, piece) => (isOpen ? gone : ROOF.has(piece) && Math.abs(matrix.elements[14]! - at.z) < HOLE.width / 2 + 0.7 ? gone : matrix);
  const [parts, poses, turn, share] = [choice("part", Object.keys(POSES), part), choice("pose", POSES[part], query.get("pose") ?? POSES[part][0]), slider("degrees that it is turned", 360, 5, Number(query.get("turn") ?? 0)), slider("how much of the pose there is", 1, 0.05, Number(query.get("share") ?? 1))];
  const says = controls(parts, poses, turn, share);
  const lookAt = new THREE.Vector3(at.x * 0.5, eyesAt, at.z);
  const redraw = keepDrawing(() => {
    model.blend(POSES[part][0], poses.value, Number(share.value));
    model.object.rotation.set(tilt, THREE.MathUtils.degToRad(Number(turn.value)), 0, "YXZ");
    let triangles = 0;
    let meshes = 0;
    model.object.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      meshes++;
      triangles += (node.geometry.index ?? node.geometry.getAttribute("position")).count / 3;
    });
    says.value = `${triangles} triangles in ${meshes} draws`;
    if (isOpen) scene.fog!.color.copy(forest.air);
    show(lookAt);
  });
  parts.oninput = () => (location.search = `?part=${parts.value}`);
  poses.oninput = turn.oninput = share.oninput = redraw;
  redraw();
}
async function showSmash({ gfx, scene, tunnel, daylight, show, rubOut }: Stage, id: SmashId, query: URLSearchParams): Promise<void> {
  const entry = SMASHES[id];
  if (!entry) return;
  const audio = new GameAudio(new AudioContext());
  const smash = await Smash.load(entry, { scene, audio, gfx, railway: id === "rubber" ? null : { tunnel, daylight } });
  smash.getReady(gfx.quality);
  if (id === "rubber") rubOut();
  const desk = id === "doorman" ? await DoormanDesk.load(audio, false) : null;
  if (desk) {
    desk.group.position.set(1.62, 0, HALL.wagonZ - 2.75);
    desk.group.rotation.y = -0.32;
    scene.add(desk.group);
  }
  const [ids, time] = [choice("smash", Object.keys(SMASHES), id), slider("seconds", entry.over, 0.05, Number(query.get("at") ?? entry.begins))];
  const says = controls(ids, time);
  const ahead = new THREE.Vector3(0, 1.8, HALL.wagonZ - 5);
  const redraw = keepDrawing(() => {
    smash.update(Number(time.value), HALL.wagonZ);
    if (desk) {
      desk.since = Number(time.value);
      desk.standBefore(HALL.wagonZ);
      desk.update(0);
    }
    says.value = `${Number(time.value).toFixed(2)} s${smash.collides ? ", colliding" : ""}`;
    if (query.get("without") === "giant") for (const part of entry.brings) if (part in THE_GIANT) smash.partOf(part).object.visible = false;
    show(smash.lookAt ?? ahead);
  });
  ids.oninput = () => (location.search = `?smash=${ids.value}`);
  time.oninput = redraw;
  redraw();
}

/** Every part of it where it would be on the line, with the wood behind and the halls beside. All of them at their one size, and those of the room at theirs. */
const BESIDE: readonly { part: keyof typeof THE_GIANT; pose: string; at: readonly [x: number, y: number, z: number]; turn: readonly [tilt: number, turn: number, lean: number] }[] = [
  { part: "foot", pose: "stands", at: [7.4, 0, 16], turn: [0, -0.25, 0] },
  { part: "rightHand", pose: "open", at: [-8.6, 5.6, 14], turn: [1.4, 0, 0] },
  { part: "leftHand", pose: "hooks", at: [-0.6, 4.75, 12.6], turn: [0.05, 0.1, 0] },
  { part: "figure", pose: "over", at: [2.6, 5.4, 26], turn: [0, 0, 0] },
  { part: "rightHandInRoom", pose: "pinches", at: [-14, 2.6, 14], turn: [0.35, 1.35, 0] },
  { part: "leftHandInRoom", pose: "drawnThumb", at: [14.6, 2.2, 14], turn: [0.35, -1.35, 0] },
];
async function showBeside({ scene, tunnel, daylight, show }: Stage, query: URLSearchParams): Promise<void> {
  const forest = daylight.forestAllRound();
  forest.object.visible = true;
  const from = new THREE.Vector3(0, 1.72, HALL.wagonZ + 6);
  // The one hall stands on it.
  forest.placeAt(HALL.wagonZ, -0.35);
  scene.add(forest.object);
  // One hall is left, and nothing else.
  const gone = new THREE.Matrix4().makeTranslation(0, -99, 0);
  const [first, last] = [HALL.wagonZ - 8.99, HALL.wagonZ - 8.99 - HALL_LENGTH];
  tunnel.falls = (matrix) => (matrix.elements[14]! < first && matrix.elements[14]! > last ? matrix : gone);
  daylight.setOpenings([]);
  daylight.sunSide = Number(query.get("sun") ?? 12);
  daylight.shade = Number(query.get("shade") ?? 0);
  scene.fog = new THREE.FogExp2(forest.air, 0.028);
  // What is under it can't be seen. The wood itself has no depth, so it is painted first.
  Object.assign(forest.object, { renderOrder: -2 }).material.depthTest = false;
  const ground = new THREE.Mesh(new THREE.CircleGeometry(200).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ colorWrite: false }));
  ground.position.set(0, forest.object.position.y - 0.02, HALL.wagonZ);
  ground.renderOrder = -1;
  scene.add(ground);
  await Promise.all(BESIDE.map(async ({ part, pose, at: [x, y, z], turn: [tilt, turn, lean] }) => {
    const model = (await THE_GIANT[part]()) as PosedModel<string>;
    model.pose(pose);
    model.object.position.set(x, y, HALL.wagonZ - z);
    model.object.rotation.set(tilt, turn, lean, "YXZ");
    scene.add(model.object);
  }));
  keepDrawing(() => ((scene.fog!.color.copy(forest.air), scene.environmentIntensity = forest.lightOnThings(daylight.shade)), show(from.clone().setZ(HALL.wagonZ - 9).setY(3.4), (camera) => {
    camera.position.copy(from).setY(3);
    camera.lookAt(0.5, 4.6, HALL.wagonZ - 14);
  })))();
}

/** The room, with no more in it than what there is to see of it. */
async function showPacking({ gfx, scene, daylight, show, rubOut }: Stage, query: URLSearchParams): Promise<void> {
  const eyesAt = HALL.wagonZ + EYE.z;
  const [{ group: walls }, above, table, duck] = await Promise.all([shell(), ceiling(), desk(DESK), place("rubber_duck_toy", { height: 0.17 })]);
  rubOut();
  scene.background = new THREE.Color("#0b0806");
  const room = new THREE.Group().add(walls, above, table, duck);
  room.position.z = eyesAt - EYES_IN_ROOM.z;
  table.position.set(0, 0, -0.98);
  duck.position.set(0.27, DESK, -0.6);
  duck.rotation.y = 0.5;
  const lamp = new THREE.SpotLight("#fff0d6", 46, 14, 0.24, 0.55, 2);
  lamp.position.set(0.22, IN_THE_ROOM - 0.2, eyesAt);
  lamp.target = duck;
  scene.add(room, lamp);
  const packed = await PackedAway.load({ scene, audio: new GameAudio(new AudioContext()), gfx, ceiling: above, lamp: new THREE.Object3D(), duck, walls: [room], forest: daylight.forestAllRound(), shutHoles: () => daylight.setOpenings([]), carried: [], eyesAt });
  const time = slider("seconds", SMASHES.words!.over, 0.05, Number(query.get("at") ?? 0));
  const says = controls(time);
  const { camera } = gfx;
  const { fov } = camera;
  const redraw = keepDrawing(() => {
    void packed.start();
    packed.update(Number(time.value));
    packed.keepPacked();
    says.value = `${Number(time.value).toFixed(2)} s`;
    show(new THREE.Vector3(0, IN_THE_ROOM, eyesAt - 1), () => {
      camera.fov = fov;
      packed.leadEyes(camera, camera.position, camera.quaternion, LONG_ENOUGH);
    });
  });
  time.oninput = redraw;
  redraw();
}

/** Whether the address asks for any of this. */
export async function putOnShow(query: URLSearchParams): Promise<boolean> {
  const [part, smash] = [query.get("part"), query.get("smash")];
  if (part !== null && isPart(part)) await showPart(await stage(WOOL), part, query);
  else if (smash === "words") await showPacking(await stage(WOOL), query);
  else if (smash !== null && isSmash(smash)) await showSmash(await stage(smash === "rubber" || smash === "words" ? WOOL : HALLS[smash]), smash, query);
  else if (query.get("giant") === "beside") await showBeside(await stage(WOOL), query);
  else if (part !== null || smash !== null) document.body.append(Object.assign(document.createElement("p"), { style: "color: #fff; font: 22px 'Patrick Hand', cursive", textContent: `There is no "${part ?? smash}". Parts: ${Object.keys(POSES).join(", ")}. Smashes that have an entry in smashes.ts: ${Object.keys(SMASHES).join(", ") || "none yet"}.` }));
  else return false;
  return true;
}
