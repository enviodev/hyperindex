import * as THREE from "three";
import { drawPowerMark, drawSticker, GLASS_ABOVE_MIDDLE, TUBE_SHARE } from "../desktop/casing.ts";
import { canvasTexture } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";
import { POWER, POWER_LAMP, STICKER, TUBE } from "../world/television-size.ts";
import { startsAt } from "./out-of-glass.ts";

/** Metres that the front of the frame stands before the picture's own place. */
const FRONT = 0.0184;
const DOTS = 9000;

/** What is on the frame of the television below the picture, just as on the first screen: the button that turned it on, its lamp, and the sticker. In the wagon's metres, from the middle of the picture. */
export function powerOfSet(): THREE.Group {
  const group = new THREE.Group();
  const lit = (parameters: THREE.MeshStandardMaterialParameters) => {
    const material = new THREE.MeshStandardMaterial({ roughness: 0.6, envMapIntensity: 0.4, ...parameters });
    litByHalls(material);
    return material;
  };
  const drawn = (width: number, height: number, draw: (context: CanvasRenderingContext2D, width: number, height: number) => void) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(width * DOTS), height: Math.round(height * DOTS) });
    draw(canvas.getContext("2d")!, canvas.width, canvas.height);
    return new THREE.Mesh(new THREE.PlaneGeometry(width, height), lit({ map: canvasTexture(canvas), transparent: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
  };
  const pill = new THREE.Shape();
  const [half, round] = [POWER.width / 2 - POWER.height / 2, POWER.height / 2];
  pill.absarc(half, 0, round, -Math.PI / 2, Math.PI / 2, false).absarc(-half, 0, round, Math.PI / 2, Math.PI * 1.5, false);
  const button = new THREE.Mesh(new THREE.ExtrudeGeometry(pill, { depth: 0.002, bevelSize: 0.0008, bevelOffset: -0.0008, bevelThickness: 0.0008, bevelSegments: 2, curveSegments: 14 }), lit({ color: "#c93c2c" }));
  button.position.set(POWER.x, POWER.y, FRONT);
  const mark = drawn(POWER.height, POWER.height, (context, width) => drawPowerMark(context, width / 2, width / 2, width * 0.27, "#fff3dc"));
  mark.position.set(POWER.x, POWER.y, FRONT + 0.0029);
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(POWER_LAMP.radius, 14, 10), new THREE.MeshBasicMaterial({ color: "#a6e58d" }));
  lamp.position.set(POWER_LAMP.x, POWER_LAMP.y, FRONT);
  // It hangs askew, so it needs room round it.
  const sticker = drawn(STICKER.width * 1.02, STICKER.height * 1.4, (context, width, height) => drawSticker(context, { x: width * 0.01, y: height / 7, width: width * 0.98, height: height / 1.4 }));
  sticker.position.set(STICKER.x, STICKER.y, FRONT + 0.0003);
  // It is nearer to the eye than the picture. This much smaller, it is where the first screen has it as the view sets off.
  const share = 1 - FRONT / startsAt(TUBE.height);
  group.scale.set(share, share, 1);
  group.position.y = (-GLASS_ABOVE_MIDDLE * TUBE.height * (1 - share)) / TUBE_SHARE;
  return new THREE.Group().add(group.add(button, mark, lamp, sticker));
}
