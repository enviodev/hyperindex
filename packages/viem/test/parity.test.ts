// envio/viem is viem: the same export names, and each function it replaces
// keeps viem's name and arity.
import * as viem from "viem";
import * as envio from "envio/viem";
import { expect, test } from "vitest";
import { overridden } from "./differential.ts";

test("exports the same names as viem", () => {
  expect(Object.keys(envio).sort()).toEqual(Object.keys(viem).sort());
});

test("each replaced function keeps viem's name and arity", () => {
  const shape = (m: any) => overridden().map((k) => ({ k, type: typeof m[k], name: m[k]?.name, length: m[k]?.length }));
  expect(shape(envio)).toEqual(shape(viem));
});
