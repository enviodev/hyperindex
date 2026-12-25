import { GreenDay } from "./green-day.ts";
import { Office } from "./office.ts";
import { RedDay } from "./red-day.ts";
import type { Room, RoomHost } from "./room.ts";

type Load = (ride: RoomHost, hall: number) => Promise<Room>;
/** The only halls that break the look of the game, each because that is its joke. By chapter, and by hall. */
export const ROOMS: Partial<Record<string, Readonly<Record<number, Load>>>> = {
  defi: { 23: RedDay.load, 24: GreenDay.load },
  head: { 27: Office.load },
};
export const roomHalls = (look: string): number[] => Object.keys(ROOMS[look] ?? {}).map(Number);
export const loadRooms = (look: string, ride: RoomHost): Promise<Room[]> => Promise.all(Object.entries(ROOMS[look] ?? {}).map(([hall, load]) => load(ride, Number(hall))));
