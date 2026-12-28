import type { Job } from "../play/quest.ts";
import type { RideLines } from "../story/script.ts";
import type { Ending } from "./endings.ts";
import type { Ride } from "./ride.ts";
import type { SightList } from "./sights/list.ts";

/** Another story that is told on a ride of the whole one: its own words and things to do, among the same scenes. Nothing on it tempts anybody into an ending. */
export interface Tale {
  /** Where its voices are. */
  reel: string;
  lines: RideLines[];
  jobs: Job[];
  /** Besides those of the ride, of which it leaves out the ones in some halls. */
  sights: SightList["sights"];
  without: readonly number[];
  /** Its own end of the line, and what stands there. */
  end?: { ending: Ending; scene: SightList["sights"][number] };
  /** What rides along, once there is a wagon. */
  goesAlong(ride: Ride): Promise<{ update(dt: number): void; dispose(): void }>;
}
