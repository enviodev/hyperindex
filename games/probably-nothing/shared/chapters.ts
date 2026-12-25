import { PIECES } from "./pieces.ts";
import type { Measure, IndexerSpec } from "./types.ts";

/** `dyor` is whatever contract the player looked up. */
export type ChapterId = "dyor" | "genesis" | "dao" | "kitties" | "defi" | "jpegs" | "peg" | "merge" | "halt" | "weekend" | "letters" | "head" | "locks";

export interface EventOption {
  signature: string;
  /** Shown under it on the terminal. */
  hint: string;
}
export interface ContractOption {
  name: string;
  address: string;
  hint: string;
  events: EventOption[];
}
export interface MeasureOption {
  label: string;
  /** `null` param: the first address the event has. */
  measure: Measure | { kind: "unique"; param: null };
}
export interface ForgeQuestion {
  question: string;
  chainId: number;
  startBlock: number;
  endBlock?: number;
  /** For a run that follows the head: how many blocks back it starts. */
  blocksBehindHead?: number;
  contracts: ContractOption[];
  measures: MeasureOption[];
  /** Indexes into contracts, its events, and measures. */
  answer: { contract: number; event: number; measure: number };
}
export interface Chapter {
  id: ChapterId;
  number: number;
  title: string;
  /** When it happened, as the timetable shows it. */
  era: string;
  chainId: number;
  fromBlock: number;
  blocks: number;
  /** The words of the phrase found there, on brass plates. */
  seedWords: string[];
  question: ForgeQuestion | null;
}

const TRANSFER = "Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_NFT = "Transfer(address indexed from, address indexed to, uint256 indexed tokenId)";
const APPROVAL = "Approval(address indexed owner, address indexed spender, uint256 value)";

const COUNT: MeasureOption = { label: "Count every one", measure: { kind: "count" } };
const WALLETS: MeasureOption = { label: "Count different wallets, once each", measure: { kind: "unique", param: null } };

