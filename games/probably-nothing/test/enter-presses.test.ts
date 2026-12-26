// Enter presses what the light is on, and skips a line while it is on nothing. What the other keys do depends on where one is.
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

test("the keys and the wheel drive only on the line, and elsewhere the same keys aim", () => {
  const [listeners, onCanvas] = [new Map<string, (event: object) => void>(), new Map<string, (event: object) => void>()];
  vi.stubGlobal("addEventListener", (kind: string, listener: (event: object) => void) => listeners.set(kind, listener));
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const input = new Input({ addEventListener: (kind: string, listener: (event: object) => void) => onCanvas.set(kind, listener) } as unknown as HTMLCanvasElement);
  const does = (code: string) => {
    listeners.get("keydown")!({ code, key: code, preventDefault() {} });
    const done = (["go", "back"] as const).filter((action) => input.justPressed(action));
    const { y } = input.finger;
    input.steer(0.1);
    const seen = [...done, ...(input.finger.y !== y ? ["aims"] : [])].join();
    listeners.get("keyup")!({ code, key: code });
    input.endFrame();
    return seen;
  };
  const all = (drives: boolean) => {
    input.drives = drives;
    return Object.fromEntries(["Space", "KeyW", "ArrowUp", "KeyS", "ArrowDown", "KeyR", "KeyF"].map((code) => [code, does(code)]));
  };
  onCanvas.get("wheel")!({ deltaY: 3, deltaMode: 1, preventDefault() {} });
  const { wheel } = input;
  input.endFrame();
  expect({ onTheLine: all(true), elsewhere: all(false), wheel: wheel > 0, wheelAfterwards: input.wheel }).toEqual({
    onTheLine: { Space: "go", KeyW: "go", ArrowUp: "go", KeyS: "back", ArrowDown: "back", KeyR: "aims", KeyF: "aims" },
    elsewhere: { Space: "go", KeyW: "aims", ArrowUp: "aims", KeyS: "aims", ArrowDown: "aims", KeyR: "aims", KeyF: "aims" },
    wheel: true, wheelAfterwards: 0,
  });
});
