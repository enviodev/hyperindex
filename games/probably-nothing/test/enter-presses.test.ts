// Enter presses what the light is on, and skips a line while it is on nothing.
import { expect, test, vi } from "vitest";
import { Input } from "../src/engine/input.ts";

test("Enter presses a thing until it is let go, and skips where there is nothing", () => {
  const listeners = new Map<string, (event: object) => void>();
  vi.stubGlobal("addEventListener", (kind: string, listener: (event: object) => void) => listeners.set(kind, listener));
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const input = new Input({ addEventListener() {} } as unknown as HTMLCanvasElement);
  const enter = (kind: string) => listeners.get(kind)!({ code: "Enter", key: "Enter", preventDefault() {} });
  const now = () => ({ press: input.justPressed("press"), holds: input.held.has("press"), skip: input.justPressed("skip") });
  const seen = [false, true].flatMap((isOnThing) => {
    input.steer(0.016);
    input.isOnThing = isOnThing;
    enter("keydown");
    const down = now();
    input.endFrame();
    enter("keyup");
    return [down, now()];
  });
  expect(seen).toEqual([
    { press: false, holds: false, skip: true }, { press: false, holds: false, skip: false },
    { press: true, holds: true, skip: false }, { press: false, holds: false, skip: false },
  ]);
});
