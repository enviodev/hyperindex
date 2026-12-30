// Whoever looks over the wall is somebody: a round head with one branch on it, a neck and two shoulders. In the wood it is the same somebody.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { THE_GIANT } from "../src/collapse/smash/the-giant.ts";
import { SMASHES } from "../src/collapse/smash/smashes.ts";
import { NextBox } from "../src/play/machines.ts";
import type { MachineSounds } from "../src/play/machines/machine.ts";
import { GiantVisit } from "../src/ride/good-ending/giant-visit.ts";
import { GONE_AT, HEAD_FROM, momentAt } from "../src/ride/good-ending/visit-film.ts";
import type { Ride } from "../src/ride/ride.ts";
import { paperOnly } from "./paper-only.ts";

vi.mock("../src/world/assets.ts", async (original) => ({ ...(await original<object>()), place: async () => new THREE.Group() }));
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

/** Metres of the den: the eyes of whoever drives, and the upper edge of the wall. */
const [EYES, EDGE] = [new THREE.Vector3(0, 1.72, -13.45), new THREE.Vector3(0, 4.55, -25)];
const PICTURES = { wide: { fov: 56, aspect: 16 / 9 }, upright: { fov: 78, aspect: 390 / 844 } } as const;
/** On its body, how far down its shoulders are looked at: over the wall there is no more of them to see. */
const SHOULDERS = new THREE.Vector3(0, -1.6, -1.7);
/** In the joint of the neck: the middle of the jaw and the chin, and the skull without what grows on it. */
const [JAW, CHIN, SKULL] = [new THREE.Vector3(0, 2.3, 1), new THREE.Vector3(0, 0.9, 1.5), { at: new THREE.Vector3(0, 3.5, -0.5), high: 2.3, deep: 2.9 }];

/** How wide something is at each height, as seen from a place: in shares of its distance, or in metres, as shoulders that are further off than a jaw look narrower from near by. Nothing under `floor` is seen. */
function outline(object: THREE.Object3D, eye: THREE.Vector3, floor: number, isInMetres = false) {
  object.updateMatrixWorld(true);
  const neck = object.getObjectByName("neck")!;
  const seen = (own: THREE.Vector3) => tangent(neck.localToWorld(own.clone()), eye);
  const [jaw, chin] = [seen(JAW)[1], seen(CHIN)[1]];
  const crown = Math.max(...Array.from({ length: 24 }, (_, i) => seen(new THREE.Vector3(0, Math.sin((i / 24) * Math.PI * 2) * SKULL.high, Math.cos((i / 24) * Math.PI * 2) * SKULL.deep).add(SKULL.at))[1]));
  const step = (crown - chin) / 60;
  const rows = new Map<number, [left: number, right: number]>();
  const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
  object.traverseVisible((part) => {
    if (!(part instanceof THREE.Mesh)) return;
    const { index, attributes: { position } } = part.geometry as THREE.BufferGeometry;
    for (let i = 0; i < (index?.count ?? position!.count); i += 3) {
      const at = corners.map((corner, nth) => tangent(corner.fromBufferAttribute(position!, index ? index.getX(i + nth) : i + nth).applyMatrix4(part.matrixWorld), eye, isInMetres));
      const heights = at.map(([, y]) => y);
      for (let row = Math.ceil(Math.min(...heights) / step); row <= Math.max(...heights) / step; row++) {
        const y = row * step;
        if (y < floor) continue;
        for (let from = 0; from < 3; from++) {
          const [[x0, y0], [x1, y1]] = [at[from]!, at[(from + 1) % 3]!];
          if (y0 === y1 || (y0 - y) * (y1 - y) > 0) continue;
          const x = x0 + ((x1 - x0) * (y - y0)) / (y1 - y0);
          const known = rows.get(row) ?? [Infinity, -Infinity];
          rows.set(row, [Math.min(known[0], x), Math.max(known[1], x)]);
        }
      }
    }
  });
  const widest = (from: number, to: number) => Math.max(0, ...[...rows].filter(([row]) => row * step >= from && row * step <= to).map(([, [left, right]]) => right - left));
  const head = crown - chin;
  // The narrowest place under the middle of the jaw. The shoulders are wider, and so is the head.
  const [neckRow, neckWide] = [...rows].filter(([row]) => row * step < jaw && row * step > chin - head * 0.6).map(([row, [left, right]]) => [row, right - left] as const).reduce((least, one) => (one[1] < least[1] ? one : least));
  const wide = { jaw: widest(neckRow * step, crown), skull: widest(jaw, crown - head * 0.05), above: widest(crown, Infinity), shoulders: widest(tangent(object.localToWorld(SHOULDERS.clone()), eye)[1], neckRow * step) };
  return { neck: neckWide / wide.jaw, above: wide.above / wide.skull, shoulders: wide.shoulders / wide.jaw };
}
const tangent = (at: THREE.Vector3, eye: THREE.Vector3, isInMetres = false): [x: number, y: number] => [(at.x - eye.x) / (isInMetres ? 1 : eye.z - at.z), (at.y - eye.y) / (eye.z - at.z)];

