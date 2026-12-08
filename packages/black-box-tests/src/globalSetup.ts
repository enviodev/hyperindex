import os from "node:os";
import { runEnvio } from "./runProject.ts";

// envio from a checkout builds its addon on every run. Doing it once here,
// before any worker starts, lets the runs in workers reuse it.
export default async function setup(): Promise<void> {
  const { exitCode, stdout, stderr } = await runEnvio(["--version"], os.tmpdir());
  if (exitCode !== 0) {
    throw new Error(`envio --version failed:\n${stdout}${stderr}`);
  }
}
