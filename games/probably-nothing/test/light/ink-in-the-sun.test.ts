// The sun is laid over the picture by itself, from the paint of each dot. On a tag that is the paint of its paper and that of its ink, and whoever rolls past reads the one on the other.
import * as THREE from "three";
import { beforeAll, expect, test } from "vitest";
import { BEATS, type DaylightChapter, HOURS, lightWay } from "../../src/world/daylight-hours.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { TAG_COLORS } from "../../src/world/tunnel.ts";
import { openWorld, SCREENS, type World } from "../model/world.ts";
import { LOOK_LIMITS } from "../whole/look-limits.ts";
import { type Dot, LightOnPaper, lightOf, type Rgb } from "./lens-on-paper.ts";

const linear = (part: number): number => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
const brightOf = ([r, g, b]: Rgb): number => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

let world: World;
beforeAll(async () => {
  world = await openWorld({ size: { ...SCREENS.computer, isStill: true } });
}, 120_000);
test("a tag in the full sun can be read at every hour of every ride", async () => {
  const wrong: string[] = [];
  for (const id of Object.keys(BEATS) as DaylightChapter[]) {
    if (id === "dyor") continue;
    const ride = await world.ride(id);
    ride.daylight.setTime(id);
    for (const beat of BEATS[id]) {
      const z = -(beat.hall + 0.5) * HALL_LENGTH;
      ride.daylight.update(0, z, ride.camera);
      const way = lightWay(HOURS[beat.hour]), light = LightOnPaper.of(ride, way);
      // Turned to the sun as far as a tag on a shelf is that somebody rolls towards.
      const normal = new THREE.Vector3(-Math.sign(way.x || 1) * 0.6, 0.1, 0.8).normalize();
      const bright = (color: string): number => brightOf(light.seen({ paint: lightOf(color), at: new THREE.Vector3(1.8 * Math.sign(way.x || 1), 1.3, z - 3), normal, eye: new THREE.Vector3(0, 1.55, z), isWrittenOn: true } satisfies Dot, { sun: {} }));
      for (const which of ["ink", "under"] as const) {
        const contrast = (bright(TAG_COLORS.paper) + 0.05) / (bright(TAG_COLORS[which]) + 0.05);
        if (contrast < LOOK_LIMITS.inkInSun) wrong.push(`${id}, ${beat.hour}: the ${which} has ${contrast.toFixed(2)}`);
      }
    }
    ride.dispose();
  }
  expect(wrong).toEqual([]);
}, 120_000);
