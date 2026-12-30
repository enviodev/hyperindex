import type { TargetKind } from "../../shared/types.ts";
import type { JokeThing } from "../world/joke-things.ts";
import type { RideId } from "../together/rides.ts";

type YearAndMonth = `${number}-${number}`;
/** What a tag mustn't be too early for. */
interface NotBefore {
  /** When what it tells had really happened. The day that its hall shows is no earlier. */
  since?: YearAndMonth;
  /** The hall whose scene it would give away. It hangs in a later one. */
  after?: number;
}
/** A tag on something on a shelf: what is written on it, and under that. It says something about the very thing it hangs on. */
export interface Gem extends NotBefore {
  /** Counted from the first. */
  hall: number;
  on: TargetKind | JokeThing;
  title: string;
  under: string;
}
const gem = (hall: number, on: Gem["on"], title: string, under: string, notBefore: NotBefore = {}): Gem => ({ hall, on, title, under, ...notBefore });

/**
 * Jokes to be found on the way, for whoever looks: each in its own year, and beside the scene that it belongs to. Newcomers get the joke, and whoever was there gets the other one.
 * A tag that says something about the real world is true. The comment over it says where that is written, and in which words. All of those were read on 30 December 2026.
 */
export const HIDDEN_GEMS: Record<RideId, readonly Gem[]> = {
  genesis: [
    gem(0, "reward", "Chocolate money", "Better than the other kind. You can eat it."),
    gem(0, "approval", "Old laptop. Free!", "Look for coins in it first."),
    gem(1, "eth", "Off to the internet", "Back for dinner"),
    gem(1, "glasses", "Only for nerds", "Said everybody, in 2010"),
    gem(1, "magnifier", "Who invented this?", "Good question!"),
    // https://www.coindesk.com/markets/2013/05/31/alpacas-the-unofficial-mascot-of-bitcoin: "among the first products available for Bitcoiners to purchase". The page dates them by a post of 10 February 2011.
    gem(2, "alpacaSocks", "Socks from an alpaca", "You could buy them with the new coins.", { since: "2011-02" }),
    // https://en.wikipedia.org/wiki/Bitcoin_faucet: "It originally gave out five bitcoins per person", in 2010.
    gem(2, "coinTap", "Five free coins each", "Really. Hold out your hands.", { since: "2010-06" }),
    gem(3, "deploy", "Page one", "You can't tear it out. We tried."),
    gem(3, "coinBed", "Under the mattress", "Now with electricity"),
    // https://www.vice.com/en/article/the-only-good-bitcoin-advice-is-four-years-old-today-hodl-origin/: "A misspelling of the word 'hold'", in December 2013.
    gem(5, "typewriter", "HODL", "He meant HOLD. In 2013. It was never fixed.", { since: "2013-12" }),
    gem(5, "beanstalk", "Magic beans", "Swapped for a cow. We'll see who's right."),
    gem(6, "padlock", "Lost: one password", "Finder may keep it. Oh. Wait."),
    gem(6, "scales", "What's it worth?", "One smile. Two on a good day."),
    gem(6, "approval", "Very loud computer", "Heats the bedroom. Free coins on top."),
  ],
  dao: [
    gem(0, "scroll", "The rules", "Nobody has read them. They're long."),
    // https://www.kingoftheether.com/postmortem.html: the machine "attempted to send 42.273 ether", which failed, and "did not realise this and continued". It was sent back by hand later on.
    gem(0, "crown", "King for a day", "The machine forgot to pay him.", { since: "2016-02" }),
    gem(1, "bigButton", "The machine says yes", "It says yes to everybody."),
    gem(1, "ballotBox", "A vote about voting", "Yes: 2. Asleep: 41."),
    gem(1, "piggyBank", "Everybody's money", "So it's nobody's job"),
    gem(2, "gavel", "The rules are the rules", "Even the silly ones."),
    gem(2, "failed", "Mind the hole", "It's only a small one."),
    gem(3, "eth", "Whose suitcase is this?", "He only took what the rules let him.", { after: 2 }),
    // https://en.wikipedia.org/wiki/The_DAO: 3.6 million of the 11.5 million coins in it were taken in June 2016.
    gem(5, "brokenPot", "Oops", "That was nearly a third of the money.", { since: "2016-06", after: 2 }),
    gem(5, "swag", "I took it", "The rules said I could.", { after: 2 }),
    gem(5, "emptyJar", "Look in the jar", "It's empty. So everything worked.", { after: 2 }),
    gem(6, "croissant", "All in favour of a snack?", "Passed. Finally, something."),
    gem(6, "twoBooks", "One notebook, or two?", "Buy one, get one free", { after: 5 }),
    // https://en.wikipedia.org/wiki/The_DAO: "from more than 11,000 investors", on 21 May 2016.
    gem(6, "lifebelt", "No lifeguard on duty", "But 11,000 swimmers", { since: "2016-05" }),
  ],
  kitties: [
    gem(0, "kitty", "Can't catch mice", "Can't be caught, either"),
    // https://www.cnbc.com/2017/12/21/long-island-iced-tea-micro-cap-adds-blockchain-to-name-and-stock-soars.html: "leaped more than 200 percent at the open of trading".
    gem(0, "icedTea", "A firm that sold iced tea", "New name: blockchain. The price tripled.", { since: "2017-12" }),
    gem(1, "kitty", "Eats nothing", "Costs more than a cow"),
    // https://davidgerard.co.uk/blockchain/2019/03/29/dentacoin-its-real-and-sincere-even-if-nobody-cares/: founded in March 2017, and sold from July on.
    gem(1, "tooth", "A coin for dentists", "It really exists. 2017 was like that.", { since: "2017-07" }),
    gem(2, "queuePosts", "Please queue here", "Behind the cats", { after: 1 }),
    gem(2, "scissors", "My barber told me to buy", "So it was nearly over."),
    // https://moneyweek.com/469883/the-apps-that-save-behind-your-back, 14 July 2017: "Seriously, don't buy these tokens", and 310 ether came in within a week.
    gem(2, "calculator", "The useless coin", "It said: don't buy me. People bought it.", { since: "2017-07" }),
    gem(4, "rocket", "To the moon!", "Please bring the rocket back."),
    gem(4, "kitty", "House-trained", "There is no house."),
    gem(5, "toyCar", "My next car", "I'm buying it next week. I say so every week."),
    gem(5, "kitty", "Fluffy, green eyes", "Asks for a password before a cuddle"),
    gem(5, "calendar", "Next year's plan", "Same as last year's, with a new date"),
    gem(6, "token", "Forty pages about a shop", "There's no shop."),
    gem(6, "moon", "Ticket to the moon", "One way. Bring a coat."),
  ],
  defi: [
    gem(0, "swap", "A shop with no staff", "Please tip nobody"),
    // https://www.theblock.co/post/74604/yield-farmers-deposit-76m-in-unaudited-defi-project-in-less-than-an-hour: "Launched at 7:00 PM UTC on Tuesday", which was 11 August 2020, the day of this ride.
    gem(0, "calculator", "How much in a year?", "Nobody knows. The shop opened today.", { since: "2020-08" }),
    gem(0, "binoculars", "I only came to look", "That was four farms ago."),
    gem(1, "approval", "May take ALL your coins", "Sign here! No. Don't."),
    gem(1, "yams", "Farm fresh", "Printed this morning"),
    gem(1, "duck", "Checked by a friend", "The friend is a duck."),
    gem(4, "failed", "Slippery", "So is the price", { after: 2 }),
    gem(4, "bananas", "This isn't advice", "It's a snack."),
    gem(5, "stepladder", "Buy high, sell low", "The other way round? Oh.", { after: 3 }),
    gem(5, "deploy", "The recipe", "Same as next door's, with another vegetable"),
    gem(6, "lemonade", "Lemonade", "It was $1. Then somebody said lemonade."),
    gem(6, "yamSalad", "Yam salad", "No salad in it. Only yams.", { after: 5 }),
    gem(7, "trophy", "Farmer of the week", "Has never seen a field."),
    gem(7, "failed", "Out of order", "The order was: buy more."),
    gem(7, "laptop", "I'm here for the tech", "And for the yams", { after: 6 }),
  ],
  jpegs: [
    gem(0, "mint", "Right click. Save.", "Now it's mine, too. Is it?"),
    gem(0, "alarmClock", "GM", "Good morning! They say it all night."),
    gem(1, "toyDog", "A coin about a dog", "No, the other dog"),
    // https://www.cnbc.com/2021/08/23/people-are-paying-millions-of-dollars-for-digital-pictures-of-rocks.html: "about $1.3 million".
    gem(2, "petRock", "A rock", "A drawing of one cost more than a house.", { since: "2021-08" }),
    gem(2, "floorboard", "The cheapest are down here", "This one only costs a car."),
    gem(3, "nft", "One of a kind", "There are 9,999 more of the kind."),
    gem(3, "emptyBox", "Sold out", "So was I"),
    // https://en.wikipedia.org/wiki/Crypto-trading_hamster: his wheel was used to "choose" them, and "It then was up 19% by September" 2021.
    gem(3, "hamsterWheel", "This hamster picks coins", "With his wheel. He did rather well.", { since: "2021-09" }),
    gem(5, "abacus", "Few understand this", "Me neither"),
    gem(5, "tradingCards", "Swap you two for one", "Which two? Which one?"),
    gem(5, "approval", "May take ALL your pictures", "\"Free ape! Just sign here.\"", { after: 2 }),
    gem(6, "partyHat", "The whole plan", "One: a party. Two: ask us later."),
    gem(6, "sunshade", "Community coin", "The community is on holiday."),
    gem(6, "penguin", "A penguin", "He looks like he knows something."),
    gem(7, "alarmClock", "Bought at three at night", "Things look better at three."),
    gem(7, "paintPot", "\"Hi, it's the artist\"", "It wasn't the artist."),
  ],
  // Nobody is laughed at here.
  peg: [
    gem(0, "token", "As good as a dollar", "It says so on the tag."),
    gem(0, "piggyBank", "So much interest!", "Who pays for it? Nobody asked."),
    gem(1, "jamJar", "Saved for later", "Later came early."),
    gem(2, "pocketWatch", "Don't look every minute", "Drink some water. Sleep."),
    gem(2, "toyTelephone", "You're not the only one", "Talk to somebody. It helps."),
    gem(3, "gift", "If it sounds too good", "You know how that goes on."),
    gem(3, "twoCoins", "Two coins, holding hands", "If one falls, guess what."),
    gem(5, "dice", "Only what you can lose", "The best rule in the whole house."),
    gem(6, "toyBoat", "Everybody to one side", "That's how a boat tips over."),
    gem(6, "bread", "Things that stay", "Bread. Friends. Tuesday."),
  ],
  merge: [
    gem(1, "graphicsCard", "Used computer parts", "They only ever worked nights."),
    // https://www.cnbc.com/2021/05/28/bitcoin-mine-discovered-by-uk-police-on-cannabis-farm-raid-.html: "inadvertently discovered an illegal bitcoin mine while looking for a cannabis farm".
    gem(1, "newspaper", "In last year's paper", "Police sought plants. They found computers.", { since: "2021-05" }),
    gem(2, "stake", "Your turn at six", "Don't oversleep. It costs."),
    gem(2, "toyCar", "Change the wheels", "Without stopping the car. That's the plan."),
    gem(4, "popcorn", "Watch party", "Bring a snack. Nothing may happen."),
    // https://ethereum.org/roadmap/merge/: "you do not need to do anything with your funds or wallet", and whoever says there is a new coin is "likely" a scammer.
    gem(4, "swap", "Swap your old coins now!", "There are no new ones. It's a trick.", { since: "2022-09" }),
    gem(5, "snowGlobe", "For sale: a warm cellar", "It'll be cold by tonight."),
    gem(5, "letter", "Birthday card", "For two notebooks that will soon be one"),
    gem(5, "knitting", "Heating not included", "Buy a jumper."),
    gem(6, "lightSwitch", "Did it work?", "Shh. Don't touch anything.", { after: 5 }),
    gem(6, "reward", "The last pay for guessing", "Frame it", { after: 5 }),
    gem(7, "pulledPlug", "Do not unplug", "Unplugged", { after: 6 }),
    // https://ethereum.org/roadmap/merge/: "Ethereum's energy consumption dropped by an estimated 99.95%".
    gem(7, "lightbulb", "99.95% less electricity", "And no fewer dog coins", { since: "2022-09", after: 6 }),
    // "wesurvivedthemerge", twelve boxes after the change, which is about two minutes: https://etherscan.io/tx/0x339af6c8726542b610074936086289440e1e54c55d0f5b26ab77b5cd48d54882
    gem(7, "deploy", "\"We survived\"", "A name. It was bought two minutes after.", { since: "2022-09", after: 6 }),
  ],
  halt: [
    gem(0, "openSafe", "Your money is safe", "Where?"),
    // https://gwern.net/doc/bitcoin/2014-mccaleb: whoever began it says of its first use, about 2007, that it "allowed cards to be bought and sold like stocks".
    gem(0, "tradingCards", "This shop's first idea", "To swap picture cards.", { since: "2007-12" }),
    gem(1, "keysOnHook", "Whose keys are these?", "The shop's. So the coins are, too."),
    gem(1, "letter", "Dear customer", "That's never a good start."),
    gem(1, "toyTelephone", "Trust me", "Said everybody you shouldn't."),
    // https://fortune.com/2021/07/29/sam-bankman-fried-crypto-billionaire-ftx/: "gets a lot of his sleep on a beanbag chair next to his office desk".
    gem(2, "beanbag", "He slept in the office", "So he must be good with money.", { since: "2021-07" }),
    // https://www.sec.gov/newsroom/press-releases/2022-219: "overvalued, illiquid assets such as FTX-affiliated tokens".
    gem(3, "reward", "The shop's own coin", "We made it, so it's worth a lot.", { since: "2022-11" }),
    // https://fortune.com/2022/08/01/ftx-crypto-sam-bankman-fried-interview/: "appears in the August/September 2022 issue".
    gem(3, "nft", "His face in a magazine", "Did anybody look at the sums?", { since: "2022-08" }),
    // https://www.cnbc.com/2022/11/17/ftx-filing-reveals-slipshod-accounting-freewheeling-expenses-perks.html: "approved disbursements by responding with personalized emojis".
    gem(4, "smileyBills", "The shop's bills", "They were paid with a smiley. Really.", { since: "2022-11" }),
    // https://www.sec.gov/newsroom/press-releases/2022-219: "the undisclosed diversion of FTX customers' funds to Alameda Research LLC, his privately-held crypto hedge fund".
    gem(4, "magnifier", "Where did it go?", "Next door. Next door is him, too.", { since: "2022-11" }),
    gem(5, "shorts", "Two pockets", "One is yours. Guess which one he used.", { after: 4 }),
    gem(5, "piggyBank", "Do it yourself", "Take your coins home. That's the trick."),
    gem(6, "padlock", "Withdrawals", "The door says pull. It's locked.", { after: 4 }),
    gem(6, "stamp", "Rich on paper", "He printed the paper.", { after: 4 }),
  ],
  weekend: [
    gem(0, "swap", "Open on Saturday", "And at Christmas. It has no family."),
    gem(0, "toyBank", "A real bank", "With real carpets"),
    gem(1, "eth", "My money is on holiday", "Back on Monday"),
    gem(1, "letter", "Keep calm!", "Said nobody who was calm"),
    gem(1, "toyTelephone", "Please hold the line", "You are number 4,016."),
    gem(2, "token", "One dollar*", "*on weekdays", { after: 1 }),
    gem(2, "elephant", "Too big to fail", "Has anybody measured it?"),
    gem(3, "penOnChain", "Free pen", "The pen is on a chain. So are you."),
    // https://cointelegraph.com/news/usdc-depegged-but-it-s-not-going-to-default: "plunged to a low of $0.88" on that weekend.
    gem(3, "token", "88 cents", "On Saturday. The real one hadn't noticed.", { since: "2023-03", after: 1 }),
    gem(4, "openSafe", "Safe as a bank", "They stopped saying that. For a weekend."),
    gem(5, "calendar", "A coin with no weekend", "Poor thing"),
    gem(5, "queuePosts", "Queue here", "It's a very polite panic."),
    gem(5, "letter", "Dear Sunday", "Please be over."),
    gem(7, "deploy", "Bonds for beginners", "Page one: don't be in a hurry."),
    gem(7, "torch", "Night safe", "It's day. Come back when it's dark."),
    gem(7, "nft", "Picture of the owner", "He's at the seaside."),
  ],
  letters: [
    gem(0, "cookieJar", "Accept all cookies", "There are no cookies."),
    gem(0, "bigButton", "I agree", "To what?"),
    gem(1, "magnifier", "The small print", "Page 1 of 90. Yes, you did sign it."),
    gem(2, "mug", "You paid for one coffee", "Now they know what you have at home."),
    gem(2, "nft", "This picture looks back", "Don't turn round."),
    gem(2, "torch", "Who reads at this hour?", "Somebody does."),
    gem(4, "letter", "Read by", "The postman. His cousin. A computer."),
    gem(4, "deploy", "How to whisper", "Turn to page two. Quietly."),
    gem(4, "windowCurtains", "Nothing to hide?", "Then why the curtains?", { after: 2 }),
    gem(5, "letter", "To somebody", "From somebody. Good."),
    gem(6, "stamp", "Sealed with wax", "Old trick. Still good."),
    gem(6, "mug", "You", "Likes: one coffee. Paid: one sweet.", { after: 5 }),
  ],
  head: [
    gem(0, "slippers", "Boring, at last", "That's praise."),
    gem(0, "teapot", "Sent to Granny", "Quicker than the kettle"),
    gem(1, "deploy", "This time it's different", "Page one, every time"),
    gem(2, "mug", "One coffee, please", "It took years to get here."),
    gem(2, "emptyBox", "Probably nothing", "Definitely something"),
    // https://eips.ethereum.org/EIPS/eip-4844: such parcels are kept for "around 18 days".
    gem(2, "postParcel", "A parcel for next door", "It's gone in 18 days.", { since: "2024-03" }),
    gem(3, "keysOnHook", "Rent, paid", "The landlord didn't even look up."),
    gem(3, "eth", "A dollar with a passport", "It has been everywhere since breakfast."),
    gem(4, "basket", "My robot goes shopping", "It may spend five dollars. Not six."),
    // https://cointelegraph.com/news/buy-bitcoin-sign-behind-janet-yellen-auction-1-million: "has sold at auction for 16 Bitcoin (BTC)", more than a million dollars, on 24 April 2024.
    gem(4, "yellowPad", "A yellow notepad", "Held up on TV. Sold for a million dollars.", { since: "2024-04" }),
    gem(5, "toyBank", "Bank, meet notebook", "They're shy. Give them a minute."),
    gem(5, "deploy", "Rules at last", "They're long. We asked for them."),
    gem(7, "trumpet", "Ticket for a concert", "It's really mine. So is the seat."),
    gem(7, "eraser", "Sent by mistake", "Look twice. The notebook has no rubber."),
    gem(7, "reward", "Lunch money", "The box before was on time, too."),
    gem(9, "toyHouse", "Tiny bit of a house", "I own the doorbell."),
    gem(9, "deploy", "How to be dull", "Volume three. A bestseller."),
  ],
  locks: [
    gem(0, "laptop", "Password1", "Now with a 2. Much safer!"),
    gem(0, "doormat", "Under the doormat", "The first place anybody looks"),
    gem(0, "letter", "From the Helpline", "Real ones never write first."),
    gem(2, "keysOnHook", "A spare key", "It's at my aunt's. Good idea!"),
    gem(2, "padlock", "How to change a lock", "Step one: before. Not after."),
    gem(3, "drawer", "Twelve words", "On paper, in a drawer. Not in here."),
    gem(3, "handMirror", "Who's in charge?", "You. Sorry."),
    gem(3, "magnifier", "Two addresses", "Look in the middle. That's where they differ."),
    gem(4, "trophy", "You've won!", "You didn't even play."),
    gem(4, "mousetrap", "A free coin fell in", "Don't touch it. It bites."),
    gem(6, "eth", "123456", "Same as my suitcase"),
    gem(6, "keysOnHook", "Two people, two keys", "Neither can run off alone."),
    gem(6, "laptop", "Update now", "No, really. This one is good."),
    gem(7, "camera", "Photo of twelve words", "Now the phone knows them, too."),
    gem(7, "coin", "Send a little first", "Then the rest. It's dull. It works."),
    gem(7, "toyTelephone", "Your call is important", "You are number 8,000,000,001."),
  ],
  morning: [
    gem(0, "kitty", "All grown up", "Still can't catch mice"),
    gem(0, "eth", "Sent home", "It arrived before the thank-you."),
    gem(1, "ballotBox", "Everybody voted", "Even the one who's always asleep"),
    gem(1, "nft", "It's still a picture", "And I still like it."),
    gem(1, "piggyBank", "Pocket money", "From the other side of the world"),
    gem(4, "deploy", "The house rules", "Short ones. I read them. Twice."),
    gem(4, "token", "One dollar", "It's a dollar. Nobody talks about it."),
    gem(5, "letter", "Dear grown-ups", "We left the light on for you."),
    gem(5, "keysOnHook", "My keys", "In my pocket. Where else?"),
  ],
};

