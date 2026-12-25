/** Where everything is in the pictures of the forest's foreground, for scripts/fetch-forest.ts that packs them and forest-plants.ts that cuts them out. */
export const PICTURE_SIZE = 1024;
/** In pixels, from the top left. */
export type Cell = readonly [left: number, top: number, width: number, height: number];

const LEAVES = {
  /** Whole branches of beech, laid flat. They grow from the middle of the bottom. */
  branch: [0, 0, 512, 512],
  otherBranch: [512, 0, 512, 512],
  /** Single leaves, all with their stalk at the bottom. */
  fronds: [[0, 512, 100, 512], [100, 512, 100, 512], [200, 512, 100, 512]],
  broad: [[300, 512, 128, 256], [300, 768, 128, 256]],
  ivy: [[428, 512, 170, 170], [428, 682, 170, 170], [428, 852, 170, 172]],
  beech: [[598, 512, 142, 180], [598, 692, 142, 180]],
  dry: [[598, 872, 142, 104], [900, 512, 124, 92], [900, 604, 124, 92]],
  blades: [[740, 512, 40, 512], [780, 512, 40, 512], [820, 512, 40, 512], [860, 512, 40, 512]],
} as const satisfies Record<string, Cell | readonly Cell[]>;
const SOLIDS = {
  /** Once around a trunk. It goes on where it ends, up as well as around. */
  bark: [0, 0, 512, 1024],
  ground: [512, 0, 512, 512],
  /** Leaves with no light between them. */
  thicket: [512, 512, 512, 256],
  stones: [512, 768, 256, 171],
  log: [768, 768, 256, 256],
} as const satisfies Record<string, Cell>;
export const CELLS = { leaves: LEAVES, solids: SOLIDS };
