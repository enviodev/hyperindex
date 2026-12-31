// The judges of words and of attention on real rides, on which something has been put up that is right or wrong on purpose.
import * as THREE from "three";
import { expect, test } from "vitest";
import type { NewThing } from "../../src/ride/hall-book.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { attend, meet, missedBy, wrongWith } from "./attention.ts";
import { Picture } from "./eye.ts";
import { recordRide } from "./recording.ts";
import { SightLines } from "./sight-lines.ts";
import { Reader, wrongWithWords } from "./texts.ts";
import { openWorld, type World } from "./world.ts";

const opening = openWorld();

// ---- Words ----

/** On a board at the beginning of hall 2, before everything else there. */
function putUp(text: string, { ink, size }: { ink: string; size: number }) {
  return (_: World, { scene }: Ride) => {
    const sheet = document.createElement("canvas");
    Object.assign(sheet, { width: 800, height: 400 });
    const pen = sheet.getContext("2d")!;
    pen.fillStyle = "#ffffff";
    pen.fillRect(0, 0, 800, 400);
    Object.assign(pen, { fillStyle: ink, font: `400 ${size}px "Patrick Hand"`, textAlign: "center", textBaseline: "middle" });
    pen.fillText(text, 400, 200);
    const board = new THREE.Mesh(new THREE.PlaneGeometry(1, 0.5), new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(sheet) }));
    board.position.set(-1.2, 1.9, -2 * HALL_LENGTH - 2);
    scene.add(board);
  };
}
test("on a ride a board that is small or pale is found, and a good one can be read", async () => {
  const world = await opening;
  const wrong = async (how: { ink: string; size: number }) => {
    const reader = new Reader({ ride: "genesis", screen: "computer" });
    await recordRide(world, { ride: "genesis", player: "does it", screen: "computer", fromHall: 1, put: putUp("SOUP", how), each: (now) => (reader.each(now), void (now.hall > 2 && now.ride.onDone?.({} as never))) });
    return wrongWithWords(reader.signs).filter(({ text }) => text === "SOUP").map(({ what }) => what);
  };
  expect({ good: await wrong({ ink: "#000000", size: 120 }), small: await wrong({ ink: "#000000", size: 4 }), pale: await wrong({ ink: "#bbbbbb", size: 120 }), largeAndGrey: await wrong({ ink: "#888888", size: 120 }) })
    .toEqual({ good: [], small: ["too small"], pale: ["too pale"], largeAndGrey: [] });
});
test("a look at one place sees what a whole picture sees there", async () => {
  let [same, all] = [0, 0];
  await recordRide(await opening, {
    ride: "genesis", player: "does it", screen: "computer", fromHall: 2,
    each({ ride, second }) {
      if (Math.round(second * 30) % 45 !== 0) return;
      const { camera } = ride.hands, eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
      const [picture, sights] = [new Picture(ride.scene, camera, { height: 90 }), new SightLines(ride.scene, eye)];
      for (let x = 5; x < picture.width; x += 23) for (let y = 5; y < picture.height; y += 13) {
        const seen = picture.at(x, y);
        if (!seen || seen.metres > 14) continue;
        const place = new THREE.Vector3(((x + 0.5) / picture.width) * 2 - 1, 1 - ((y + 0.5) / picture.height) * 2, 0.5).unproject(camera).sub(eye).normalize().multiplyScalar(20).add(eye);
        const found = sights.towards([place]).first(place);
        all++;
        // One is measured straight ahead, and the other along the look.
        const ahead = found && found.metres * place.clone().sub(eye).normalize().dot(camera.getWorldDirection(new THREE.Vector3()));
        if (ahead !== null && Math.abs(ahead - seen.metres) < 0.05 + seen.metres * 0.02) same++;
      }
      if (all > 600) ride.onDone?.({} as never);
    },
  });
  expect({ isEnough: all > 600, share: same / all > 0.985 ? "the same" : same / all }).toEqual({ isEnough: true, share: "the same" });
});

// ---- Attention ----

/** Hangs in a hall, and turns for two seconds as soon as it may. `isRude`: it never asks. */
function hang(thing: NewThing, { x, size = 0.7, isRude = false }: { x: number; size?: number; isRude?: boolean }) {
  return (_: World, ride: Ride) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(size, size, size), new THREE.MeshStandardMaterial());
    const group = new THREE.Group().add(mesh);
    group.name = thing.what;
    group.position.set(x, 2.1, -thing.hall * HALL_LENGTH - 11);
    ride.scene.add(group);
    let turned = 0;
    let isOn = false;
    const extras = ride.extras as unknown as { update(dt: number): void; dispose(): void }[];
    extras.push({
      update(dt) {
        const ahead = ride.z - group.position.z;
        if (!isOn && ahead < 9 && ahead > 0) isOn = isRude || ride.attention.asks({ kind: "shelf-trick", id: thing.what, seconds: 2, isOnce: true });
        if (isOn && turned < 2) group.rotation.y = (turned += dt) * 2;
      },
      dispose: () => mesh.geometry.dispose(),
    });
  };
}
const box = { what: "a box that turns", hall: 2, side: 1, into: [10.5, 11.5], x: [0.7, 1.7], y: [1.6, 2.6], asks: true } satisfies NewThing;
test("whatever turns in the picture is met, and the same thing behind the wall isn't", async () => {
  const world = await opening;
  const [seen, hidden] = [await meet(world, "head", box, "does it with a mouse", 1, hang(box, { x: 1.2 })), await meet(world, "head", box, "does it with a mouse", 1, hang(box, { x: 6 }))];
  expect({ seen: missedBy(box, [seen]), hidden: missedBy(box, [hidden]) !== null, bothBegan: seen.began !== null && hidden.began !== null }).toEqual({ seen: null, hidden: true, bothBegan: true });
});
test("whoever begins to turn without having asked is found, and whoever asks and is much too large as well", async () => {
  const world = await opening;
  const wrong = async (how: { x: number; size?: number; isRude?: boolean }) => Object.entries(wrongWith((await attend(world, { ride: "head", player: "does it", screen: "computer", put: hang(box, how), fromHall: 1, each: ({ ride, hall }) => void (hall > 2 && ride.onDone?.({} as never)) })).attended)).flatMap(([id, faults]) => faults.filter(({ thing }) => thing === box.what).map(() => id));
  expect({ rude: await wrong({ x: 1.2, isRude: true }), polite: await wrong({ x: 1.2, size: 0.3 }), huge: await wrong({ x: 1.6, size: 2.4 }) }).toEqual({ rude: ["asked first"], polite: [], huge: ["small"] });
});
