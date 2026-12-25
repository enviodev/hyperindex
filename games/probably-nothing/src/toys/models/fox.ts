import { PAINT } from "../../world/workshop.ts";
import { plainBlock } from "../plain-block.ts";
import type { MakeToy } from "../toy-model.ts";

export const make: MakeToy = (bench) => plainBlock(bench, PAINT.orange);
