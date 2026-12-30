import { spawnSync } from "child_process";
import path from "path";
import { strict as assert } from "assert";
import { describe, it } from "vitest";

describe("A JavaScript thread that ends before storage answers it", () => {
  // In a process of its own, which an answer to a thread long gone would abort.
  it("leaves the process running", () => {
    const { status, signal, stdout } = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "../fixtures/ended_thread.mjs")],
      { encoding: "utf8" },
    );
    assert.deepEqual({ status, signal, stdout }, { status: 0, signal: null, stdout: "Every thread ended.\n" });
  });
});
