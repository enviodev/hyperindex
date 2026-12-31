import { type RideId, RIDES } from "../src/together/rides.ts";
import { ENVELOPE_RIDES, EnvelopeStory } from "../src/envelope/chapters.ts";
import { type Shown, scenesOf } from "./scenes-at-moments.ts";

/** Every scene beside the line, one after another: those of the rides, and those that only the tale of the envelope has. */
export async function eachScene(tell: (scene: Shown, ride: RideId) => void): Promise<void> {
  const story = new EnvelopeStory();
  const tellAll = (scenes: readonly Shown[], ride: RideId) => {
    for (const scene of scenes) {
      tell(scene, ride);
      scene.sight.dispose();
    }
  };
  for (const ride of RIDES) tellAll(await scenesOf(ride), ride);
  for (const ride of ENVELOPE_RIDES) tellAll(await scenesOf(ride, story.chapter(ride)), ride);
}
