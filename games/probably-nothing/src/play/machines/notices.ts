import * as THREE from "three";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { FONTS } from "../../engine/text.ts";
import { Cards } from "../../world/cards.ts";

export interface Notice {
  lines: readonly { text: string; size: number }[];
  /** Metres. Sizes of letters are in thousandths of one. */
  width: number;
  height: number;
  paper: string;
  ink: string;
  /** Round its edge. */
  frame?: string;
}
/** What every one of them is drawn on, and then stretched to its own size. */
const CARD = { pixels: [512, 320], size: [0.5, 0.3125], columns: 4, rows: 4 } as const;

function drawNotice(context: CanvasRenderingContext2D, { lines, width, height, paper, ink, frame }: Notice, across: number, up: number): void {
  context.scale(across / (width * 1000), up / (height * 1000));
  const [wide, high] = [width * 1000, height * 1000];
  context.fillStyle = frame ?? paper;
  context.fillRect(0, 0, wide, high);
  const edge = frame ? 9 : 0;
  context.fillStyle = paper;
  context.fillRect(edge, edge, wide - edge * 2, high - edge * 2);
  context.fillStyle = ink;
  context.textAlign = "center";
  context.textBaseline = "middle";
  const total = lines.reduce((sum, { size }) => sum + size, 0);
  let y = (high - total) / 2;
  for (const { text, size } of lines) {
    context.font = `400 ${size}px ${FONTS.hand}`;
    context.fillText(text, wide / 2, y + size * 0.54, (wide - edge * 2) * 0.93);
    y += size;
  }
}

/** Sixteen things that can be written on small signs, all of them drawn at the start. However many signs there are, they are drawn in one go, and any of them can say something else from one frame to the next. */
export class Notices {
  readonly group: THREE.Group;
  private readonly cards = new Cards<Notice>(CARD, drawNotice);
  private readonly notices: readonly Notice[];
  private readonly matrix = new THREE.Matrix4();
  private readonly size = new THREE.Matrix4();
  constructor(notices: readonly Notice[]) {
    this.notices = notices;
    this.group = this.cards.crowd.group;
    markMoving(this.group);
    this.begin();
    for (const notice of notices) this.show(notice, new THREE.Matrix4());
    this.end();
  }
  begin(): void {
    this.cards.begin(this.notices);
  }
  /** `at` is its middle. It faces +z. */
  show(notice: Notice, at: THREE.Matrix4): void {
    this.size.makeScale(notice.width / CARD.size[0], notice.height / CARD.size[1], 1);
    this.cards.add(notice, this.matrix.multiplyMatrices(at, this.size));
  }
  end(): void {
    this.cards.end();
  }
  dispose(): void {
    this.cards.dispose();
  }
}
