import { type Color, type Point, Sheet } from "../collapse/wax.ts";

// What the painter of the cards takes from here: the things themselves, the way they look in the hand.

/** Round what is drawn, 9 wide, and plain to see. */
const solid = (edge: Color, width = 9) => ({ edge, width, press: 0.95, isLoose: false });

export function lemon(sheet: Sheet, x: number, y: number, size: number): void {
  sheet.shape([[x - size * 1.45, y + size * 0.1], [x - size * 1.05, y - size * 0.14], [x - size * 0.6, y - size * 0.66], [x, y - size * 0.84], [x + size * 0.6, y - size * 0.66], [x + size * 1.05, y - size * 0.14], [x + size * 1.45, y + size * 0.1], [x + size * 1.05, y + size * 0.3], [x + size * 0.6, y + size * 0.7], [x, y + size * 0.84], [x - size * 0.6, y + size * 0.7], [x - size * 1.05, y + size * 0.3]], "yellow", solid("orange", 6));
}
export function potato(sheet: Sheet, x: number, y: number, size: number): void {
  sheet.shape([[x - size, y], [x - size * 0.6, y - size * 0.5], [x + size * 0.4, y - size * 0.44], [x + size * 1.05, y - size * 0.05], [x + size * 0.5, y + size * 0.46], [x - size * 0.5, y + size * 0.5]], "purple", solid("charcoal", 6));
}
export function kitten(sheet: Sheet, x: number, foot: number, size: number, { fur, edge, stripes, belly }: { fur: Color; edge: Color; stripes: Color; belly: Color }): void {
  sheet.within(x, foot, size / 200, () => {
    sheet.line([[70, -24], [128, -22], [136, -64]], fur, 24, 1).line([[118, -46], [142, -50]], stripes, 9, 1);
    for (const side of [-1, 1]) sheet.sides([[side * 24, -272], [side * 60, -312], [side * 72, -232]], fur, { edge, width: 9, press: 1 });
    sheet.shape([[-92, -10], [-102, -80], [-84, -180], [-66, -250], [-32, -280], [32, -280], [66, -250], [84, -180], [102, -80], [92, -10], [0, 0]], fur, solid(edge));
    sheet.fill(Sheet.ring(0, -60, 42, 58), belly, { press: 1 });
    for (const [px, py] of [[-18, -262], [0, -258], [18, -262]] as const) sheet.line([[px, py - 12], [px * 0.9, py + 14]], stripes, 11, 1, 1);
    for (const side of [-1, 1]) {
      for (const y of [-148, -110, -72]) sheet.line([[side * 92, y], [side * 60, y + 9]], stripes, 13, 1, 1);
      for (const foot of [40, 82]) sheet.ball(side * foot, -8, 22, 15, fur, solid(edge, 7));
      sheet.ball(side * 50, -212, 32, 34, "white", solid(edge, 7)).ball(side * 47, -209, 17, 19, "orange", { edge: "orange", press: 1, width: 5, isLoose: false }).dot(side * 47, -209, 20).dot(side * 47 - 7, -217, 7, "white");
      for (const [tilt, up] of [[-6, -178], [6, -170]] as const) sheet.line([[side * 40, up], [side * 104, up + tilt]], "black", 3, 0.9, 1);
    }
    sheet.box(-13, -174, 12, 19, "white", { width: 4, press: 1 }).box(2, -174, 12, 19, "white", { width: 4, press: 1 });
    sheet.line([[-26, -178], [-12, -172], [0, -182], [12, -172], [26, -178]], "black", 6, 1, 0.8).dot(0, -190, 14, "cocoa");
  });
}
export const TABBY = { fur: "amber", edge: "brown", stripes: "brown", belly: "cream" } as const;
export const GREY = { fur: "grey", edge: "charcoal", stripes: "charcoal", belly: "silver" } as const;

