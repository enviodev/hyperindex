import { beginEvening, FIRST_SCREEN } from "./evening.ts";
import { curiousGuest, type Guest, plainGuest } from "./guests.ts";
import type { GuestId, Told } from "./ledger.ts";
import { SCREENS, type World } from "./world.ts";

const GUEST: Record<GuestId, () => Guest> = { plain: plainGuest, plainOnPhone: plainGuest, curious: curiousGuest };
/** What each of them sits before. */
export const screenOf = (who: GuestId) => (who === "plainOnPhone" ? SCREENS.phone : SCREENS.computer);

/** What the whole game is about. It is the only thing that anybody hears again. */
const REFRAIN = "gm9: It's probably nothing.";

/** One evening, from the first room to the last card. */
export async function spend(world: World, who: GuestId | Guest, { pictures = 30 }: { pictures?: number } = {}): Promise<Told> {
  const evening = await beginEvening(world, pictures);
  const guest = typeof who === "string" ? GUEST[who]() : who;
  while (!evening.ended) {
    await evening.goOn();
    guest(evening, 1 / pictures);
  }
  const [first, ...others] = evening.stays;
  const said = new Map<string, number>();
  for (const { line: [name, text] } of world.spoken) said.set(`${name}: ${text}`, (said.get(`${name}: ${text}`) ?? 0) + 1);
  return {
    // Whoever waits for the first word is still before the first screen, or on the way out of it.
    stays: [{ ...first!, seconds: first!.seconds + FIRST_SCREEN, quiet: first!.quiet + FIRST_SCREEN }, ...others],
    seconds: evening.seconds, ended: evening.ended, errors: [...evening.errors],
    twice: [...said].filter(([line, times]) => times > 1 && line !== REFRAIN).map(([line, times]) => `${times} times "${line}"`),
  };
}
