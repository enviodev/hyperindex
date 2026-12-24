/**
 * What scripts/bake-light.ts traces. After changing anything here, run `pnpm bake:light`.
 * No imports: both Node and the browser read this.
 */
type Point = readonly [x: number, y: number, z: number];

/** Where a volume of baked light stands, in metres, and how many probes it has along each axis. */
export interface ProbeGrid {
  from: Point;
  to: Point;
  probes: Point;
}
export const probeCount = ({ probes: [x, y, z] }: ProbeGrid): number => x * y * z;

// ---- Halls ----

/** One hall and one on either side of it, with the lamp at x = 0 and z = 0. */
export const HALL_GRID: ProbeGrid = { from: [-3.6, 0, -19.5], to: [3.6, 4.5, 19.5], probes: [14, 10, 60] };
/** What is stored: a hall is the same to the left and the right, and to the front and the back. */
export const HALL_QUARTER: ProbeGrid = { from: [0, 0, 0], to: [3.6, 4.5, 19.5], probes: [7, 10, 30] };
export const HALL_LIGHTS = ["lamp", "fairy"] as const;
/** Two strings of bulbs along the ceiling. Everything they give is baked, not only what bounces. */
export const FAIRY_LIGHTS = { x: 2.3, y: 3.35, perSide: 10 };
/** Halls are traced for each pair of these as the share of light that walls and floor give back. Anything between is worked out. */
export const REFLECTANCES = [0.05, 0.45, 0.85] as const;

// ---- The room between rides ----

type Paint = readonly [red: number, green: number, blue: number];
const PAINTED_WOOD: Paint = [0.8, 0.7, 0.54];
const CEILING_WOOD: Paint = [0.82, 0.74, 0.6];
const FLOOR_WOOD: Paint = [0.5, 0.36, 0.24];
const RUG: Paint = [0.72, 0.5, 0.38];
const FURNITURE: Paint = [0.45, 0.38, 0.3];
const IRON: Paint = [0.1, 0.08, 0.07];

interface HubLight {
  position: Point;
  /** Metres after which three.js cuts it off: the light's `distance`. */
  distance: number;
  /** For a SpotLight. A PointLight has none. */
  spot?: { target: Point; angle: number; penumbra: number };
}
/** One of the big things: its size, its middle, and how far it is turned. Paint is linear, 0 to 1. */
interface HubBox {
  size: Point;
  middle: Point;
  turn?: number;
  paint: Paint;
}
/** Lights stand where src/cabin/cabin.ts has them. How bright and which colour they are is read from the real ones. */
export const HUB = {
  shell: { from: [-2.7, 0, -1.5], to: [2.7, 2.62, 2.3], walls: PAINTED_WOOD, ceiling: CEILING_WOOD, floor: FLOOR_WOOD },
  probes: [18, 10, 14],
  lights: {
    overhead: { position: [0.15, 1.93, 0.35], distance: 9, spot: { target: [0.1, 0, -0.1], angle: 1.25, penumbra: 0.85 } },
    desk: { position: [0.4, 1.41, -0.88], distance: 5, spot: { target: [0.42, 0.79, -0.72], angle: 0.75, penumbra: 0.6 } },
    stove: { position: [-1.72, 0.45, 0.02], distance: 6.5 },
    window: { position: [-1.8, 1.6, -1.05], distance: 2.6 },
    tube: { position: [-0.05, 1.09, -0.35], distance: 2.2 },
  },
  boxes: [
    { size: [3, 0.02, 2], middle: [0.1, 0.01, 0.75], paint: RUG },
    // The desk: a top and two chests of drawers. Then the television, the radio and the printer.
    { size: [2, 0.04, 0.95], middle: [0, 0.77, -0.98], paint: FURNITURE },
    { size: [0.45, 0.7, 0.85], middle: [-0.74, 0.37, -0.98], paint: FURNITURE },
    { size: [0.45, 0.7, 0.85], middle: [0.74, 0.37, -0.98], paint: FURNITURE },
    { size: [0.66, 0.5, 0.45], middle: [-0.02, 1.04, -1.1], paint: FURNITURE },
    { size: [0.36, 0.3, 0.26], middle: [-0.7, 0.95, -1.04], turn: 0.42, paint: FURNITURE },
    { size: [0.3, 0.2, 0.25], middle: [0.68, 0.89, -0.85], turn: -0.32, paint: FURNITURE },
    // The telephone, the pegs, the board.
    { size: [0.5, 0.85, 0.32], middle: [1.72, 1.4, -1.32], paint: FURNITURE },
    { size: [0.24, 0.85, 0.8], middle: [2.57, 1.28, -0.98], paint: FURNITURE },
    { size: [0.92, 1.4, 0.12], middle: [-1.98, 0.75, 1.45], turn: 1.95, paint: IRON },
    // The stove and its pipe, the crate, the chair.
    { size: [0.5, 0.8, 0.5], middle: [-2.18, 0.42, -0.28], turn: 0.95, paint: IRON },
    { size: [0.13, 1.7, 0.13], middle: [-2.18, 1.75, -0.28], paint: IRON },
    { size: [0.98, 0.45, 0.6], middle: [-2.32, 0.225, 0.55], turn: 1.5, paint: FURNITURE },
    { size: [0.6, 0.1, 0.6], middle: [1.5, 0.45, 1.55], turn: -2.4, paint: FURNITURE },
    { size: [0.6, 0.55, 0.1], middle: [1.68, 0.78, 1.75], turn: -2.4, paint: FURNITURE },
  ],
} as const satisfies { shell: { from: Point; to: Point; walls: Paint; ceiling: Paint; floor: Paint }; probes: Point; lights: Record<string, HubLight>; boxes: readonly HubBox[] };
export type HubLightName = keyof typeof HUB.lights;
export const HUB_LIGHTS = Object.keys(HUB.lights) as HubLightName[];
export const HUB_GRID: ProbeGrid = { from: HUB.shell.from, to: HUB.shell.to, probes: HUB.probes };
