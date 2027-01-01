import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterAll, expect, inject } from "vitest";
import { secondsUsed } from "./not-too-slow.ts";

// Each file has a process of its own, which has used nothing for anybody else. See not-too-slow.ts.
afterAll(() => writeFileSync(join(inject("usedIn"), basename(expect.getState().testPath!)), `${secondsUsed()}`));
