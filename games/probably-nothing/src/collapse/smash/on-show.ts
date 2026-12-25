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
import { GIANT, type PosedModel } from "./giant.ts";
import { PackedAway } from "../packed-away.ts";
import { EYE, Smash } from "./smash.ts";
import { type GiantPart, type Place, type Poses, SMASHES, type SmashId } from "./smashes.ts";
import { TOYS } from "./toys.ts";

// One part of the somebody, or one whole smash, in a real hall with the real sun, from the wagon.
// Only for whoever builds them: `gallery.html?part=leg&pose=toeOut&turn=90` and `gallery.html?smash=cats&at=5.4`.

const POSES: { readonly [Part in GiantPart]: readonly [Poses[Part], ...Poses[Part][]] } = {
  leg: ["stands", "hangs", "squashed", "toeOut", "toeCurled"],
  hand: ["flat", "open", "pinches", "points", "thumbUp"],
  otherHand: ["flat", "open", "pinches", "points", "thumbUp"],
  finger: ["straight", "bent"],
  pigeon: ["stands"],
  ball: ["round"],
  magnet: ["hangs"],
  scoop: ["level", "tippedABit", "tippedHalf", "tipped"],
  lid: ["loose", "taped", "holed"],
  pencil: ["whole"],
  pins: ["stand", "struck"],
  paper: ["whole", "rubbed", "thin", "bulges", "torn", "plinks", "empty"],
};
/** Where each is looked at, from the wagon, and how high the driver looks. */
const STANDS: Readonly<Record<GiantPart, Place & { eyesAt: number }>> = {
  leg: { x: 0.2, y: 0, z: 8.9, eyesAt: 1.7 },
  hand: { x: 0, y: 1.3, z: 5.4, eyesAt: 1.5 },
  otherHand: { x: 0, y: 1.3, z: 5.4, eyesAt: 1.5 },
  finger: { x: 0, y: 1.8, z: 4.4, eyesAt: 1.7 },
  pigeon: { x: 0, y: 0.2, z: 4.6, eyesAt: 1.6 },
  ball: { x: 0, y: 1.25, z: 4.6, eyesAt: 1.4 },
  magnet: { x: 0, y: 1, z: 4.8, eyesAt: 1.8 },
  scoop: { x: 0, y: 2.1, z: 5, eyesAt: 2 },
  lid: { x: 0, y: 0.5, z: 5.4, eyesAt: 1 },
  pencil: { x: 0, y: 0.6, z: 4, eyesAt: 1.6 },
  pins: { x: 0, y: 0.1, z: 4.6, eyesAt: 1.2 },
  paper: { x: 0, y: 1.7, z: 2, eyesAt: 1.7 },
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
  const show = (lookAt: THREE.Vector3, leadEyes?: () => void): void => {
    const dt = 1 / 20;
    camera.position.copy(cart.eye).setZ(cart.eye.z + HALL.wagonZ);
    if (!tunnel.group.visible) camera.position.y = IN_THE_ROOM;
    camera.lookAt(lookAt);
    leadEyes?.();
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
  const model = (await { ...GIANT, ...TOYS }[part]()) as PosedModel<string>;
  scene.add(model.object);
  const { x, y, z, eyesAt } = STANDS[part];
  const at = new THREE.Vector3(x, y, HALL.wagonZ - z);
  model.object.position.copy(at);
  daylight.setOpenings([...tunnel.openings, { hall: 3, side: 0, x: 0, y: HOLE.y, z: at.z, width: HOLE.width, height: HOLE.height }]);
  const gone = new THREE.Matrix4().makeTranslation(0, -99, 0);
  tunnel.falls = (matrix, piece) => (ROOF.has(piece) && Math.abs(matrix.elements[14]! - at.z) < HOLE.width / 2 + 0.7 ? gone : matrix);
  const [parts, poses, turn, share] = [choice("part", Object.keys(POSES), part), choice("pose", POSES[part], query.get("pose") ?? POSES[part][0]), slider("degrees that it is turned", 360, 5, Number(query.get("turn") ?? 0)), slider("how much of the pose there is", 1, 0.05, Number(query.get("share") ?? 1))];
  const says = controls(parts, poses, turn, share);
  const lookAt = new THREE.Vector3(at.x * 0.5, eyesAt, at.z);
  const redraw = keepDrawing(() => {
    model.blend(POSES[part][0], poses.value, Number(share.value));
    model.object.rotation.y = THREE.MathUtils.degToRad(Number(turn.value));
    let triangles = 0;
    let meshes = 0;
    model.object.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      meshes++;
      triangles += (node.geometry.index ?? node.geometry.getAttribute("position")).count / 3;
    });
    says.value = `${triangles} triangles in ${meshes} draws`;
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
    says.value = `${Number(time.value).toFixed(2)} s`;
    show(smash.lookAt ?? ahead);
  });
  ids.oninput = () => (location.search = `?smash=${ids.value}`);
  time.oninput = redraw;
  redraw();
}

/** The room, with no more in it than what there is to see of it. */
async function showShoebox({ gfx, scene, show, rubOut }: Stage, query: URLSearchParams): Promise<void> {
  const eyesAt = HALL.wagonZ + EYE.z;
  const [walls, above, table, duck] = await Promise.all([shell(), ceiling(), desk(DESK), place("rubber_duck_toy", { height: 0.17 })]);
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
  const packed = await PackedAway.load({ scene, audio: new GameAudio(new AudioContext()), gfx, ceiling: above, lamp: new THREE.Object3D(), duck, eyesAt });
  const time = slider("seconds", SMASHES.words!.over, 0.05, Number(query.get("at") ?? 0));
  const says = controls(time);
  const { camera } = gfx;
  const { fov } = camera;
  const redraw = keepDrawing(() => {
    void packed.start();
    packed.update(Number(time.value));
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
  else if (smash === "words") await showShoebox(await stage(WOOL), query);
  else if (smash !== null && isSmash(smash)) await showSmash(await stage(smash === "rubber" || smash === "words" ? WOOL : HALLS[smash]), smash, query);
  else if (part !== null || smash !== null) document.body.append(Object.assign(document.createElement("p"), { style: "color: #fff; font: 22px 'Patrick Hand', cursive", textContent: `There is no "${part ?? smash}". Parts: ${Object.keys(POSES).join(", ")}. Smashes that have an entry in smashes.ts: ${Object.keys(SMASHES).join(", ") || "none yet"}.` }));
  else return false;
  return true;
}
