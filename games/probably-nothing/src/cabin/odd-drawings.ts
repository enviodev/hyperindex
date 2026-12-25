import { Crayon } from "./crayon.ts";
import type { RideId } from "../together/lamp-list.ts";

/** Each is drawn on a square of this many dots. */
export const ODD_SIDE = 300;
/** The white that is left round something when it is cut out, and how far out its dashed outline runs. */
const MARGIN = 12;
const RAYS = 90;

const DRAWINGS: Record<RideId, (draw: Crayon) => void> = {
  // A gnome who has just told a joke.
  genesis: (draw) => {
    draw.shape([[62, 142], [118, 28], [174, 142]], "red").ball(118, 168, 44, "tan", 0.8).shape([[76, 176], [160, 176], [148, 242], [118, 268], [88, 242]], "white").dot(102, 160, 5).dot(134, 160, 5).ball(118, 178, 10, "pink");
    draw.line([[98, 200], [118, 216], [138, 200]], "red", 8).ball(224, 98, 48, "yellow", 0.76).write("HA!", 224, 116, 48, "red", -0.08).line([[186, 122], [166, 150]], "black", 7);
  },
  dao: (draw) => {
    draw.shape([[206, 152], [276, 92], [276, 214]], "orange").ball(130, 152, 98, "sky", 0.72);
    for (const [i, color] of (["red", "orange", "yellow", "green", "blue", "purple", "pink"] as const).entries()) draw.line([[66 + i * 21, 152 - Math.sqrt(1 - ((i - 2.7) / 4.5) ** 2) * 58], [66 + i * 21, 152 + Math.sqrt(1 - ((i - 2.7) / 4.5) ** 2) * 58]], color, 14);
    draw.dot(62, 134, 9).line([[36, 170], [54, 180], [70, 172]], "black", 6).shape([[112, 84], [150, 36], [170, 90]], "red");
  },
  // As long as its number, and with a face wherever you look.
  kitties: (draw) => {
    draw.box(70, 128, 160, 76, "orange").line([[92, 206], [92, 244]], "black", 11).line([[130, 206], [130, 244]], "black", 11).line([[170, 206], [170, 244]], "black", 11).line([[208, 206], [208, 244]], "black", 11);
    draw.cat(66, 132, 46, "orange").cat(234, 132, 46, "orange").write("88688", 150, 182, 44, "black");
  },
  defi: (draw) => {
    draw.shape([[60, 128], [28, 92], [116, 96], [130, 128]], "tan").shape([[240, 128], [272, 92], [184, 96], [170, 128]], "tan").box(60, 128, 180, 128, "tan").write("hello", 150, 212, 74, "blue", -0.05);
  },
  jpegs: (draw) => {
    draw.ball(150, 104, 44, "tan").dot(134, 98, 5).dot(166, 98, 5).line([[134, 118], [150, 126], [166, 118]], "red", 7).shape([[112, 152], [188, 152], [204, 254], [96, 254]], "blue");
    // One hand gives, and the other one of the same person takes.
    draw.line([[112, 166], [58, 190], [54, 236]], "black", 10).line([[188, 166], [242, 190], [246, 236]], "black", 10).ball(54, 250, 24, "yellow", 1, "orange").ball(246, 250, 24, "yellow", 1, "orange").line([[74, 272], [150, 288], [226, 272]], "red", 8).line([[226, 272], [206, 264]], "red", 8).line([[226, 272], [212, 288]], "red", 8);
  },
  peg: (draw) => {
    draw.line([[150, 60], [150, 268]], "brown", 18).shape([[44, 62], [214, 62], [256, 94], [214, 126], [44, 126]], "yellow").write("DUBAI", 134, 114, 56, "red");
    draw.shape([[238, 146], [86, 146], [44, 176], [86, 206], [238, 206]], "sky").write("U.S.A.", 160, 194, 50, "blue").write("?", 270, 60, 70, "red", 0.2);
  },
  merge: (draw) => {
    // The name on its door.
    draw.box(20, 84, 260, 140, "tan", "brown").dot(42, 106, 7, "grey").dot(258, 106, 7, "grey").dot(42, 202, 7, "grey").dot(258, 202, 7, "grey").write("we", 150, 138, 56, "blue").write("survived", 150, 198, 68, "red", -0.03);
  },
  halt: (draw) => {
    draw.box(30, 84, 240, 150, "white", "brown").write("SP LING", 150, 160, 62, "blue").line([[112, 170], [106, 192]], "red", 6).line([[106, 192], [122, 184]], "red", 6);
    draw.write("oops", 160, 218, 48, "red", -0.05).line([[60, 60], [104, 108]], "yellow", 18).line([[104, 108], [114, 118]], "black", 9);
  },
  weekend: (draw) => {
    draw.box(26, 194, 248, 66, "grey");
    for (let i = 0; i < 18; i++) draw.line([[42 + (i % 9) * 26, 214 + Math.floor(i / 9) * 26], [54 + (i % 9) * 26, 214 + Math.floor(i / 9) * 26]], "white", 14);
    draw.shape([[92, 206], [104, 124], [196, 124], [208, 206]], "tan").cat(150, 100, 52, "tan").line([[206, 196], [252, 178], [250, 128]], "brown", 14);
  },
  letters: (draw) => {
    draw.box(34, 92, 232, 150, "yellow").line([[34, 92], [150, 182], [266, 92]], "black", 7);
    for (const [i, x] of [82, 150, 218].entries()) draw.ball(x, 78 + (i % 2) * 10, 34, "red").write("10", x, 94 + (i % 2) * 10, 44, "white");
  },
  // Far more stamp than parcel.
  head: (draw) => {
    draw.box(40, 40, 190, 176, "pink", "red").box(62, 60, 146, 116, "sky").duck(142, 136, 40).write("$$$", 134, 210, 38, "red");
    draw.box(224, 224, 40, 34, "brown").line([[244, 224], [244, 258]], "red", 5).line([[224, 240], [264, 240]], "red", 5);
  },
  locks: (draw) => {
    draw.line([[198, 194], [264, 262]], "brown", 26).ball(130, 128, 96, "sky", 1, "black").ball(130, 128, 78, "white", 1, "grey").dot(130, 130, 7, "orange").write("hi", 158, 118, 32, "black", 0.1);
  },
  morning: (draw) => {
    const star = (x: number, y: number, size: number) => draw.shape(Array.from({ length: 10 }, (_, i) => [x + Math.sin((i * Math.PI) / 5) * size * (i % 2 ? 0.46 : 1), y - Math.cos((i * Math.PI) / 5) * size * (i % 2 ? 0.46 : 1)] as const), "yellow", "orange", 7);
    draw.box(72, 124, 156, 126, "red").line([[72, 164], [228, 164]], "yellow", 16);
    star(58, 90, 44);
    star(242, 90, 44);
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
