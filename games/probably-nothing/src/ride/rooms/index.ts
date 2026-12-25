import { GreenDay } from "./green-day.ts";
import { Market } from "./market.ts";
import { RedDay } from "./red-day.ts";
import type { Room, RoomHost } from "./room.ts";

interface Rooms {
  halls: readonly [number, number];
  load: (ride: RoomHost, halls: readonly [number, number]) => Promise<Room[]>;
}
/** The only halls that break the look of the game, because that is their joke: the day after belongs to the day before. By chapter. */
export const ROOMS: Partial<Record<string, Rooms>> = {
  defi: {
    halls: [23, 24],
    load: async (ride, [red, green]) => {
      const market = await Market.load(ride);
      return [new RedDay(ride, red, market), new GreenDay(ride, green, market)];
    },
  },
};
export const roomHalls = (look: string): readonly number[] => ROOMS[look]?.halls ?? [];
export async function loadRooms(look: string, ride: RoomHost): Promise<Room[]> {
  const rooms = ROOMS[look];
  return rooms ? rooms.load(ride, rooms.halls) : [];
}
