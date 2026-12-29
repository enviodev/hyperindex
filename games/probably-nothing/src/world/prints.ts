import * as THREE from "three";
import { Random } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";

// Everything that is drawn, printed or stuck on, by hand or by whoever
// printed the boxes that all this is made of. All of it is one picture, so all of it is one draw call.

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
  /** From the side, looking left. `x` is the middle of it and `y` that of its body. */
  duck(color: string, x: number, y: number, s: number): void {
    this.fill(color, x - 62 * s, y - 30 * s, 130 * s, 70 * s, 20 * s);
    this.line(color, [[-115, -10], [-40, -50], [50, -50], [150, -105], [125, 40], [60, 95], [-50, 95], [-105, 50], [-115, -10]].map(([dx, dy]) => [x + dx! * s, y + dy! * s]), 20 * s);
    this.circle(color, x - 62 * s, y - 115 * s, 62 * s, 20 * s);
    this.line("#ef8b2c", [[-120, -132], [-185, -108], [-122, -88], [-120, -132]].map(([dx, dy]) => [x + dx! * s, y + dy! * s]), 20 * s);
    this.circle(INK, x - 80 * s, y - 128 * s, 7 * s, 12 * s);
    for (const dx of [-25, 40]) this.line("#ef8b2c", [[x + dx * s, y + 100 * s], [x + dx * s, y + 165 * s], [x + (dx - 45) * s, y + 170 * s]], 17 * s);
  }
}
const INK = "#3d3a44";
const [RED, BLUE, GREEN, YELLOW, PURPLE] = ["#d13b2f", "#2f5fa8", "#3a9a55", "#e6b422", "#6b5bb5"] as const;

