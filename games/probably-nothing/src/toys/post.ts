import type { Plaything } from "./plaything.ts";

/** The account is never first, or X shows the post only to people who follow both. */
const NAMED = [
  (account: string) => `This one is about ${account}.`,
  (account: string) => `It's a bit about ${account}.`,
  (account: string) => `I was thinking of ${account}.`,
  (account: string) => `The one it's about is ${account}.`,
] as const;

/** What somebody says about it, for any other place than X. `turn` is any whole number from 0: another one, another sentence. */
export const sentenceAbout = ({ share }: Plaything, turn: number): string => share[turn % share.length]!;

/** Opens X with a post to change, throw away or send. The one account in it stands in the text, where whoever sends it can see it and take it out. */
export function postOnX(plaything: Plaything, link: string, turn: number): string {
  const { nod } = plaything;
  const account = nod.kind === "company" && nod.isTagged ? nod.official.account : null;
  const text = [sentenceAbout(plaything, turn), ...(account ? [NAMED[turn % NAMED.length]!(account)] : [])].join(" ");
  // No `via`: it would name a second account. Spaces as X documents them, and not as "+".
  return `https://x.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(link)}`;
}
