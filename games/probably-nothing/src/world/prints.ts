import * as THREE from "three";
import { Random } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";

// Everything that is drawn, printed or stuck on, by the child who built the railway or by whoever
// printed the boxes it is made of. All of it is one picture, so all of it is one draw call.

const GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789Ξ★♥?!,.$%+";
export const GLYPH_SIDE = 8;
export const glyphIndex = (glyph: string) => GLYPHS.indexOf(glyph);

let glyphs: THREE.CanvasTexture | null = null;
/** The letters on building blocks, eight a row. Red is the letter, green the frame around it. */
export function glyphAtlas(): THREE.CanvasTexture {
  if (glyphs) return glyphs;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 2048;
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#000";
  g.fillRect(0, 0, 2048, 2048);
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = "900 190px Rockwell, Georgia, 'DejaVu Serif', serif";
  g.globalCompositeOperation = "lighter";
  for (const [i, glyph] of [...GLYPHS].entries()) {
    const [x, y] = [(i % GLYPH_SIDE) * 256 + 128, Math.floor(i / GLYPH_SIDE) * 256 + 128];
    g.fillStyle = "#f00";
    g.fillText(glyph, x, y + 10);
    g.strokeStyle = "#0f0";
    g.lineWidth = 9;
    g.beginPath();
    g.roundRect(x - 100, y - 100, 200, 200, 26);
    g.stroke();
  }
  glyphs = new THREE.CanvasTexture(canvas);
  glyphs.anisotropy = 8;
  return glyphs;
}

/** Wax on paper: a line drawn a few times over by somebody who presses hard. */
class Crayon {
  private readonly g: CanvasRenderingContext2D;
  private readonly random: Random;
  constructor(g: CanvasRenderingContext2D, seed: string) {
    this.g = g;
    this.random = new Random(seed);
  }
  line(color: string, points: readonly (readonly [number, number])[], width = 17): void {
    const { g, random } = this;
    g.strokeStyle = color;
    g.lineCap = g.lineJoin = "round";
    for (let pass = 0; pass < 5; pass++) {
      g.globalAlpha = pass < 2 ? 1 : 0.6;
      g.lineWidth = width * random.range(0.35, 0.8);
      g.beginPath();
      for (const [x, y] of points) g.lineTo(x + random.range(-0.45, 0.45) * width, y + random.range(-0.45, 0.45) * width);
      g.stroke();
    }
    g.globalAlpha = 1;
  }
  circle(color: string, x: number, y: number, r: number, width = 17): void {
    this.line(color, Array.from({ length: 26 }, (_, i) => [x + Math.cos(i * 0.262) * r, y + Math.sin(i * 0.262) * r * (0.94 + 0.05 * Math.sin(i))]), width);
  }
  fill(color: string, x: number, y: number, width: number, height: number, stroke = 20): void {
    this.line(color, Array.from({ length: Math.round(height / 14) }, (_, i) => [x + (i % 2 ? width : 0) + this.random.range(0, 14), y + i * 14]), stroke);
  }
  words(text: string, x: number, y: number, size: number, color: string): void {
    const { g, random } = this;
    g.font = `700 ${size}px ${FONTS.hand}`;
    g.fillStyle = g.strokeStyle = color;
    g.lineWidth = size * 0.05;
    g.textAlign = "left";
    let left = x - g.measureText(text).width / 2;
    for (const letter of text) {
      g.save();
      g.translate(left, y + random.range(-0.06, 0.06) * size);
      g.rotate(random.range(-0.08, 0.08));
      g.fillText(letter, 0, 0);
      g.strokeText(letter, 0, 0);
      g.restore();
      left += g.measureText(letter).width;
    }
  }
  /** From the front, sitting. */
  bear(color: string, x: number, y: number, s: number, patches?: string): void {
    this.fill(color, x - 60 * s, y - 50 * s, 105 * s, 100 * s, 20 * s);
    this.circle(color, x, y, 80 * s, 20 * s);
    for (const side of [-1, 1]) {
      this.circle(patches ?? color, x + side * 62 * s, y - 70 * s, 26 * s, 24 * s);
      if (patches) this.circle(patches, x + side * 30 * s, y - 10 * s, 14 * s, 26 * s);
      this.circle(color === INK ? "#fff" : INK, x + side * 30 * s, y - 10 * s, 5 * s, 11 * s);
    }
    this.circle(patches ?? color, x, y + 175 * s, 100 * s, 22 * s);
    this.line(color === INK ? "#fff" : INK, [[x - 18 * s, y + 34 * s], [x, y + 42 * s], [x + 18 * s, y + 34 * s]], 9 * s);
  }
  person(color: string, x: number, y: number, s: number): void {
    this.circle(color, x, y, 55 * s);
    this.line(color, [[x, y + 55 * s], [x, y + 230 * s], [x - 60 * s, y + 340 * s], [x, y + 230 * s], [x + 60 * s, y + 340 * s]]);
    this.line(color, [[x - 95 * s, y + 160 * s], [x, y + 110 * s], [x + 95 * s, y + 160 * s]]);
  }
}
const INK = "#3d3a44";
const [RED, BLUE, GREEN, YELLOW, PURPLE] = ["#d13b2f", "#2f5fa8", "#3a9a55", "#e6b422", "#6b5bb5"] as const;

