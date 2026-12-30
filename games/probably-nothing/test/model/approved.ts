import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Rgb } from "../light/lens-on-paper.ts";
import type { LookOfAStop, LookOfAView, LookOfAWay } from "../light/look-of-stops.ts";

/** What a picture is made of. `things` is whatever else stands about: jobs, props, tempting things. */
export const PARTS = ["hall", "scene", "ducks", "wagon", "card", "things", "outside"] as const;
export const distance = (one: Rgb, other: Rgb): number => Math.hypot(one[0] - other[0], one[1] - other[1], one[2] - other[2]);

type Air = Pick<LookOfAWay, "fog" | "exposure">;
/** What somebody has changed on purpose. `first` is what it was before anybody did, and is never written again. */
interface Changed<Of> {
  because: string[];
  first: Of | null;
  /** So much has moved since then that the lead has to look at it. */
  forTheLead?: true;
}
type ApprovedStop = LookOfAStop & { changed?: Changed<LookOfAStop> };
export type ApprovedRide = Air & {
  changed?: Changed<Air>;
  /** Stops that were taken out, and why. */
  gone?: Record<string, string>;
  stops: Record<string, ApprovedStop>;
};
/** Where everything is at each stop and how large, as it was approved. The colour of what is lit is in test/light/look-ledger.json, and what it costs in test/budgets.ts. */
export type Approved = Record<string, ApprovedRide>;
const FILE = new URL("./approved.json", import.meta.url);
export const readApproved = (): Approved => (existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as Approved) : {});
export const writeApproved = (approved: Approved): void => writeFileSync(FILE, asText(approved));

/** What may change without a word. Two pictures side by side show about as much. */
const ALLOWED = { metres: 0.05, turn: 0.05, share: 0.02, size: 0.05, color: 0.02, light: 0.08 };
/** From here on the lead looks at it. */
const FOR_THE_LEAD = { part: 0.15, color: 0.05 };

