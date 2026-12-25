import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HammerBench } from "../src/play/machines.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

async function hammered(...pressed: string[]) {
  const heard: string[] = [];
  const sounds = new Proxy({}, { get: (_, name) => () => void heard.push(String(name)) }) as Parameters<typeof HammerBench.load>[0];
  const made = await HammerBench.load(sounds);
  made.open();
  const wait = (seconds: number) => {
    for (let i = 0; i < seconds / DT; i++) made.update(DT);
  };
  heard.length = 0;
  for (const id of pressed) {
    const grip = made.grips.find((grip) => grip.id === id)!;
    if (grip.verb !== "press" || !grip.enabled) throw new Error(`Nobody can press ${id}`);
    grip.onPress();
    wait(0.2);
  }
  wait(8);
  return { goes: made.goes, isOver: made.isOver, next: made.next?.do ?? null, hasHonked: heard.includes("squeak") };
}

test("each yam that is hit counts once, however quick somebody is, and nothing else does", async () => {
  expect([await hammered("yam-2", "yam-0", "yam-1"), await hammered("hammer", "hammer", "hammer"), await hammered("lemon-3"), await hammered("bench", "yam-0")]).toEqual([
    { goes: 3, isOver: true, next: null, hasHonked: false },
    { goes: 3, isOver: true, next: null, hasHonked: false },
    { goes: 0, isOver: false, next: "press", hasHonked: true },
    { goes: 1, isOver: false, next: "press", hasHonked: false },
  ]);
}, 30_000);