/** What a child has understood about money. Each on a sheet 1024 wide and high. */
const DRAWINGS = {
  moon(c: Crayon) {
    c.circle(YELLOW, 760, 230, 130);
    c.fill("#f0c93a", 680, 150, 160, 170);
    c.line(RED, [[250, 780], [250, 560], [330, 420], [410, 560], [410, 780], [250, 780]]);
    c.circle(BLUE, 330, 590, 42);
    c.line(RED, [[250, 700], [170, 800], [250, 790]]);
    c.line(RED, [[410, 700], [490, 800], [410, 790]]);
    c.fill("#ef8b2c", 270, 800, 120, 90);
    c.words("WE ARE HERE", 480, 985, 120, BLUE);
    c.line(INK, [[470, 520], [620, 340], [560, 350], [620, 340], [615, 400]], 13);
  },
  bank(c: Crayon) {
    c.line("#7a4b2a", [[210, 780], [210, 420], [800, 420], [800, 780], [210, 780]]);
    c.line(RED, [[160, 420], [505, 190], [850, 420], [160, 420]]);
    for (const x of [320, 440, 570, 690]) c.line("#7a4b2a", [[x, 440], [x, 770]]);
    c.words("BANK", 505, 395, 118, BLUE);
    c.words("(money is napping)", 510, 930, 110, PURPLE);
  },
  family(c: Crayon) {
    c.person(BLUE, 210, 330, 1.15);
    c.person(RED, 500, 380, 1);
    c.person(GREEN, 770, 480, 0.7);
    c.fill("#7cb84a", 90, 790, 830, 40);
    c.words("MUM DAD VALIDATOR", 510, 950, 100, INK);
  },
  eth(c: Crayon) {
    c.line(PURPLE, [[512, 80], [760, 460], [512, 600], [264, 460], [512, 80], [512, 600]], 22);
    c.line(PURPLE, [[264, 530], [512, 820], [760, 530], [512, 670], [264, 530]], 22);
    c.fill("#a79be0", 400, 290, 100, 220);
    c.words("MY KITE", 512, 970, 120, RED);
  },
  whale(c: Crayon) {
    c.line("#3f7fc4", [[150, 560], [200, 400], [420, 320], [650, 380], [780, 520], [880, 400], [930, 480], [870, 560], [930, 640], [780, 610], [560, 720], [300, 720], [150, 560]], 22);
    c.fill("#7fb1e0", 290, 430, 290, 230);
    c.circle(INK, 260, 500, 14, 14);
    c.line("#3f7fc4", [[400, 320], [400, 200], [330, 150]]);
    c.line("#3f7fc4", [[400, 200], [470, 150]]);
    c.words("HE BOUGHT THE DIP", 512, 920, 112, RED);
  },
  sun(c: Crayon) {
    c.circle("#f0b429", 512, 512, 190, 26);
    c.fill("#f7cf4d", 390, 400, 230, 220);
    for (let i = 0; i < 12; i++) {
      const [x, y] = [Math.cos(i * 0.524), Math.sin(i * 0.524)];
      c.line("#f0912c", [[512 + x * 250, 512 + y * 250], [512 + x * 370, 512 + y * 370]], 22);
    }
  },
  monster(c: Crayon) {
    c.line(PURPLE, [[260, 760], [240, 460], [330, 280], [512, 210], [690, 290], [780, 470], [760, 760], [680, 690], [600, 770], [512, 700], [420, 770], [340, 690], [260, 760]], 24);
    for (const x of [410, 600]) {
      c.circle(INK, x, 430, 60, 14);
      c.circle(INK, x + 14, 440, 14, 18);
    }
    c.line(RED, [[380, 570], [440, 620], [512, 630], [590, 615], [640, 565]], 18);
    c.words("LIVES HERE. IS NICE", 512, 950, 108, GREEN);
  },
  robot(c: Crayon) {
    c.line(INK, [[330, 200], [690, 200], [690, 460], [330, 460], [330, 200]]);
    c.line(INK, [[270, 500], [750, 500], [750, 800], [270, 800], [270, 500]]);
    for (const x of [430, 590]) c.circle(BLUE, x, 310, 38);
    c.line(RED, [[430, 400], [590, 400]]);
    c.line(INK, [[512, 200], [512, 110]]);
    c.circle(RED, 512, 90, 22);
    c.circle(YELLOW, 512, 640, 80);
    c.words("DOES WHAT IT SAYS", 512, 945, 114, BLUE);
  },
  wizard(c: Crayon) {
    c.line(BLUE, [[330, 420], [540, 70], [690, 420], [330, 420]], 22);
    c.fill("#5f86c4", 440, 300, 170, 110);
    c.circle(YELLOW, 520, 290, 26);
    c.circle(INK, 510, 480, 80, 14);
    c.fill("#eee8dc", 440, 550, 140, 190);
    c.line(BLUE, [[400, 560], [300, 830], [730, 830], [620, 560]], 22);
    c.line("#8a5a2c", [[770, 850], [800, 360]], 22);
    c.circle(YELLOW, 803, 320, 34, 24);
    for (const x of [480, 545]) c.circle(INK, x, 470, 6, 11);
    c.words("MAGIC INTERNET MONEY", 512, 960, 102, RED);
  },
  bearNo(c: Crayon) {
    c.line(INK, [[40, 700], [980, 700]]);
    for (const [i, color] of [RED, GREEN, YELLOW, BLUE].entries()) {
      c.person(color, 420 + i * 150, 350, 0.95);
      c.line(INK, [[395 + i * 150, 365], [420 + i * 150, 385], [445 + i * 150, 362]], 9);
    }
    c.bear("#8a5a34", 170, 460, 0.85);
    c.words("BEAR SAID", 512, 830, 120, INK);
    c.words("NO THANK YOU", 512, 960, 120, INK);
  },
  bearBlanket(c: Crayon) {
    c.fill("#6f86b8", 190, 560, 640, 230, 34);
    c.bear("#8a5a34", 400, 340, 0.95);
    for (const [x, color] of [[640, RED], [780, GREEN]] as const) c.circle(color, x, 470, 52);
    c.fill("#8ea2cf", 200, 580, 620, 200, 30);
    c.words("BEAR IS SHARING", 512, 880, 108, INK);
    c.words("HIS BLANKET", 512, 985, 108, INK);
  },
  nearlyReady(c: Crayon) {
    c.bear(INK, 320, 330, 1.1);
    c.bear("#b9b3ac", 720, 330, 1.1);
    c.line(INK, [[420, 520], [530, 560], [640, 520]], 26);
    c.words("NEARLY READY", 512, 940, 140, BLUE);
  },
  panda(c: Crayon) {
    c.bear("#e6e0d6", 512, 400, 1.7, INK);
    c.circle(INK, 512, 495, 20, 14);
    c.words("OH", 512, 985, 130, BLUE);
  },
  dinner(c: Crayon) {
    c.line("#7a4b2a", [[120, 640], [900, 640], [830, 820]], 26);
    c.line("#7a4b2a", [[190, 820], [120, 640]], 26);
    for (const [x, color, to] of [[190, RED, 440], [350, GREEN, 460], [690, YELLOW, 570], [850, PURPLE, 590]] as const) {
      c.circle(color, x, 400, 50);
      c.line(color, [[x, 455], [x, 620]]);
      c.line(color, [[x, 520], [to, 470]]);
    }
    c.circle(BLUE, 520, 330, 56);
    c.line(BLUE, [[520, 390], [520, 620]]);
    c.line(INK, [[470, 600], [480, 560], [560, 560], [600, 535]], 16);
    c.words("SHOULD WE BUY SOME?", 512, 955, 108, INK);
  },
  sitStill(c: Crayon) {
    for (const [i, color] of [RED, GREEN, BLUE, YELLOW].entries()) c.person(color, 170 + i * 220, 330, 0.95);
    c.line(INK, [[540, 260], [700, 420], [530, 480], [710, 560], [540, 640], [690, 300], [560, 420]], 26);
    c.words("EVERYBODY SIT STILL", 512, 930, 112, INK);
  },
  mole(c: Crayon) {
    moleAtDesk(c, "#7fb0d8");
  },
  moleLater(c: Crayon) {
    moleAtDesk(c, "#e08a6a");
  },
  needRailway(c: Crayon) {
    c.words("DO YOU NEED", 512, 120, 100, INK);
    c.words("A RAILWAY?", 512, 220, 100, INK);
    c.circle(BLUE, 512, 400, 60);
    c.words("?", 512, 440, 110, BLUE);
    for (const [x, y] of [[150, 620], [380, 700], [640, 700]] as const) {
      c.line(INK, [[512, 470], [x, y - 90]], 13);
      c.line(RED, [[x - 110, y - 80], [x + 110, y - 80], [x + 110, y + 40], [x - 110, y + 40], [x - 110, y - 80]], 12);
      c.words("A LIST", x, y + 10, 70, RED);
    }
    c.line(GREEN, [[560, 440], [800, 520], [700, 610], [900, 780], [870, 760], [900, 780], [915, 740]], 20);
    c.words("YES", 880, 900, 130, GREEN);
  },
  /** The front of a bank, for a cardboard box to pretend with. */
  front(c: Crayon) {
    c.line(INK, [[40, 330], [512, 60], [984, 330], [40, 330]], 20);
    c.words("VERY REAL EXCHANGE", 512, 300, 92, INK);
    for (const x of [110, 300, 660, 850]) {
      c.line(INK, [[x, 350], [x, 930]], 16);
      c.line(INK, [[x + 70, 350], [x + 70, 930]], 16);
    }
    c.line(INK, [[430, 940], [430, 560], [590, 560], [590, 940]], 18);
    c.circle(YELLOW, 560, 760, 14);
    c.words("SHUT", 510, 730, 70, RED);
    c.line(INK, [[20, 950], [1004, 950]], 20);
  },
} satisfies Record<string, (c: Crayon) => void>;
export type Drawing = keyof typeof DRAWINGS;

