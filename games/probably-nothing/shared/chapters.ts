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
  /** Which of the boxes from there on are on the ride: one for each thing there is to see, and one to look round in between. */
  boxes: readonly number[];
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
    boxes: [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 13, 14, 19, 27, 32, 33, 38, 39, 40],
    question: null,
  },
  {
    id: "dao",
    number: 1,
    title: "The Club With No Boss",
    era: "July 2016",
    chainId: 1,
    fromBlock: 1919976,
    boxes: [0, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14, 20, 21, 22, 23, 26, 27, 33, 34, 38, 39, 40, 41],
    question: {
      question: "The club voted about everything. How many votes?",
      chainId: 1,
      startBlock: 1428757,
      endBlock: 1920000,
      contracts: [
        {
          name: "TheDAO",
          address: "0xBB9bc244D798123fDe783fCc1C72d3Bb8C189413",
          hint: "The club. It votes.",
          events: [
            { signature: "Voted(uint256 indexed proposalID, bool position, address indexed voter)", hint: "Somebody voted" },
            { signature: "CreatedToken(address indexed to, uint256 amount)", hint: "Somebody joined" },
            { signature: "Approval(address indexed _owner, address indexed _spender, uint256 _amount)", hint: "Somebody lent out their coins" },
          ],
        },
        {
          name: "ReplaySafeSplit",
          address: "0xaBbb6bEbFA05aA13e908EaA492Bd7a8343760477",
          hint: "A tool for later. It's nearly empty.",
          events: [{ signature: "Transfer(address indexed from, address indexed to, uint256 value)", hint: "Money goes through the tool" }],
        },
      ],
      measures: [COUNT, WALLETS],
      answer: { contract: 0, event: 0, measure: 0 },
    },
  },
  {
    id: "kitties",
    number: 2,
    title: "Too Many Cats",
    era: "December 2017",
    chainId: 1,
    fromBlock: 4680000,
    boxes: [0, 1, 2, 5, 6, 8, 10, 15, 18, 19, 22, 23, 24, 26, 27, 28, 32, 34, 37, 38, 39, 40],
    question: {
      question: "Cartoon cats were having babies. How many were born?",
      chainId: 1,
      startBlock: 4605167,
      endBlock: 4760000,
      contracts: [
        {
          name: "SaleClockAuction",
          address: "0xb1690C08E213a35Ed9bAb7B318DE14420FB57d8C",
          hint: "The cat market.",
          events: [
            { signature: "AuctionCreated(uint256 tokenId, uint256 startingPrice, uint256 endingPrice, uint256 duration)", hint: "One is put up for sale" },
            { signature: "AuctionSuccessful(uint256 tokenId, uint256 totalPrice, address winner)", hint: "One is sold" },
          ],
        },
        {
          name: "CryptoKitties",
          address: "0x06012c8cf97BEaD5deAe237070F9587f8E7A266d",
          hint: "The cats.",
          events: [
            { signature: "Transfer(address from, address to, uint256 tokenId)", hint: "A cat goes to a new home" },
            { signature: "Birth(address owner, uint256 kittyId, uint256 matronId, uint256 sireId, uint256 genes)", hint: "A kitten is born" },
            { signature: "Pregnant(address owner, uint256 matronId, uint256 sireId, uint256 cooldownEndBlock)", hint: "A cat is waiting for a baby" },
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
    title: "The Yam",
    era: "August 2020",
    chainId: 1,
    fromBlock: 10636540,
    boxes: [0, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 19, 20, 21, 22, 26, 28, 30, 31, 34, 35, 39, 40, 41, 42, 43],
    question: {
      question: "A coin called Yam kept changing its size. How often?",
      chainId: 1,
      startBlock: 10636560,
      endBlock: 10700000,
      contracts: [
        {
          name: "YAMv1",
          address: "0x0e2298E3B3390e3b945a5456fBf59eCc3f55DA16",
          hint: "The yam coin.",
          events: [
            { signature: TRANSFER, hint: "Somebody passes yams to somebody else" },
            { signature: "Rebase(uint256 epoch, uint256 prevYamsScalingFactor, uint256 newYamsScalingFactor)", hint: "The coin changes its size" },
            { signature: "Mint(address to, uint256 amount)", hint: "Somebody is handed brand new yams" },
          ],
        },
        {
          name: "SushiToken",
          address: "0x6B3595068778DD592e39A122f4f5a5cF09C90fE2",
          hint: "The sushi coin. Not open yet.",
          events: [{ signature: TRANSFER, hint: "Somebody passes sushi on" }],
        },
      ],
      measures: [WALLETS, COUNT],
      answer: { contract: 0, event: 1, measure: 1 },
    },
  },
  {
    id: "jpegs",
    number: 4,
    title: "The Picture Shop",
    era: "May 2022",
    chainId: 1,
    fromBlock: 14688868,
    boxes: [0, 1, 2, 3, 4, 5, 6, 8, 9, 12, 13, 14, 17, 18, 19, 23, 24, 27, 30, 32, 36, 37, 38],
    question: {
      question: "People bought land that wasn't there yet. How many people got some?",
      chainId: 1,
      startBlock: 14672945,
      endBlock: 14690000,
      contracts: [
        {
          name: "BoredApeYachtClub",
          address: "0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D",
          hint: "Cartoon apes.",
          events: [
            { signature: TRANSFER_NFT, hint: "An ape gets a new owner" },
            { signature: "Approval(address indexed owner, address indexed approved, uint256 indexed tokenId)", hint: "Somebody lends out an ape" },
          ],
        },
        {
          name: "Otherdeed",
          address: "0x34d85c9CDeB23FA97cb08333b511ac86E1C4E258",
          hint: "The land.",
          events: [
            { signature: TRANSFER_NFT, hint: "A deed gets a new owner" },
            { signature: "ApprovalForAll(address indexed owner, address indexed operator, bool approved)", hint: "Somebody gives away all their keys" },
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
    title: "The Paper Dollar",
    era: "10 May 2022",
    chainId: 1,
    fromBlock: 14745350,
    boxes: [0, 3, 4, 6, 7, 12, 13, 17, 18, 22, 23, 24, 29, 30, 37, 38, 39, 40],
    question: {
      question: "A swap shop was the way out. How many times was it used?",
      chainId: 1,
      startBlock: 14726564,
      endBlock: 14764083,
      contracts: [
        {
          name: "WormholeUST",
          address: "0xa693B19d2931d498c5B318dF961919BB4aee87a5",
          hint: "The coin.",
          events: [
            { signature: TRANSFER, hint: "Somebody sends some" },
            { signature: APPROVAL, hint: "Only permission. Nothing moves" },
          ],
        },
        {
          name: "CurveUSTPool",
          address: "0xCEAF7747579696A2F0bb206a14210e3c9e6fB269",
          hint: "The swap shop. The way out.",
          events: [
            { signature: "TokenExchangeUnderlying(address indexed buyer, int128 sold_id, uint256 tokens_sold, int128 bought_id, uint256 tokens_bought)", hint: "Somebody swaps" },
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
    title: "The Big Switch",
    era: "September 2022",
    chainId: 1,
    fromBlock: 15537370,
    boxes: [0, 3, 4, 6, 7, 11, 12, 13, 14, 15, 16, 21, 22, 23, 24, 25, 27, 30, 31, 35, 36, 39, 40, 41, 42, 43],
    question: {
      question: "People left deposits before the big switch. How many?",
      chainId: 1,
      startBlock: 11052984,
      endBlock: 15537393,
      contracts: [
        {
          name: "RocketPoolETH",
          address: "0xae78736Cd615f374D3085123A210448E74Fc6393",
          hint: "A helper. It gives you a receipt.",
          events: [{ signature: TRANSFER, hint: "A receipt is passed on to somebody else" }],
        },
        {
          name: "DepositContract",
          address: "0x00000000219ab540356cBB839Cbe05303d7705Fa",
          hint: "The deposit box.",
          events: [
            { signature: "DepositEvent(bytes pubkey, bytes withdrawal_credentials, bytes amount, bytes signature, bytes index)", hint: "Somebody leaves a deposit" },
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
    title: "The Duck Shop",
    era: "8 November 2022",
    chainId: 1,
    // The last withdrawal is in block 15924870.
    fromBlock: 15924846,
    boxes: [0, 1, 3, 4, 6, 8, 13, 14, 22, 23, 24, 25, 26, 29, 35, 40, 41, 42, 43],
    question: {
      question: "The shop made its own coin. How many wallets sent it on?",
      chainId: 1,
      startBlock: 15907253,
      endBlock: 15950211,
      contracts: [
        {
          name: "WETH",
          address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
          hint: "Other coins. Not the shop's.",
          events: [{ signature: "Withdrawal(address indexed src, uint256 wad)", hint: "Somebody unwraps some" }],
        },
        {
          name: "FTT",
          address: "0x50D1c9771902476076eCFc8B2A83Ad6b9355a4c9",
          hint: "The shop's own coin.",
          events: [
            { signature: TRANSFER, hint: "Somebody sends some" },
            { signature: APPROVAL, hint: "Only permission. Nothing moves" },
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
    title: "Shut Till Monday",
    era: "11 March 2023",
    chainId: 1,
    // A dollar sells for 83.6 cents in block 16803137.
    fromBlock: 16803112,
    boxes: [0, 3, 4, 5, 6, 7, 8, 13, 14, 20, 21, 29, 30, 33, 34, 36, 37, 38, 40, 41, 42, 43],
    question: {
      question: "One machine still swapped dollars. How many went in on Saturday?",
      chainId: 1,
      startBlock: 16801144,
      endBlock: 16808257,
      contracts: [
        {
          name: "MakerPegStability",
          address: "0x89B78CfA322F6C5dE0aBcEecab66Aee45393cC5A",
          hint: "The swap machine.",
          events: [
            { signature: "BuyGem(address indexed owner, uint256 value, uint256 fee)", hint: "Dollars come out" },
            { signature: "SellGem(address indexed owner, uint256 value, uint256 fee)", hint: "Dollars go in" },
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
    boxes: [0, 2, 3, 6, 8, 11, 12, 13, 18, 19, 24, 25, 31, 36, 37, 38],
    question: {
      question: "People post money in sealed envelopes. How many so far?",
      chainId: 1,
      startBlock: 12460000,
      endBlock: 26690000,
      contracts: [
        {
          name: "StealthKeyRegistry",
          address: "0x31fe56609C65Cd0C510E7125f051D440424D38f3",
          hint: "The letterboxes.",
          events: [
            {
              signature: "StealthKeyChanged(address indexed registrant, uint256 spendingPubKeyPrefix, uint256 spendingPubKey, uint256 viewingPubKeyPrefix, uint256 viewingPubKey)",
              hint: "Somebody hangs up a letterbox",
            },
          ],
        },
        {
          name: "Umbra",
          address: "0xFb2dc580Eed955B528407b4d36FfaFe3da685401",
          hint: "The post office.",
          events: [
            { signature: "Announcement(address indexed receiver, uint256 amount, address indexed token, bytes32 pkx, bytes32 ciphertext)", hint: "A sealed envelope is posted, with money in it" },
            { signature: "TokenWithdrawal(address indexed receiver, address indexed acceptor, uint256 amount, address indexed token)", hint: "Somebody opens a letter" },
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
    boxes: [0, 2, 3, 5, 6, 7, 8, 9, 10, 13, 14, 16, 17, 18, 20, 24, 25, 28, 29, 33, 34, 35, 36],
    question: {
      question: "This one doesn't stop. Add up every digital dollar as it moves.",
      chainId: 1,
      startBlock: 26694000,
      blocksBehindHead: 5000,
      contracts: [
        {
          name: "USDC",
          address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
          hint: "The digital dollar.",
          events: [
            { signature: TRANSFER, hint: "Somebody sends some" },
            { signature: APPROVAL, hint: "Only permission. Nothing moves" },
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
    era: "Tonight",
    chainId: 8453,
    fromBlock: 74725322,
    boxes: [0, 1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 14, 17, 18, 19, 22, 26, 30, 31, 33, 35, 36, 37],
    question: {
      question: "Some accounts can learn a new lock. How many did something in two hours?",
      chainId: 8453,
      startBlock: 74725322,
      endBlock: 74761321,
      contracts: [
        {
          name: "WETH",
          address: "0x4200000000000000000000000000000000000006",
          hint: "Coins. Not accounts.",
          events: [{ signature: "Deposit(address indexed dst, uint256 wad)", hint: "Somebody wraps some" }],
        },
        {
          name: "EntryPoint",
          address: "0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789",
          hint: "The door for those accounts.",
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

/** The last morning goes through the last boxes of the ride `head` once more. */
export const MORNING_HALLS = 15;
/** How many boxes there are from the first on the ride to the last, those that it leaves out as well. */
export const rangeOf = ({ boxes }: Chapter): number => boxes.at(-1)! + 1;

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
  if (!wallet) throw new Error("Nobody's name is on these. Count every one instead.");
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
