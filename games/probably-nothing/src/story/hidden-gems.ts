import type { TargetKind } from "../../shared/types.ts";
import type { JokeThing } from "../world/joke-things.ts";
import type { RideId } from "../together/rides.ts";

/** A tag on something on a shelf: what is written on it, and under that. It says something about the very thing it hangs on. */
export interface Gem {
  on: TargetKind | JokeThing;
  title: string;
  under: string;
}
const gem = (on: Gem["on"], title: string, under: string): Gem => ({ on, title, under });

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
    gem("typewriter", "HODL", "A typo from 2013. Nobody ever fixed it."),
    gem("glasses", "Only for nerds", "Said everybody, in 2010"),
    gem("padlock", "Lost: one password", "Finder may keep it. Oh. Wait."),
    gem("deploy", "Page one", "You can't tear it out. We tried."),
    gem("magnifier", "Who invented this?", "Good question!"),
    gem("coinBed", "Under the mattress", "Now with electricity"),
    gem("coinTap", "One free coin a day", "Nobody wanted any."),
    gem("beanstalk", "Magic beans", "Swapped for a cow. We'll see who's right."),
    gem("scales", "What's it worth?", "One smile. Two on a good day."),
    gem("deploy", "How it works", "Ask a teenager. Then ask another."),
    gem("approval", "Very loud computer", "Heats the bedroom. Free coins on top."),
  ],
  dao: [
    gem("bossChair", "Boss wanted", "Must not be the boss"),
    gem("scroll", "The rules", "Nobody has read them. They're long."),
    gem("bigButton", "The machine says yes", "It says yes to everybody."),
    gem("ballotBox", "A vote about voting", "Yes: 2. Asleep: 41."),
    gem("piggyBank", "Everybody's money", "So it's nobody's job"),
    gem("gavel", "Code is law", "Is there a lawyer in here?"),
    gem("failed", "Mind the hole", "It's only a small one."),
    gem("eth", "Whose suitcase is this?", "He only took what the rules let him."),
    gem("brokenPot", "Oops", "The most expensive one so far"),
    gem("twoBooks", "One notebook, or two?", "Buy one, get one free"),
    gem("emptyJar", "Look in the jar", "It's empty. So everything worked."),
    gem("swag", "I took it", "The rules said I could."),
    gem("croissant", "All in favour of a snack?", "Passed. Finally, something."),
    gem("lifebelt", "No lifeguard on duty", "But 11,000 swimmers"),
  ],
  kitties: [
    gem("kitty", "Can't catch mice", "Can't be caught, either"),
    // https://www.cnbc.com/2017/12/21/long-island-iced-tea-micro-cap-adds-blockchain-to-name-and-stock-soars.html
    gem("icedTea", "A firm that sold iced tea", "New name: blockchain. The price tripled."),
    gem("kitty", "Eats nothing", "Costs more than a cow"),
    // https://davidgerard.co.uk/blockchain/2019/03/29/dentacoin-its-real-and-sincere-even-if-nobody-cares/
    gem("tooth", "A coin for dentists", "It really exists. 2017 was like that."),
    gem("queuePosts", "Please queue here", "Behind the cats"),
    gem("deploy", "The plan: forty pages", "Thirty-nine of them are pictures"),
    gem("scissors", "My barber told me to buy", "So it was nearly over."),
    gem("rocket", "To the moon!", "Please bring the rocket back."),
    gem("kitty", "House-trained", "There is no house."),
    gem("toyCar", "When Lambo?", "When the bus is late."),
    gem("kitty", "Fluffy, green eyes", "Asks for a password before a cuddle"),
    gem("calendar", "Next year's plan", "Same as last year's, with a new date"),
    gem("token", "Forty pages about a shop", "There's no shop."),
    gem("moon", "Ticket to the moon", "One way. Bring a coat."),
  ],
  defi: [
    gem("swap", "A shop with no staff", "Please tip nobody"),
    // 40,000 divided by 365.
    gem("calculator", "40,000% a year", "That's 110% a day. Ask who pays."),
    gem("approval", "May take ALL your coins", "Sign here! No. Don't."),
    gem("yams", "Farm fresh", "Printed this morning"),
    gem("duck", "Checked by a friend", "The friend is a duck."),
    gem("bananas", "This isn't advice", "It's a snack."),
    gem("failed", "Slippery", "So is the price"),
    gem("stepladder", "Buy high, sell low", "The other way round? Oh."),
    gem("deploy", "The recipe", "Same as next door's, with another vegetable"),
    gem("laptop", "I'm here for the tech", "And for the yams"),
    gem("lemonade", "Lemonade", "It was $1. Then somebody said lemonade."),
    gem("yamSalad", "Yam salad", "No salad in it. Only yams."),
    gem("trophy", "Farmer of the week", "Has never seen a field."),
    gem("failed", "Out of order", "The order was: buy more."),
    gem("binoculars", "I only came to look", "That was four farms ago."),
  ],
  jpegs: [
    gem("mint", "Right click. Save.", "Now it's mine, too. Is it?"),
    gem("toyDog", "A coin about a dog", "No, the other dog"),
    // https://www.cnbc.com/2021/08/23/people-are-paying-millions-of-dollars-for-digital-pictures-of-rocks.html
    gem("petRock", "A rock", "A drawing of one cost more than a house."),
    gem("approval", "May take ALL your pictures", "\"Free ape! Just sign here.\""),
    gem("floorboard", "The floor price", "The floor isn't included."),
    gem("alarmClock", "GM", "Good morning! They say it all night."),
    gem("whisk", "We're all going to make it", "Make what?"),
    gem("nft", "One of a kind", "There are 9,999 more of the kind."),
    gem("emptyBox", "Sold out", "So was I"),
    gem("abacus", "Few understand this", "Me neither"),
    gem("tradingCards", "Swap you two for one", "Which two? Which one?"),
    gem("partyHat", "The whole plan", "One: a party. Two: ask us later."),
    gem("sunshade", "Community coin", "The community is on holiday."),
    gem("penguin", "A penguin", "He looks like he knows something."),
    gem("alarmClock", "Bought at three at night", "Things look better at three."),
    gem("paintPot", "\"Hi, it's the artist\"", "It wasn't the artist."),
  ],
  // Nobody is laughed at here.
  peg: [
    gem("token", "As good as a dollar", "It says so on the tag."),
    gem("piggyBank", "So much interest!", "Who pays for it? Nobody asked."),
    gem("jamJar", "Saved for later", "Later came early."),
    gem("pocketWatch", "Don't look every minute", "Drink some water. Sleep."),
    gem("toyTelephone", "You're not the only one", "Talk to somebody. It helps."),
    gem("gift", "If it sounds too good", "You know how that goes on."),
    gem("twoCoins", "Two coins, holding hands", "If one falls, guess what."),
    gem("dice", "Only what you can lose", "The best rule in the whole house."),
    gem("toyBoat", "Everybody to one side", "That's how a boat tips over."),
    gem("bread", "Things that stay", "Bread. Friends. Tuesday."),
  ],
  merge: [
    gem("calendar", "Coming soon", "For years now"),
    gem("graphicsCard", "Used computer parts", "They only ever worked nights."),
    gem("pulledPlug", "Do not unplug", "Unplugged"),
    gem("stake", "Your turn at six", "Don't oversleep. It costs."),
    // https://ethereum.org/energy-consumption/
    gem("lightbulb", "99.95% less electricity", "And no fewer dog coins"),
    gem("lightSwitch", "Did it work?", "Shh. Don't touch anything."),
    gem("snowGlobe", "For sale: a cold cellar", "It's cold now."),
    gem("reward", "The last pay for guessing", "Frame it"),
    gem("bat", "Money you can hear?", "Ask a bat. They all have one."),
    gem("toyCar", "Change the wheels", "Without stopping the car. They did it."),
    gem("fan", "Goodnight, big fans", "The neighbours sleep again."),
    gem("letter", "Birthday card", "From two chains, now one"),
    gem("knitting", "Heating not included", "Buy a jumper."),
    gem("popcorn", "Watch party", "Nothing happened. We cheered."),
  ],
  halt: [
    gem("openSafe", "Your money is safe", "Where?"),
    // https://www.cnbc.com/2022/11/17/ftx-filing-reveals-slipshod-accounting-freewheeling-expenses-perks.html
    gem("smileyBills", "The shop's bills", "They were paid with a smiley. Really."),
    gem("keysOnHook", "Not your keys", "Not your coins. That's all of it."),
    gem("letter", "Dear customer", "That's never a good start."),
    gem("reward", "The shop's own coin", "We made it, so it's worth a lot."),
    gem("alarmClock", "Back in five minutes", "Said the shop"),
    gem("beanbag", "He slept in the office", "So he must be good with money."),
    gem("magnifier", "Where did it go?", "Next door. Next door is him, too."),
    gem("stamp", "Rich on paper", "He printed the paper."),
    gem("nft", "Face on every magazine", "The sums were on a napkin."),
    gem("shorts", "Two pockets", "One is yours. Guess which one he used."),
    gem("piggyBank", "Do it yourself", "Take your coins home. That's the trick."),
    gem("toyTelephone", "Trust me", "Said everybody you shouldn't."),
    gem("padlock", "Withdrawals", "The door says pull. It's locked."),
  ],
  weekend: [
    gem("token", "One dollar*", "*on weekdays"),
    gem("swap", "Open on Saturday", "And at Christmas. It has no family."),
    gem("eth", "My money is on holiday", "Back on Monday"),
    gem("letter", "Keep calm!", "Said nobody who was calm"),
    gem("toyTelephone", "Please hold the line", "You are number 4,016."),
    gem("toyBank", "A real bank", "With real carpets"),
    gem("elephant", "Too big to fail", "Has anybody measured it?"),
    gem("penOnChain", "Free pen", "The pen is on a chain. So are you."),
    gem("token", "88 cents", "On Saturday. By Monday it was a dollar."),
    gem("calendar", "A coin with no weekend", "Poor thing"),
    gem("queuePosts", "Queue here", "It's a very polite panic."),
    gem("letter", "Dear Sunday", "Please be over."),
    gem("openSafe", "Safe as a bank", "They stopped saying that. For a weekend."),
    gem("deploy", "Bonds for beginners", "Page one: don't be in a hurry."),
    gem("torch", "Night safe", "It's day. Come back when it's dark."),
    gem("nft", "Picture of the owner", "He's at the seaside."),
  ],
  letters: [
    gem("windowCurtains", "Nothing to hide?", "Then why the curtains?"),
    gem("cookieJar", "Accept all cookies", "There are no cookies."),
    gem("letter", "To somebody", "From somebody. Good."),
    gem("mug", "You paid for one coffee", "Now they know what you have at home."),
    gem("magnifier", "The small print", "Page 1 of 90. Yes, you did sign it."),
    gem("nft", "This picture looks back", "Don't turn round."),
    gem("torch", "Who reads at this hour?", "Somebody does."),
    gem("scroll", "My rent, my doctor", "All in one list. Anybody may read it."),
    gem("letter", "Read by", "The postman. His cousin. A computer."),
    gem("deploy", "How to whisper", "Turn to page two. Quietly."),
    gem("bigButton", "I agree", "To what?"),
    gem("stamp", "Sealed with wax", "Old trick. Still good."),
  ],
  head: [
    gem("slippers", "Boring, at last", "That's praise."),
    gem("teapot", "Sent to Granny", "Quicker than the kettle"),
    gem("pulledPlug", "Is it dead?", "Yes, again. Every year."),
    gem("deploy", "This time it's different", "Page one, every time"),
    gem("mug", "One coffee, please", "It took ten years to get here."),
    gem("emptyBox", "Probably nothing", "Definitely something"),
    gem("postParcel", "A parcel for next door", "It's gone in 18 days."),
    gem("keysOnHook", "Rent, paid", "The landlord didn't even look up."),
    gem("eth", "A dollar with a passport", "It has been everywhere since breakfast."),
    gem("toyRobot", "Written by a robot", "Checked by a robot. Please check."),
    gem("basket", "My robot goes shopping", "It may spend five dollars. Not six."),
    gem("toyBank", "Bank, meet notebook", "They're shy. Give them a minute."),
    gem("deploy", "Rules at last", "Four hundred pages. We asked for it."),
    gem("trumpet", "Ticket for a concert", "It's really mine. So is the seat."),
    gem("eraser", "Sent by mistake", "Look twice. The notebook has no rubber."),
    gem("reward", "Lunch money", "The box before was on time, too."),
    gem("toyHouse", "Tiny bit of a house", "I own the doorbell."),
    gem("deploy", "How to be dull", "Volume three. A bestseller."),
  ],
  locks: [
    gem("laptop", "Password1", "Now with a 2. Much safer!"),
    gem("doormat", "Under the doormat", "The first place anybody looks"),
    gem("letter", "From the Helpline", "Real ones never write first."),
    gem("keysOnHook", "A spare key", "It's at my aunt's. Good idea!"),
    gem("padlock", "How to change a lock", "Step one: before. Not after."),
    gem("drawer", "Twelve words", "On paper, in a drawer. Not in here."),
    gem("handMirror", "Who's in charge?", "You. Sorry."),
    gem("magnifier", "Two addresses", "Look in the middle. That's where they differ."),
    gem("trophy", "You've won!", "You didn't even play."),
    gem("mousetrap", "A free coin fell in", "Don't touch it. It bites."),
    gem("laptop", "Update now", "No, really. This one is good."),
    gem("eth", "123456", "Same as my suitcase"),
    gem("keysOnHook", "Two people, two keys", "Neither can run off alone."),
    gem("camera", "Photo of twelve words", "Now the phone knows them, too."),
    gem("coin", "Send a little first", "Then the rest. It's dull. It works."),
    gem("toyTelephone", "Your call is important", "You are number 8,000,000,001."),
  ],
  morning: [
    gem("kitty", "All grown up", "Still can't catch mice"),
    gem("eth", "Sent home", "It arrived before the thank-you."),
    gem("ballotBox", "Everybody voted", "Even the one who's always asleep"),
    gem("nft", "It's still a picture", "And I still like it."),
    gem("piggyBank", "Pocket money", "From the other side of the world"),
    gem("deploy", "The house rules", "Short ones. I read them. Twice."),
    gem("token", "One dollar", "It's a dollar. Nobody talks about it."),
    gem("letter", "Dear grown-ups", "We left the light on for you."),
    gem("keysOnHook", "My keys", "In my pocket. Where else?"),
  ],
};