export const CHAPTERS: Chapter[] = [
  {
    id: "genesis",
    number: 0,
    title: "First!",
    era: "August 2015",
    chainId: 1,
    fromBlock: 46140,
    blocks: 44,
    seedWords: ["never"],
    question: null,
  },
  {
    id: "dao",
    number: 1,
    title: "Code Is Law*",
    era: "July 2016",
    chainId: 1,
    fromBlock: 1919976,
    blocks: 44,
    seedWords: ["type"],
    question: {
      question: "The DAO was a club with a fortune and no boss. Its members ran it by voting. How many votes did it ever get?",
      chainId: 1,
      startBlock: 1428757,
      endBlock: 1920000,
      contracts: [
        {
          name: "TheDAO",
          address: "0xBB9bc244D798123fDe783fCc1C72d3Bb8C189413",
          hint: "The club itself. One big pot of money that runs on votes.",
          events: [
            { signature: "Voted(uint256 indexed proposalID, bool position, address indexed voter)", hint: "Somebody said yes or no to an idea, and paid to say it" },
            { signature: "CreatedToken(address indexed to, uint256 amount)", hint: "Somebody put money in and joined the club" },
            { signature: "Approval(address indexed _owner, address indexed _spender, uint256 _amount)", hint: "Somebody let somebody else use their share" },
          ],
        },
        {
          name: "ReplaySafeSplit",
          address: "0xaBbb6bEbFA05aA13e908EaA492Bd7a8343760477",
          hint: "A tool for sorting out a mix-up that hasn't happened yet.",
          events: [{ signature: "Transfer(address indexed from, address indexed to, uint256 value)", hint: "Money going through the tool. Optimistic" }],
        },
      ],
      measures: [COUNT, WALLETS],
      answer: { contract: 0, event: 0, measure: 0 },
    },
  },
  {
    id: "kitties",
    number: 2,
    title: "The World Computer Is Down",
    era: "December 2017",
    chainId: 1,
    fromBlock: 4680000,
    blocks: 44,
    seedWords: ["this"],
    question: {
      question: "In 2017 something cute kept having babies until the whole world's computer jammed. How many were born?",
      chainId: 1,
      startBlock: 4605167,
      endBlock: 4760000,
      contracts: [
        {
          name: "SaleClockAuction",
          address: "0xb1690C08E213a35Ed9bAb7B318DE14420FB57d8C",
          hint: "The market. Prices start high and drop until somebody gives in.",
          events: [
            { signature: "AuctionCreated(uint256 tokenId, uint256 startingPrice, uint256 endingPrice, uint256 duration)", hint: "One is put up for sale" },
            { signature: "AuctionSuccessful(uint256 tokenId, uint256 totalPrice, address winner)", hint: "One is sold. Congratulations to the seller" },
          ],
        },
        {
          name: "CryptoKitties",
          address: "0x06012c8cf97BEaD5deAe237070F9587f8E7A266d",
          hint: "The cartoon cats themselves. Yes, this was the new technology.",
          events: [
            { signature: "Transfer(address from, address to, uint256 tokenId)", hint: "A cat goes to a new home" },
            { signature: "Birth(address owner, uint256 kittyId, uint256 matronId, uint256 sireId, uint256 genes)", hint: "A kitten is born. It's a girl. Or 256 bits, anyway" },
            { signature: "Pregnant(address owner, uint256 matronId, uint256 sireId, uint256 cooldownEndBlock)", hint: "A cat is expecting. Lower your voice" },
          ],
        },
      ],
      measures: [COUNT, WALLETS],
      answer: { contract: 1, event: 1, measure: 0 },
    },
  },
  {
    id: "defi",
    number: 3,
    title: "Food Court",
    era: "August 2020",
    chainId: 1,
    fromBlock: 10636540,
    blocks: 44,
    seedWords: ["phrase"],
    question: {
      question: "Half a billion dollars went into a coin that could change how many of itself there were. How many times did it, in ten days?",
      chainId: 1,
      startBlock: 10636560,
      endBlock: 10700000,
      contracts: [
        {
          name: "YAMv1",
          address: "0x0e2298E3B3390e3b945a5456fBf59eCc3f55DA16",
          hint: "The coin, named after a yam. Safety checks: none. It said so itself.",
          events: [
            { signature: TRANSFER, hint: "Somebody passes yams to somebody else" },
            { signature: "Rebase(uint256 epoch, uint256 prevYamsScalingFactor, uint256 newYamsScalingFactor)", hint: "The coin changes how many of itself there are" },
            { signature: "Mint(address to, uint256 amount)", hint: "Somebody is handed brand new yams" },
          ],
        },
        {
          name: "SushiToken",
          address: "0x6B3595068778DD592e39A122f4f5a5cF09C90fE2",
          hint: "Same summer, different food. It opens in two weeks.",
          events: [{ signature: TRANSFER, hint: "Somebody passes sushi along, once there is any" }],
        },
      ],
      measures: [WALLETS, COUNT],
      answer: { contract: 0, event: 1, measure: 1 },
    },
  },
  {
    id: "jpegs",
    number: 4,
    title: "Right-Click, Save As",
    era: "May 2022",
    chainId: 1,
    fromBlock: 14688868,
    blocks: 44,
    seedWords: ["into", "any"],
    question: {
      question: "People spent well over 150 million dollars on fees in one night, to buy land that didn't exist yet. How many different wallets received some?",
      chainId: 1,
      startBlock: 14672945,
      endBlock: 14690000,
      contracts: [
        {
          name: "BoredApeYachtClub",
          address: "0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D",
          hint: "Cartoon apes with a yacht club. No boats. No land, either.",
          events: [
            { signature: TRANSFER_NFT, hint: "An ape gets a new owner" },
            { signature: "Approval(address indexed owner, address indexed approved, uint256 indexed tokenId)", hint: "Somebody lets somebody else move their ape" },
          ],
        },
        {
          name: "Otherdeed",
          address: "0x34d85c9CDeB23FA97cb08333b511ac86E1C4E258",
          hint: "The land. One deed for each plot of a place not built yet.",
          events: [
            { signature: TRANSFER_NFT, hint: "A deed gets a new owner" },
            { signature: "ApprovalForAll(address indexed owner, address indexed operator, bool approved)", hint: "Somebody hands over the keys to all their deeds at once" },
          ],
        },
      ],
      measures: [COUNT, { label: "Count different receivers, once each", measure: { kind: "unique", param: "to" } }],
      answer: { contract: 1, event: 0, measure: 1 },
    },
  },
  {
    id: "peg",
    number: 5,
    title: "Nineteen Percent",
    era: "10 May 2022",
    chainId: 1,
    fromBlock: 14745350,
    blocks: 44,
    seedWords: [],
    question: {
      question: "A coin promised to stay worth a dollar, and didn't. The way out was a swap shop. How many times was it used in six days?",
      chainId: 1,
      startBlock: 14726564,
      endBlock: 14764083,
      contracts: [
        {
          name: "WormholeUST",
          address: "0xa693B19d2931d498c5B318dF961919BB4aee87a5",
          hint: "The coin itself. It said dollar on it.",
          events: [
            { signature: TRANSFER, hint: "Somebody sends some to somebody else" },
            { signature: APPROVAL, hint: "Somebody gives permission to move theirs. Nothing moves yet" },
          ],
        },
        {
          name: "CurveUSTPool",
          address: "0xCEAF7747579696A2F0bb206a14210e3c9e6fB269",
          hint: "The swap shop, where you could change it for a different dollar.",
          events: [
            { signature: "TokenExchangeUnderlying(address indexed buyer, int128 sold_id, uint256 tokens_sold, int128 bought_id, uint256 tokens_bought)", hint: "Somebody swaps one kind of dollar for another" },
          ],
        },
      ],
      measures: [WALLETS, COUNT],
      answer: { contract: 1, event: 0, measure: 1 },
    },
  },
  {
    id: "merge",
    number: 6,
    title: "Please Turn Off the Lights",
    era: "September 2022",
    chainId: 1,
    fromBlock: 15537370,
    blocks: 44,
    seedWords: ["window"],
    question: {
      question: "Before the noisy machines went quiet, people locked up their coins with no way yet to get them back. How many deposits did they make?",
      chainId: 1,
      startBlock: 11052984,
      endBlock: 15537393,
      contracts: [
        {
          name: "RocketPoolETH",
          address: "0xae78736Cd615f374D3085123A210448E74Fc6393",
          hint: "A go-between. It locks yours up for you and hands you a receipt.",
          events: [{ signature: TRANSFER, hint: "A receipt is passed on to somebody else" }],
        },
        {
          name: "DepositContract",
          address: "0x00000000219ab540356cBB839Cbe05303d7705Fa",
          hint: "The deposit box itself. One way in. The way out was on the to-do list.",
          events: [
            { signature: "DepositEvent(bytes pubkey, bytes withdrawal_credentials, bytes amount, bytes signature, bytes index)", hint: "Somebody locks some coins up. See you in 2023" },
          ],
        },
      ],
      measures: [COUNT, WALLETS],
      answer: { contract: 1, event: 0, measure: 0 },
    },
  },
  {
    id: "halt",
    number: 7,
    title: "Withdrawals Are Processing",
    era: "8 November 2022",
    chainId: 1,
    // The last withdrawal is in block 15924870.
    fromBlock: 15924846,
    blocks: 44,
    seedWords: ["that"],
    question: {
      question: "An exchange printed its own coin to prove it had money. The week that came out, how many wallets sent that coin anywhere?",
      chainId: 1,
      startBlock: 15907253,
      endBlock: 15950211,
      contracts: [
        {
          name: "WETH",
          address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
          hint: "Ethereum's own coins, in a wrapper. Nothing to do with the exchange.",
          events: [{ signature: "Withdrawal(address indexed src, uint256 wad)", hint: "Somebody unwraps some. That still worked, all week" }],
        },
        {
          name: "FTT",
          address: "0x50D1c9771902476076eCFc8B2A83Ad6b9355a4c9",
          hint: "The exchange's own home-made coin.",
          events: [
            { signature: TRANSFER, hint: "Somebody sends some to somebody else" },
            { signature: APPROVAL, hint: "Somebody gives permission to move theirs. Nothing moves yet" },
          ],
        },
      ],
      measures: [COUNT, WALLETS],
      answer: { contract: 1, event: 0, measure: 1 },
    },
  },
  {
    id: "weekend",
    number: 8,
    title: "Closed on Weekends",
    era: "11 March 2023",
    chainId: 1,
    // A dollar sells for 83.6 cents in block 16803137.
    fromBlock: 16803112,
    blocks: 44,
    seedWords: ["will", "ask"],
    question: {
      question: "The bank was shut until Monday, but one machine still swapped digital dollars, one for one. How many USDC went in that Saturday?",
      chainId: 1,
      startBlock: 16801144,
      endBlock: 16808257,
      contracts: [
        {
          name: "MakerPegStability",
          address: "0x89B78CfA322F6C5dE0aBcEecab66Aee45393cC5A",
          hint: "One digital dollar in, another kind out. \"Gem\" means USDC. Don't ask.",
          events: [
            { signature: "BuyGem(address indexed owner, uint256 value, uint256 fee)", hint: "Somebody takes USDC out. On that day!" },
            { signature: "SellGem(address indexed owner, uint256 value, uint256 fee)", hint: "Somebody puts USDC in" },
          ],
        },
      ],
      measures: [COUNT, { label: "Add up how much", measure: { kind: "sum", param: "value", decimals: 6, unit: "USDC" } }],
      answer: { contract: 0, event: 1, measure: 1 },
    },
  },
  {
    id: "letters",
    number: 9,
    title: "Sealed Letters",
    era: "July 2023",
    chainId: 1,
    fromBlock: 17660705,
    blocks: 44,
    seedWords: ["you"],
    question: {
      question: "People sent money in sealed envelopes, left in public, so that only the receiver could tell whose it was. How many were posted?",
      chainId: 1,
      startBlock: 12460000,
      endBlock: 26690000,
      contracts: [
        {
          name: "StealthKeyRegistry",
          address: "0x31fe56609C65Cd0C510E7125f051D440424D38f3",
          hint: "The letterboxes. Each has a picture of its lock on the front.",
          events: [
            {
              signature: "StealthKeyChanged(address indexed registrant, uint256 spendingPubKeyPrefix, uint256 spendingPubKey, uint256 viewingPubKeyPrefix, uint256 viewingPubKey)",
              hint: "Somebody puts up a letterbox, or changes its lock",
            },
          ],
        },
        {
          name: "Umbra",
          address: "0xFb2dc580Eed955B528407b4d36FfaFe3da685401",
          hint: "The post office. For paying somebody without telling everybody.",
          events: [
            { signature: "Announcement(address indexed receiver, uint256 amount, address indexed token, bytes32 pkx, bytes32 ciphertext)", hint: "A sealed envelope is posted, with money in it" },
            { signature: "TokenWithdrawal(address indexed receiver, address indexed acceptor, uint256 amount, address indexed token)", hint: "Somebody collects the coins from one" },
          ],
        },
      ],
      measures: [WALLETS, COUNT],
      answer: { contract: 1, event: 0, measure: 1 },
    },
  },
  {
    id: "head",
    number: 10,
    title: "The Newest Hall",
    era: "Now",
    chainId: 1,
    // Replaced with the real head when the game is online.
    fromBlock: 26699800,
    blocks: 40,
    seedWords: ["first"],
    question: {
      question: "Every answer so far was about the past. Build one that doesn't stop: add up every digital dollar as it moves, right now.",
      chainId: 1,
      startBlock: 26694000,
      blocksBehindHead: 5000,
      contracts: [
        {
          name: "USDC",
          address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
          hint: "The digital dollar. Star of the revolution against the dollar.",
          events: [
            { signature: TRANSFER, hint: "Somebody sends some to somebody else" },
            { signature: APPROVAL, hint: "Somebody gives permission to move theirs. Nothing moves yet" },
          ],
        },
      ],
      measures: [
        { label: "Add up how much", measure: { kind: "sum", param: "value", decimals: 6, unit: "USDC" } },
        COUNT,
      ],
      answer: { contract: 0, event: 0, measure: 0 },
    },
  },
  {
    id: "locks",
    number: 11,
    title: "Change the Locks",
    era: "January 2026",
    chainId: 8453,
    fromBlock: 40736527,
    blocks: 40,
    seedWords: [],
    question: {
      question: "Some accounts are little programs, so they can be taught a new lock. How many different ones did something in two hours?",
      chainId: 8453,
      startBlock: 40736527,
      endBlock: 40740127,
      contracts: [
        {
          name: "WETH",
          address: "0x4200000000000000000000000000000000000006",
          hint: "Ethereum's own coins in a wrapper, on a cheaper railway next door.",
          events: [{ signature: "Deposit(address indexed dst, uint256 wad)", hint: "Somebody wraps some" }],
        },
        {
          name: "EntryPoint",
          address: "0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789",
          hint: "The front door for accounts that are little programs.",
          events: [
            {
              signature: "UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)",
              hint: "One of those accounts does something",
            },
            { signature: "AccountDeployed(bytes32 indexed userOpHash, address indexed sender, address factory, address paymaster)", hint: "A brand new account is made" },
          ],
        },
      ],
      measures: [COUNT, WALLETS],
      answer: { contract: 1, event: 0, measure: 1 },
    },
  },
];

