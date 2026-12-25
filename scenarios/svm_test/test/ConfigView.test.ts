import { spawnSync } from "child_process";
import path from "path";
import { describe, it, expect } from "vitest";

const ENVIO_BIN = path.resolve(
  import.meta.dirname,
  "../node_modules/envio/bin.mjs",
);
const PROJECT_ROOT = path.resolve(import.meta.dirname, "..");

describe("envio config view", () => {
  it("prints the config record as JSON", () => {
    const result = spawnSync(
      process.execPath,
      [ENVIO_BIN, "config", "view"],
      {
        cwd: PROJECT_ROOT,
        encoding: "utf-8",
        timeout: 15_000,
      },
    );

    expect({
      status: result.status,
      signal: result.signal,
      parsed: JSON.parse(result.stdout),
    }).toEqual({
      status: 0,
      signal: null,
      parsed: {
        name: "svm-onslot-test",
        chainIdType: { type: "integer", unsigned: false, bits: 32 },
        ecosystems: [
          {
            type: "svm",
            chains: [{ id: 7565164, startSlot: 0, programs: [] }],
            programs: [],
          },
        ],
        storages: [{ type: "postgres", columnNameFormat: "original" }],
        tables: [
          {
            name: "SlotPing",
            crossChain: true,
            fields: [
              { name: "id", type: { type: "string" } },
              {
                name: "slot",
                type: { type: "integer", unsigned: false, bits: 32 },
              },
            ],
            storages: [{ type: "postgres" }],
          },
        ],
      },
    });
  });
});
