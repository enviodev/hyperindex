import type { TargetKind } from "../../shared/types.ts";
import type { RideId } from "../together/rides.ts";

/** A tag on something on a shelf: what is written on it, and under that. The kind says what it hangs on. */
export interface Gem {
  on: TargetKind;
  title: string;
  under: string;
}
const gem = (on: TargetKind, title: string, under: string): Gem => ({ on, title, under });

/**
 * Jokes to be found on the way, for whoever looks. Newcomers get the joke, and whoever was there gets the other one.
 * A tag that says something about the real world is true, and the comment beside it says where that is written.
 */
export const HIDDEN_GEMS: Record<RideId, readonly Gem[]> = {
  genesis: [
    gem("reward", "Chocolate money", "Better than the other kind. You can eat it."),
    gem("approval", "Old laptop. Free!", "Look for coins in it first."),
    gem("eth", "Off to the internet", "Back for dinner"),
    // https://www.vice.com/en/article/the-only-good-bitcoin-advice-is-four-years-old-today-hodl-origin/
    gem("deploy", "HODL", "A typo from 2013. Nobody ever fixed it."),
    gem("token", "Only for nerds", "Said everybody, in 2010"),
    gem("approval", "Lost: one password", "Finder may keep it. Oh. Wait."),
    gem("deploy", "Page one", "You can't tear it out. We tried."),
    gem("reward", "Who invented this?", "Good question!"),
    gem("eth", "Under the mattress", "Now with electricity"),
  ],
  dao: [
    gem("vote", "Boss wanted", "Must not be the boss"),
    gem("deploy", "The rules", "Nobody has read them. They're long."),
    gem("approval", "The machine says yes", "It says yes to everybody."),
    gem("vote", "A vote about voting", "Yes: 2. Asleep: 41."),
    gem("token", "Everybody's money", "So it's nobody's job"),
    gem("deploy", "Code is law", "Is there a lawyer in here?"),
    gem("failed", "Mind the hole", "It's only a small one."),
    gem("eth", "Whose suitcase is this?", "He only took what the rules let him."),
    gem("reward", "Oops", "The most expensive one so far"),
    gem("token", "One notebook, or two?", "Buy one, get one free"),
  ],
  kitties: [
    gem("kitty", "Can't catch mice", "Can't be caught, either"),
    // https://www.cnbc.com/2017/12/21/long-island-iced-tea-micro-cap-adds-blockchain-to-name-and-stock-soars.html
    gem("swap", "A firm that sold iced tea", "New name: blockchain. The price tripled."),
    gem("kitty", "Eats nothing", "Costs more than a cow"),
    // https://davidgerard.co.uk/blockchain/2019/03/29/dentacoin-its-real-and-sincere-even-if-nobody-cares/
    gem("token", "A coin for dentists", "It really exists. 2017 was like that."),
    gem("failed", "Please queue here", "Behind the cats"),
    gem("deploy", "The plan: forty pages", "Thirty-nine of them are pictures"),
    gem("approval", "My barber told me to buy", "So it was nearly over."),
    gem("eth", "To the moon!", "Please bring the rocket back."),
    gem("kitty", "House-trained", "There is no house."),
    gem("swap", "When Lambo?", "When the bus is late."),
  ],
  defi: [
    gem("swap", "A shop with no staff", "Please tip nobody"),
    // 40,000 divided by 365.
    gem("eth", "40,000% a year", "That's 110% a day. Ask who pays."),
    gem("approval", "May take ALL your coins", "Sign here! No. Don't."),
    gem("token", "Farm fresh", "Printed this morning"),
    gem("deploy", "Checked by a friend", "The friend is a duck."),
    gem("token", "This isn't advice", "It's a snack."),
    gem("failed", "Slippery", "So is the price"),
    gem("swap", "Buy high, sell low", "The other way round? Oh."),
    gem("deploy", "The recipe", "Same as next door's, with another vegetable"),
    gem("eth", "I'm here for the tech", "And for the yams"),
  ],
  jpegs: [
    gem("mint", "Right click. Save.", "Now it's mine, too. Is it?"),
    gem("token", "A coin about a dog", "No, the other dog"),
    // https://www.cnbc.com/2021/08/23/people-are-paying-millions-of-dollars-for-digital-pictures-of-rocks.html
    gem("nft", "A drawing of a rock", "One cost more than a house. Really."),
    gem("approval", "May take ALL your pictures", "\"Free ape! Just sign here.\""),
    gem("eth", "The floor price", "The floor isn't included."),
    gem("mint", "GM", "Good morning! They say it all night."),
    gem("swap", "We're all going to make it", "Make what?"),
    gem("nft", "One of a kind", "There are 9,999 more of the kind."),
    gem("failed", "Sold out", "So was I"),
    gem("mint", "Few understand this", "Me neither"),
  ],
  // Nobody is laughed at here.
  peg: [
    gem("token", "As good as a dollar", "It says so on the tag."),
    gem("approval", "So much interest!", "Who pays for it? Nobody asked."),
    gem("eth", "Saved for later", "Later came early."),
    gem("failed", "Don't look every minute", "Drink some water. Sleep."),
    gem("nft", "You're not the only one", "Talk to somebody. It helps."),
    gem("deploy", "If it sounds too good", "You know how that goes on."),
  ],
  merge: [
    gem("deploy", "Coming soon", "For years now"),
    gem("swap", "Used computer parts", "They only ever worked nights."),
    gem("failed", "Do not unplug", "Unplugged"),
    gem("stake", "Your turn at six", "Don't oversleep. It costs."),
    // https://ethereum.org/energy-consumption/
    gem("token", "99.95% less electricity", "And no fewer dog coins"),
    gem("vote", "Did it work?", "Shh. Don't touch anything."),
    gem("eth", "For sale: a cold cellar", "It's cold now."),
    gem("reward", "The last pay for guessing", "Frame it"),
    gem("nft", "Money you can hear?", "Ask a bat. They all have one."),
  ],
  halt: [
    gem("token", "Your money is safe", "Where?"),
    // https://www.cnbc.com/2022/11/17/ftx-filing-reveals-slipshod-accounting-freewheeling-expenses-perks.html
    gem("deploy", "The shop's bills", "They were paid with a smiley. Really."),
    gem("approval", "Not your keys", "Not your coins. That's all of it."),
    gem("letter", "Dear customer", "That's never a good start."),
    gem("reward", "The shop's own coin", "We made it, so it's worth a lot."),
    gem("failed", "Back in five minutes", "Said the shop"),
    gem("vote", "He slept in the office", "So he must be good with money."),
  ],
  weekend: [
    gem("token", "One dollar*", "*on weekdays"),
    gem("swap", "Open on Saturday", "And at Christmas. It has no family."),
    gem("eth", "My money is on holiday", "Back on Monday"),
    gem("letter", "Keep calm!", "Said nobody who was calm"),
    gem("approval", "Please hold the line", "You are number 4,016."),
    gem("nft", "A real bank", "With real carpets"),
    gem("deploy", "Too big to fail", "Has anybody measured it?"),
  ],
  letters: [
    gem("eth", "Nothing to hide?", "Then why the curtains?"),
    gem("approval", "Accept all cookies", "There are no cookies."),
    gem("letter", "To somebody", "From somebody. Good."),
    gem("token", "You paid for one coffee", "Now they know what you have at home."),
    gem("deploy", "The small print", "Page 1 of 90. Yes, you did sign it."),
    gem("nft", "This picture looks back", "Don't turn round."),
    gem("stake", "Who reads at this hour?", "Somebody does."),
  ],
  head: [
    gem("token", "Boring, at last", "That's praise."),
    gem("eth", "Sent to Granny", "Quicker than the kettle"),
    gem("vote", "Is it dead?", "Yes, again. Every year."),
    gem("approval", "Read it first", "That was the whole lesson."),
    gem("deploy", "This time it's different", "Page one, every time"),
    gem("swap", "One coffee, please", "It took ten years to get here."),
    gem("nft", "Probably nothing", "Definitely something"),
    gem("blob", "A parcel for next door", "It's gone in 18 days."),
  ],
  locks: [
    gem("approval", "Password1", "Now with a 2. Much safer!"),
    gem("failed", "Under the doormat", "The first place anybody looks"),
    gem("letter", "From the Helpline", "Real ones never write first."),
    gem("nft", "A spare key", "It's at my aunt's. Good idea!"),
    gem("deploy", "How to change a lock", "Step one: before. Not after."),
    gem("token", "Twelve words", "On paper, in a drawer. Not in here."),
    gem("vote", "Who's in charge?", "You. Sorry."),
  ],
  morning: [
    gem("kitty", "All grown up", "Still can't catch mice"),
    gem("eth", "Sent home", "It arrived before the thank-you."),
    gem("vote", "Everybody voted", "Even the one who's always asleep"),
    gem("nft", "It's still a picture", "And I still like it."),
    gem("reward", "Chocolate", "It was chocolate all along."),
  ],
};

