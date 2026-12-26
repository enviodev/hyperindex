import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

const AUDIO = join(import.meta.dirname, "../../public/audio");
const MEND = "Get public/audio from the repository, or run pnpm record:voices, and build again.";

/** Without its voices the game still runs, only silently, so nobody would notice before it is published. */
export function voicesProblem(folder = AUDIO): string | null {
  const list = join(folder, "voices.json");
  if (!existsSync(list)) return `The voices are missing: there is no public/audio/voices.json. ${MEND}`;
  const missing = Object.keys(JSON.parse(readFileSync(list, "utf8")) as object).filter((reel) => !existsSync(join(folder, `${reel}.mp3`)));
  return missing.length ? `Some voices are missing: ${missing.map((reel) => `public/audio/${reel}.mp3`).join(", ")}. ${MEND}` : null;
}

export function recordedVoices(): Plugin {
  return {
    name: "recorded-voices",
    apply: "build",
    buildStart() {
      const problem = voicesProblem();
      if (problem) this.error(problem);
    },
  };
}
