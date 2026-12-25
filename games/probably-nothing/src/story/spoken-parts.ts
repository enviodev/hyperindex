/** Letters that fit on the card in two lines of about 31. */
export const MOST_LETTERS = 62;
/** Before these a long sentence can be broken without anybody losing the thread. */
const JOINTS = /^(?:and|but|or|so|because|when|if|that|which|who|to|for|from|with|in|on|at|by|as|than)$/i;

/** Where to break something too long: at a comma if there is one near the middle, before a joining word if not, and else anywhere. */
function halves(text: string): [string, string] {
  const words = text.split(" ");
  let best = { cost: Infinity, at: 1 };
  let length = 0;
  for (let at = 1; at < words.length; at++) {
    const before = words[at - 1]!;
    length += before.length + 1;
    const offMiddle = Math.abs(length / text.length - 0.5);
    const cost = offMiddle + (/[,:;]$/.test(before) ? 0 : JOINTS.test(words[at]!) ? 0.15 : 0.35);
    if (cost < best.cost) best = { cost, at };
  }
  return [words.slice(0, best.at).join(" "), words.slice(best.at).join(" ")];
}
const cut = (text: string): string[] => (text.length <= MOST_LETTERS || !text.includes(" ") ? [text] : halves(text).flatMap(cut));

/** What somebody says, as much at a time as can be read in one look. Whole sentences stay together where they fit. */
export function inParts(text: string): string[] {
  const parts: string[] = [];
  for (const piece of text.split(/(?<=[.!?]["”']?)\s+/).flatMap(cut)) {
    const last = parts.at(-1);
    if (last !== undefined && last.length + piece.length < MOST_LETTERS) parts[parts.length - 1] = `${last} ${piece}`;
    else parts.push(piece);
  }
  return parts;
}
