// Index pin centers by reveal range. Each pin lives in exactly one bucket,
// regardless of how large its radius is or where the scene bounds end.
export class RevealIndex {
  entries = new Map();
  #ranges = new Map();
  #unbounded = new Set();
  #order = 0;

  set(note, settings, span) {
    const order = this.entries.get(note)?.order ?? this.#order++;
    this.delete(note);
    const entry = {note, settings, span, order};
    this.entries.set(note, entry);
    if (!Number.isFinite(span)) {
      this.#unbounded.add(entry);
      return;
    }
    entry.size = 2 ** Math.ceil(Math.log2(Math.max(1, span)));
    entry.key = `${Math.floor(note.x / entry.size)},${Math.floor(note.y / entry.size)}`;
    let buckets = this.#ranges.get(entry.size);
    if (!buckets) this.#ranges.set(entry.size, buckets = new Map());
    let bucket = buckets.get(entry.key);
    if (!bucket) buckets.set(entry.key, bucket = new Set());
    bucket.add(entry);
  }

  delete(note) {
    const entry = this.entries.get(note);
    if (!entry) return;
    this.entries.delete(note);
    if (!Number.isFinite(entry.span)) {
      this.#unbounded.delete(entry);
      return;
    }
    const buckets = this.#ranges.get(entry.size);
    const bucket = buckets.get(entry.key);
    bucket.delete(entry);
    if (!bucket.size) buckets.delete(entry.key);
    if (!buckets.size) this.#ranges.delete(entry.size);
  }

  *near({x, y}) {
    if (this.entries.size < 32) {
      yield* this.entries.values();
      return;
    }
    yield* this.#unbounded;
    for (const [size, buckets] of this.#ranges) {
      const column = Math.floor(x / size);
      const row = Math.floor(y / size);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const bucket = buckets.get(`${column + dx},${row + dy}`);
          if (bucket) yield* bucket;
        }
      }
    }
  }
}
