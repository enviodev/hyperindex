import { expect, test } from "vitest";
import { EXTRAS } from "../src/ride/extras.ts";

test("every extra that has a file is loaded with a ride", () => {
  const files = Object.keys(import.meta.glob("../src/ride/extras/*.ts")).map((path) => path.match(/([^/]+)\.ts$/)![1]!);
  expect(Object.keys(EXTRAS).sort()).toEqual(files.sort());
});
