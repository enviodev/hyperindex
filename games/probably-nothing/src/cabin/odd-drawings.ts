import { Crayon } from "./crayon.ts";
import type { RideId } from "../together/rides.ts";

/** Each is drawn on a square of this many dots. */
export const ODD_SIDE = 300;
/** The white that is left round something when it is cut out, and how far out its dashed outline runs. */
const MARGIN = 12;
const RAYS = 90;

const DRAWINGS: Record<RideId, (draw: Crayon) => void> = {
  // A chocolate coin that has just told a joke.
  genesis: (draw) => {
    draw.ball(116, 176, 88, "orange").ball(116, 176, 66, "yellow").shape([[116, 126], [130, 160], [166, 162], [138, 184], [148, 220], [116, 200], [84, 220], [94, 184], [66, 162], [102, 160]], "white");
    draw.ball(224, 98, 48, "yellow", 0.76).write("HA!", 224, 116, 48, "red", -0.08).line([[186, 122], [166, 150]], "black", 7);
  },
  // A potato, all in favour, with the number of its membership on.
  dao: (draw) => {
    draw.line([[196, 142], [236, 104], [232, 52]], "brown", 18).ball(232, 44, 17, "tan").ball(138, 176, 92, "tan", 0.86, "brown").box(98, 142, 80, 58, "white", "red").write("12", 138, 187, 46);
    draw.dot(80, 206, 5, "brown").dot(194, 214, 5, "brown").dot(108, 118, 5, "brown").line([[112, 252], [108, 274]], "brown", 12).line([[166, 252], [170, 274]], "brown", 12);
  },
  // As long as its number, and with a face wherever you look.
  kitties: (draw) => {
    draw.box(70, 128, 160, 76, "orange").line([[92, 206], [92, 244]], "black", 11).line([[130, 206], [130, 244]], "black", 11).line([[170, 206], [170, 244]], "black", 11).line([[208, 206], [208, 244]], "black", 11);
    draw.cat(72, 132, 44, "orange").cat(228, 132, 44, "orange").write("88688", 150, 182, 44, "black");
  },
  // Between two carrots, and larger than they are.
  defi: (draw) => {
    draw.ball(76, 112, 42, "grey", 1.25).ball(224, 112, 42, "grey", 1.25).ball(150, 116, 66, "grey", 0.98).line([[150, 130], [152, 164], [172, 180], [190, 168]], "grey", 26).dot(126, 100, 8).dot(174, 100, 8);
    draw.shape([[52, 188], [98, 188], [76, 128]], "orange").line([[76, 128], [66, 102]], "green", 8).line([[76, 128], [88, 104]], "green", 8);
    draw.box(34, 186, 232, 84, "tan", "brown").line([[36, 228], [264, 228]], "brown", 7);
  },
  jpegs: (draw) => {
    // The coin that goes out in front comes back to the same duck.
    draw.duck(164, 150, 74).ball(48, 222, 26, "yellow", 1, "orange").ball(252, 222, 26, "yellow", 1, "orange");
    draw.line([[60, 252], [150, 274], [234, 254]], "red", 9).line([[234, 254], [210, 248]], "red", 9).line([[234, 254], [218, 272]], "red", 9);
  },
  peg: (draw) => {
    draw.shape([[28, 218], [44, 162], [96, 126], [150, 114], [204, 126], [256, 162], [272, 218], [232, 200], [190, 186], [150, 182], [110, 186], [68, 200]], "orange", "brown");
    for (const [top, foot] of [[96, 82], [130, 124], [170, 176], [204, 218]] as const) draw.line([[top, 130], [foot, 188]], "brown", 7);
    for (const x of [96, 150, 204]) draw.line([[x, 98], [x - 12, 78], [x + 10, 56], [x, 34]], "grey", 8);
  },
  // Its foot is in the snow.
  merge: (draw) => {
    draw.line([[150, 116], [150, 238]], "brown", 14);
    for (const [i, color] of (["red", "white", "red", "white", "red"] as const).entries()) draw.shape([[150, 34], [36 + i * 45.6, 126], [81.6 + i * 45.6, 126]], color, "red", 6);
    draw.ball(150, 32, 11, "yellow", 1, "orange").shape([[40, 268], [70, 238], [110, 222], [150, 214], [194, 224], [232, 240], [260, 268]], "white", "sky").ball(236, 190, 24, "yellow", 1, "orange");
    for (const [x, y] of [[62, 170], [98, 194], [196, 160], [52, 214]] as const) draw.line([[x - 9, y], [x + 9, y]], "sky", 5).line([[x, y - 9], [x, y + 9]], "sky", 5);
  },
  // Full up to its lid.
  halt: (draw) => {
    draw.shape([[66, 96], [234, 96], [248, 140], [244, 268], [56, 268], [52, 140]], "sky").box(74, 54, 152, 42, "red").ball(150, 38, 15, "red");
    for (const [i, [x, y]] of ([[88, 232], [130, 236], [172, 232], [212, 236], [90, 190], [132, 194], [174, 190], [212, 194], [90, 148], [132, 152], [174, 148], [212, 152]] as const).entries()) draw.ball(x, y, 21, i % 3 ? "tan" : "orange", 1, "brown").dot(x - 5, y - 4, 4, "brown").dot(x + 7, y + 5, 4, "brown");
  },
  // The hat is nearly as large as the bank.
  weekend: (draw) => {
    draw.shape([[52, 166], [150, 122], [248, 166]], "yellow").box(62, 166, 176, 78, "white", "brown").box(44, 244, 212, 26, "grey");
    for (const x of [88, 129, 171, 212]) draw.line([[x, 176], [x, 236]], "brown", 13);
    draw.shape([[100, 126], [200, 126], [150, 34]], "pink", "red").line([[116, 98], [182, 96]], "blue", 10).line([[132, 68], [166, 66]], "blue", 10).ball(150, 32, 15, "yellow", 1, "orange");
  },
  // Its flap is up, and there is only the heart on that.
  letters: (draw) => {
    draw.shape([[36, 134], [150, 30], [264, 134]], "yellow").shape([[150, 114], [122, 86], [126, 68], [140, 66], [150, 78], [160, 66], [174, 68], [178, 86]], "red", "red", 6);
    draw.box(36, 134, 228, 132, "yellow").line([[38, 264], [128, 192]], "black", 6).line([[262, 264], [172, 192]], "black", 6).line([[38, 136], [150, 214], [262, 136]], "black", 7);
  },
  // Far more stamp than parcel.
  head: (draw) => {
    draw.box(40, 40, 190, 176, "pink", "red").box(62, 60, 146, 116, "sky").duck(142, 136, 40).write("$$$", 134, 210, 38, "red");
    draw.box(224, 224, 40, 34, "brown").line([[244, 224], [244, 258]], "red", 5).line([[224, 240], [264, 240]], "red", 5);
  },
  locks: (draw) => {
    draw.line([[198, 194], [264, 262]], "brown", 26).ball(130, 128, 96, "sky", 1, "black").ball(130, 128, 78, "white", 1, "grey").dot(130, 130, 7, "orange").write("hi", 158, 118, 32, "black", 0.1);
  },
  // It has its nightcap on, and stopped at seven.
  morning: (draw) => {
    draw.line([[98, 246], [76, 274]], "brown", 14).line([[186, 246], [208, 274]], "brown", 14).ball(142, 176, 84, "red").ball(142, 176, 64, "white", 1, "red");
    for (const [x, y] of [[196, 180], [142, 230], [88, 180]] as const) draw.dot(x, y, 4);
    draw.line([[142, 180], [142, 144]], "black", 7).line([[142, 180], [126, 206]], "black", 9).dot(142, 180, 6, "red");
    draw.shape([[76, 116], [150, 34], [234, 64], [252, 116], [206, 98], [212, 118]], "blue").line([[72, 118], [214, 120]], "white", 20).line([[72, 128], [214, 130]], "blue", 4).ball(254, 132, 18, "white", 1, "blue");
    draw.write("z", 240, 200, 44, "blue").write("Z", 262, 240, 30, "blue");
  },
};

