// Whatever is written beside the line can be read from somewhere: whole, large enough, with nothing before it. And what is said can always be read.
import { jobsFor } from "../../src/play/jobs/index.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { check } from "./check.ts";
import type { Seen, WholeGame } from "./driver.ts";
import { boardRide, goToHall, LOOKED_AT, onto, UNDRAWN } from "./look-around.ts";
import { Fingers, handlesAway } from "./look-fingers.ts";
import { isCardOf, LOOK_LIMITS, wrongWithCard } from "./look-limits.ts";
import type { Sign } from "./look-probe.ts";
import { Player } from "./story.ts";

const { words } = LOOK_LIMITS;
/** Shares of the picture where the pointer is, and so the way that the head turns. */
const LOOKS = [0.5, 0.03, 0.97];
/** Halls before a sign from which it gets another look, and the seconds of it: a scene begins when somebody comes, and a tray takes a while to come down. */
const SECOND_LOOK = { from: [1, 0.7, 0.4], seconds: 7 };
/** Seconds that the view takes to come closer to what somebody points at. */
const COMES_CLOSER = 3;
/** Seconds: on a phone the view may turn from GO and STOP to a scene, but not for longer than the first, and has to be back so soon after the scene. */
const TURNS_AWAY = { longest: 30, back: 1.5, every: 0.5 };
/** Seconds that a quest may take, that the view takes after it to follow the pointer as far as before, and that somebody has at the end of the line. */
const STANDS = { quest: 120, afterwards: 5, end: 60 };
/** Words that are a pattern, as on a tape. */
const PATTERN = /^(.{4,}?)( \1){2}/;
/** Keepsakes of earlier rides that come back at the end. They are read on the shelf at home. */
const READ_AT_HOME = /^(NEXT PLEASE|NEXT BLOCK|POST) /;
/** Halls that are beside the wagon before it has started, so nobody comes up to what is in them. */
const BESIDE_THE_START = 0.3;
/** Seen well is all of it, uncovered and large. The better of two views of a sign is the one with more of that. */
const howWell = ({ largest, leans, outside, covered }: Sign, least: number): number => (outside === 0 ? 1 : 0.4 * (1 - outside)) * (1 - covered) * Math.min(1, (largest * leans) / least);

/** How far the wagon has come, of so many halls. */
const hallsGone = ({ wagon }: Seen, halls: number): number => (wagon ? halls - wagon.toGo / HALL_LENGTH : halls);
/** Rolls on until GO and STOP are within reach again. Tells which of them don't come back with the end of the scene. */
async function staysAway(game: WholeGame): Promise<ReturnType<typeof handlesAway>> {
  const began = game.lastSecond;
  let turnedUntil = began;
  for (;;) {
    const seen = await game.state();
    const away = handlesAway(seen, game);
    if (await game.page.evaluate(() => window.wholeLooks!.isGlancing())) turnedUntil = seen.second;
    if (away.length === 0) {
      game.log(`the handles are back in hall ${seen.hall}, ${seen.wagon!.toGo.toFixed(1)} m before the end, after ${(seen.second - began).toFixed(1)} s`);
      return [];
    }
    if (seen.second - began > TURNS_AWAY.longest || seen.second - turnedUntil > TURNS_AWAY.back) return away;
    await game.step(TURNS_AWAY.every);
  }
}