/** Whole, pink and standing, and never only her head from the side: that would be their sign. */
export function unicorn(sheet: Sheet): void {
  const leg = (x: number) => {
    sheet.sides([[x - 24, -92], [x + 24, -92], [x + 25, -10], [x - 25, -10]], "rose", { edge: "magenta", press: 1, width: 9 });
    sheet.sides([[x - 25, -26], [x + 25, -26], [x + 28, 0], [x - 28, 0]], "magenta", { edge: "magenta", press: 1, width: 9 });
  };
  const wave = (points: readonly Point[]) => sheet.shape(points, "magenta", { edge: "magenta", press: 1, width: 10, isLoose: false, lean: 0.8 });
  for (const points of [[[112, -152], [168, -186], [204, -148], [192, -108], [168, -130], [128, -118]], [[150, -128], [204, -128], [216, -76], [188, -34], [180, -78], [146, -98]]] as const) wave(points);
  for (const x of [-34, 92]) leg(x);
  sheet.shape([[-66, -186], [-74, -118], [-48, -68], [40, -60], [110, -72], [138, -118], [120, -164], [60, -182], [10, -196]], "rose", solid("magenta"));
  for (const x of [-64, 60]) leg(x);
  sheet.fill([[-86, -110], [-40, -110], [-40, -84], [-86, -84]], "rose", { press: 1 }).fill([[38, -110], [82, -110], [82, -84], [38, -84]], "rose", { press: 1 });
  sheet.shape([[-34, -352], [-84, -346], [-116, -300], [-156, -258], [-172, -222], [-158, -190], [-118, -184], [-78, -190], [-20, -170], [30, -190], [44, -262], [20, -326]], "rose", solid("magenta"));
  sheet.fill([[-60, -196], [20, -200], [30, -140], [-60, -140]], "rose", { press: 1 });
  sheet.sides([[-88, -336], [-54, -350], [-130, -470]], "white", { edge: "tan", press: 1, width: 8 });
  for (const [x, y] of [[-88, -384], [-106, -422]] as const) sheet.line([[x - 14, y + 6], [x + 12, y - 8]], "tan", 7, 1, 0.8);
  sheet.sides([[-44, -344], [-20, -398], [4, -336]], "rose", { edge: "magenta", press: 1, width: 9 });
  for (const points of [
    [[-24, -360], [26, -372], [72, -340], [84, -290], [52, -306], [6, -318]],
    [[14, -318], [66, -316], [98, -274], [98, -228], [68, -250], [22, -268]],
    [[22, -268], [68, -258], [98, -214], [90, -168], [62, -196], [24, -216]],
    [[-34, -356], [-62, -364], [-88, -330], [-86, -292], [-60, -312], [-30, -322]],
  ] as const) wave(points);
  for (const way of [[[8, -318], [52, -306], [84, -288]], [[22, -266], [68, -250], [96, -226]]] as const) sheet.line(way, "rose", 9, 1);
  sheet.dot(-72, -262, 22).dot(-78, -269, 8, "white").dot(-150, -222, 9, "magenta").line([[-152, -200], [-132, -196], [-114, -202]], "magenta", 6, 1);
}

/** High, white and teal, with a thick sole, its toe to the right. Nothing on its side: a stripe or a tick would be somebody's. */
export function sneaker(sheet: Sheet, x: number, foot: number, size: number): void {
  sheet.within(x, foot, size / 100, () => {
    sheet.shape([[-88, -28], [-90, -142], [-24, -146], [-14, -96], [40, -78], [92, -60], [104, -28]], "white", solid("charcoal"));
    sheet.fill([[-88, -30], [-89, -86], [-56, -84], [-46, -30]], "teal", { press: 1 }).fill([[54, -70], [92, -58], [102, -30], [50, -30]], "teal", { press: 1 }).fill([[-90, -142], [-24, -146], [-22, -124], [-90, -120]], "teal", { press: 1 });
    sheet.shape([[-98, -30], [106, -30], [112, -4], [100, 4], [-92, 4], [-102, -6]], "white", solid("charcoal"));
    for (const [from, to] of [[[-40, -108], [-8, -116]], [[-28, -88], [6, -100]], [[-6, -72], [30, -90]]] as const) sheet.line([from, to], "charcoal", 7, 1, 1);
    sheet.line([[-12, -112], [-40, -130], [-46, -104], [-14, -112], [16, -134], [24, -108], [-12, -112]], "charcoal", 6, 1, 1);
  });
}

/** The disk that computers had, lid up: a large bulge for the plate, a small one for the arm. */
export function disk(sheet: Sheet): void {
  sheet.sides([[-180, -112], [176, -122], [182, 112], [-174, 122]], "silver", { edge: "charcoal", press: 1, width: 11 });
  sheet.shape(Sheet.ring(-68, 0, 96, 94, 0, 36), "silver", { ...solid("pencil", 8), press: 0.5 }).ball(-68, 0, 22, 22, "white", { edge: "pencil", press: 1, width: 7, isLoose: false });
  sheet.line([[-140, -12], [-128, -44], [-100, -68]], "white", 11, 1);
  sheet.line([[26, 34], [60, 26], [88, 58], [66, 90], [18, 88]], "pencil", 8, 1);
  for (const [x, y] of [[-162, -96], [160, -104], [-158, 104], [166, 96], [-6, -106], [10, 104]] as const) sheet.dot(x, y, 13, "pencil");
  sheet.ball(130, 56, 32, 32, "orange", solid("ember", 6)).write("₿", 130, 74, 52, "white", { align: "center", press: 1, loose: 0 });
}

/** A square on its corner: its top and two sides. */
export function block(sheet: Sheet, x: number, y: number, size: number): void {
  sheet.sides([[x - size, y - size * 0.52], [x, y], [x, y + size * 1.16], [x - size, y + size * 0.62]], "charcoal", { edge: "black", press: 1, width: 7, lean: 1.2 });
  sheet.sides([[x + size, y - size * 0.52], [x, y], [x, y + size * 1.16], [x + size, y + size * 0.62]], "charcoal", { edge: "black", press: 0.8, width: 7, lean: -1.2 });
  sheet.sides([[x - size, y - size * 0.52], [x, y - size], [x + size, y - size * 0.52], [x, y]], "grey", { edge: "black", press: 1, width: 7, lean: 0 });
}