interface Moved {
  /** `scene 6`, or `air` for what the whole ride has. */
  where: string;
  says: string;
  isLarge: boolean;
}
const short = (value: number): string => String(Number(value.toFixed(3))).replace(/^(-?)0\./, "$1.");
const percent = (was: number, is: number): string => `${is > was ? "+" : ""}${was === 0 ? "∞" : Math.round((is / was - 1) * 100)}%`;
interface Found {
  /** The same for one thing, however far it has moved. */
  what: string;
  says: string;
  isLarge: boolean;
}
/** What stands in one look and isn't the same in another. */
class Difference {
  readonly found: Found[] = [];
  /** By how much it may differ, in the same measure. */
  number(name: string, was: number | undefined, is: number | undefined, most: number): void {
    if (was === undefined || is === undefined) {
      if (was !== is) this.found.push({ what: name, says: `${name} ${was === undefined ? "is new" : "is gone"}`, isLarge: true });
    } else if (Math.abs(is - was) > most + 1e-9) this.found.push({ what: name, says: `${name} ${short(was)} to ${short(is)} (${percent(was, is)})`, isLarge: Math.abs(is - was) > Math.abs(was) * FOR_THE_LEAD.part });
  }
  word(name: string, was: string | number, is: string | number): void {
    if (was !== is) this.found.push({ what: name, says: `${name} ${was} to ${is}`, isLarge: true });
  }
  color(name: string, was: Rgb, is: readonly Rgb[]): void {
    const nearest = is.reduce<Rgb | null>((best, one) => (best && distance(best, was) <= distance(one, was) ? best : one), null), by = nearest ? distance(nearest, was) : Infinity, what = `${name} ${was.map(short).join(" ")}`;
    if (by > ALLOWED.color + 5e-4) this.found.push({ what, says: `${what}, ${by === Infinity ? "which is gone" : `${short(by)} away from ${nearest!.map(short).join(" ")}`}`, isLarge: by > FOR_THE_LEAD.color });
  }
}
function between(was: LookOfAStop, is: LookOfAStop): Found[] {
  const difference = new Difference(), sides = (one: object, other: object) => [...new Set([...Object.keys(one), ...Object.keys(other)])];
  for (const side of sides(was.places, is.places)) for (const [axis, name] of [["x", "beside the line"], ["y", "above the floor"], ["into", "along the line"], ["turn", "turned by"]] as const) difference.number(`scene, ${side}, ${name}`, was.places[side]?.[axis], is.places[side]?.[axis], axis === "turn" ? ALLOWED.turn : ALLOWED.metres);
  for (const surface of ["wall", "floor", "scene"] as const) {
    for (const color of was.colors[surface].slice(0, 3)) difference.color(`${surface}, colour`, color, is.colors[surface]);
    const [largest] = is.colors[surface];
    if (largest && !was.colors[surface].some((color) => distance(color, largest) <= ALLOWED.color + 5e-4)) difference.color(`${surface}, now mostly`, largest, was.colors[surface]);
  }
  difference.number("light at the eye,", was.light.sum, is.light.sum, was.light.sum * ALLOWED.light);
  difference.color("light, colour", was.light.color, [is.light.color]);
  difference.word("lamps", was.light.lamps, is.light.lamps);
  difference.word("sunbeam", was.light.beam, is.light.beam);
  for (const screen of ["computer", "phone"] as const) {
    const [before, after]: [LookOfAView, LookOfAView] = [was[screen], is[screen]];
    for (const part of PARTS) difference.number(`${screen}, share of ${part}`, before.shares[part], after.shares[part], ALLOWED.share);
    for (const side of sides(before.scenes, after.scenes)) {
      const [one, other] = [before.scenes[side], after.scenes[side]];
      difference.number(`${screen}, scene, ${side}, height`, one?.high, other?.high, (one?.high ?? 0) * ALLOWED.size);
      if (!one || !other) continue;
      difference.number(`${screen}, scene, ${side}, middle across`, one.x, other.x, ALLOWED.share);
      difference.number(`${screen}, scene, ${side}, middle down`, one.y, other.y, ALLOWED.share);
    }
  }
  return difference.found;
}
function betweenAirs(was: Air, is: Air): Found[] {
  const difference = new Difference();
  difference.number("fog", was.fog, is.fog, was.fog * ALLOWED.light);
  difference.number("exposure", was.exposure, is.exposure, was.exposure * ALLOWED.light);
  return difference.found;
}
/** What nobody has approved at a stop. Whoever approved of a larger scene said nothing about its paint: a little that was let through then is added up from the first look. */
function sinceApproved(was: ApprovedStop, is: LookOfAStop): Found[] {
  const moved = between(was, is), first = was.changed?.first;
  if (!first) return moved;
  const known = new Set([...between(first, was), ...moved].map(({ what }) => what));
  return [...moved, ...between(first, is).filter(({ what }) => !known.has(what)).map((found) => ({ ...found, says: `${found.says}, little by little` }))];
}
/** Everything about a ride that nobody has approved. `only` are the stops that were looked at. */
export function unapproved(written: ApprovedRide | undefined, now: LookOfAWay, only?: readonly string[]): Moved[] {
  if (!written) return [{ where: "air", says: "nothing is written down about this ride", isLarge: true }];
  const stops = [...new Set([...Object.keys(written.stops), ...Object.keys(now.stops)])].filter((stop) => !only || only.includes(stop));
  return [
    ...betweenAirs(written, now).map(({ says, isLarge }) => ({ where: "air", says, isLarge })),
    ...stops.flatMap((where): Moved[] => {
      const [was, is] = [written.stops[where], now.stops[where]];
      return was && is ? sinceApproved(was, is).map(({ says, isLarge }) => ({ where, says, isLarge })) : [{ where, says: was ? "nobody stops here any more" : "is a new stop", isLarge: true }];
    }),
  ];
}
export const tell = (ride: string, { where, says, isLarge }: Moved): string => `${ride} ${where}, ${says}${isLarge ? ", to be shown to the lead" : ""}`;

