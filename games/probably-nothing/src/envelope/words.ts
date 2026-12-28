import type { Line } from "../story/script.ts";

// Every word of the three chapters about the envelope. A remark has at most two sentences, of at most twelve words each.

const gm9 = (text: string): Line => ["gm9", text];
const helpline = (text: string): Line => ["helpline", text];

/** The booths, by what is chosen. The notebook only knows what was in it on that day, and never what is best. */
export const SIGNS = {
  fast: {
    name: "GO FIRST", offer: "costs $30",
    notebook: { said: gm9("Whoever pays the most goes first. It was like that all week."), written: "always works" },
    said: gm9("We go first. The cat is cross."),
  },
  wait: {
    name: "WAIT", offer: "costs $1",
    notebook: { said: gm9("Some went through in an hour. Some are still in there."), written: "nobody knows" },
    said: gm9("So we wait. Her mother waits too, and it's cold there."),
  },
  kitten: {
    name: "BUY A CAT", offer: "$40. Sells for more!",
    // Counted with HyperSync: 344,730 cats were put up for sale from block 4,605,000 to 4,770,000 (AuctionCreated of 0xb1690c08e213a35ed9bab7b318de14420fb57d8c), and 210,293 were sold (AuctionSuccessful).
    notebook: { said: gm9("Three cats in five find a buyer. The other two stay."), written: "3 in 5 are sold" },
    said: gm9("The cats let a friend of cats through. He says he's a good investment."),
  },
  yam: {
    name: "YAM POT", offer: "doubles by tonight!",
    // https://www.theblock.co/post/74810/yam-token-market-cap-collapses-by-more-than-90-flaw
    notebook: { said: gm9("This pot is one day old. Nobody has checked it."), written: "one day old" },
    said: gm9("It's in the pot now. Press the pot, and it comes out."),
  },
  shop: {
    name: "NICE SHOP", offer: "minds it, adds $10",
    notebook: { said: gm9("I asked for their notebook. They won't show it to me."), written: "won't show it" },
    said: gm9("They gave us a slip of paper. It looks very official."),
  },
  keep: {
    name: "KEEP IT", offer: "nothing happens",
    notebook: { said: gm9("It's in the wagon. I can see it from here."), written: "it's right here" },
    said: gm9("Nothing happens. I like it when nothing happens."),
  },
  fetch: {
    name: "FETCH IT", offer: "queue costs $5",
    // Withdrawals went on until 8 November 2022: https://blocktrainer.de/en/blog/ftx-customers-to-get-all-their-money-back-plus-interest
    notebook: { said: gm9("Everybody takes theirs out today. Nobody brings any."), written: "many leave" },
    said: gm9("We've got it back! It's getting late in that shop."),
  },
  leave: {
    name: "LEAVE IT", offer: "adds $10 more",
    notebook: { said: gm9("They still won't show me their notebook. They say all is fine."), written: "won't show it" },
    said: gm9("They say that everything is fine. They say it very often."),
  },
  coupons: {
    name: "SHOP COUPONS", offer: "$20 buys $40",
    // The shop issued them, and its sister firm had billions of them: https://www.theblock.co/post/183570/binance-to-sell-ftx-token-holdings-alameda-ceo-says-leaked-balance-sheet-is-incomplete
    notebook: { said: gm9("The shop prints them itself. Its best friend has heaps of them."), written: "home made" },
    said: gm9("Now we have coupons. They're good in this shop, and nowhere else."),
  },
  keepFromShop: {
    name: "KEEP IT", offer: "nothing happens",
    notebook: { said: gm9("It's in the wagon, next to the duck. She's watching it."), written: "it's right here" },
    said: gm9("Then it stays with us. The duck is glad."),
  },
  // Whoever has lost something is called next by somebody who promises to get it back: https://consumer.ftc.gov/articles/refund-and-recovery-scams
  helpline: {
    name: "HELPLINE", offer: "keeps it safe. Free!",
    notebook: { said: gm9("Many envelopes went in there. Not one came out."), written: "none came out" },
    said: gm9("Half of it is gone! That was no help at all."),
  },
  helplineFetches: {
    name: "HELPLINE", offer: "fetches it. Free!",
    notebook: { said: gm9("Many envelopes went in there. Not one came out."), written: "none came out" },
    said: gm9("They fetched it, and kept half. That was no help at all."),
  },
  lend: {
    name: "LEND IT", offer: "",
    notebook: { said: gm9("He has borrowed nine times. He paid it back nine times."), written: "paid 9 of 9" },
    said: gm9("He says thank you eleven times. I counted."),
  },
  sorry: {
    name: "SORRY, NO", offer: "it's for her mother",
    notebook: { said: gm9("That isn't in the notebook. You have to ask yourself."), written: "ask yourself" },
    said: gm9("He understands. He says so twice."),
  },
  take: {
    name: "TAKE IT", offer: "his last $5",
    notebook: { said: gm9("It's all he has left. He offers it anyway."), written: "all he has" },
    said: gm9("Now there's something in it. I'll remember him."),
  },
  "let-him": {
    name: "KEEP IT", offer: "you need it, too",
    notebook: { said: gm9("That isn't in the notebook. You have to ask yourself."), written: "ask yourself" },
    said: gm9("We have nothing, and he has five dollars. It feels all right."),
  },
} satisfies Record<string, { name: string; offer: string; notebook: { said: Line; written: string }; said: Line }>;

