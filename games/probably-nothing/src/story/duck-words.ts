import type { DuckId } from "../life/ducks.ts";
import type { Line } from "./script.ts";

/**
 * Each colour of duck stands for a word that everybody here uses and nobody explains, and GM-9 does, to whoever touches one.
 * bear, bull, whale, cold storage: https://cryptonews.com/cryptocurrency/the-most-popular-cryptocurrency-terms/
 * hodl (a typo of 2013), shill: https://www.coinbase.com/learn/tip-and-tutorials/crypto-slang-guide and https://www.sofi.com/learn/content/crypto-terms-for-beginners/
 * to the moon: https://ledger.com/academy/glossary/to-the-moon; crab: https://coinmarketman.com/blog/trading-crypto-crab-market
 * the coin with a dog: https://dogecoin.com/dogepedia/articles/history-of-dogecoin/
 */
export const DUCK_WORDS: Record<DuckId | "plain", Line> = {
  bear: ["gm9", "The red one's a bear. It thinks the price will fall."],
  bull: ["gm9", "The green one's a bull. It thinks the price will rise."],
  whale: ["gm9", "The blue one's a whale. It owns so much that prices move with it."],
  dog: ["gm9", "The orange one likes the coin with a dog. It began as a joke."],
  moon: ["gm9", "The white one always says: to the moon! It hopes the price goes up."],
  crab: ["gm9", "The pink one's a crab. It says the price only walks sideways."],
  shill: ["gm9", "The turquoise one's a shill. It tells everybody to buy, all day."],
  coldStorage: ["gm9", "The pale one keeps its keys off the internet. That's called cold storage."],
  hodler: ["gm9", "The purple one never sells, whatever happens. That's hodling, and began as a typo."],
  newcomer: ["gm9", "The yellow one's new here. It asks first, and that's clever."],
  plain: ["gm9", "Just a duck. This isn't a funny year."],
};
