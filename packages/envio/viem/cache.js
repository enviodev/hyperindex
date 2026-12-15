// A bounded map that keeps recently used entries: two generations, and a
// full young one becomes the old one. A hit costs one or two Map lookups,
// where an LRU reorders on every read.
//
// It also watches its hit rate. While fewer than one lookup in 16 hits, a
// miss costs more than the hits save, so `worthLooking()` turns false for 31
// calls in 32; the sampled 32nd keeps the cache filling and switches it back
// on when the same keys come round again.
const window = 1024;
const sampleMask = 31;

export class Cache {
  constructor(limit) {
    this.limit = limit;
    this.young = new Map();
    this.old = new Map();
    this.lookups = 0;
    this.hits = 0;
    this.bypass = false;
    this.calls = 0;
  }
  /** Whether to look up (and then set) a key on this call. */
  worthLooking() {
    return !this.bypass || (++this.calls & sampleMask) === 0;
  }
  get(key) {
    let value = this.young.get(key);
    if (value === undefined) {
      value = this.old.get(key);
      if (value !== undefined) this.set(key, value);
    }
    if (value !== undefined) this.hits++;
    if (++this.lookups === window) {
      this.bypass = this.hits * 16 < window;
      this.lookups = 0;
      this.hits = 0;
    }
    return value;
  }
  set(key, value) {
    if (this.young.size >= this.limit) {
      this.old = this.young;
      this.young = new Map();
    }
    this.young.set(key, value);
  }
}
