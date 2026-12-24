import * as THREE from "three";
import { Random } from "../engine/math.ts";

const SIZE = 512;
type Point = readonly [x: number, y: number];

/** A tile that is drawn by hand: whatever goes over one side comes back in at the other. */
class Tile {
  readonly context: CanvasRenderingContext2D;
  readonly random: Random;
  constructor(seed: string, base: string) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    this.context = canvas.getContext("2d")!;
    this.context.lineCap = this.context.lineJoin = "round";
    this.random = new Random(seed);
    this.context.fillStyle = base;
    this.context.fillRect(0, 0, SIZE, SIZE);
  }
  off(amount: number): number {
    return (this.random.next() - 0.5) * 2 * amount;
  }
  private everywhere(draw: () => void): void {
    for (const x of [-SIZE, 0, SIZE]) {
      for (const y of [-SIZE, 0, SIZE]) {
        this.context.save();
        this.context.translate(x, y);
        draw();
        this.context.restore();
      }
    }
  }
  /** A pen stroke: thin where it starts and where it ends. */
  stroke(points: readonly Point[], width: number, color: string): this {
    const curve = new THREE.SplineCurve(points.map(([x, y]) => new THREE.Vector2(x, y)));
    const spots = curve.getSpacedPoints(Math.max(8, Math.ceil(curve.getLength() / 12)));
    this.everywhere(() => {
      const { context } = this;
      context.fillStyle = color;
      context.beginPath();
      const side = (sign: 1 | -1) => spots.map((at, i) => {
        const way = curve.getTangent(i / (spots.length - 1));
        const half = (width / 2) * Math.sin(Math.PI * Math.min(1, Math.max(0, i / (spots.length - 1)))) ** 0.6;
        return [at.x - way.y * half * sign, at.y + way.x * half * sign] as const;
      });
      for (const [i, [x, y]] of [...side(1), ...side(-1).reverse()].entries()) context[i ? "lineTo" : "moveTo"](x, y);
      context.fill();
    });
    return this;
  }
  spot(x: number, y: number, wide: number, high: number, color: string, turn = 0): this {
    this.everywhere(() => {
      this.context.fillStyle = color;
      this.context.beginPath();
      this.context.ellipse(x, y, wide, high, turn, 0, Math.PI * 2);
      this.context.fill();
    });
    return this;
  }
  bar(x: number, y: number, width: number, height: number, color: string): this {
    this.context.fillStyle = color;
    this.context.fillRect(x, y, width, height);
    return this;
  }
  /** Long lines that go along the wood, and round a knot. */
  grain(count: number, color: string, width: number): this {
    for (let i = 0; i < count; i++) {
      const y = ((i + 0.5) / count) * SIZE + this.off(SIZE / count / 3);
      const [start, long, bend] = [this.random.next() * SIZE, 150 + this.random.next() * 260, this.off(9)];
      this.stroke([[start, y], [start + long * 0.35, y + bend], [start + long * 0.7, y - bend * 0.5], [start + long, y + bend * 0.3]], width * (0.6 + this.random.next() * 0.7), color);
    }
    return this;
  }
  knot(x: number, y: number, size: number, color: string): this {
    for (const [i, scale] of [1, 0.6, 0.22].entries()) {
      this.everywhere(() => {
        this.context.strokeStyle = color;
        this.context.lineWidth = 3.4 - i * 0.5;
        this.context.beginPath();
        this.context.ellipse(x, y, size * scale * 1.7, size * scale, 0.05, i * 0.7, i * 0.7 + 5.7);
        this.context.stroke();
      });
    }
    return this;
  }
  checks(across: number, thread: string, half: number): this {
    const step = SIZE / across;
    this.context.globalAlpha = half;
    for (let i = 0; i < across; i += 2) this.bar(i * step, 0, step, SIZE, thread).bar(0, i * step, SIZE, step, thread);
    this.context.globalAlpha = 1;
    return this;
  }
}

