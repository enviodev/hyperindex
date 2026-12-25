import type { Line } from "./script.ts";

// Apart from the lines themselves, because the wooden machine also stands where the rest of the story isn't.

export function formatAnswer(raw: string, decimals = 0): string {
  const whole = decimals ? raw.slice(0, -decimals) || "0" : raw;
  return whole.replace(/\B(?=(\d{3})+$)/g, ",");
}
export const fill = ([who, text]: Line, answer: string): Line => [who, text.replaceAll("{answer}", answer)];
