import type { CostumeId } from "../life/costumes.ts";
import type { Line } from "./script.ts";

/**
 * What each duck is dressed up as is a word that everybody here uses and nobody explains, and GM-9 does, to whoever touches one.
 * bear, bull, whale, cold storage: https://cryptonews.com/cryptocurrency/the-most-popular-cryptocurrency-terms/
 * hodl (a typo of 2013), shill: https://www.coinbase.com/learn/tip-and-tutorials/crypto-slang-guide and https://www.sofi.com/learn/content/crypto-terms-for-beginners/
 * to the moon: https://ledger.com/academy/glossary/to-the-moon; crab: https://coinmarketman.com/blog/trading-crypto-crab-market
 * the coin with a dog: https://dogecoin.com/dogepedia/articles/history-of-dogecoin/
 */
export const DUCK_WORDS: Record<CostumeId | "plain", Line> = {
  bear: ["gm9", "That one's a bear. A bear thinks the price will fall."],
  bull: ["gm9", "That one's a bull. A bull thinks the price will rise."],
  whale: ["gm9", "That one's a whale. It owns so much that prices move with it."],
  dog: ["gm9", "That's for a coin with a dog. It began as a joke."],
  moon: ["gm9", "To the moon, it says. It hopes the price goes up."],
  crab: ["gm9", "That one's a crab. It says the price only walks sideways."],
  parrot: ["gm9", "That one's a shill. It tells everybody to buy, all day."],
  penguin: ["gm9", "It keeps its keys off the internet. That's called cold storage."],
  turtle: ["gm9", "It never sells, whatever happens. That's hodling, and began as a typo."],
  egg: ["gm9", "That one's new here. It asks first, and that's clever."],
  plain: ["gm9", "No costume today. This isn't a funny year."],
};
