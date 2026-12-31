import { Window } from "happy-dom";
import * as THREE from "three";
import { afterEach, expect, test, vi } from "vitest";
import type { Grip } from "../src/play/hands.ts";
import { nameOf, NamesForReaders } from "../src/play/names-for-readers.ts";

afterEach(() => vi.unstubAllGlobals());

const object = new THREE.Object3D();
const usual = { on: object, object, radius: 0.1, enabled: true };
const duck: Grip = { ...usual, id: "duck-3", verb: "press", owner: "nobody", onPress: () => {} };
const ball: Grip = { ...usual, id: "loose-ball", verb: "carry", mass: 1, sockets: [], owner: "nobody", onDrop: () => {}, onFlick: () => {} };

test("whoever moves the light with the keys is told what it is on and what the key does, once for each, and whoever has a mouse is not", () => {
  const { document } = new Window();
  document.body.innerHTML = '<div id="spoken"></div>';
  vi.stubGlobal("document", document);
  const input = { finger: { x: 0, y: 0 }, keys: new Set<string>() };
  const names = new NamesForReaders(input);
  const said: string[] = [];
  const look = (at: Grip | null, key?: string) => {
    input.finger.x += 0.1;
    if (key) input.keys.add(key);
    const { append } = document.querySelector("#spoken")!;
    const spy = vi.spyOn(document.querySelector("#spoken")!, "append").mockImplementation(function (this: Element, ...nodes) {
      append.apply(this, nodes);
      said.push((nodes[0] as unknown as Element).textContent!);
    } as typeof append);
    names.update(at);
    names.update(at);
    spy.mockRestore();
    input.keys.clear();
  };
  look(duck);
  look(duck, "ArrowRight");
  look(ball, "KeyD");
  look(null, "KeyD");
  look(ball, "KeyD");
  look(duck);
  expect({ said, left: document.querySelector("#spoken")!.childElementCount }).toEqual({ said: ["A duck. E presses it.", "A painted ball. E throws it, and once more to GM-9.", "A painted ball. E throws it, and once more to GM-9."], left: 0 });
});

test("a thing is known by its name, by the name before its number, and otherwise not at all", () => {
  expect(["loose-ball", "yam-2", "toy-event-1.0", "toy", "yam-pot", "nobody-knows"].map(nameOf)).toEqual(["a painted ball", "a yam", "a wooden piece", "the wooden machine", "the pot of soup", null]);
});
