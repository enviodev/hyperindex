/**
 * Every word that names something in what GM-9 tells on the way. A newcomer sees the thing while he speaks of it, has heard of
 * it on the way, or has known it all their life. Whoever writes a line says here which: a word that is in neither list fails
 * in test/soft-wagon.test.ts, and what is to be seen is looked for by test/model/told.late.ts.
 */

/** `thing`: a part of the name of something in the picture. `somebody`: a duck. `the place`: the halls themselves, or what hangs in all of them. */
export type Shows = { thing: RegExp } | "somebody" | "the place" | "said before" | "said here" | "everybody knows" | "a name";
const thing = (name: RegExp): Shows => ({ thing: name });

/** Only the singular. Where a word isn't always the same thing, it is written down by its ride and hall, and `else` is for everywhere else. */
export const SHOWS: Record<string, Shows | ({ else: Shows } & Record<string, Shows>)> = {
  bank: { else: "everybody knows", "weekend 1": thing(/front of a bank/), "weekend 8": thing(/front of a bank/) },
  barbara: "a name",
  binoculars: thing(/binoculars/),
  blockchain: "said here",
  boss: "everybody knows",
  box: { else: "said before", "genesis 3": "the place" },
  bucket: "the place",
  cat: thing(/cat/),
  cent: "everybody knows",
  club: "somebody",
  coin: { else: "said before", "genesis 1": thing(/coin/), "jpegs 1": thing(/coin dog/), "peg 1": thing(/coin/), "weekend 8": thing(/coin dollar/) },
  computer: { else: "said before", "genesis 2": thing(/home computer/), "genesis 6": thing(/computer/), "merge 7": thing(/home computer/) },
  country: "everybody knows",
  curtain: thing(/curtain/),
  dog: thing(/dog/),
  dollar: { else: "everybody knows", "peg 1": thing(/dollar/), "weekend 8": thing(/coin dollar/), "head 5": thing(/coin dollar/) },
  door: { else: "the place", "peg 6": thing(/small door/) },
  duck: "somebody",
  egg: thing(/egg/),
  electricity: { else: "said before", "genesis 6": thing(/cable/) },
  end: "everybody knows",
  fortune: "everybody knows",
  game: "everybody knows",
  grandad: "everybody knows",
  hole: thing(/jar/),
  home: "everybody knows",
  house: thing(/house|shed/),
  idea: "everybody knows",
  ines: "a name",
  jar: thing(/jar/),
  kevin: "a name",
  land: thing(/land/),
  letter: "the place",
  letterbox: thing(/letterbox/),
  light: "the place",
  lamp: thing(/house with a yellow door|home computer/),
  lock: "the place",
  machine: { else: "everybody knows", "defi 8": thing(/yam/), "merge 1": thing(/home computer/), "head 10": thing(/till/) },
  money: { else: "everybody knows", "dao 2": thing(/coin/) },
  monkey: thing(/monkey/),
  mother: "everybody knows",
  need: "everybody knows",
  neighbour: { else: "everybody knows", "letters 1": "somebody" },
  notebook: { else: "said before", "genesis 3": "said here", "dao 5": thing(/open notebook/), "dao 6": thing(/open notebook/) },
  number: "everybody knows",
  page: "said here",
  people: { else: "somebody", "genesis 6": "everybody knows", "defi 0": "everybody knows", "halt 4": "said before", "defi 6": "everybody knows", "head 5": "everybody knows" },
  picture: thing(/portrait|monkey/),
  pigeon: thing(/pigeon/),
  pizza: thing(/pizza/i),
  price: "everybody knows",
  queue: "said before",
  radio: thing(/radio/),
  receipt: thing(/bill/),
  robbery: thing(/robbery/),
  robot: thing(/robot/),
  roof: thing(/roof/),
  rule: "everybody knows",
  shed: thing(/shed/),
  shop: { else: thing(/counter|shutter/), "head 1": "the place" },
  slip: "everybody knows",
  slipper: thing(/slipper/),
  somebody: "somebody",
  stranger: "somebody",
  tokyo: "a name",
  way: "everybody knows",
  word: "said before",
  yam: thing(/yam/),
  // When it was.
  year: "everybody knows", today: "everybody knows", tonight: "everybody knows", night: "everybody knows",
  spring: "everybody knows", march: "everybody knows", july: "everybody knows", august: "everybody knows", september: "everybody knows", november: "everybody knows", december: "everybody knows",
  friday: "everybody knows", sunday: "everybody knows", monday: "everybody knows",
};
/** Said somewhere before the ride, in a room or by the telephone, so nobody finds it among the lines of the rides. */
export const HEARD_ELSEWHERE = ["queue", "word"];
/** Every other word there is in them. None of these names anything. */
export const NAMES_NOTHING = new Set(
  `a about after again ahead all always an and any anybody are ask asked asks at back billion boring bought breaks breathe brought but buy buys by called can cartoon changed changes comes cost dares
  dearest digital do doesn't don't down each earn either else enough even ever everybody everything falls far feed fill first for forty from fry full get gets given gives glass go gone got guess had
  hardly has have he he'd helps her here hide hold holding hope hot how i i'm if in is isn't it it's its just keeps kept knew know left less like likes little lives look looking lost made make makes many
  millions more nearly never new next nice no nobody not nothing notices now of off on once one only open other others out over pass passed past pay pays probably promises put puts rather read reads
  real ridden right rode rub saving say says sealed see send sends sent she she's should shuts sign small so some something still stop switched take takes taking ten than that that's the their them then
  there there's these they they're thing thinks this those thousand through to told too took twelve two under until up us used wait waiting waits wants was watching we we're we've wear went what
  what's who whoever whole will with won't work worked works worth wrote yet you your yours`.split(/\s+/),
);

export const wordsOf = (text: string): string[] => (text.toLowerCase().match(/[a-z][a-z'’]*/g) ?? []).map((word) => word.replace("’", "'"));
/** What a word names, by its singular. Null: it isn't a word for something. */
export function nounOf(word: string): string | null {
  const bare = word.replace(/'s$/, "");
  const forms = [bare, bare.replace(/s$/, ""), bare.replace(/es$/, ""), bare.replace(/ies$/, "y")];
  return forms.find((form) => Object.hasOwn(SHOWS, form)) ?? null;
}
/** What it is at one place of one ride. */
export function shownBy(noun: string, place: string): Shows {
  const entry = SHOWS[noun]!;
  return typeof entry === "object" && "else" in entry ? (entry[place] ?? entry.else) : (entry as Shows);
}
export const sentencesOf = (text: string): string[] => text.match(/[^.!?:]+[.!?:]*/g)?.map((sentence) => sentence.trim()) ?? [text];
