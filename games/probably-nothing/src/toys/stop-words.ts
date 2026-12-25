import type { Mask } from "./masks.ts";

/** Everything that is written in the dressing-up corner. */
export const AT_THE_STOP = {
  ask: "Who are you today?",
  goOn: "Go on",
  done: "That's me",
  card: "Its card",
  photo: "Photo, please",
  show: "Show somebody",
  keep: "Keep the picture",
  back: "Back to the mirror",
  /** Under the picture. */
  meAndTheDuck: "Me and the duck.",
  smallPrint: "Made by us at Envio. Nobody in it asked us to.",
  aloud: "A board stands across the line. It has a big mirror with light bulbs round it, and masks on hooks. In the mirror are you and the duck. Pick a mask, and the way on is open. One hook has no mask. It says: me.",
} as const;

/** On the sign under the mirror. */
export const nowYouAre = ({ id, name }: Mask): string => (id === "me" ? "just me" : name);
/** For whoever can't see the mirror. */
export const inTheMirror = ({ id, looks }: Mask): string => (id === "me" ? "Your own face is in the mirror. The duck comes very close and looks at it. Then she knows who it is." : `You have it on. ${looks} The duck looks at you. She looks away. She goes down behind the rim, and comes up again slowly. She has the same one on. She doesn't say anything.`);
