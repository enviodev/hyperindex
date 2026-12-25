import { PAINT } from "../../world/workshop.ts";
import { plainMask } from "../plain-block.ts";
import type { MakeToy } from "../toy-model.ts";

export const make: MakeToy = (bench) => plainMask(bench, PAINT.orange);
