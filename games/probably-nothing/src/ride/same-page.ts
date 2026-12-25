/** Seconds between two looks at somebody else's page. */
const LOOKS_EVERY = 0.85;
/** Seconds that everybody has had the same before one of them draws something new. */
const NEWS_AFTER = 6;

interface Reader {
  /** Whose thing is on the page. */
  shows: number;
  /** How many pages had been filled when that was drawn. The newer one wins. */
  page: number;
  /** Who is within sight. */
  sees: readonly number[];
  next: number;
  lookIn: number;
  isAway: boolean;
}

/**
 * Everybody in a ring has a page of their own, looks at those nearby, and copies whichever is newer. Nobody hands it
 * out, so whoever is busy can be left out and the others have it all the same.
 */
export class SamePage {
  readonly readers: readonly Reader[];
  private pages = 0;
  private settledFor = 0;

  constructor(count: number) {
    this.readers = Array.from({ length: count }, (_, i) => ({
      shows: 0,
      page: 0,
      // Two on either side, and one across the room.
      sees: [1, -1, 2, -2, 5].map((step) => (i + step + count) % count),
      next: i % 5,
      lookIn: (LOOKS_EVERY * ((i * 5) % count)) / count,
      isAway: false,
    }));
  }
  /** Somebody draws their own thing. */
  draw(who: number): void {
    Object.assign(this.readers[who]!, { shows: who, page: ++this.pages });
  }
  /** Calls `onCopy` for everybody who has just copied something. */
  update(dt: number, onCopy: (who: number) => void): void {
    for (const [who, reader] of this.readers.entries()) {
      if ((reader.lookIn -= dt) > 0 || reader.isAway) continue;
      reader.lookIn = LOOKS_EVERY;
      const other = this.readers[reader.sees[reader.next++ % reader.sees.length]!]!;
      if (other.isAway || other.page <= reader.page) continue;
      [reader.shows, reader.page] = [other.shows, other.page];
      onCopy(who);
    }
    const here = this.readers.filter(({ isAway }) => !isAway);
    this.settledFor = here.every(({ page }) => page === this.pages) ? this.settledFor + dt : 0;
    if (this.settledFor < NEWS_AFTER) return;
    this.settledFor = 0;
    // Somebody else each time, and with twelve of them everybody has a turn.
    const next = (here[0]!.shows + 7) % this.readers.length;
    this.draw(this.readers[next]!.isAway ? this.readers.indexOf(here[0]!) : next);
  }
}