for (const ride of LOOKED_AT) {
  check(`what is written can be read in the ride ${ride}`, async (game) => {
    const { width, height } = game.size;
    const least = words.sign[game.hand];
    const signsNow = () => game.page.evaluate((least) => window.wholeLooks!.signs(least), least);
    const halls = await boardRide(game);
    /** By its text: a book that stands on forty shelves has to be readable on one of them. */
    const best = new Map<string, { sign: Sign; from: number; look: number }>();
    const remember = (signs: readonly Sign[], from: number, look: number) => {
      for (const sign of signs.filter(({ isAboard }) => !isAboard)) {
        // Never in the picture at all is what only a story brings there.
        if (sign.outside === 1 || PATTERN.test(sign.text) || READ_AT_HOME.test(sign.text)) continue;
        const before = best.get(sign.text);
        if (!before || howWell(sign, least) > howWell(before.sign, least)) best.set(sign.text, { sign, from, look });
      }
    };
    // The machine of a quest is only there while somebody plays it.
    for (const make of jobsFor(ride)) {
      const { id, claims } = make();
      const player = new Player(game);
      const readAndGoAlong: Player["goAlong"] = async (seen) => {
        remember(await signsNow(), hallsGone(seen, halls), LOOKS[0]!);
        await player.goAlong(seen);
      };
      await goToHall(game, claims[0]);
      await player.until(`the quest "${id}"`, ({ wagon }) => wagon?.quest === id, { seconds: STANDS.quest, meanwhile: readAndGoAlong });
      await player.until(`the end of the quest "${id}"`, ({ wagon }) => wagon?.quest !== id, { seconds: STANDS.quest, meanwhile: readAndGoAlong });
      await player.stopShining();
      await game.step(STANDS.afterwards);
      if (game.hand === "touch") for (const handle of await staysAway(game)) await game.found(`After the quest "${id}" the view stays turned to where the finger was, and the ${handle.id} is off the picture.`, handle);
      // Whoever has been at work turns the head less until the wagon is further on than that, so nobody goes back from there.
      await game.goTo(onto(ride).address);
      await boardRide(game);
    }
    const told = new Set<string>();
    const fingers = new Fingers(game);
    /** Halls up to which it is known that the view comes back. */
    let turnedBackIn = -1;
    for (const look of LOOKS) {
      const at = { x: width * look, y: height * 0.45 };
      if (game.hand === "mouse") await game.move(at);
      else if (look !== 0.5) await game.down(at);
      for (let from = 0; from < halls; from += words.every) {
        await goToHall(game, from);
        const seen = await game.state();
        const { saying } = seen;
        for (const wrong of fingers.look(seen)) await game.found(wrong.words, wrong.at);
        if (game.hand === "touch" && look === LOOKS[0] && from > turnedBackIn && handlesAway(seen, game).length > 0) {
          for (const handle of await staysAway(game)) await game.found(`The ${handle.id} is off the picture, and doesn't come back with the end of the scene in hall ${Math.floor(from)}.`, handle);
          turnedBackIn = hallsGone(await game.state(), halls);
          await goToHall(game, from);
        }
        const signs = await signsNow();
        remember(signs, from, look);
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
    /** Whoever can't read it from where the wagon stands rests the mouse on it, or taps it. */
    const isReadCloser = async (text: string): Promise<boolean> => {
      const far = (await signsNow()).find((sign) => sign.text === text && sign.outside === 0);
      if (!far) return false;
      if (game.hand === "mouse") await game.move(far.spot);
      else await game.tap(far.spot);
      await game.step(COMES_CLOSER);
      const isRead = (await signsNow()).some((sign) => sign.text === text && !isUnread({ ...sign, leans: 1 }));
      if (game.hand === "mouse") await game.move({ x: width / 2, y: height * 0.45 });
      else await game.tap({ x: width / 2, y: height * 0.45 });
      await game.step(1);
      return isRead;
    };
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
        isRead ||= await isReadCloser(text);
        await game.page.evaluate(() => window.wholeLooks!.hold(false));
        if (isRead) return true;
      }
      return false;
    };
    const whyUnread = (sign: Sign) =>
      sign.largest * sign.leans < least ? `its largest letters are ${(sign.largest * sign.leans).toFixed(1)} pixels high, and need ${least}` : sign.outside > 0 ? `${Math.round(sign.outside * 100)}% of it is outside of the picture` : `${Math.round(sign.covered * 100)}% of it is behind "${sign.by}"`;
    const hallOf = ({ at }: Sign) => -at[2] / HALL_LENGTH;
    const unread = [...best.values()].filter(({ sign }) => isUnread(sign) && hallOf(sign) > BESIDE_THE_START);
    for (const { sign, from, look } of unread.filter(({ sign }) => hallOf(sign) < halls - 1)) {
      if (await isReadLater(sign.text, hallOf(sign))) continue;
      game.log(`unread: ${JSON.stringify({ ...sign, from, look })}`);
      if (game.hand === "mouse") await game.move({ x: width * look, y: height * 0.45 });
      await goToHall(game, from);
      await game.found(`Nobody can read "${sign.text.slice(0, 80)}" in hall ${Math.floor(hallOf(sign))}, ${sign.at[0] < 0 ? "left" : "right"}: where it is seen best, ${(hallOf(sign) - from).toFixed(1)} halls before it, ${whyUnread(sign)}.`, sign.spot);
    }
    // What is at the end of the line and behind it is seen once somebody has driven there. After that there may be no ride any more, so it comes last.
    const atEnd = new Map(unread.filter(({ sign }) => hallOf(sign) >= halls - 1).map(({ sign }) => [sign.text, sign]));
    if (atEnd.size === 0) return;
    if (game.hand === "mouse") await game.move({ x: width / 2, y: height * 0.45 });
    await goToHall(game, halls - 1);
    const driver = new Player(game);
    for (let second = 0; second < STANDS.end && atEnd.size > 0 && (await game.state()).place === "ride"; second++) {
      for (const sign of await signsNow()) {
        const before = atEnd.get(sign.text);
        if (before && !isUnread(sign)) atEnd.delete(sign.text);
        else if (before && howWell(sign, least) > howWell(before, least)) atEnd.set(sign.text, sign);
      }
      await driver.goAlong(await game.state());
      await game.step(1);
    }
    for (const sign of atEnd.values()) await game.found(`Nobody can read "${sign.text.slice(0, 80)}" at the end of the line: where it is seen best ${whyUnread(sign)}.`, sign.spot);
  }, { ...onto(ride), ...UNDRAWN, sharpness: LOOK_LIMITS.proofs });
}
