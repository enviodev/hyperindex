// Runs the same call through viem and envio/viem and compares what came back
// or what was thrown: the error's class name, message, own fields and cause.
import * as viem from "viem";
import * as envio from "envio/viem";
import * as vendored from "envio/viem/vendor/js/index.js";
import { expect } from "vitest";

export type Outcome = { value: unknown } | { error: unknown };

/** An error as a value to compare: its class, message, own fields and cause, without its stack. */
export const errorValue = (e: any): unknown => {
  if (typeof e !== "object" || e === null) return e;
  const { cause, ...fields } = e;
  return { class: e.constructor?.name, message: e.message, fields, cause: errorValue(cause) };
};

const outcome = (run: () => unknown): Outcome => {
  try {
    return { value: run() };
  } catch (e: any) {
    return { error: errorValue(e) };
  }
};

const asyncOutcome = async (run: () => Promise<unknown>): Promise<Outcome> => {
  try {
    return { value: await run() };
  } catch (e: any) {
    return { error: errorValue(e) };
  }
};

export const covered = new Set<string>();

/** Asserts `envio/viem`'s `name(...args)` equals viem's, result or error. */
export const same = (name: string, ...args: unknown[]) => {
  covered.add(name);
  const expected = outcome(() => (viem as any)[name](...args));
  const actual = outcome(() => (envio as any)[name](...args));
  expect(actual, `${name}(${describe(args)})`).toEqual(expected);
};

export const sameAsync = async (name: string, ...args: unknown[]) => {
  covered.add(name);
  const expected = await asyncOutcome(() => (viem as any)[name](...args));
  const actual = await asyncOutcome(() => (envio as any)[name](...args));
  expect(actual, `${name}(${describe(args)})`).toEqual(expected);
};

const describe = (args: unknown[]) =>
  JSON.stringify(args, (_, x) => (typeof x === "bigint" ? `${x}n` : x instanceof Uint8Array ? `Uint8Array(${Buffer.from(x).toString("hex")})` : x)).slice(0, 2000);

/** The exports envio/viem defines itself rather than re-exporting from its vendored viem. */
export const overridden = () =>
  Object.keys(envio).filter((k) => (envio as any)[k] !== (vendored as any)[k]).sort();
