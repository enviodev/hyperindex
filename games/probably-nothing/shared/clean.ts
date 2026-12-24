// Names on the chain were typed by strangers. These go on toys.

const RUDE_ANYWHERE = /fuck|shit|cunt|nigg|faggot|bitch|dick|pussy|porn|slut|whore|penis|vagina|hitler|(?<!pea|han)cock|(?<!g)rapist/;
const RUDE_AS_A_WORD = /^(ass|asses|arse|rape|cum|sex|sexy|tits?|boobs?|nazis?|fag|jizz|dildo|anal)$/;
const LINK = /\b(?:https?:\/\/|www\.)|\.(?:com|net|org|io|xyz|me|co|app|finance|info|cn|eu|ru|gg|site|online)\b(?:\/\S*)?/gi;

/** A name fit for a child's shelf: no links, nothing rude, not too long. `null` when nothing is left. */
export function cleanName(raw: string, longest = 24): string | null {
  const name = raw
    .replace(LINK, "")
    .replace(/[^\p{L}\p{N} _.,:;!?'()&+#*/-]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, longest)
    .trim();
  if (!/[\p{L}\p{N}]/u.test(name)) return null;
  const spelled = (text: string) => text.toLowerCase().replace(/[013457]/g, (digit) => ({ 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t" })[digit]!);
  const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[^\p{L}\p{N}]+/u).map(spelled);
  return RUDE_ANYWHERE.test(spelled(name).replace(/[^a-z]/g, "")) || words.some((word) => RUDE_AS_A_WORD.test(word)) ? null : name;
}

/** Enough of an address to recognise it, not enough to look its owner up. */
export const shortAddress = (address: string): string => `${address.slice(0, 6)}…${address.slice(-4)}`;
