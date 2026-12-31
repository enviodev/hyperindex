import * as THREE from "three";
import { expect, test } from "vitest";
import { type Caller, SWITCHBOARD } from "../../src/story/script.ts";
import { line } from "../../src/world/line.ts";
import { keysOf, pointerOf } from "./hands-of.ts";
import { tap } from "./play.ts";
import type { PageSize } from "./page.ts";
import { openWorld, PICTURE, SCREENS } from "./world.ts";

/** Seconds from when the plug may be taken to when it is in. */
const AT_MOST = 6;
type Way = "picture" | "lamp" | "plug" | "goes on" | "goes home";
test("on the ride itself a finger on a picture or on its lamp puts that one through, and so do the plug, the keyboard and the key that goes on, and nobody is spoken to who has gone home", async () => {
  const world = await openWorld();
  const answered = SWITCHBOARD.answered[0]![1];
  const ends = async (size: PageSize, way: Way, caller: Caller, handOf = pointerOf) => {
    world.startAgain({ size });
    const { save, input, talk } = world.services;
    const ride = await world.ride("locks");
    ride.skipTo(ride.tunnel.halls.length - 1);
    const hand = handOf(world);
    let [isOver, isOpenFor, isPressed] = [false, 0, false];
    ride.onDone = () => (isOver = true);
    for (let second = 0; !isOver && second < 60; second += PICTURE) {
      const plug = ride.hands.breathing.find(({ id }) => id === "helpline-plug");
      isOpenFor += plug ? PICTURE : 0;
      if (!plug) hand.rest();
      else if (way === "goes home") break;
      else if (way === "goes on") tap(world, "go");
      else if (way === "plug" && plug.verb === "carry") hand.do({ do: "carry", grip: plug, to: plug.sockets.find(({ id }) => id === caller)! }, PICTURE, ride.hands);
      else if (way === "picture") hand.do({ do: "press", grip: ride.hands.find(`helpline-${caller}`)! }, PICTURE, ride.hands);
      else if (isOpenFor > 1) {
        const { x, y } = line.toWorld(ride.scene.getObjectByName(`lamp ${caller}`)!.getWorldPosition(new THREE.Vector3())).project(ride.hands.camera);
        world.point(x, y);
        isPressed ? input.release("press") : input.press("press");
        isPressed = true;
      }
      await world.step(ride, PICTURE);
    }
    const spoken = world.spoken.length;
    const wasAnswered = world.spoken.some(({ line: [, text], stoppedAt }) => text === answered && stoppedAt === null);
    ride.dispose();
    talk.hush();
    for (let second = 0; way === "goes home" && second < 5; second += PICTURE) {
      await world.pass(PICTURE);
      talk.update(PICTURE);
    }
    return { way, caller: save.data.helps, isOver, isSoon: isOpenFor < AT_MOST, wasAnswered, saidLater: world.spoken.length - spoken };
  };
  const { phone, computer } = SCREENS;
  const all = [await ends(phone, "picture", "jar"), await ends(phone, "lamp", "ticket"), await ends(phone, "plug", "jar"), await ends(computer, "picture", "jar", keysOf), await ends(computer, "goes on", "envelope"), await ends(computer, "goes home", "envelope")];
  const well = { isOver: true, isSoon: true, wasAnswered: true, saidLater: 0 };
  expect(all).toEqual([
    { way: "picture", caller: "jar", ...well }, { way: "lamp", caller: "ticket", ...well }, { way: "plug", caller: "jar", ...well }, { way: "picture", caller: "jar", ...well }, { way: "goes on", caller: "envelope", ...well },
    { way: "goes home", caller: null, isOver: false, isSoon: true, wasAnswered: false, saidLater: 0 },
  ]);
});