const trimmed = (look: LookOfAStop): LookOfAStop => ({ ...look, colors: { wall: look.colors.wall.slice(0, 3), floor: look.colors.floor.slice(0, 3), scene: look.colors.scene.slice(0, 3) } });
const changedBy = <Of>(was: (Of & { changed?: Changed<Of> }) | undefined, because: string, isLargeSince: (first: Of) => boolean): Changed<Of> => {
  const { changed, ...plain } = (was ?? {}) as { changed?: Changed<Of> };
  // Steps are added up from here, however many there are.
  const first = changed ? changed.first : was ? (plain as Of) : null;
  return { because: [...(changed?.because ?? []), because], first, ...(first === null || isLargeSince(first) ? { forTheLead: true as const } : {}) };
};
/** What a ride looks like now, for a stop or for its `air`, with the reason beside it. All else stays as it was written. A ride that isn't there yet comes in whole, and needs no reason. */
export function approve(written: ApprovedRide | undefined, now: LookOfAWay, where: string, because: string): ApprovedRide {
  if (!written) return { ...now, stops: Object.fromEntries(Object.entries(now.stops).map(([stop, look]) => [stop, trimmed(look)])) };
  if (because.trim().length < 8) throw new Error("Say in a few words why it looks different now.");
  if (where === "air") {
    const { fog, exposure } = now, { stops, gone, ...was } = written;
    return { fog, exposure, ...(gone ? { gone } : {}), changed: changedBy<Air>(was, because, (first) => betweenAirs(first, now).some(({ isLarge }) => isLarge)), stops };
  }
  const { [where]: was, ...others } = written.stops, is = now.stops[where];
  if (!was && !is) throw new Error(`Nobody stops at "${where}". The stops are ${Object.keys(now.stops).join(", ")}.`);
  if (!is) return { ...written, gone: { ...written.gone, [where]: because }, stops: others };
  const look: ApprovedStop = { ...trimmed(is), changed: changedBy<LookOfAStop>(was, because, (first) => between(first, is).some(({ isLarge }) => isLarge)) };
  // In the order of the ride.
  const order = [...Object.keys(now.stops), ...Object.keys(others)];
  return { ...written, stops: Object.fromEntries(Object.entries({ ...others, [where]: look }).sort(([one], [other]) => order.indexOf(one) - order.indexOf(other))) };
}
/** Every change that was made on purpose, with its reasons: whoever looks at pictures begins there. */
export const changesIn = (approved: Approved): string[] => Object.entries(approved).flatMap(([ride, { changed, gone = {}, stops }]) => [
  ...[["air", { changed }] as const, ...Object.entries(stops)].flatMap(([where, { changed: one }]) => (one ? [`${ride} ${where}${one.forTheLead ? ", to be shown to the lead" : ""}: ${one.because.join(" Then: ")}`] : [])),
  ...Object.entries(gone).map(([where, because]) => `${ride} ${where}, where nobody stops any more: ${because}`),
]);

/** One line for each stop's places, colours, light and screens, so that a change can be read. */
function asText(approved: Approved): string {
  const block = (entries: readonly [string, string][], depth: string) => `{\n${entries.map(([name, text]) => `${depth}  ${JSON.stringify(name)}: ${text}`).join(",\n")}\n${depth}}`;
  const rides = Object.entries(approved).map(([ride, { stops, ...air }]): [string, string] => [ride, block([
    ...Object.entries(air).map(([name, value]): [string, string] => [name, JSON.stringify(value)]),
    ["stops", block(Object.entries(stops).map(([stop, look]): [string, string] => [stop, block(Object.entries(look).map(([name, value]): [string, string] => [name, JSON.stringify(value)]), "      ")]), "    ")],
  ], "  ")]);
  return `${block(rides, "")}\n`;
}