/** The one tag on each ride that has a riddle in the exercise book. All of it happened: each was found in the notebook. */
export const ODD_TAGS: Record<RideId, Gem & { hall: number }> = {
  // Box 46,147 and later: "Age - On the blockchain", signed by whoever made it.
  genesis: { ...gem("reward", "\"On the blockchain!\"", "Somebody wrote that in 2015. It's still there."), hall: 4 },
  // "Seven-coloured fish of the gods": what a discus fish is called, and the signature of a pool of miners.
  dao: { ...gem("reward", "七彩神仙鱼", "This box was signed by a fish."), hall: 4 },
  kitties: { ...gem("kitty", "Kitten 88,688", "Read it from the other end."), hall: 3 },
  defi: { ...gem("reward", "Hello!", "Signed: a box"), hall: 4 },
  // To pay oneself is how a payment that is stuck is taken back.
  jpegs: { ...gem("eth", "From: me. To: me.", "Thank you, me."), hall: 4 },
  // "US-East - Dubai", in the signature of a pool of miners.
  peg: { ...gem("reward", "Dubai, America", "That's what the label says."), hall: 4 },
  // A name that was bought twelve boxes after the change.
  merge: { ...gem("deploy", "\"We survived\"", "A name. It was bought two minutes after."), hall: 4 },
  // "Illuminate Democratize Distribute" has 33 letters, and a box has room for 32.
  halt: { ...gem("reward", "Dmocratize Dstribute", "The label was too short."), hall: 3 },
  weekend: { ...gem("reward", "s0e2ts3e6f", "Signed by whoever sat on the keys"), hall: 4 },
  letters: { ...gem("letter", "10 10 10", "The number on the seal"), hall: 5 },
  // Less than a tenth of a cent.
  head: { ...gem("token", "0.00024 dollars", "For you. Don't spend it all at once."), hall: 8 },
  // One wei.
  locks: { ...gem("eth", "0.000000000000000001", "Money can't get any smaller."), hall: 5 },
  morning: { ...gem("reward", "* Star *", "Signed with stars on both sides"), hall: 5 },
};
