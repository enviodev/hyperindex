const HEX = /0x[0-9a-f]{4}…[0-9a-f]{4}/;
const coins = (name: string): string => (HEX.test(name) ? "coins" : name);
const ONE_OF_A_KIND = /^NFT 0x\S+ /;

/** What is written on a tag, for what is in the recording: that is kept as it was recorded, since the days are packed by its words and the odd ones are found by them. */
const WORDS: readonly (readonly [recorded: RegExp, label: (...found: string[]) => string])[] = [
  [/^Block reward\. Miner says "(.*)"$/s, (says) => `It says "${says}"`],
  [/^Wages, (.*) ETH\. Signed "(.*)"$/s, (paid, says) => `${paid} ETH. It says "${says}"`],
  [/^(?:Block reward|Wages for a box): (.*)$/, (paid) => paid!],
  [/^Transfer of .*$/, () => "Sent some coins"],
  [/^Transfer (.*)$/, (what) => `Sent ${what}`],
  [/^Minted (.*)$/, (which) => `New: ${which!.replace(ONE_OF_A_KIND, "a picture, ")}`],
  [/^(?:Sold|Passed) on (.*)$/, (which) => `Passed on: ${which!.replace(ONE_OF_A_KIND, "a picture, ")}`],
  [/^Approved unlimited (.*)\. To a stranger\.$/, (name) => `May take ALL your ${coins(name!)}`],
  [/^Approved ALL of (.*)$/, (name) => `May take ALL your ${HEX.test(name!) ? "pictures" : name}`],
  [/^Approval on (.*)$/, (name) => `May take some ${coins(name!)}`],
  [/^Swap on .*$/, () => "Swapped coins"],
  [/^Birth of Kitty (.*)$/, (which) => `Kitten ${which}`],
  [/^Deposit 32 ETH, no refunds$/, () => "32 ETH"],
  [/^A vote! In a DAO!$/, () => "A vote"],
  [/^Blob\. Expires in 18 days$/, () => "Gone in 18 days"],
  [/^Deployed .*$/, () => "Nobody has checked it"],
  [/^Reverted\. Gas paid in full$/, () => "It didn't work"],
];

/** Nobody can see how much "1.7e-11" is, or picture the other end of it. */
const inWords = (label: string): string => label.replace("a ridiculous number of", "far too many").replace(/\d\.\de-\d+/, "next to no");

/** In everyday words. What it doesn't know is left as it is. */
export function tagLabel(recorded: string): string {
  for (const [words, label] of WORDS) {
    const found = words.exec(recorded);
    if (found) return inWords(label(...found.slice(1)));
  }
  return inWords(recorded);
}
/** Whether somebody has told a machine that it may take as much as it likes. */
export const mayTakeAll = (recorded: string): boolean => tagLabel(recorded).startsWith("May take ALL");
