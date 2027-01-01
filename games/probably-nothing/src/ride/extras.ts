import type { Solid } from "../play/physics.ts";
import { load as caught } from "./extras/caught.ts";
import { load as dustPictures } from "./extras/dust-pictures.ts";
import { load as nextRideFiles } from "./extras/next-ride-files.ts";
import { load as papersInTheDraught } from "./extras/papers-in-the-draught.ts";
import { load as pastTheSun } from "./extras/past-the-sun.ts";
import { load as pictureRun } from "./extras/picture-run.ts";
import { load as plant } from "./extras/plant.ts";
import { load as rimMarks } from "./extras/rim-marks.ts";
import { load as snail } from "./extras/snail.ts";
import { load as soldStamp } from "./extras/sold-stamp.ts";
import { load as stageLight } from "./extras/stage-light.ts";
import { load as telephoneWire } from "./extras/telephone-wire.ts";
import { load as thrownToy } from "./extras/thrown-toy.ts";
import { load as towers } from "./extras/towers.ts";
import { load as washing } from "./extras/washing.ts";
import { load as whileYouLookAway } from "./extras/while-you-look-away.ts";
import { load as woodSounds } from "./extras/wood-sounds.ts";
import type { Ride } from "./ride.ts";

/**
 * Something that lives beside the line and is no part of the story. It is there before the ride is drawn for the first
 * time, and belongs to that ride alone. Whatever it does without having been touched asks `ride.attention` first. Whatever
 * it puts in the scene has its name in `userData.extra`, by which test/model/recording.ts watches that it keeps still for
 * whoever wants less motion.
 */
export interface RideExtra {
  /** Every picture, but not while the settings are open. Here it may draw ducks with `ride.people`. */
  update(dt: number): void;
  /** The cart has come into a hall. */
  entered?(hall: number): void;
  whistled?(): void;
  /** What a toy bounces off, near a place on the line. Its `onKnock` is told when something was thrown against it. */
  solidsNear?(z: number): readonly Solid[];
  dispose(): void;
}
/** `look` is a chapter's, or "morning". Null: there is none of it on this ride. */
export type LoadExtra = (ride: Ride, look: string) => Promise<RideExtra | null>;

/** Each of them is filled in where it is. This list stays as it is. */
export const EXTRAS = {
  "stage-light": stageLight,
  "dust-pictures": dustPictures,
  "rim-marks": rimMarks,
  snail,
  plant,
  caught,
  towers,
  "picture-run": pictureRun,
  "thrown-toy": thrownToy,
  "telephone-wire": telephoneWire,
  "past-the-sun": pastTheSun,
  "while-you-look-away": whileYouLookAway,
  "sold-stamp": soldStamp,
  "wood-sounds": woodSounds,
  "next-ride-files": nextRideFiles,
  "papers-in-the-draught": papersInTheDraught,
  washing,
} as const satisfies Record<string, LoadExtra>;

/** All that there are on this ride. */
export async function loadExtras(ride: Ride, look: string): Promise<readonly RideExtra[]> {
  return (await Promise.all(Object.values(EXTRAS).map((load) => load(ride, look)))).filter((extra) => extra !== null);
}
