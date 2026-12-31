import { DECALS, type Decal, decalCell } from "../../src/world/prints.ts";
import { SOLD } from "../../src/world/looks.ts";

/** Stuck on for its looks: there is nothing on it to be read. */
const WORDLESS: ReadonlySet<Decal> = new Set<Decal>(["paper", "ruled", "tape", "crack", "scuff", "crumbs", "ring", "paws", "star", "plaster", "bluePlaster"]);
const names = new Map(DECALS.map((decal) => [String(decalCell(decal)), decal]));
/** Which print it is, by its place in the picture of all of them. */
export const nameOfPrint = (cell: readonly number[]): Decal | undefined => names.get(String(cell));
/** Everything of its own that a wall, a shelf or an arch says or shows. */
export const PRINTS: readonly Decal[] = DECALS.filter((decal) => !WORDLESS.has(decal));
/** Hung up to be read or looked at: the small signs of the shelves and the backs of the books that a hall begins with are part of those. */
export const isHung = (decal: Decal | undefined): boolean => decal !== undefined && !WORDLESS.has(decal) && !(decal in SOLD) && !decal.startsWith("title");
export const isWritten = (cell: readonly number[]): boolean => isHung(nameOfPrint(cell));