const sheet = (): CanvasRenderingContext2D => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = ODD_SIDE;
  return canvas.getContext("2d")!;
};
function drawing(id: RideId): HTMLCanvasElement {
  const context = sheet();
  const crayon = new Crayon(context, 11 + id.length * 17 + id.charCodeAt(1));
  DRAWINGS[id](crayon);
  crayon.grain(ODD_SIDE, ODD_SIDE, 2600);
  return context.canvas;
}
/** The paper that is left when scissors go round it. */
function paper(picture: HTMLCanvasElement): HTMLCanvasElement {
  const context = sheet();
  for (let i = 0; i < 24; i++) context.drawImage(picture, Math.cos((i / 24) * Math.PI * 2) * MARGIN, Math.sin((i / 24) * Math.PI * 2) * MARGIN);
  context.globalCompositeOperation = "source-in";
  context.fillStyle = "#fffaf0";
  context.fillRect(0, 0, ODD_SIDE, ODD_SIDE);
  // What is thin in the wax is thin in its paper, until it has been laid on itself a few times.
  context.globalCompositeOperation = "source-over";
  for (let i = 0; i < 4; i++) context.drawImage(context.canvas, 0, 0);
  return context.canvas;
}

/** Cut out, with a white edge: something that can be stuck on. */
export function cutOutOdd(id: RideId): HTMLCanvasElement {
  const picture = drawing(id);
  const cut = paper(picture);
  cut.getContext("2d")!.drawImage(picture, 0, 0);
  return cut;
}

/** How far it reaches in every direction from the middle, in dots. */
function reach(cut: HTMLCanvasElement): number[] {
  const { data } = cut.getContext("2d")!.getImageData(0, 0, ODD_SIDE, ODD_SIDE);
  const half = ODD_SIDE / 2;
  return Array.from({ length: RAYS }, (_, i) => {
    const [c, s] = [Math.cos((i / RAYS) * Math.PI * 2), Math.sin((i / RAYS) * Math.PI * 2)];
    for (let out = half - 1; out > 0; out--) if (data[(Math.round(half + s * out) * ODD_SIDE + Math.round(half + c * out)) * 4 + 3]! > 128) return out;
    return 0;
  });
}

/** In the exercise book or on the scrap: the drawing if it was found, and the dashed line round where it goes if it wasn't. */
export function drawOdd(context: CanvasRenderingContext2D, id: RideId, isFound: boolean, at: { x: number; y: number; side: number }): void {
  context.save();
  context.translate(at.x, at.y);
  context.scale(at.side / ODD_SIDE, at.side / ODD_SIDE);
  if (isFound) context.drawImage(drawing(id), 0, 0);
  else {
    const outs = reach(paper(drawing(id)));
    context.translate(ODD_SIDE / 2, ODD_SIDE / 2);
    context.strokeStyle = "#8b7c69";
    context.lineWidth = 7;
    context.lineCap = context.lineJoin = "round";
    context.setLineDash([17, 15]);
    context.beginPath();
    for (const [i, out] of outs.entries()) context.lineTo(Math.cos((i / RAYS) * Math.PI * 2) * out, Math.sin((i / RAYS) * Math.PI * 2) * out);
    context.closePath();
    context.stroke();
  }
  context.restore();
}