function moleAtDesk(c: Crayon, curtains: string): void {
  for (const x of [250, 640]) c.fill(curtains, x, 120, 120, 280, 26);
  c.line(INK, [[230, 110], [780, 110]]);
  c.circle("#5a4a48", 512, 470, 90, 22);
  c.fill("#6d5b58", 445, 410, 120, 130);
  c.circle(PINK, 512, 500, 18, 18);
  for (const x of [480, 545]) c.circle("#fff", x, 455, 10, 8);
  c.line("#7a4b2a", [[180, 640], [850, 640]], 30);
  c.line(INK, [[640, 620], [640, 480], [820, 480], [820, 620]], 16);
  c.words("99%", 730, 580, 80, GREEN);
  c.words("NEARLY THERE", 512, 900, 130, BLUE);
}
const PINK = "#f0a0a8";

const PRINTS = {
  up: ["THIS WAY UP", "(PLEASE)"],
  fragile: ["FRAGILE:", "YIELD"],
  leverage: ["HANDLE WITH", "LEVERAGE"],
  trust: ["TRUST ME BRO", "LOGISTICS"],
  safu: ["FUNDS ARE SAFU", "(EMPTY)"],
  shake: ["DO NOT SHAKE", "THE MARKET"],
  vibes: ["CONTENTS:", "VIBES. 1 KG"],
  batteries: ["VALUE", "NOT INCLUDED"],
  codeIsLaw: ["CODE IS LAW", "(TERMS APPLY)"],
  openSlowly: ["OPEN SLOWLY", "NOBODY'S CHASING"],
  sourceFrog: ["SOURCE:", "A FROG"],
  toastMachine: ["TWO WEEKS", "(2012)"],
} satisfies Record<string, [string, string]>;

