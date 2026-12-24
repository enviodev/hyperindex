// Prints every line of the script that needs a voice, as JSON, for record-voices.py.
import { readFileSync } from "node:fs";
import type { RecordedRun } from "../shared/recording.ts";
import { everyRecording, voiceKey } from "../src/story/lines.ts";

const runs: Record<string, RecordedRun> = JSON.parse(readFileSync("public/data/indexers.json", "utf8"));
const answers = Object.fromEntries(Object.entries(runs).map(([id, run]) => [id, run.frames.at(-1)![3]]));
console.log(JSON.stringify(everyRecording(answers).map((line) => ({ ...line, key: voiceKey(line.who, line.text) }))));
