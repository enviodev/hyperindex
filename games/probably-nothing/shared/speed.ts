const WINDOW_MILLISECONDS = 5000;

/** Events per second over the last few seconds, from readings as they come in. */
export class Speedometer {
  private readings: [elapsed: number, events: number][] = [];

  read(elapsed: number, events: number): number {
    this.readings.push([elapsed, events]);
    while (this.readings.length > 2 && this.readings[1]![0] <= elapsed - WINDOW_MILLISECONDS) this.readings.shift();
    const [from, before] = this.readings[0]!;
    return elapsed === from ? 0 : Math.round(((events - before) * 1000) / (elapsed - from));
  }
}

export const averageSpeed = (events: number, elapsed: number): number => Math.round((events * 1000) / Math.max(1, elapsed));