/** White ones take the colour of whatever is made of them. */
const KINDS = {
  paint: () => {
    const tile = new Tile("paint", "#ededed");
    for (let i = 0; i < 7; i++) {
      const [x, y, long] = [tile.random.next() * SIZE, tile.random.next() * SIZE, 90 + tile.random.next() * 170];
      tile.stroke([[x, y], [x + long / 2, y + tile.off(5)], [x + long, y + tile.off(6)]], 9 + tile.random.next() * 10, i % 3 ? "#f9f9f9" : "#dcdcdc");
    }
    return tile;
  },
  wood: () => new Tile("wood", "#dca765").grain(5, "#e9bd80", 17).grain(9, "#bd8245", 3.6).knot(150, 214, 15, "#b0743a").knot(402, 418, 10, "#b0743a"),
  oak: () => {
    const tile = new Tile("oak", "#d6a873").grain(6, "#e2ba88", 15).grain(11, "#b98a55", 3.2);
    for (let row = 0; row < 8; row++) {
      tile.bar(0, row * 64 - 1.5, SIZE, 3.5, "#9d7143");
      const joint = ((row * 197) % 4) * 128 + 40;
      tile.bar(joint, row * 64, 3.5, 64, "#9d7143");
    }
    return tile;
  },
  card: () => {
    const tile = new Tile("card", "#cf9f61");
    for (let y = 0; y < SIZE; y += 32) tile.bar(0, y, SIZE, 13, "#c8975a");
    for (let i = 0; i < 9; i++) {
      const [x, y] = [tile.random.next() * SIZE, tile.random.next() * SIZE];
      tile.stroke([[x, y], [x + 14, y + tile.off(6)], [x + 26, y + tile.off(8)]], 3.4, "#b17f43");
    }
    return tile;
  },
  felt: () => {
    const tile = new Tile("felt", "#e9e9e9");
    for (let i = 0; i < 46; i++) {
      const [x, y, angle] = [tile.random.next() * SIZE, tile.random.next() * SIZE, tile.random.next() * Math.PI];
      const [c, s] = [Math.cos(angle) * 15, Math.sin(angle) * 15];
      tile.stroke([[x - c, y - s], [x + tile.off(5), y + tile.off(5)], [x + c, y + s]], 3.6, i % 2 ? "#fafafa" : "#d4d4d4");
    }
    return tile;
  },
  /** Loops of rag, laid in rows. */
  rug: () => {
    const tile = new Tile("rug", "#e2e2e2");
    for (let row = 0; row < 16; row++) for (let i = 0; i < 12; i++) {
      const [x, y] = [(i + (row % 2) / 2) * (SIZE / 12) + tile.off(2), (row + 0.5) * 32 + tile.off(1.5)];
      tile.stroke([[x, y + 9], [x + 16, y - 7], [x + 34, y - 9]], 13, "#ebebeb").stroke([[x + 2, y + 13], [x + 18, y + 1], [x + 36, y - 2]], 3, "#cecece");
    }
    return tile;
  },
  knit: () => {
    const tile = new Tile("knit", "#c4c4c4");
    const [across, down] = [12, 16];
    for (let row = 0; row < down; row++) for (let i = 0; i < across; i++) {
      const [x, y, w, h] = [(i + 0.5) * (SIZE / across), row * (SIZE / down), SIZE / across / 2, SIZE / down];
      for (const side of [-1, 1]) tile.stroke([[x + side * w * 0.86, y - h * 0.34], [x + side * w * 0.52, y + h * 0.42], [x + side * w * 0.14, y + h * 1.06]], w * 0.92, i % 2 ? "#f3f3f3" : "#eeeeee");
    }
    return tile;
  },
  plush: () => {
    const tile = new Tile("plush", "#f6e3c8");
    for (let i = 0; i < 70; i++) {
      const [x, y, size] = [tile.random.next() * SIZE, tile.random.next() * SIZE, 9 + tile.random.next() * 9];
      tile.stroke([[x - size, y], [x - size * 0.4, y + size * 0.9], [x + size * 0.7, y + size * 0.6], [x + size, y - size * 0.3]], 4, "#dfc39c");
    }
    return tile;
  },
  velvet: () => {
    const tile = new Tile("velvet", "#c22f4c");
    for (let i = 0; i < 9; i++) {
      const [x, y] = [tile.random.next() * SIZE, tile.random.next() * SIZE];
      tile.stroke([[x, y], [x + tile.off(16), y + 70], [x + tile.off(20), y + 150]], 15, i % 2 ? "#d5405d" : "#a92640");
    }
    return tile;
  },
  gingham: () => new Tile("gingham", "#fbf1dc").checks(8, "#d23a35", 0.55),
  tartan: () => {
    const tile = new Tile("tartan", "#f1ece2");
    tile.context.globalAlpha = 0.62;
    for (const [at, wide, color] of [[60, 96, "#d23f49"], [220, 34, "#35456e"], [300, 60, "#d23f49"], [420, 26, "#4d9a63"]] as const) tile.bar(at, 0, wide, SIZE, color).bar(0, at, SIZE, wide, color);
    tile.context.globalAlpha = 1;
    return tile;
  },
  mint: () => new Tile("mint", "#f7ecd0").checks(4, "#4fb09a", 0.6),
  denim: () => {
    const tile = new Tile("denim", "#5a7fa8");
    for (let i = 0; i < 90; i++) {
      const [x, y] = [tile.random.next() * SIZE, tile.random.next() * SIZE];
      tile.stroke([[x, y], [x + 9, y - 11], [x + 18, y - 22]], 3, i % 3 ? "#6d92ba" : "#4a6c93");
    }
    return tile;
  },
  paper: () => new Tile("paper", "#efefef"),
  /** Eight squares by eight, puffed up between their seams. */
  quilt: () => {
    const tile = new Tile("quilt", "#e8e8e8");
    for (let i = 0; i < 64; i++) {
      const [x, y] = [((i % 8) + 0.5) * 64, (Math.floor(i / 8) + 0.5) * 64];
      tile.spot(x - 4, y - 4, 22, 20, "#f4f4f4");
    }
    for (let i = 0; i < 8; i++) tile.bar(i * 64 - 2, 0, 4, SIZE, "#b4b4b4").bar(0, i * 64 - 2, SIZE, 4, "#b4b4b4");
    return tile;
  },
} satisfies Record<string, () => Tile>;
export type SurfaceId = keyof typeof KINDS;

const drawn = new Map<SurfaceId, THREE.Texture>();
/** A tiling drawing of a material. One repeat of it is a metre of UV, so geometry decides the scale. */
export function drawnSurface(id: SurfaceId): THREE.Texture {
  let texture = drawn.get(id);
  if (!texture) {
    texture = new THREE.CanvasTexture(KINDS[id]().context.canvas);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    drawn.set(id, texture);
  }
  return texture;
}
