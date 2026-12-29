/** What a break costs, by what stands before it. A sentence or a part of one is best left whole, and a single word of one doesn't stand on another line than the rest. */
const BREAKS = { sentence: 0, part: 0.05, beforeLittle: 0.12, anywhere: 0.25, little: 0.5, alone: 0.25 };
/** Nobody waits after these for the next line. Before them is a good place. */
const LITTLE = /^(a|an|the|of|to|in|on|at|for|by|and|or|but|so|if|as|is|it's|its|my|your|our|their|no|with|from|than|that|i|we|you|they|can|can't|who)$/i;
/** What a line that is too long for its width costs. */
const TOO_LONG = 100;
const endsSentence = (word: string) => /[.!?…]["”')]*$/.test(word);
const endsPart = (word: string) => /[,:;]["”')]*$/.test(word);

/** Of a line that ends before this word. */
function costOfBreakBefore(words: readonly string[], at: number): number {
  const last = words[at - 1]!;
  if (endsSentence(last)) return BREAKS.sentence;
  if (endsPart(last)) return BREAKS.part;
  const isFirstOfItsOwn = at === 1 || endsSentence(words[at - 2]!);
  return (LITTLE.test(last) ? BREAKS.little : LITTLE.test(words[at]!) ? BREAKS.beforeLittle : BREAKS.anywhere) + (isFirstOfItsOwn || at === words.length - 1 || endsSentence(words[at]!) ? BREAKS.alone : 0);
}

/** Everything written in this many lines, if there are that many words: about as long as each other, and broken where somebody who reads it aloud would breathe. */
function inLines(words: readonly string[], widthOf: (text: string) => number, most: number, count: number): { lines: string[]; cost: number } {
  const usual = widthOf(words.join(" ")) / count;
  const costOf = (line: string) => {
    const width = widthOf(line);
    return (width / usual - 1) ** 2 / count + (width > most ? TOO_LONG * (width / most) : 0);
  };
  // The best way to write the first words in so many lines, by how many words that is.
  let best: ({ lines: string[]; cost: number } | null)[] = words.map((_, last) => {
    const line = words.slice(0, last + 1).join(" ");
    return { lines: [line], cost: costOf(line) };
  });
  for (let line = 2; line <= count; line++) {
    best = words.map((_, last) => {
      let found: { lines: string[]; cost: number } | null = null;
      for (let from = last; from > 0; from--) {
        const before = best[from - 1];
        if (!before) continue;
        const text = words.slice(from, last + 1).join(" ");
        if (from < last && widthOf(text) > most) break;
        const cost = before.cost + costOfBreakBefore(words, from) / (count - 1) + costOf(text);
        if (!found || cost < found.cost) found = { lines: [...before.lines, text], cost };
      }
      return found;
    });
  }
  return best.at(-1) ?? { lines: [words.join(" ")], cost: Infinity };
}
/** How few lines there can be. */
function fewestLines(words: readonly string[], widthOf: (text: string) => number, most: number): number {
  let count = 1;
  let line = "";
  for (const word of words) {
    const longer = line ? `${line} ${word}` : word;
    if (line && widthOf(longer) > most) [line, count] = [word, count + 1];
    else line = longer;
  }
  return count;
}

/** Text in as few lines as fit a width, all of them about as long, broken after a sentence or a comma if that can be. A line break in the text stays. */
export function brokenLines(text: string, widthOf: (text: string) => number, most: number): string[] {
  return text.split("\n").flatMap((paragraph) => {
    const words = paragraph.split(" ");
    return inLines(words, widthOf, most, fewestLines(words, widthOf, most)).lines;
  });
}
/** The best break into just two lines, however long those get. */
export function halved(text: string, widthOf: (text: string) => number = ({ length }) => length): string[] {
  const words = text.split(" ");
  return words.length < 2 ? words : inLines(words, widthOf, Infinity, 2).lines;
}
/** Share of the largest letters that fit down to which they get smaller for better breaks, and what it costs to go down all of the way. */
const SMALLER = { share: 0.82, costs: 0.3 };
/** Another line than there have to be. */
const ANOTHER = 0.05;
/** Text in the largest letters that fit, or in slightly smaller ones if that leaves its sentences whole. `linesAt` is how many lines there is room for, and `shrinksTo` the share of that size it may go down to for its sentences. */
export function fittedLines(text: string, widthOf: (text: string, size: number) => number, { largest, least, most, linesAt, shrinksTo = SMALLER.share }: { largest: number; least: number; most: number; linesAt: (size: number) => number; shrinksTo?: number }): { lines: string[]; size: number } {
  const paragraphs = text.split("\n").map((paragraph) => paragraph.split(" "));
  const at = (size: number, more: number) => {
    const width = (part: string) => widthOf(part, size);
    const written = paragraphs.map((words) => inLines(words, width, most, Math.min(words.length, fewestLines(words, width, most) + more)));
    return { lines: written.flatMap(({ lines }) => lines), size, cost: written.reduce((sum, { cost }) => sum + cost, 0) / written.length };
  };
  let size = largest;
  const fits = ({ lines, size, cost }: { lines: string[]; size: number; cost: number }) => cost < TOO_LONG && lines.length <= linesAt(size);
  while (size > least && !fits(at(size, 0))) size *= 0.98;
  let best = at(size, 0);
  for (let share = 1; share > shrinksTo; share -= 0.02) for (const more of [0, 1]) {
    const way = at(size * share, more);
    const cost = way.cost + ((1 - share) / (1 - SMALLER.share)) * SMALLER.costs + more * ANOTHER;
    if (fits(way) && cost < best.cost) best = { ...way, cost };
  }
  return { lines: best.lines, size: best.size };
}
