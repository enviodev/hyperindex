/** Metres a second at most, in every ride and however often somebody presses: slow enough to look round on the way, even with a telephone held upright, where a thing beside the line is only seen for a moment. */
export const CRUISE = 3;

/** 0 at rest, 0.71 at the usual pace and never over 1: how much of the air in front of it the wagon stirs. Dust, strings of lights and whatever else hangs loose all go by this. */
export const airAt = (speed: number): number => 1 - Math.exp((-1.25 * Math.abs(speed)) / CRUISE);
