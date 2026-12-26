// Whatever is written beside the line can be read from somewhere: whole, large enough, with nothing before it. And what is said can always be read.
import { check } from "./check.ts";
import { boardRide, goToHall, LOOKED_AT, onto, UNDRAWN } from "./look-around.ts";
import { Fingers } from "./look-fingers.ts";
import { isCardOf, LOOK_LIMITS, wrongWithCard } from "./look-limits.ts";
import type { Sign } from "./look-probe.ts";

const { words } = LOOK_LIMITS;
/** Shares of the picture where the pointer is, and so the way that the head turns. */
const LOOKS = [0.5, 0.03, 0.97];
/** Halls before a sign from which it gets another look, and the seconds of it: a scene begins when somebody comes, and a tray takes a while to come down. */
const SECOND_LOOK = { from: [1, 0.7, 0.4], seconds: 7 };
/** Words that are a pattern, as on a tape. */
const PATTERN = /^(.{4,}?)( \1){2}/;
/** Seen well is all of it, uncovered and large. The better of two views of a sign is the one with more of that. */
const howWell = ({ largest, leans, outside, covered }: Sign, least: number): number => (outside === 0 ? 1 : 0.4 * (1 - outside)) * (1 - covered) * Math.min(1, (largest * leans) / least);

for (const ride of LOOKED_AT) {
  check(`what is written can be read in the ride ${ride}`, async (game) => {
    const { width, height } = game.size;
    const least = words.sign[game.hand];
    const signsNow = () => game.page.evaluate((least) => window.wholeLooks!.signs(least), least);
    const halls = await boardRide(game);
    /** By its text: a book that stands on forty shelves has to be readable on one of them. */
    const best = new Map<string, { sign: Sign; from: number; look: number }>();
    const told = new Set<string>();
    const fingers = new Fingers(game);
    for (const look of LOOKS) {
      const at = { x: width * look, y: height * 0.45 };
      if (game.hand === "mouse") await game.move(at);
      else if (look !== 0.5) await game.down(at);
      for (let from = 0; from < halls; from += words.every) {
        await goToHall(game, from);
        const seen = await game.state();
        const { saying } = seen;
        for (const wrong of fingers.look(seen, look === LOOKS[0])) await game.found(wrong.words, wrong.at);
        const signs = await signsNow();
        for (const sign of signs.filter(({ isAboard }) => !isAboard)) {
          // Never in the picture at all is what only a story brings there.
          if (sign.outside === 1 || PATTERN.test(sign.text)) continue;
          const before = best.get(sign.text);
          if (!before || howWell(sign, least) > howWell(before.sign, least)) best.set(sign.text, { sign, from, look });
        }
        const spokenIn = (signs: readonly Sign[]) => signs.find((sign) => !told.has(sign.text) && isCardOf(sign, saying?.text ?? ""));
        const swinging = spokenIn(signs);
        if (!swinging || wrongWithCard(swinging, game.hand).length === 0) continue;
        // It swings in, and is only wrong if it still is once it hangs.
        await game.step(1);
        const card = spokenIn(await signsNow());
        const wrong = card ? wrongWithCard(card, game.hand) : [];
        if (!card || wrong.length === 0) continue;
        told.add(card.text);
        await game.found(`The card with "${card.text}" ${wrong.join(", and ")}.`, card.spot);
      }
      if (game.hand === "touch" && look !== 0.5) await game.up();
    }
    const isUnread = (sign: Sign) => sign.outside > 0 || sign.covered > words.covered || sign.largest * sign.leans < least;
    const isReadLater = async (text: string, hall: number): Promise<boolean> => {
      if (game.hand === "mouse") await game.move({ x: width / 2, y: height * 0.45 });
      for (const before of SECOND_LOOK.from) {
        await goToHall(game, Math.max(0, hall - before));
        await game.page.evaluate(() => window.wholeLooks!.hold(true));
        let isRead = false;
        for (let second = 0; second < SECOND_LOOK.seconds && !isRead; second++) {
          await game.step(1);
          isRead = (await signsNow()).some((sign) => sign.text === text && !isUnread(sign));
        }
        await game.page.evaluate(() => window.wholeLooks!.hold(false));
        if (isRead) return true;
      }
      return false;
    };
    for (const { sign, from, look } of [...best.values()].filter(({ sign }) => isUnread(sign))) {
      if (await isReadLater(sign.text, -sign.at[2] / 13)) continue;
      const why = sign.largest * sign.leans < least ? `its largest letters are ${(sign.largest * sign.leans).toFixed(1)} pixels high, and need ${least}` : sign.outside > 0 ? `${Math.round(sign.outside * 100)}% of it is outside of the picture` : `${Math.round(sign.covered * 100)}% of it is behind "${sign.by}"`;
      game.log(`unread: ${JSON.stringify({ ...sign, from, look })}`);
      const hall = -sign.at[2] / 13;
      if (game.hand === "mouse") await game.move({ x: width * look, y: height * 0.45 });
      await goToHall(game, from);
      await game.found(`Nobody can read "${sign.text.slice(0, 80)}" in hall ${Math.floor(hall)}, ${sign.at[0] < 0 ? "left" : "right"}: where it is seen best, ${(hall - from).toFixed(1)} halls before it, ${why}.`, sign.spot);
    }
  }, { ...onto(ride), ...UNDRAWN, sharpness: LOOK_LIMITS.proofs });
}
