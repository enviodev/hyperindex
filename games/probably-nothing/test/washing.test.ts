import { expect, test } from "vitest";
import { swingAt } from "../src/ride/extras/washing.ts";

test("the washing kicks up away from the wagon, comes back to and fro, and hangs still in the end, without a jump", () => {
  const swing = Array.from({ length: 181 }, (_, i) => swingAt(i / 60));
  const jump = Math.max(...swing.slice(1).map((now, i) => Math.abs(now - swing[i]!)));
  expect({ first: swing[0], up: Math.max(...swing).toFixed(2), comesBack: Math.min(...swing) < -0.05, last: swing.at(-1), isSmooth: jump < 0.07 || jump }).toEqual({ first: 0, up: "0.95", comesBack: true, last: 0, isSmooth: true });
});