export const chapterById = (id: string): Chapter | undefined => CHAPTERS.find((chapter) => chapter.id === id);

/** Every parameter of a human-readable event signature, in order. */
export function eventParams(signature: string): { type: string; name: string }[] {
  const inside = signature.slice(signature.indexOf("(") + 1, signature.lastIndexOf(")"));
  if (inside.trim() === "") return [];
  return inside.split(",").map((part) => {
    const words = part.trim().split(/\s+/);
    return { type: words[0]!, name: words.length > 1 ? words[words.length - 1]! : "" };
  });
}

export const eventName = (signature: string): string => signature.slice(0, signature.indexOf("("));

const PEOPLE = /^_?(from|owner|src|voter|winner|to|sender|user)$/i;

/** Whose wallet an event is about. Events also name tokens and pools by address, so the name matters. */
export function walletParam(params: { type: string; name: string }[]): string {
  const addresses = params.filter((param) => param.type === "address");
  const wallet = addresses.find((param) => PEOPLE.test(param.name)) ?? addresses[0] ?? params[0];
  if (!wallet) throw new Error("This event carries no data, so there are no wallets in it. Count the events instead.");
  return wallet.name;
}

/** Turns the choices made at the terminal into something the server can run. */
export function specFor(
  chapter: Chapter,
  pick: { contract: number; event: number; measure: number },
  head?: number,
  /** Clicks in the chapter's piece, which only fits the right machine. */
  withPiece = false,
): IndexerSpec {
  const question = chapter.question!;
  const piece = withPiece ? PIECES[chapter.id] : undefined;
  const contract = question.contracts[pick.contract]!;
  const event = contract.events[pick.event]!;
  const option = question.measures[pick.measure]!.measure;
  const params = eventParams(event.signature);
  const measure: Measure =
    option.kind === "unique" && option.param === null
      ? { kind: "unique", param: walletParam(params) }
      : option.kind === "unique" && !params.some((param) => param.name === option.param)
        ? { kind: "unique", param: params[0]!.name }
        : (option as Measure);
  return {
    id: `${chapter.id}-${pick.contract}${pick.event}${pick.measure}${piece ? `-${piece.id}` : ""}`,
    chainId: question.chainId,
    contract: { name: contract.name, address: contract.address },
    event: event.signature,
    measure,
    startBlock: question.blocksBehindHead && head ? head - question.blocksBehindHead : question.startBlock,
    ...(question.endBlock === undefined ? {} : { endBlock: question.endBlock }),
    ...(piece ? { piece: piece.id } : {}),
  };
}
