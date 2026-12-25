// The one place with an address or an account of somebody else. test/toys.test.ts holds the whole list.

export interface Official {
  name: string;
  /** Its front page: never a shop, a download or a place to swap. */
  website: `https://${string}`;
  /** On X, as linked from its own website. Null until somebody has looked: then it isn't named in a post. */
  account: `@${string}` | null;
}

/** Read from their own websites on 25 December 2026. Nobody has seen the accounts themselves, so press every link before a release. */
export const OFFICIAL = {
  metamask: { name: "MetaMask", website: "https://metamask.com/", account: "@MetaMask" },
  // Not uniswap.org, which sends people on to the place where coins are swapped.
  uniswap: { name: "Uniswap", website: "https://blog.uniswap.org/", account: "@Uniswap" },
  safe: { name: "Safe", website: "https://safe.global/", account: "@SafeLabs_" },
  ledger: { name: "Ledger", website: "https://www.ledger.com/", account: "@Ledger" },
  // Aerodrome and Velodrome until October 2026. The older accounts are not theirs to use any more.
  aero: { name: "Aero", website: "https://aero.xyz/", account: "@aeroxyz" },
  nouns: { name: "Nouns", website: "https://nouns.wtf/", account: "@nounsdao" },
  // Its page names @CryptoKitties only where nobody sees it.
  cryptoKitties: { name: "CryptoKitties", website: "https://www.cryptokitties.co/", account: null },
  // Its page links @float_shipping, which looks asleep: only its founders can say.
  float: { name: "Float Capital", website: "https://float.capital/", account: null },
  cryptopunks: { name: "CryptoPunks", website: "https://www.cryptopunks.app/", account: "@cryptopunks" },
  phantom: { name: "Phantom", website: "https://phantom.com/", account: "@phantom" },
  // Its page names two, @MadLads and @madladsnft.
  madLads: { name: "Mad Lads", website: "https://www.madlads.com/", account: null },
  claynosaurz: { name: "Claynosaurz", website: "https://www.claynosaurz.com/", account: "@claynosaurz" },
  // Its page names none.
  cryptoadz: { name: "CrypToadz", website: "https://www.cryptoadz.io/", account: null },
  cowSwap: { name: "CoW Swap", website: "https://cow.fi/", account: "@CoWSwap" },
  gnosis: { name: "Gnosis", website: "https://www.gnosis.io/", account: "@gnosis_" },
  ethDenver: { name: "ETHDenver", website: "https://ethdenver.com/", account: "@EthereumDenver" },
  // Whose loads are on the other train.
  katana: { name: "Katana", website: "https://katana.network/", account: "@katana" },
  kleros: { name: "Kleros", website: "https://kleros.io/", account: "@kleros_io" },
  pimlico: { name: "Pimlico", website: "https://www.pimlico.io/", account: "@pimlicoHQ" },
  blocksquare: { name: "Blocksquare", website: "https://blocksquare.io/", account: "@blocksquare_io" },
  revert: { name: "Revert Finance", website: "https://revert.finance/", account: "@revertfinance" },
  zkPass: { name: "zkPass", website: "https://zkpass.org/", account: "@zkPass" },
} as const satisfies Record<string, Official>;