/** What there is to understand about money. Each on a sheet 1024 wide and high. */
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
    c.duck(BLUE, 210, 560, 1.15);
    c.duck(RED, 530, 590, 1);
    c.duck(GREEN, 800, 660, 0.7);
    c.fill("#7cb84a", 90, 790, 830, 40);
    c.words("MUM DAD ME", 510, 955, 128, INK);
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
    c.words("HE ATE IT ALL", 512, 920, 112, RED);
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
  },
  /** Up, up, up. */
  chart(c: Crayon) {
    c.line(INK, [[140, 130], [140, 790], [900, 790]], 16);
    c.line(GREEN, [[160, 740], [300, 610], [380, 660], [520, 430], [600, 480], [760, 190]], 24);
    c.line(RED, [[760, 190], [800, 150], [812, 760]], 24);
    c.words("IT WAS GOING UP", 512, 930, 112, INK);
  },
  piggy(c: Crayon) {
    c.fill("#f5b0b8", 280, 400, 420, 270);
    c.circle("#e0788a", 490, 530, 250, 20);
    c.circle("#e0788a", 730, 540, 62, 18);
    for (const x of [712, 748]) c.circle(INK, x, 540, 6, 12);
    c.circle(INK, 640, 460, 10, 14);
    for (const x of [350, 440, 560, 640]) c.line("#e0788a", [[x, 740], [x, 830]], 30);
    c.line(INK, [[430, 300], [550, 296]], 18);
    c.circle(YELLOW, 490, 180, 62);
    c.words("NEEDS A PASSWORD", 512, 950, 104, BLUE);
  },
  snowman(c: Crayon) {
    c.circle("#7fb1e0", 512, 610, 190, 20);
    c.circle("#7fb1e0", 512, 330, 125, 20);
    for (const x of [470, 554]) c.circle(INK, x, 300, 8, 14);
    c.line("#ef8b2c", [[512, 340], [620, 362], [512, 372]], 16);
    c.fill("#8a5a34", 440, 520, 150, 100);
    c.words("COLD WALLET", 512, 930, 128, BLUE);
  },
  umbrella(c: Crayon) {
    c.fill("#d9574a", 250, 330, 520, 110);
    c.line(RED, [[190, 450], [270, 290], [512, 190], [750, 290], [830, 450], [190, 450]], 20);
    c.line(INK, [[512, 190], [512, 720], [570, 770], [620, 710]], 18);
    c.circle(YELLOW, 850, 140, 62, 20);
    c.words("GOOD WEATHER ONLY", 512, 900, 100, PURPLE);
  },
  bubble(c: Crayon) {
    c.circle("#7fb1e0", 512, 400, 290, 18);
    c.line("#cfe3f5", [[350, 290], [400, 220], [470, 180]], 26);
    c.line(INK, [[690, 700], [640, 610]], 14);
    c.words("NOT A BUBBLE", 512, 900, 122, RED);
  },
  bridge(c: Crayon) {
    c.line("#7a4b2a", [[60, 480], [280, 480], [280, 760]], 26);
    c.line("#7a4b2a", [[960, 480], [740, 480], [740, 760]], 26);
    c.line("#7a4b2a", [[330, 480], [430, 500]], 26);
    c.line(BLUE, [[60, 800], [200, 770], [340, 800], [480, 770], [620, 800], [760, 770], [960, 800]], 18);
    c.words("NEARLY A BRIDGE", 512, 930, 112, INK);
  },
  ghost(c: Crayon) {
    c.fill("#f2ecff", 340, 260, 340, 420);
    c.line(PURPLE, [[300, 760], [300, 380], [400, 210], [620, 210], [720, 380], [720, 760], [650, 690], [580, 760], [512, 690], [440, 760], [370, 690], [300, 760]], 20);
    for (const x of [430, 590]) c.circle(INK, x, 400, 26, 22);
    c.words("PRIVATE", 512, 150, 170, PURPLE);
    c.words("PERSON", 512, 940, 170, PURPLE);
  },
  cake(c: Crayon) {
    c.fill("#f5d9a8", 260, 480, 500, 230);
    c.line("#c98a5a", [[250, 480], [770, 480], [770, 720], [250, 720], [250, 480]], 20);
    c.line("#e0788a", [[250, 500], [330, 560], [420, 500], [512, 560], [600, 500], [690, 560], [770, 500]], 22);
    c.line(BLUE, [[512, 470], [512, 340]], 22);
    c.line("#ef8b2c", [[512, 320], [540, 270], [512, 210], [484, 270], [512, 320]], 14);
    c.words("CUT IN 1,000,000", 512, 900, 112, RED);
  },
  /** The front of a bank, for a cardboard box to pretend with. */
  front(c: Crayon) {
    c.line(INK, [[40, 330], [512, 60], [984, 330], [40, 330]], 20);
    c.words("VERY REAL SHOP", 512, 300, 92, INK);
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


/** Hung on the edge of a shelf: what it says, what it says in small, and on which paper. */
const PRICES = {
  freeForNow: ["0 DOLLARS", "(for now)", "#f2d23c"],
  newMoney: ["NEW MONEY", "slightly used", "#8fd6b0"],
  notPrinted: ["NOT PRINTED", "typed, one by one", "#f5a878"],
  everybodys: ["EVERYBODY'S", "please dust it", "#8fd6b0"],
  tieBreak: ["VOTE HERE", "(it's over)", "#f2d23c"],
  splitInTwo: ["SPLITS IN 2", "both are the real one", "#f5a878"],
  lastOne: ["LAST BALL", "ask the cat for the rest", "#f2d23c"],
  purrs: ["CAN PURR", "sound sold apart", "#f5a878"],
  cute: ["TOO CUTE", "to do the sums", "#8fd6b0"],
  freshToday: ["FRESH JAM", "(today only)", "#f2d23c"],
  madeByAMachine: ["MADE BY A MACHINE", "(it's sweet)", "#f5a878"],
  sale: ["2 FOR 1", "(they are 1)", "#8fd6b0"],
  wasOne: ["WAS $1, NOW $3", "because it's Tuesday", "#a9cbee"],
  sold: ["SOLD", "(to himself)", "#f2d23c"],
  justCopyIt: ["DON'T TOUCH", "just copy it", "#8fd6b0"],
  soon: ["SOON", "it said so last year", "#a9cbee"],
  nightWork: ["TIRED COMPUTER", "worked nights, wants sun", "#f5a878"],
  soldOut: ["SOLD OUT", "we never had any", "#f2d23c"],
  trustUs: ["TRUST US", "(please)", "#f5a878"],
  ninetyCents: ["ONE DOLLAR", "(ask me on Monday)", "#f2d23c"],
  monToFri: ["MON TO FRI", "like the money", "#8fd6b0"],
  payWithYou: ["FREE!", "you pay with you", "#f2d23c"],
  passItOn: ["SECRET", "(pass it on)", "#f5a878"],
  onTime: ["ON TIME", "nobody noticed", "#8fd6b0"],
  toyPhone: ["PAY BY PHONE", "(it's a toy one)", "#f2d23c"],
  penny: ["HALF A CENT", "robots pay by the crumb", "#a9cbee"],
  hurry: ["HURRY! HURRY!", "so it's a trick", "#f5a878"],
  sendOne: ["SEND 1, GET 2", "you get 0", "#f2d23c"],
  paid: ["PAID", "while you yawned", "#8fd6b0"],
  yours: ["NOT FOR SALE", "it's yours", "#f2d23c"],
  practice: ["PRACTICE", "costs nothing. good!", "#a9cbee"],
} satisfies Record<string, [string, string, string]>;
/** Pinned to a wall: two lines, and one in small. */
const NOTICES = {
  guess: ["GUESS", "HARDER", "(to the computer)"],
  comeIn: ["KEEP OUT.", "COME IN.", "(we're voting on it)"],
  meeting: ["MEETING", "ABOUT MEETINGS", "bring a chair"],
  manager: ["TALK TO THE", "MANAGER", "(he's a till)"],
  shut: ["BACK IN", "5 MINUTES", "since Friday"],
  cash: ["CASH ONLY", "NO CASH", "have a nice day"],
  noRunning: ["NO RUNNING", "ON THE BANK", "walk on it, calmly"],
  smile: ["SMILE!", "YOU'RE ON FILE", "page 61"],
  peeking: ["NO PEEKING", "WE DO THAT", "for you"],
  itsDead: ["DAYS SINCE", "\"IT'S DEAD\": 0", "new record!"],
  wetPaint: ["WET", "PAINT", "do not lick"],
  cheese: ["FREE CHEESE", "(IN A TRAP)", "the cheese is free"],
  pressOne: ["PRESS 1", "TO WAIT", "press 2 to wait more"],
  ownership: ["UNDER NEW", "OWNERSHIP", "yours"],
  knock: ["KNOCK KNOCK", "WHO'S THERE?", "everybody"],
} satisfies Record<string, [string, string, string]>;
const PRINTS = {
  up: ["THIS WAY UP", "(PLEASE)"],
  fragile: ["CAREFUL:", "CAKE"],
  leverage: ["CONTENTS:", "ONE SOCK"],
  trust: ["DO NOT ASK", "WHAT'S IN IT"],
  safu: ["FULL OF GOLD", "(EMPTY)"],
  shake: ["DO NOT SHAKE", "THE DUCK"],
  vibes: ["CONTENTS:", "1 KG OF AIR"],
  batteries: ["DUCK", "NOT INCLUDED"],
  lemons: ["LEMONS.", "PROBABLY"],
  spring: ["OPEN SLOWLY.", "OR DON'T"],
  sideways: ["THIS SIDE", "FELL OVER"],
  heavy: ["VERY HEAVY.", "IT'S DEBT"],
  boxes: ["BOXES,", "IN BOXES"],
  nobody: ["RETURN TO:", "NOBODY"],
  inside: ["PLEASE OPEN", "FROM INSIDE"],
  pyramid: ["NOT A PYRAMID.", "A BOX"],
  sourceFrog: ["IT'S TRUE.", "A FROG TOLD ME"],
} satisfies Record<string, [string, string]>;

export const BOOK_TITLES = [
  "GOODNIGHT, LEMON", "THE LITTLE YAM THAT COULD NOT STOP", "ARE YOU MY DUCK?",
  "BEDTIME, ROBOT", "THE DUCK WHO SAID NO", "FORTY PAGES, NO SHOP YET", "TWO HAMSTERS PLAY SHOP", "WHO HAS THE KEYS TO THE BRIDGE?",
  "WHO DREW ON THE MONEY?", "1,000 GOLD STARS: A MYSTERY", "ONE ALARM CLOCK, FOUR DOORS", "WILL IT RAIN? YES. NO.", "MY FIRST BIG BORING BOOK",
  "RICH BY THURSDAY", "POOR BY FRIDAY", "HOW TO BE EARLY, TEN YEARS LATE", "WHERE THE YIELD COMES FROM (BLANK)", "THE BANK THAT WAS A TENT", "ALL ABOUT CARPETS, AND WHAT TO PUT UNDER THEM", "COUNTING SHEEP, AND THEIR INTEREST",
] as const;

interface CardText {
  lines: readonly string[];
  small?: string;
  paper?: string;
  ink?: string;
  /** How many times somebody has underlined it. */
  underlined?: number;
}
const [KRAFT, BRASS, BLUSH, SKY] = ["#e2c08a", "#c9a24e", "#ffdcd8", "#dcecfb"];
/** Notices somebody has put up. Each belongs in one hall: see `planted` in looks.ts. */
const CARDS = {
  niceIdea: { lines: ["NICE IDEA.", "WON'T WORK."], small: "love, Grandad" },
  keysMinded: { lines: ["I'LL LOOK AFTER", "YOUR KEYS"], small: "free!", paper: BRASS },
  somebodysUp: { lines: ["SOMEBODY'S UP.", "COME AND SIT."], paper: "#ffd873" },
  fine: { lines: ["EVERYTHING", "IS FINE"], underlined: 1 },
  finest: { lines: ["STILL", "FINE"], underlined: 3 },
  refunds: { lines: ["ALWAYS OPEN"], small: "refunds: Monday" },
  steady: { lines: ["STANDS STILL"], small: "(nearly)", paper: KRAFT },
  allFine: { lines: ["ALL LOCKS ARE FINE.", "PLEASE CHANGE", "ALL LOCKS."], paper: BLUSH },
  oneInOneOut: { lines: ["ONE IN,", "ONE OUT"], paper: SKY },
  changedMyMind: { lines: ["FINE.", "IT WORKED."], small: "love, Grandad" },
  generousPigeon: { lines: ["EVER MET", "A GENEROUS", "PIGEON?"], paper: SKY },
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
  arrow: { size: [3, 1], draw: (g) => new Crayon(g, "arrow").line(RED, [[30, 66], [330, 62], [270, 24], [335, 62], [280, 106]], 15) },
  tally: { size: [3, 1], draw: tally },
} satisfies Record<string, { size: readonly [number, number]; draw: (g: CanvasRenderingContext2D) => void }>;
export type PriceSign = keyof typeof PRICES;
export type Decal = Drawing | keyof typeof PRINTS | keyof typeof CARDS | keyof typeof STICKERS | keyof typeof PRICES | keyof typeof NOTICES | `title${number}`;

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
  ...Object.entries(PRICES).map(([name, [line, small, color]]): [Decal, Print] => [name as keyof typeof PRICES, { size: [2, 1], draw: (g) => priceTag(g, line, small, color) }]),
  ...Object.entries(NOTICES).map(([name, [first, second, small]]): [Decal, Print] => [name as keyof typeof NOTICES, { size: [3, 2], draw: (g) => notice(g, first, second, small) }]),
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
const INK_ON_ITS_OWN: ReadonlySet<Decal> = new Set<Decal>(["crack", "scuff", "crumbs", "ring", "paws", "arrow", "tally", ...(Object.keys(DRAWINGS) as Drawing[]), ...(Object.keys(PRINTS) as (keyof typeof PRINTS)[]), ...BOOK_TITLES.map((_, i): Decal => `title${i}`)]);
/** It has no paper: without what it is on, it would hang in the air. */
export const isOnlyInk = (decal: Decal): boolean => INK_ON_ITS_OWN.has(decal);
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
function card(g: CanvasRenderingContext2D, { lines, small, paper = "#fbf1dc", ink = INK, underlined = 0 }: CardText): void {
  sheetOf(g, 512, 384, paper);
  const [top, bottom] = [30, small ? 292 : 354];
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
  if (!small) return;
  g.fillStyle = "#5a2a20";
  g.font = `400 56px ${FONTS.hand}`;
  g.fillText(small, 256, 334, 460);
}
function bookTitle(g: CanvasRenderingContext2D, title: string): void {
  g.fillStyle = "#f7e6bd";
  for (const x of [28, 42, 976, 990]) g.fillRect(x, 0, 6, 128);
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = "700 76px Georgia, 'DejaVu Serif', serif";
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
