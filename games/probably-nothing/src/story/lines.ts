import { SAID, SIGNS } from "../envelope/words.ts";
import { BLANKET } from "./blanket-lines.ts";
import { BACK_UP, FELL, ON_THE_STRING, TEMPTED } from "./collapse-lines.ts";
import { DAY_LINES } from "../together/any-day-lines.ts";
import { CRATE } from "./together-lines.ts";
import { CHAPTERS } from "../../shared/chapters.ts";
import type { Speaker } from "./cast.ts";
import { fill, formatAnswer } from "./filled.ts";
import { DUCK_WORDS } from "./duck-words.ts";
import { BUN_IS_BACK, FIRST_EVIDENCE, FIRST_TIMES, JOB_LINES, type JobWords, YOU_HAVE_MET } from "./job-lines.ts";
import { ODD_LINES } from "./odd-lines.ts";
import { PAGES } from "./pages.ts";
import { BARKS, BEHIND_THE_BARS, BIG_COMPUTER, DOOR, ENVELOPES, FIRST_CALL, LOCKED, LOOK, MORNING, DARK_ROOM, NO_OLD_LOCKS, READ_YOU, STORY, SWITCHBOARD, UNANSWERED, VERDICT, WAKE, WE_HAVE_LOOKED, WHO_CALLED, type Line } from "./script.ts";

export { fill, formatAnswer };

/** What a recorded run of an indexer ended with, by its id. */
export type Answers = Record<string, string>;

/** What an indexer's id says about the choices behind it: `dao-010` is contract 0, event 1, measure 0. */
export function wrongLine(id: string, picks: { contract: number; event: number }): Line | undefined {
  const { wrong } = STORY[id as keyof typeof STORY];
  return wrong[`${picks.contract}.${picks.event}`] ?? wrong["measure"];
}

export interface Recording {
  /** Which file it goes in. Files load when they are about to be needed. */
  reel: string;
  who: Speaker;
  text: string;
}

/** Every line in a part of the script, however deep. */
export const linesIn = (value: unknown): Line[] => {
  if (!Array.isArray(value)) return typeof value === "object" && value !== null ? Object.values(value).flatMap(linesIn) : [];
  if (value.length === 2 && typeof value[0] === "string" && typeof value[1] === "string") return [value as unknown as Line];
  return value.flatMap(linesIn);
};

/** Every line there is a voice for, with its numbers filled in. */
export function everyRecording(answers: Answers): Recording[] {
  const found = new Map<string, Recording>();
  const add = (reel: string, line: Line) => {
    const [who, text] = line;
    if (/[\p{L}\p{N}]/u.test(text)) found.set(voiceKey(who, text), { reel, who, text });
  };
  for (const line of linesIn([WAKE, Object.values(FIRST_CALL), UNANSWERED, Object.values(LOCKED), LOOK, BARKS])) add("cabin", line);
  for (const line of CRATE) add("cabin", line);
  add("cabin", BLANKET.seen);
  for (const [id, story] of Object.entries(STORY)) {
    for (const line of linesIn([story.debrief, story.call, story.briefing, story.ride])) add(id, line);
    const chapter = CHAPTERS.find((entry) => entry.id === id);
    if (!chapter?.question || story.briefing.length === 0) {
      for (const line of story.right) add(id, line);
      continue;
    }
    const { contracts, measures, answer } = chapter.question;
    for (const [contract, option] of contracts.entries()) {
      for (const event of option.events.keys()) {
        for (const [measure, { measure: kind }] of measures.entries()) {
          const raw = answers[`${id}-${contract}${event}${measure}`];
          if (raw === undefined) throw new Error(`There is no recording of ${id}-${contract}${event}${measure}. Run pnpm record:indexers first.`);
          const said = formatAnswer(raw, kind.kind === "sum" ? kind.decimals : 0);
          const isRight = contract === answer.contract && event === answer.event;
          if (isRight && measure === answer.measure) for (const line of story.right) add(id, fill(line, said));
          else {
            const line = isRight ? story.wrong["measure"] : wrongLine(id, { contract, event });
            if (line) add(id, fill(line, said));
          }
        }
      }
    }
  }
  for (const [id, { line }] of Object.entries(ENVELOPES)) add(id, line);
  for (const [id, { why, slip, said }] of Object.entries<JobWords>(JOB_LINES)) for (const line of [["gm9", why] satisfies Line, ["gm9", slip.what] satisfies Line, ...(said ? [said] : [])]) add(id.split("-")[0]!, line);
  for (const [id, { said }] of Object.entries(ODD_LINES)) add(id, said);
  for (const [id, { so }] of Object.entries(PAGES)) add(id, ["gm9", so]);
  for (const line of linesIn(Object.values(DAY_LINES))) add("day", line);
  add("locks", YOU_HAVE_MET);
  add("locks", BUN_IS_BACK);
  for (const line of linesIn([SIGNS, SAID])) add("envelope", line);
  for (const { why, slip } of [SAID.ines, SAID.cats, SAID.machines, SAID.shop, SAID.shopHasIt, SAID.loan, SAID.gift]) for (const text of [why, slip]) add("envelope", ["gm9", text]);
  // These can come up in any ride.
  for (const line of Object.values(FIRST_TIMES)) add("cabin", line);
  for (const line of Object.values(DUCK_WORDS)) add("cabin", line);
  add("cabin", FIRST_EVIDENCE);
  for (const line of linesIn(DOOR)) add("head", line);
  for (const line of linesIn([BIG_COMPUTER, BEHIND_THE_BARS, WE_HAVE_LOOKED])) add("letters", line);
  for (const line of linesIn([NO_OLD_LOCKS, SWITCHBOARD.calling, SWITCHBOARD.answered])) add("locks", line);
  for (const line of linesIn([DARK_ROOM, READ_YOU])) add("zero", line);
  for (const line of linesIn([FELL, BACK_UP, ON_THE_STRING, Object.values(TEMPTED)])) add("collapse", line);
  for (const line of linesIn([MORNING, WHO_CALLED, VERDICT])) add("morning", line);
  return [...found.values()];
}

export function voiceKey(who: Speaker, text: string): string {
  let hash = 2166136261;
  for (const character of `${who}:${text}`) hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619);
  return (hash >>> 0).toString(36);
}