export const BOOK_TITLES = [
  "GOODNIGHT, LIQUIDITY", "THE LITTLE NODE THAT COULD", "ARE YOU MY VALIDATOR?",
  "CYPHERPUNKS WRITE CODE (BEDTIME NOW)", "CARD SWAPS (ALSO COINS)", "FORTY PAGES, NO SHOP YET", "TWO HAMSTERS PLAY SHOP", "WHO HAS THE KEYS TO THE BRIDGE?",
  "WHO DREW ON THE MONEY?", "1,000 GOLD STARS: A MYSTERY", "ONE ALARM CLOCK, FOUR DOORS", "WILL IT RAIN? YES. NO.", "MY FIRST TREASURY BILL",
] as const;

interface CardText {
  lines: readonly string[];
  small?: string;
  paper?: string;
  ink?: string;
  /** How many times somebody has underlined it. */
  underlined?: number;
  ticked?: boolean;
  /** Two words in crayon, right across it, from somebody who knows better. */
  crossedOut?: string;
}
const [KRAFT, BRASS, BLUSH, SKY] = ["#e2c08a", "#c9a24e", "#ffdcd8", "#dcecfb"];
/** Notices somebody has put up. Each belongs in one hall: see `PLANTED` in looks.ts. */
const CARDS = {
  niceIdea: { lines: ["NICE IDEA.", "WON'T WORK."], small: "love, Grandad" },
  fiveEach: { lines: ["FREE.", "FIVE EACH."], small: "hats don't count", paper: SKY },
  pizza: { lines: ["2 PIZZAS", "10,000 COINS"], small: "is that too low?", paper: KRAFT },
  dearAll: { lines: ["DEAR ALL.", "THE RULES SAID", "I COULD."], small: "yours, a member" },
  marbles: { lines: ["ANY MEMBER", "MAY TAKE THEIR", "MARBLES OUT"], small: "ONCE!!", paper: KRAFT },
  realOne: { lines: ["THE REAL ONE", "IS HERE"], paper: SKY },
  lemonade: { lines: ["LEMONADE", "CHAIN"], small: "was £1, now £3", paper: "#fff09a" },
  hodl: { lines: ["HODL"], small: "it's spelled wrong. he KNOWS", paper: BLUSH },
  emptyBox: { lines: ["THIS BOX", "IS EMPTY"], small: "please queue", paper: KRAFT },
  sorryYam: { lines: ["SORRY", "EVERYONE"], small: "it was only meant to be a yam" },
  moreFish: { lines: ["SAME AS", "OPPOSITE.", "MORE FISH."], paper: SKY },
  keysMinded: { lines: ["KEYS MINDED,", "FREE."], small: "WITH THANKS", paper: BRASS },
  notTheSame: { lines: ["NOT THE SAME."], small: "(it is quite similar)" },
  sorryLights: { lines: ["SORRY ABOUT", "THE LIGHTS"], small: "it does show demand", paper: BLUSH },
  somebodysUp: { lines: ["SOMEBODY'S UP.", "COME AND SIT."], paper: "#ffd873" },
  byHand: { lines: ["BY HAND.", "0.67 A DAY"], paper: KRAFT },
  soon: { lines: ["SOON"], small: "(every page says it)" },
  fine: { lines: ["EVERYTHING", "IS FINE"], underlined: 1 },
  finer: { lines: ["EVERYTHING", "IS FINE"], underlined: 2 },
  finest: { lines: ["EVERYTHING", "IS FINE"], underlined: 3 },
  frog: { lines: ["AMOUNT:", "FROG"], small: "paid, with thanks", paper: "#d9efc4" },
  refunds: { lines: ["ALWAYS OPEN"], small: "refunds: Monday" },
  steady: { lines: ["STEADY"], small: "(ISH)", paper: KRAFT },
  outLoud: { lines: ["PLEASE DO NOT", "SAY YOUR PLAN", "OUT LOUD"] },
  outLoudTicked: { lines: ["PLEASE DO NOT", "SAY YOUR PLAN", "OUT LOUD"], ticked: true },
  needDoor: { lines: ["I NEED", "A DOOR."] },
  robbedThroughIt: { lines: ["I WAS ROBBED", "THROUGH IT."] },
  tapGently: { lines: ["FEAR   GREED"], small: "tap gently. it might be stuck", paper: BRASS },
  allFine: { lines: ["ALL LOCKS ARE FINE.", "PLEASE CHANGE", "ALL LOCKS."], paper: BLUSH },
  weldIt: { lines: ["WELD IT"], paper: KRAFT },
  leaveIt: { lines: ["LEAVE IT"], paper: KRAFT },
  bornIn2009: { lines: ["BORN 2009"], small: "sleeps ten minutes at a time", paper: BLUSH },
  withADog: { lines: ["LIKE BITCOIN,", "BUT WITH A DOG"], paper: "#ffe7a8" },
  land: { lines: ["LAND."], small: "bring your own sea", paper: "#d9efc4" },
  nothingToDo: { lines: ["NOTHING", "TO DO."], small: "nobody needs your words", paper: BLUSH },
  oneInOneOut: { lines: ["ONE IN,", "ONE OUT"], small: "later somebody made it a law", paper: SKY },
  nicerBox: { lines: ["SAME COIN.", "NICER BOX."], paper: "#ffe7a8" },
  perCrumb: { lines: ["ROBOTS:", "PAY PER CRUMB"], paper: SKY },
  nearlyAlways: { lines: ["OPEN", "NEARLY ALWAYS"], small: "shut for tea" },
  bringYourWords: { lines: ["NEW LOCKS!", "BRING YOUR WORDS."], crossedOut: "NO. NEVER.", paper: SKY },
  bitADay: { lines: ["A BIT A DAY"], paper: KRAFT },
} satisfies Record<string, CardText>;