/** The one tag on each ride that has a riddle in the exercise book. All of it happened: each was found in the notebook. */
export const ODD_TAGS: Record<RideId, Gem & { hall: number }> = {
  // Box 46,147 and later: "Age - On the blockchain", signed by whoever made it.
  genesis: { ...gem("reward", "\"On the blockchain!\"", "Somebody wrote that in 2015. It's still there."), hall: 7 },
  // "Seven-coloured fish of the gods": what a discus fish is called, and the signature of a pool of miners.
  dao: { ...gem("reward", "七彩神仙鱼", "This box was signed by a fish."), hall: 10 },
  kitties: { ...gem("kitty", "Kitten 88,688", "Read it from the other end."), hall: 10 },
  defi: { ...gem("reward", "Hello!", "Signed: a box"), hall: 14 },
  // To pay oneself is how a payment that is stuck is taken back.
  jpegs: { ...gem("eth", "From: me. To: me.", "Thank you, me."), hall: 7 },
  // "US-East - Dubai", in the signature of a pool of miners.
  peg: { ...gem("reward", "Dubai, America", "That's what the label says."), hall: 9 },
  // A name that was bought twelve boxes after the change.
  merge: { ...gem("deploy", "\"We survived\"", "A name. It was bought two minutes after."), hall: 21 },
  // "Illuminate Democratize Distribute" has 33 letters, and a box has room for 32.
  halt: { ...gem("reward", "Dmocratize Dstribute", "The label was too short."), hall: 2 },
  weekend: { ...gem("reward", "s0e2ts3e6f", "Signed by whoever sat on the keys"), hall: 9 },
  letters: { ...gem("letter", "10 10 10", "The number on the seal"), hall: 8 },
  // Less than a tenth of a cent.
  head: { ...gem("token", "0.00024 dollars", "For you. Don't spend it all at once."), hall: 19 },
  // One wei.
  locks: { ...gem("eth", "0.000000000000000001", "Money can't get any smaller."), hall: 12 },
  morning: { ...gem("reward", "* Star *", "Signed with stars on both sides"), hall: 9 },
};
