import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Reporter, TestModule } from "vitest/node";
import { FOLDER } from "./build-and-serve.ts";
import type { Finding } from "./driver.ts";

interface Row {
  check: string;
  isRight: boolean;
  /** What stopped it, if that isn't one of its findings. */
  stoppedBy: string | null;
  findings: Finding[];
  picture: string | null;
  log: string | null;
  /** Seconds, of the game and of whoever waits for the report. */
  played: number;
  took: number;
}

const COLORS = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
/** Left out where the findings say the same. */
const isOnlyFindings = (message: string, findings: Finding[]) => findings.length > 0 && message.includes("to deeply equal []");

/** One page of plain words, and the same as JSON. */
export default class Report implements Reporter {
  onTestRunEnd(modules: readonly TestModule[]): void {
    const rows = modules.flatMap((module) => [
      ...module.errors().map(({ message }): Row => ({ check: module.relativeModuleId, isRight: false, stoppedBy: message, findings: [], picture: null, log: null, played: 0, took: 0 })),
      ...[...module.children.allTests()].filter((test) => ["passed", "failed"].includes(test.result().state)).map((test): Row => {
        const { state, errors = [] } = test.result();
        const { findings = [], picture = null, log = null, played = 0 } = test.meta().told ?? {};
        const messages = errors.filter(({ message }) => !isOnlyFindings(message, findings)).map(({ message, diff }) => `${message}${diff ? `\n${diff}` : ""}`.replace(COLORS, ""));
        return { check: test.fullName, isRight: state === "passed", stoppedBy: messages.join("\n") || null, findings, picture, log, played, took: Math.round((test.diagnostic()?.duration ?? 0) / 1000) };
      }),
    ]);
    mkdirSync(FOLDER, { recursive: true });
    writeFileSync(join(FOLDER, "report.json"), `${JSON.stringify(rows, null, 2)}\n`);
    writeFileSync(join(FOLDER, "report.md"), pageOf(rows));
    console.log(`\nThe report: ${join(FOLDER, "report.md")}`);
  }
}

function pageOf(rows: readonly Row[]): string {
  const wrong = rows.filter(({ isRight }) => !isRight);
  const link = (name: string, path: string | null) => (path ? ` [${name}](${relative(FOLDER, path)})` : "");
  const lines = [`# The whole game: ${wrong.length === 0 ? `all ${rows.length} checks are right` : `${wrong.length} of ${rows.length} checks found something wrong`}`, ""];
  for (const { check, stoppedBy, findings, picture, log } of wrong) {
    lines.push(`## ${check}`, "");
    if (stoppedBy) lines.push(stoppedBy.includes("\n") ? `\`\`\`\n${stoppedBy}\n\`\`\`` : `- ${stoppedBy}`);
    for (const { wrong, where, second, picture } of findings) lines.push(`- ${wrong}${where ? ` Where: ${where}, after ${second} s.` : ""}${link("Picture", picture)}`);
    lines.push("", `${link("How it was at the end", picture)}${link("What happened", log)}`.trim(), "");
  }
  const right = rows.filter(({ isRight }) => isRight);
  if (right.length > 0) lines.push("## Right", "", ...right.map(({ check, played, took }) => `- ${check}: ${Math.round(played)} s of the game in ${took} s`), "");
  return lines.join("\n");
}