/** Everything else, by the size of its place in the picture, in units of 128 pixels. */
const STICKERS = {
  plaster: { size: [3, 1], draw: (g) => plaster(g, "#e9b48f", "#f5d3b8") },
  bluePlaster: { size: [3, 1], draw: (g) => plaster(g, "#5f95cf", "#a9cbee") },
  tape: { size: [4, 1], draw: tape },
  paper: { size: [2, 2], draw: (g) => sheet(g, "#f6eedb", false) },
  ruled: { size: [2, 2], draw: (g) => sheet(g, "#f8f5ea", true) },
  crack: { size: [3, 3], draw: crack },
  scuff: { size: [3, 2], draw: scuff },
  crumbs: { size: [2, 2], draw: crumbs },
  ring: { size: [2, 2], draw: ring },
  paws: { size: [4, 2], draw: paws },
  star: { size: [1, 1], draw: goldStar },
  freshToday: { size: [2, 1], draw: (g) => priceTag(g, "FRESH TODAY", "(today only)", "#f2d23c") },
  madeByAMachine: { size: [2, 1], draw: (g) => priceTag(g, "MADE BY A MACHINE", "(it's sweet)", "#f5a878") },
  sale: { size: [2, 1], draw: (g) => priceTag(g, "2 FOR 1", "(it is 1)", "#8fd6b0") },
  shut: { size: [3, 2], draw: (g) => notice(g, "BACK IN", "5 MINUTES", "since Friday") },
  wetPaint: { size: [3, 2], draw: (g) => notice(g, "WET", "PAINT", "do not lick") },
  arrow: { size: [3, 1], draw: (g) => new Crayon(g, "arrow").line(RED, [[30, 66], [330, 62], [270, 24], [335, 62], [280, 106]], 15) },
  tally: { size: [3, 1], draw: tally },
  wagmi: { size: [6, 2], draw: stencil },
  wagmiByHand: { size: [6, 2], draw: manyHands },
  screwHoles: { size: [4, 3], draw: screwHoles },
} satisfies Record<string, { size: readonly [number, number]; draw: (g: CanvasRenderingContext2D) => void }>;
export type Decal = Drawing | keyof typeof PRINTS | keyof typeof CARDS | keyof typeof STICKERS | `title${number}`;