interface Den { visit: GiantVisit; ride: Ride; camera: THREE.PerspectiveCamera; head: THREE.Object3D }
async function den(picture: keyof typeof PICTURES): Promise<Den> {
  const silent = new Proxy({}, { get: () => () => {} });
  const row = new NextBox(silent as MachineSounds, await NextBox.make());
  row.group.position.set(1.9, 0, -20);
  const visit = await GiantVisit.load();
  const { fov, aspect } = PICTURES[picture];
  const camera = new THREE.PerspectiveCamera(fov, aspect);
  camera.position.copy(EYES);
  const ride = {
    scene: new THREE.Scene(), camera, duck: { object: new THREE.Group() }, cart: { lights: () => 0, wagon: { body: new THREE.Group(), anchors: { perch: new THREE.Object3D() }, gm9: { group: new THREE.Group() } } },
    services: { audio: silent, talk: { busy: true, say: async () => {}, goOn() {} }, input: { finger: { x: 0, y: 0 } }, gfx: { reducedMotion: false, fadeTo: async () => {} } },
  } as unknown as Ride;
  visit.addTo(ride, 0, row);
  void visit.play(ride);
  return { visit, ride, camera, head: ride.scene.getObjectByName("neck")!.parent! };
}
function at({ visit, ride }: Den, now: number): void {
  visit.now = now;
  visit.update(ride, 0);
  ride.scene.updateMatrixWorld(true);
}
const every = (from: number, to: number) => Array.from({ length: Math.round((to - from) * 10) + 1 }, (_, i) => Math.round(from * 10 + i) / 10);
const isUp = (now: number) => momentAt(now).head === 1 && momentAt(now).aside === 0 && momentAt(now).leansIn === 1 && momentAt(now).stoops < 0.01;
const FLOOR = tangent(EDGE, EYES)[1];
const rounded = (shares: ReturnType<typeof outline>) => Object.fromEntries(Object.entries(shares).map(([name, share]) => [name, Math.round(share * 100) / 100]));

test.each(["wide", "upright"] as const)("over the wall one sees a head, one branch, a neck and shoulders, in a picture that is %s", async (picture) => {
  const film = await den(picture);
  const moments = every(HEAD_FROM, GONE_AT).filter(isUp);
  const wrong = moments.flatMap((now) => {
    at(film, now);
    const shares = outline(film.head, EYES, FLOOR);
    return shares.neck <= 0.75 && shares.above <= 0.4 && shares.shoulders >= 2.4 ? [] : [{ now, ...rounded(shares) }];
  });
  expect({ isShown: moments.length > 5, wrong }).toEqual({ isShown: true, wrong: [] });
}, 60_000);

test("far off in the wood it is the same figure as over the wall", async () => {
  const film = await den("wide");
  at(film, 22.4);
  const near = outline(film.head, EYES, FLOOR, true);
  const model = await THE_GIANT.figure();
  const far = Object.entries(SMASHES).flatMap(([card, { moves }]) => (moves.figure ?? []).map(({ to, pose }) => {
    model.pose(pose!);
    model.object.position.set(to.x, to.y!, -to.z);
    return { card, shares: outline(model.object, new THREE.Vector3(0, EYES.y, 0), -Infinity, true) };
  }));
  const names = ["neck", "above", "shoulders"] as const;
  expect({ clips: far.length > 1, others: far.filter(({ shares }) => names.some((name) => Math.abs(shares[name] - near[name]) > 0.1)).map(({ card, shares }) => ({ card, near: rounded(near), far: rounded(shares) })) }).toEqual({ clips: true, others: [] });
}, 60_000);

test.each(["wide", "upright"] as const)("all of its head is in a picture that is %s while somebody looks at it", async (picture) => {
  const film = await den(picture);
  const [top, looksAt] = [new THREE.Vector3(), new THREE.Vector3()];
  const cut = every(HEAD_FROM, GONE_AT).filter((now) => momentAt(now).look === "over" && momentAt(now).head > 0).flatMap((now) => {
    at(film, now);
    film.camera.lookAt(film.visit.lookAt(film.ride, looksAt));
    film.camera.updateMatrixWorld();
    let highest = -1;
    film.head.traverseVisible((part) => {
      if (!(part instanceof THREE.Mesh)) return;
      const corners = part.geometry.getAttribute("position");
      for (let i = 0; i < corners.count; i++) {
        top.fromBufferAttribute(corners, i).applyMatrix4(part.matrixWorld);
        if (top.y > EDGE.y) highest = Math.max(highest, top.project(film.camera).y);
      }
    });
    const share = (1 - highest) / 2;
    return share < 0.03 ? [`${now}: ${(share * 100).toFixed(1)}%`] : [];
  });
  expect(cut).toEqual([]);
}, 60_000);
