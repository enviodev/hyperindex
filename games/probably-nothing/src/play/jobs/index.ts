import { jobs as genesis } from "./genesis.ts";
import { jobs as dao } from "./dao.ts";
import { jobs as kitties } from "./kitties.ts";
import { jobs as defi } from "./defi.ts";
import { jobs as jpegs } from "./jpegs.ts";
import { jobs as peg } from "./peg.ts";
import { jobs as merge } from "./merge.ts";
import { jobs as halt } from "./halt.ts";
import { jobs as weekend } from "./weekend.ts";
import { jobs as letters } from "./letters.ts";
import { jobs as head } from "./head.ts";
import { jobs as locks } from "./locks.ts";
import type { Job } from "../quest.ts";

const JOBS: Record<string, (() => Job)[]> = { genesis, dao, kitties, defi, jpegs, peg, merge, halt, weekend, letters, head, locks };

/** What there is to do in a chapter, in order. `chapter` is a look: "morning" and "dyor" have none. */
export const jobsFor = (chapter: string): (() => Job)[] => JOBS[chapter] ?? [];
