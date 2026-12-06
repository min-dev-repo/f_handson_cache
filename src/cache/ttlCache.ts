export interface TtlCacheOptions {
  /** Default time-to-live in milliseconds. Positive safe integer. */
  defaultTtlMs: number;
  /** Maximum number of entries kept. Positive safe integer. */
  maxSize: number;
  /** Clock returning milliseconds as a non-negative safe integer. Defaults to `Date.now`. */
  now?: () => number;
}

interface Entry<V> {
  value: V;
  expiresAt: number;
}

function assertPositiveSafeInteger(value: unknown, name: string): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
}

function assertKey(key: unknown): asserts key is string {
  if (typeof key !== "string") {
    throw new TypeError("key must be a string");
  }
}

function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * LRU cache with per-entry TTL. Entries expire when `now >= expiresAt`.
 * Expired entries are removed lazily on access, when a full cache needs a slot, or via `prune()`;
 * no timers are used.
 */
export class TtlCache<V> {
  private readonly store = new Map<string, Entry<V>>();
  private readonly defaultTtlMs: number;
  private readonly maxSize: number;
  private readonly clock: () => number;
  // Highest timestamp observed; a clock that moves backwards must not revive expired entries.
  private lastNow = 0;
  // Lower bound on every stored expiresAt, so full-cache inserts and prune() skip the scan when nothing can be expired.
  private nextExpiry = Number.POSITIVE_INFINITY;

  constructor(options: TtlCacheOptions) {
    if (typeof options !== "object" || options === null) {
      throw new TypeError("options must be an object");
    }
    const { defaultTtlMs, maxSize, now } = options;
    assertPositiveSafeInteger(defaultTtlMs, "defaultTtlMs");
    assertPositiveSafeInteger(maxSize, "maxSize");
    if (now !== undefined && typeof now !== "function") {
      throw new TypeError("now must be a function");
    }
    this.defaultTtlMs = defaultTtlMs;
    this.maxSize = maxSize;
    this.clock = now ?? Date.now;
  }

  set(key: string, value: V, ttlMs?: number): void {
    assertKey(key);
    const ttl = ttlMs === undefined ? this.defaultTtlMs : ttlMs;
    assertPositiveSafeInteger(ttl, "ttlMs");
    const now = this.readNow();
    const expiresAt = now + ttl;
    if (expiresAt > Number.MAX_SAFE_INTEGER) {
      throw new RangeError("ttlMs is too large for the current time");
    }

    if (this.store.has(key)) {
      // Re-inserting moves the key to the most-recently-used position.
      this.store.delete(key);
    } else if (this.store.size >= this.maxSize) {
      // Reclaim expired slots before evicting live data.
      this.removeExpired(now);
      if (this.store.size >= this.maxSize) {
        const lru = this.store.keys().next();
        if (!lru.done) {
          this.store.delete(lru.value);
        }
      }
    }
    this.store.set(key, { value, expiresAt });
    if (expiresAt < this.nextExpiry) {
      this.nextExpiry = expiresAt;
    }
  }

  get(key: string): V | undefined {
    assertKey(key);
    const entry = this.liveEntry(key);
    if (entry === undefined) {
      return undefined;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  /** Reports whether a live entry exists. Does not change LRU order. */
  has(key: string): boolean {
    assertKey(key);
    return this.liveEntry(key) !== undefined;
  }

  /** Removes the key. Returns true only if a live entry was removed. */
  delete(key: string): boolean {
    assertKey(key);
    const live = this.liveEntry(key) !== undefined;
    this.store.delete(key);
    return live;
  }

  clear(): void {
    this.store.clear();
    this.nextExpiry = Number.POSITIVE_INFINITY;
  }

  /**
   * Removes entries expired at `now` and returns how many were removed.
   * `now` defaults to the clock. Time never moves backwards: a `now` earlier than one already
   * observed is treated as the latest observed time, and a later `now` is used by later calls.
   */
  prune(now?: number): number {
    if (now === undefined) {
      return this.removeExpired(this.readNow());
    }
    if (!isTimestamp(now)) {
      throw new RangeError("now must be a non-negative safe integer");
    }
    return this.removeExpired(this.observe(now));
  }

  /** Number of live entries. Prunes expired entries first. */
  size(): number {
    this.prune();
    return this.store.size;
  }

  private liveEntry(key: string): Entry<V> | undefined {
    const entry = this.store.get(key);
    if (entry === undefined) {
      return undefined;
    }
    if (this.readNow() >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry;
  }

  private removeExpired(now: number): number {
    if (now < this.nextExpiry) {
      return 0;
    }
    let removed = 0;
    let next = Number.POSITIVE_INFINITY;
    for (const [key, entry] of this.store) {
      if (now >= entry.expiresAt) {
        this.store.delete(key);
        removed++;
      } else if (entry.expiresAt < next) {
        next = entry.expiresAt;
      }
    }
    this.nextExpiry = next;
    return removed;
  }

  private readNow(): number {
    const clock = this.clock;
    const now: unknown = clock();
    if (!isTimestamp(now)) {
      throw new TypeError("clock must return a non-negative safe integer");
    }
    return this.observe(now);
  }

  private observe(now: number): number {
    if (now > this.lastNow) {
      this.lastNow = now;
    }
    return this.lastNow;
  }
}