/** Where in the picture something is: left, bottom, width, height, from 0 to 1. */
export type Cell = readonly [number, number, number, number];
const UNIT = 128;
const [COLUMNS, ROWS] = [32, 32];
interface Print {
  /** In units. */
  size: readonly [width: number, height: number];
  draw: (g: CanvasRenderingContext2D) => void;
}
const ALL = new Map<Decal, Print>([
  ...Object.entries(DRAWINGS).map(([name, draw]): [Decal, Print] => [
    name as Drawing,
    {
      size: [3, 3],
      draw: (g) => {
        g.scale(0.375, 0.375);
        draw(new Crayon(g, name));
      },
    },
  ]),
  ...Object.entries(PRINTS).map(([name, lines]): [Decal, Print] => [name as keyof typeof PRINTS, { size: [4, 2], draw: (g) => boxPrint(g, lines) }]),
  ...Object.entries(CARDS).map(([name, text]): [Decal, Print] => [name as keyof typeof CARDS, { size: [4, 3], draw: (g) => card(g, text) }]),
  ...BOOK_TITLES.map((title, i): [Decal, Print] => [`title${i}`, { size: [8, 1], draw: (g) => bookTitle(g, title) }]),
  ...Object.entries(STICKERS).map(([name, sticker]): [Decal, Print] => [name as keyof typeof STICKERS, sticker as Print]),
]);
/** Each in the first place it fits, in units from the top left. The tallest go first, or the picture would need more room. */
const places = ((): Map<Decal, readonly [x: number, y: number]> => {
  const taken = Array.from({ length: ROWS }, () => new Array<boolean>(COLUMNS).fill(false));
  const placeFor = ([width, height]: Print["size"]): readonly [number, number] => {
    for (let y = 0; y <= ROWS - height; y++) {
      for (let x = 0; x <= COLUMNS - width; x++) {
        const rows = taken.slice(y, y + height);
        if (rows.some((row) => row.slice(x, x + width).includes(true))) continue;
        for (const row of rows) row.fill(true, x, x + width);
        return [x, y];
      }
    }
    throw new Error("There is no room left in the picture of prints. Give it more ROWS.");
  };
  return new Map([...ALL].sort(([, a], [, b]) => b.size[1] - a.size[1]).map(([name, { size }]) => [name, placeFor(size)]));
})();
export function decalCell(decal: Decal): Cell {
  const [[x, y], { size }] = [places.get(decal)!, ALL.get(decal)!];
  return [x / COLUMNS, 1 - (y + size[1]) / ROWS, size[0] / COLUMNS, size[1] / ROWS];
}
/** Width over height. */
export function decalShape(decal: Decal): number {
  const { size } = ALL.get(decal)!;
  return size[0] / size[1];
}

let decals: THREE.CanvasTexture | null = null;
export function decalAtlas(): THREE.CanvasTexture {
  if (decals) return decals;
  const canvas = document.createElement("canvas");
  canvas.width = COLUMNS * UNIT;
  canvas.height = ROWS * UNIT;
  const g = canvas.getContext("2d")!;
  for (const [name, { size, draw }] of ALL) {
    const [x, y] = places.get(name)!;
    g.save();
    g.translate(x * UNIT, y * UNIT);
    g.beginPath();
    g.rect(0, 0, size[0] * UNIT, size[1] * UNIT);
    g.clip();
    draw(g);
    g.restore();
  }
  decals = canvasTexture(canvas);
  return decals;
}

