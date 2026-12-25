import { BACK_UP, FELL, FIRST_CARD, ON_THE_STRING, TEMPTED } from "./collapse-lines.ts";
import { DAY_LINES } from "../together/any-day-lines.ts";
import { TOGETHER } from "./together-lines.ts";
import { CHAPTERS } from "../../shared/chapters.ts";
import type { Speaker } from "./cast.ts";
import { BUN_IS_BACK, DUCK_LANDS, FIRST_TIMES, JOB_LINES, type JobWords, LIGHT_THE_PLATE } from "./job-lines.ts";
import { ODD_HELLO, ODD_LINES } from "./odd-lines.ts";
import { PAGES } from "./pages.ts";
import { BARKS, DOOR, ENVELOPES, FIRST_CALL, FIRST_SLIP, FORK, LOCKED, LOOK, MORNING, NONCE_ZERO, READ_YOU, STORY, UNANSWERED, WAKE, type Line } from "./script.ts";

/** What a recorded run of an indexer ended with, by its id. */
export type Answers = Record<string, string>;

export function formatAnswer(raw: string, decimals = 0): string {
  const whole = decimals ? raw.slice(0, -decimals) || "0" : raw;
  return whole.replace(/\B(?=(\d{3})+$)/g, ",");
}

/** What an indexer's id says about the choices behind it: `dao-010` is contract 0, event 1, measure 0. */
export function wrongLine(id: string, picks: { contract: number; event: number }): Line | undefined {
  const { wrong } = STORY[id as keyof typeof STORY];
  return wrong[`${picks.contract}.${picks.event}`] ?? wrong["measure"];
}
export const fill = ([who, text]: Line, answer: string): Line => [who, text.replaceAll("{answer}", answer)];

export interface Recording {
  /** Which file it goes in. Files load when they are about to be needed. */
  reel: string;
  who: Speaker;
  text: string;
}

const linesIn = (value: unknown): Line[] => {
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
  for (const line of linesIn([WAKE, Object.values(FIRST_CALL), FIRST_SLIP, UNANSWERED, Object.values(LOCKED), LOOK, BARKS])) add("cabin", line);
  for (const line of linesIn(Object.values(TOGETHER))) add("cabin", line);
  for (const [id, story] of Object.entries(STORY)) {
    for (const line of linesIn([story.debrief, story.briefing, story.ride])) add(id, line);
    const chapter = CHAPTERS.find((entry) => entry.id === id);
    if (!chapter?.question) {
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
  for (const [id, { slip, said }] of Object.entries<JobWords>(JOB_LINES)) for (const line of [["gm9", slip.what] satisfies Line, ...(said ? [said] : [])]) add(id.split("-")[0]!, line);
  for (const [id, { said }] of Object.entries(ODD_LINES)) add(id, said);
  add("genesis", ODD_HELLO);
  for (const [id, { so }] of Object.entries(PAGES)) add(id, ["gm9", so]);
  for (const line of linesIn(Object.values(DAY_LINES))) add("day", line);
  add("genesis", DUCK_LANDS);
  add("locks", BUN_IS_BACK);
  // These can come up in any ride.
  for (const line of [...Object.values(FIRST_TIMES), LIGHT_THE_PLATE]) add("cabin", line);
  for (const line of linesIn(FORK)) add("dao", line);
  for (const line of linesIn(DOOR)) add("head", line);
  for (const line of linesIn([NONCE_ZERO, READ_YOU])) add("zero", line);
  for (const line of linesIn([FELL, FIRST_CARD, BACK_UP, ON_THE_STRING, Object.values(TEMPTED)])) add("collapse", line);
  for (const line of linesIn(MORNING)) add("morning", line);
  return [...found.values()];
}

export function voiceKey(who: Speaker, text: string): string {
  let hash = 2166136261;
  for (const character of `${who}:${text}`) hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619);
  return (hash >>> 0).toString(36);
}
