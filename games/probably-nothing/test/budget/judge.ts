import { type Column, DESK, type Desk, deskLimits, limitsOf, POT, promisedTo } from "../budgets.ts";
import type { RideId } from "../../src/together/rides.ts";
import type { Booked, Cost } from "../shared/booked.ts";
import type { MeasuredRide } from "./measure.ts";

const short = (value: number): string => (value >= 10_000 ? `${Math.round(value / 1000)}k` : String(Number(value.toFixed(2))));
export const tellDear = ({ hall, things }: MeasuredRide["dearest"]): string => `hall ${hall}: ${things.map(({ name, many, triangles }) => `${name} ${many} times ${triangles} = ${short(many * triangles)}`).join(", ")}`;
/** What is still in the pot of a ride: `41k triangles, 9 draws`. */
export function leftInPot(ride: RideId, booked: Readonly<Record<string, Booked>>): string {
  const promised = promisedTo(ride, booked);
  return (Object.entries(POT) as [Cost, number][]).filter(([, room]) => room > 0).map(([cost, room]) => `${short(room - promised[cost])} ${cost}`).join(", ");
}
const over = (now: object, limits: object): string[] => Object.entries(limits as Record<Column, number>).flatMap(([column, most]) => {
  const value = (now as Record<Column, number>)[column as Column];
  return value <= most ? [] : [`${column}: ${short(value)}, and ${short(most)} is the most`];
});
/** Every column in which a ride costs too much, with what is dear in it. */
export function tooDear(ride: RideId, { costs, dearest }: Pick<MeasuredRide, "costs" | "dearest">, booked: Readonly<Record<string, Booked>>): string[] {
  return over(costs, limitsOf(ride, promisedTo(ride, booked))).map((line) => `${ride}, ${line}. The dearest are in ${tellDear(dearest)}. Left in the pot: ${leftInPot(ride, booked)}`);
}
/** The most that the wagon takes on any ride. */
export const dearestDesk = (rides: readonly Pick<MeasuredRide, "desk">[]): Desk => Object.fromEntries((Object.keys(DESK) as (keyof Desk)[]).map((column) => [column, Math.max(...rides.map(({ desk }) => desk[column]))])) as unknown as Desk;
export const deskTooDear = (desk: Desk): string[] => over(desk, deskLimits()).map((line) => `desk, ${line}`);
/** Rides that have been promised more than there is in their pot. */
export const overPromised = (rides: readonly RideId[], booked: Readonly<Record<string, Booked>>): string[] => rides.flatMap((ride) => over(promisedTo(ride, booked), POT).map((line) => `${ride}, promised ${line}`));
