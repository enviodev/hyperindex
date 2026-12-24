// What HyperSync once answered to a small machine, so that it runs for real without a token or the internet.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const TAPES = resolve(import.meta.dirname, "..", "tapes");
/** Written last, so a folder without it is half a tape. */
export const TAPE_LABEL = "tape.json";

export const tapeFolder = (id: string) => join(TAPES, id);
export const listTapes = (): string[] => (existsSync(TAPES) ? readdirSync(TAPES).filter((id) => existsSync(join(TAPES, id, TAPE_LABEL))).sort() : []);
export const tapeRecordedAt = (id: string): string => JSON.parse(readFileSync(join(TAPES, id, TAPE_LABEL), "utf8")).recordedAt;
