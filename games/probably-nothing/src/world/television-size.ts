// The television of the room and the wagon, in metres of the wagon's. The first screen is drawn as the same one, before
// anything of the game is there, so nothing heavy is imported here.

/** The picture. It goes on a little behind the frame. */
export const TUBE = { width: 0.262, height: 0.197 };
/** What the frame leaves free of it. */
export const OPENING = { width: 0.256, height: 0.191, radius: 0.026 };
/** The cream frame round it. */
export const FRAME = { width: 0.312, height: 0.243, radius: 0.034 };
/** Its only button, in the middle below the picture, and the lamp and the sticker beside it. All are placed from the middle of the picture. */
export const POWER = { x: 0, y: -0.1056, width: 0.034, height: 0.0098 };
export const POWER_LAMP = { x: 0.0262, y: POWER.y, radius: 0.0032 };
export const STICKER = { x: -0.062, y: POWER.y, width: 0.056, height: 0.0122, turn: 0.03 };
