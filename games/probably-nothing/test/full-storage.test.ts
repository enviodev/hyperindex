import { afterEach, expect, test, vi } from "vitest";
import { Save } from "../src/save.ts";

afterEach(() => vi.unstubAllGlobals());

test("once the browser has no room left, nothing that somebody has done since is taken away again", () => {
  const drawer = new Map<string, string>();
  let isFull = false;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => drawer.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (isFull) throw new DOMException("full", "QuotaExceededError");
      drawer.set(key, value);
    },
  });
  const save = new Save();
  save.data.heard.push("wake");
  save.write();
  isFull = true;
  save.data.completed.push("genesis");
  save.data.finished = true;
  save.write();
  save.data.heard.push("brief-dao");
  save.write();
  const whileFull = structuredClone(save.data);
  isFull = false;
  save.write();
  const told = ({ completed, finished, heard }: Pick<Save["data"], "completed" | "finished" | "heard">) => ({ completed, finished, heard });
  const everything = { completed: ["genesis"], finished: true, heard: ["wake", "brief-dao"] };
  expect({ whileFull: told(whileFull), withRoomAgain: told(new Save().data) }).toEqual({ whileFull: everything, withRoomAgain: everything });
});