export const SAID = {
  /** What is written in the notebook. */
  steps: {
    start: "from Ines", fast: "to go first", wait: "for a stamp", kitten: "for a cat", yam: "into the yam pot", yamOut: "out of the yam pot", shop: "into the shop", fetch: "out of the shop",
    coupons: "for coupons", helpline: "to the Helpline", lend: "lent to a duck", paidBack: "paid back", gift: "from a duck", neighbour: "for the neighbour",
  },
  ines: { why: "This is Ines. She works far from home.", slip: "Take her envelope to her mother.", said: gm9("A hundred dollars, for a warm winter. Look after it!") },
  cats: { why: "Everybody sends cartoon cats today. The way is full of them.", slip: "How does it get through? You choose." },
  machines: { why: "Everybody puts their money in something. What about ours?", slip: "Where does it go? You choose." },
  shop: { why: "People whisper about this shop. The Helpline is here, too.", slip: "What do we do? You choose." },
  shopHasIt: { why: "People whisper that the shop is in trouble. It has our envelope!", slip: "What do we do? You choose." },
  loan: { why: "All his money was in that shop. He asks if we can lend him some.", slip: "Shall we help? You choose." },
  gift: { why: "He has lost nearly everything, too. He sees our empty envelope.", slip: "He offers us five dollars." },
  /** The first time, to whoever stands before two or three booths. */
  askFirst: gm9("You may ask the notebook one thing. Press a question mark."),
  yam: {
    grows: gm9("Look at it grow! Everybody says it never stops."),
    out: gm9("Out it comes! That was brave. It was also luck."),
    breaks: gm9("Oh no! There was a mistake in the recipe, and the yam is worth nothing."),
  },
  way: {
    start: gm9("December 2017. The whole world plays a game with cartoon cats."),
    machines: gm9("August 2020. People put money in machines. They hope that more comes out."),
    late: gm9("Her mother couldn't wait. She borrowed ten dollars from the neighbour."),
    kitten: gm9("Nobody buys cartoon cats any more. He's staying with us."),
    first: gm9("Her mother says it's cold. She asks when we're coming."),
    shop: gm9("November 2022. One more year to get through, and then we're there."),
    stillInThere: gm9("Our envelope is still in there. All we have is the slip."),
    coupons: gm9("The shop is shut, so our coupons are only paper now."),
    paidBack: gm9("More than two years later he's back. He pays us, and five dollars more."),
  },
  /** On the telephone, and each time it sounds nicer. */
  helpline: {
    first: [helpline("Hello! This is the Helpline. Shall we look after your envelope?"), gm9("We didn't call them. How do they know about it?")],
    afterLoss: [helpline("We heard that you lost some money. We can get it back!"), gm9("Whoever says that wants the rest of it.")],
    noLoss: [helpline("Such a nice full envelope! Bring it to us, and it's safe."), gm9("It's safe here, too. Say no, thank you.")],
  },
  end: {
    opens: gm9("This is Lucía. She has waited a long time. She opens it."),
    visit: gm9("The stove is warm, and the roof is dry. And Ines can come home!"),
    roof: gm9("The stove is warm, and the roof is dry. But Ines can't come home yet."),
    stove: gm9("The stove is warm. The roof has to wait for next year."),
    soup: gm9("It's enough for soup. She cooks it for you, too."),
    nothing: gm9("It's empty. She keeps it anyway, for Ines wrote on it."),
    // https://techcrunch.com/2024/05/08/ftx-crypto-fraud-victims-to-get-their-money-back-plus-interest
    owed: gm9("The shop paid people back, more than two years later. A stove can't wait."),
    kitten: gm9("The cat is worth nothing. He isn't for sale either."),
    notebook: gm9("Here is every step of the way. Nobody can rub anything out."),
  },
  buttons: { again: "TRY AGAIN", whole: "THE WHOLE STORY" },
  receipt: { title: "THE NOTEBOOK", by: "read with Envio", left: "for Lucía", owed: "the shop still has" },
} as const;