function boxPrint(g: CanvasRenderingContext2D, lines: readonly string[]): void {
  g.fillStyle = "#4a2a16";
  g.textAlign = "center";
  g.textBaseline = "middle";
  for (const x of [48, 464]) {
    g.beginPath();
    for (const [px, py] of [[0, 50], [30, 100], [12, 100], [12, 180], [-12, 180], [-12, 100], [-30, 100]] as const) g.lineTo(x + px, py);
    g.fill();
    g.fillRect(x - 34, 192, 68, 8);
  }
  for (const [i, line] of lines.entries()) {
    g.font = `600 ${i ? 58 : 62}px ${FONTS.sign}`;
    g.fillText(line, 256, 92 + i * 66, 330);
  }
}
function card(g: CanvasRenderingContext2D, { lines, small, paper = "#fbf1dc", ink = INK, underlined = 0, ticked = false, crossedOut }: CardText): void {
  sheetOf(g, 512, 384, paper);
  const [top, bottom] = [30, crossedOut ? 256 : small ? 292 : 354];
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = ink;
  const pitch = Math.min(130, (bottom - top) / lines.length);
  const first = (top + bottom - pitch * (lines.length - 1)) / 2;
  let widest = 0;
  for (const [i, line] of lines.entries()) {
    g.font = `400 ${pitch * 0.92}px ${FONTS.hand}`;
    g.fillText(line, 256, first + i * pitch, 460);
    widest = Math.min(460, g.measureText(line).width);
  }
  g.strokeStyle = RED;
  g.lineWidth = 7;
  for (let i = 0; i < underlined; i++) {
    g.beginPath();
    g.moveTo(256 - widest / 2, first + pitch * (lines.length - 0.5) + 4 + i * 15);
    g.lineTo(256 + widest / 2, first + pitch * (lines.length - 0.5) - 3 + i * 15);
    g.stroke();
  }
  if (ticked) new Crayon(g, "tick").line(GREEN, [[390, 300], [420, 345], [490, 230]], 18);
  if (crossedOut) {
    const crayon = new Crayon(g, "crossed out");
    crayon.line("#e8806f", [[40, 70], [470, 240]], 17);
    crayon.line("#e8806f", [[470, 70], [40, 240]], 17);
    // On paper of its own, or nobody could read either.
    g.fillStyle = "#fff6e4";
    g.beginPath();
    g.roundRect(56, 262, 400, 104, 26);
    g.fill();
    crayon.words(crossedOut, 256, 344, 96, RED);
  }
  if (!small) return;
  g.fillStyle = "#5a2a20";
  g.font = `400 56px ${FONTS.hand}`;
  g.fillText(small, 256, 334, 460);
}
/** Sprayed on a sheet through a plate, so its letters have bridges. */
function stencil(g: CanvasRenderingContext2D): void {
  const paper = "#fbf1dc";
  sheetOf(g, 768, 256, paper);
  g.fillStyle = "#2f7fd0";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = `600 250px ${FONTS.sign}`;
  g.fillText("WAGMI", 384, 136, 740);
  g.fillStyle = paper;
  for (let x = 60; x < 740; x += 74) g.fillRect(x, 0, 9, 256);
}
function manyHands(g: CanvasRenderingContext2D): void {
  const crayon = new Crayon(g, "hands");
  const words = ["we're", "all", "going", "to", "make", "it"];
  const chalks = ["#ffb3a6", "#bfe0ff", "#c6efc0", "#fff0a8", "#ffd2a0", "#fff6e4"];
  for (const [i, word] of words.entries()) crayon.words(word, [150, 380, 590, 140, 350, 580][i]!, i < 3 ? 105 : 220, 118, chalks[i]!);
}
function screwHoles(g: CanvasRenderingContext2D): void {
  for (const [x, y] of [[70, 80], [442, 80], [70, 304], [442, 304]] as const) {
    g.fillStyle = "#20140d";
    g.beginPath();
    g.arc(x, y, 15, 0, 7);
    g.fill();
  }
  // Paint that hasn't seen the sun since.
  g.strokeStyle = "rgba(255,244,220,.55)";
  g.lineWidth = 9;
  g.strokeRect(34, 44, 444, 296);
}
function bookTitle(g: CanvasRenderingContext2D, title: string): void {
  g.fillStyle = "#f7e6bd";
  for (const x of [28, 42, 976, 990]) g.fillRect(x, 0, 6, 128);
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = "700 66px Georgia, 'DejaVu Serif', serif";
  g.fillText(title, 512, 68, 880);
}
function plaster(g: CanvasRenderingContext2D, skin: string, pad: string): void {
  g.fillStyle = skin;
  g.beginPath();
  g.roundRect(6, 14, 372, 100, 48);
  g.fill();
  g.fillStyle = pad;
  g.fillRect(140, 20, 104, 88);
  g.fillStyle = "rgba(80,40,30,.35)";
  for (let x = 30; x < 360; x += 22) for (const y of [36, 64, 92]) if (x < 128 || x > 252) g.fillRect(x, y, 5, 5);
}
function tape(g: CanvasRenderingContext2D): void {
  const random = new Random("tape");
  g.fillStyle = "#dcb975";
  g.beginPath();
  for (let i = 0; i <= 16; i++) g.lineTo(6 + random.range(0, 14), 6 + (i / 16) * 116);
  for (let i = 16; i >= 0; i--) g.lineTo(506 - random.range(0, 14), 6 + (i / 16) * 116);
  g.fill();
  for (let i = 0; i < 26; i++) {
    g.strokeStyle = `rgba(${random.chance(0.5) ? "255,240,205" : "150,105,50"},${random.range(0.1, 0.4)})`;
    g.lineWidth = random.range(1, 5);
    const y = random.range(12, 116);
    g.beginPath();
    g.moveTo(22, y);
    g.lineTo(490, y + random.range(-8, 8));
    g.stroke();
  }
}
function sheet(g: CanvasRenderingContext2D, color: string, ruled: boolean): void {
  g.fillStyle = color;
  g.fillRect(4, 4, 248, 248);
  if (!ruled) return;
  g.fillStyle = "#a9c3de";
  for (let y = 44; y < 250; y += 20) g.fillRect(4, y, 248, 2);
  g.fillStyle = "#e39a94";
  g.fillRect(44, 4, 2, 248);
}
function crack(g: CanvasRenderingContext2D): void {
  const random = new Random("crack");
  g.strokeStyle = "#8a5a6a";
  const branch = (x: number, y: number, angle: number, length: number, width: number) => {
    g.lineWidth = width;
    g.beginPath();
    g.moveTo(x, y);
    for (let i = 0; i < 5; i++) {
      angle += random.range(-0.6, 0.6);
      x += (Math.cos(angle) * length) / 5;
      y += (Math.sin(angle) * length) / 5;
      g.lineTo(x, y);
    }
    g.stroke();
    if (width > 4) for (const side of [-0.7, 0.7]) branch(x, y, angle + side, length * 0.62, width * 0.62);
  };
  for (const angle of [0.3, 2.2, 4.1]) branch(192, 192, angle, 96, 9);
}
function scuff(g: CanvasRenderingContext2D): void {
  const random = new Random("scuff");
  g.strokeStyle = "#e0b987";
  for (let i = 0; i < 24; i++) {
    g.lineWidth = random.range(3, 11);
    const [x, y] = [random.range(40, 260), random.range(30, 220)];
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + random.range(30, 110), y - random.range(6, 32));
    g.stroke();
  }
}
function crumbs(g: CanvasRenderingContext2D): void {
  const random = new Random("crumbs");
  for (let i = 0; i < 90; i++) {
    g.fillStyle = random.pick(["#c98f4e", "#e2b274", "#8a5a2c", "#d9a45f"]);
    const spread = random.next() ** 0.6 * 116;
    const angle = random.range(0, 6.3);
    g.beginPath();
    g.ellipse(128 + Math.cos(angle) * spread, 128 + Math.sin(angle) * spread, random.range(2, 9), random.range(2, 6), angle, 0, 7);
    g.fill();
  }
}
function ring(g: CanvasRenderingContext2D): void {
  g.strokeStyle = "#8a6238";
  for (const [r, width] of [[104, 12], [96, 5]] as const) {
    g.lineWidth = width;
    g.beginPath();
    g.arc(128, 128, r, 0.4, 5.9);
    g.stroke();
  }
}
function paws(g: CanvasRenderingContext2D): void {
  g.fillStyle = "#6b4630";
  for (const [i, x] of [50, 170, 290, 410].entries()) {
    const y = i % 2 ? 80 : 180;
    g.beginPath();
    g.ellipse(x, y, 22, 26, Math.PI / 2, 0, 7);
    g.fill();
    for (const angle of [-0.75, -0.25, 0.25, 0.75]) {
      g.beginPath();
      g.arc(x + Math.cos(angle) * 40, y + Math.sin(angle) * 40, 10, 0, 7);
      g.fill();
    }
  }
}
function goldStar(g: CanvasRenderingContext2D): void {
  g.fillStyle = "#f2b92c";
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const angle = (i / 10) * Math.PI * 2 - Math.PI / 2;
    const r = i % 2 ? 26 : 58;
    g.lineTo(64 + Math.cos(angle) * r, 66 + Math.sin(angle) * r);
  }
  g.fill();
}
function priceTag(g: CanvasRenderingContext2D, line: string, small: string, color: string): void {
  g.fillStyle = color;
  g.beginPath();
  g.roundRect(6, 6, 244, 116, 18);
  g.fill();
  g.fillStyle = "#3a2417";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = `400 50px ${FONTS.hand}`;
  g.fillText(line, 128, 46, 220);
  g.font = `400 40px ${FONTS.hand}`;
  g.fillText(small, 128, 92, 220);
}
function notice(g: CanvasRenderingContext2D, first: string, second: string, small: string): void {
  sheetOf(g, 384, 256, "#fbf1dc");
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = RED;
  g.font = `400 88px ${FONTS.hand}`;
  g.fillText(first, 192, 62, 340);
  g.fillText(second, 192, 136, 340);
  g.fillStyle = INK;
  g.font = `400 52px ${FONTS.hand}`;
  g.fillText(small, 192, 212, 340);
}
function sheetOf(g: CanvasRenderingContext2D, width: number, height: number, color: string): void {
  g.fillStyle = color;
  g.fillRect(4, 4, width - 8, height - 8);
}
function tally(g: CanvasRenderingContext2D): void {
  const crayon = new Crayon(g, "tally");
  for (const x of [40, 210]) {
    for (let i = 0; i < 4; i++) crayon.line(INK, [[x + i * 30, 24], [x + i * 30 + 4, 104]], 10);
    crayon.line(INK, [[x - 18, 92], [x + 112, 34]], 10);
  }
}
