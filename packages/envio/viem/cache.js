// A bounded map that keeps recently used entries: two generations, and a
// full young one becomes the old one. A hit costs one or two Map lookups,
// where an LRU reorders on every read.
export class Cache {
  constructor(limit) {
    this.limit = limit;
    this.young = new Map();
    this.old = new Map();
  }
  get(key) {
    const value = this.young.get(key);
    if (value !== undefined) return value;
    const old = this.old.get(key);
    if (old !== undefined) this.set(key, old);
    return old;
  }
  set(key, value) {
    if (this.young.size >= this.limit) {
      this.old = this.young;
      this.young = new Map();
    }
    this.young.set(key, value);
  }
}
