import { expect, it } from "vitest";
import { runProject } from "../../src/runProject.ts";

it("reserved-names", async () => {
  expect(await runProject("reserved-names")).toEqual({ passed: true });
});
