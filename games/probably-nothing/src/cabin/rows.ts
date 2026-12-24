import type { PieceId, PieceRows } from "../../shared/pieces.ts";

const whole = (value: number) => Math.round(value).toLocaleString("en-US");
const plural = (count: number, one: string, many = `${one}s`) => `${whole(count)} ${count === 1 ? one : many}`;
const day = (hour: string) => `${Number(hour.slice(8, 10))} Nov, ${hour.slice(11, 13)}:00`;

/** What a piece found, a line for each row: what it is about, and then what there is to say. */
const SAY: { [Id in PieceId]: (row: PieceRows[Id]) => [about: string, says: string] } = {
  ballots: ({ proposal, yes, no, ether }) => [`Vote ${proposal}`, `${yes} yes, ${no} no. Postage: ${ether.toFixed(2)} ether`],
  kittens: ({ id, mother, kittens }) => [`Cat ${id}`, `${mother === null ? "no mother" : `child of ${mother}`}, ${plural(kittens, "kitten")}`],
  stalls: ({ name, address, customers }) => [name ?? address, plural(customers, "customer")],
  dollhouses: ({ wallet, deeds, most }) => [wallet, deeds === 0 ? `had ${whole(most)}, lights out` : plural(deeds, "house")],
  slide: ({ price, exits }) => [`$${price.toFixed(3)}`, `${plural(exits, "person got out", "got out")}`],
  lamps: ({ name, miner, blocks }) => [name ?? miner, plural(blocks, "block")],
  till: ({ hour, count, reverted }) => [day(hour), count === 0 ? "nothing" : `${plural(count, "customer")} paid${reverted ? `, ${reverted} failed` : ""}`],
  sieve: ({ kind, dollars }) => [kind === "printed" ? "New" : "Torn up", `$${whole(dollars)}`],
  postman: ({ block, seal }) => [`Letter ${seal}`, `from block ${whole(block)}`],
  junction: ({ name, transfers }) => [name, `${plural(transfers, "payment")} of digital dollars`],
  doorbells: ({ account, passkeys, keys }) => [account, `${plural(passkeys, "face or finger", "faces or fingers")}, ${plural(keys, "old key")}`],
  choir: ({ address, events, isYours }) => [isYours ? `${address}, yours` : address, `sang it ${plural(events, "time")}`],
};
export function sayRow(piece: PieceId, row: PieceRows[PieceId]): [about: string, says: string] {
  return (SAY[piece] as (row: PieceRows[PieceId]) => [string, string])(row);
}