/** The one tag on each ride that has a riddle in the exercise book. It hangs on something that anybody can spot, once they have read the riddle. */
export const ODD_TAGS: Record<RideId, Gem> = {
  // https://etherscan.io/block/46155 of 7 August 2015 is signed "Age - On the blockchain", and one more word.
  genesis: gem(4, "reward", "\"On the blockchain!\"", "Somebody wrote that in 2015. It's still there.", { since: "2015-08" }),
  dao: gem(3, "yams", "Member number 12", "He has never said a word."),
  // Born on 5 December 2017: https://etherscan.io/tx/0x702c3e58b04620db42803b7f6bdcc002305429fa3af4ce9d690a3a453611b07c
  kitties: gem(3, "kitty", "Kitten 88,688", "Read it from the other end.", { since: "2017-12" }),
  defi: gem(4, "elephant", "Vegetable of the day", "It isn't a vegetable."),
  // To pay oneself is how a payment that is stuck is taken back.
  jpegs: gem(4, "eth", "From: me. To: me.", "Thank you, me."),
  peg: gem(4, "croissant", "For whoever is still up", "It's still warm."),
  merge: gem(4, "sunshade", "Open for the summer", "It has to come some time."),
  halt: gem(5, "cookieJar", "This jar is full", "Nobody lent the cookies to anybody.", { after: 4 }),
  weekend: gem(4, "partyHat", "It's my birthday", "I've had better ones."),
  letters: gem(5, "letter", "Nothing inside", "I only wanted to say hello."),
  // Less than a tenth of a cent: https://etherscan.io/tx/0x20f5dd3fdcde34e29aee0de20307982b5184f46263a7538c106f4e458b155f7b
  head: gem(8, "token", "0.00024 dollars", "For you. Don't spend it all at once."),
  // https://ethereum.org/developers/docs/intro-to-ether/: "Wei is the smallest possible amount of ether", and it is 0.000000000000000001 of one.
  locks: gem(5, "eth", "The smallest bit there is", "A one, with eighteen noughts before it."),
  morning: gem(6, "alarmClock", "Five more minutes", "It has been early for years."),
};
