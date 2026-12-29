/** Radians that the head can be turned: to the right, further where the blanket hangs, and to the left. */
export const TURNS = { right: -1.55, toBlanket: -2.35, left: 1.75 };
/** So much of the wall is seen past the end of the blanket. */
const PAST_ITS_END = 0.05;

/** How far to the right the head can be turned where the blanket hangs. The narrower the picture, the further one has to turn for the end of it. `end` is where that is, seen from the eye, and `half` half of how wide the picture is, in radians. */
export const turnsToBlanket = (end: number, half: number) => Math.min(TURNS.toBlanket, end - PAST_ITS_END + half);
