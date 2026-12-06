import { afterEach, describe, expect, it, vi } from "vitest";
import { TtlCache, type TtlCacheOptions } from "./ttlCache";

function setup<V = string>(overrides: Partial<TtlCacheOptions> = {}) {
  let t = 0;
  const clock = {
    now: (): number => t,
    advance: (ms: number): void => {
      t += ms;
    },
    setTime: (ms: number): void => {
      t = ms;
    },
  };
  const cache = new TtlCache<V>({ defaultTtlMs: 1000, maxSize: 3, now: clock.now, ...overrides });
  return { cache, clock };
}

const asNumber = (value: unknown): number => value as number;
const asString = (value: unknown): string => value as string;

const invalidPositiveIntegers: unknown[] = [
  0,
  -1,
  -0.5,
  1.5,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  Number.MAX_SAFE_INTEGER + 1,
  "1000",
  null,
  true,
  {},
];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("constructor validation", () => {
  it.each([null, undefined, 42, "options"])("rejects non-object options %j", (options) => {
    expect(() => new TtlCache(options as unknown as TtlCacheOptions)).toThrow(TypeError);
  });

  it.each([...invalidPositiveIntegers, undefined])("rejects defaultTtlMs %j", (value) => {
    expect(() => new TtlCache({ defaultTtlMs: asNumber(value), maxSize: 1 })).toThrow(RangeError);
  });

  it.each([...invalidPositiveIntegers, undefined])("rejects maxSize %j", (value) => {
    expect(() => new TtlCache({ defaultTtlMs: 1, maxSize: asNumber(value) })).toThrow(RangeError);
  });

  it.each([null, 123, "Date.now", {}])("rejects non-function now %j", (now) => {
    expect(
      () => new TtlCache({ defaultTtlMs: 1, maxSize: 1, now: now as unknown as () => number }),
    ).toThrow(TypeError);
  });

  it("accepts the smallest valid values", () => {
    const { cache } = setup({ defaultTtlMs: 1, maxSize: 1 });
    cache.set("a", "A");
    expect(cache.get("a")).toBe("A");
  });
});

describe("input validation on operations", () => {
  it.each(invalidPositiveIntegers)("set rejects ttlMs %j", (ttl) => {
    const { cache } = setup();
    expect(() => cache.set("a", "A", asNumber(ttl))).toThrow(RangeError);
    expect(cache.has("a")).toBe(false);
  });

  it("set uses the default TTL when ttlMs is undefined", () => {
    const { cache, clock } = setup();
    cache.set("a", "A", undefined);
    clock.advance(999);
    expect(cache.get("a")).toBe("A");
    clock.advance(1);
    expect(cache.get("a")).toBeUndefined();
  });

  it.each([1, null, undefined, {}, Symbol("k")])("rejects non-string key %s", (key) => {
    const { cache } = setup();
    const k = asString(key);
    expect(() => cache.set(k, "A")).toThrow(TypeError);
    expect(() => cache.get(k)).toThrow(TypeError);
    expect(() => cache.has(k)).toThrow(TypeError);
    expect(() => cache.delete(k)).toThrow(TypeError);
  });

  it("does not coerce keys: 1 and '1' are not the same key", () => {
    const { cache } = setup();
    cache.set("1", "one");
    expect(() => cache.get(asString(1))).toThrow(TypeError);
  });

  it("rejects an expiry that would exceed Number.MAX_SAFE_INTEGER", () => {
    const { cache, clock } = setup();
    clock.setTime(Number.MAX_SAFE_INTEGER - 10);
    expect(() => cache.set("a", "A", 11)).toThrow(RangeError);
    expect(cache.has("a")).toBe(false);
    cache.set("b", "B", 10); // expiresAt === Number.MAX_SAFE_INTEGER is allowed
    clock.setTime(Number.MAX_SAFE_INTEGER - 1);
    expect(cache.has("b")).toBe(true);
    clock.setTime(Number.MAX_SAFE_INTEGER);
    expect(cache.has("b")).toBe(false);
  });

  it("a rejected set changes no state (no insert, no eviction, no LRU change)", () => {
    const { cache } = setup({ maxSize: 2 });
    cache.set("a", "A");
    cache.set("b", "B");
    expect(() => cache.set("c", "C", Number.NaN)).toThrow(RangeError);
    expect(() => cache.set(asString(7), "C")).toThrow(TypeError);
    expect(cache.size()).toBe(2);
    expect(cache.has("a")).toBe(true);
    expect(cache.has("b")).toBe(true);
    cache.set("c", "C");
    expect(cache.has("a")).toBe(false); // "a" is still LRU
    expect(cache.has("b")).toBe(true);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5, "0", undefined, null])(
    "throws when the clock returns %j",
    (bad) => {
      let value: unknown = 0;
      const cache = new TtlCache<string>({ defaultTtlMs: 1000, maxSize: 2, now: () => asNumber(value) });
      cache.set("a", "A");
      value = bad;
      expect(() => cache.set("b", "B")).toThrow(TypeError);
      expect(() => cache.get("a")).toThrow(TypeError);
      expect(() => cache.has("a")).toThrow(TypeError);
      expect(() => cache.prune()).toThrow(TypeError);
      expect(() => cache.size()).toThrow(TypeError);
      value = 0;
      expect(cache.get("a")).toBe("A");
      expect(cache.has("b")).toBe(false);
    },
  );

  it("propagates clock errors without changing state", () => {
    let fail = false;
    const cache = new TtlCache<string>({
      defaultTtlMs: 1000,
      maxSize: 2,
      now: () => {
        if (fail) throw new Error("clock failure");
        return 0;
      },
    });
    cache.set("a", "A");
    fail = true;
    expect(() => cache.set("b", "B")).toThrow("clock failure");
    fail = false;
    expect(cache.size()).toBe(1);
  });

  it("does not include values in error messages", () => {
    const { cache } = setup();
    try {
      cache.set("a", "secret-value", -1);
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain("secret-value");
    }
  });
});

describe("expiry boundary (now >= expiresAt)", () => {
  it("is live at window - 1, expired at window and window + 1", () => {
    const { cache, clock } = setup();
    cache.set("a", "A", 1000);
    cache.set("b", "B", 1000);
    cache.set("c", "C", 1000);
    clock.setTime(999);
    expect(cache.get("a")).toBe("A");
    expect(cache.has("b")).toBe(true);
    clock.setTime(1000);
    expect(cache.get("a")).toBeUndefined();
    expect(cache.has("b")).toBe(false);
    clock.setTime(1001);
    expect(cache.get("c")).toBeUndefined();
  });

  it("ttlMs = 1 expires on the next millisecond", () => {
    const { cache, clock } = setup();
    cache.set("a", "A", 1);
    expect(cache.get("a")).toBe("A");
    clock.advance(1);
    expect(cache.get("a")).toBeUndefined();
  });

  it("deletes the expired entry on get and on has", () => {
    const { cache, clock } = setup();
    cache.set("a", "A");
    cache.set("b", "B");
    clock.advance(1000);
    expect(cache.get("a")).toBeUndefined();
    expect(cache.has("b")).toBe(false);
    clock.setTime(0); // even if the clock is reset, the deleted entries stay gone
    expect(cache.has("a")).toBe(false);
    expect(cache.has("b")).toBe(false);
    expect(cache.prune()).toBe(0);
  });

  it("per-call ttlMs overrides the default", () => {
    const { cache, clock } = setup({ defaultTtlMs: 100 });
    cache.set("short", "S");
    cache.set("long", "L", 500);
    clock.advance(100);
    expect(cache.has("short")).toBe(false);
    expect(cache.has("long")).toBe(true);
    clock.advance(400);
    expect(cache.has("long")).toBe(false);
  });

  it("overwriting a key replaces the value and resets the TTL", () => {
    const { cache, clock } = setup();
    cache.set("a", "A1");
    clock.advance(900);
    cache.set("a", "A2");
    clock.advance(999);
    expect(cache.get("a")).toBe("A2");
    clock.advance(1);
    expect(cache.get("a")).toBeUndefined();
  });

  it("get does not extend the TTL", () => {
    const { cache, clock } = setup();
    cache.set("a", "A");
    clock.advance(999);
    expect(cache.get("a")).toBe("A");
    clock.advance(1);
    expect(cache.get("a")).toBeUndefined();
  });

  it("a clock moving backwards does not revive expired entries", () => {
    const { cache, clock } = setup();
    cache.set("a", "A", 1000);
    cache.set("b", "B", 5000);
    clock.setTime(1500);
    expect(cache.get("b")).toBe("B"); // observes t = 1500
    clock.setTime(500);
    expect(cache.get("a")).toBeUndefined();
    expect(cache.has("b")).toBe(true);
  });

  it("a clock moving backwards does not extend new entries", () => {
    const { cache, clock } = setup();
    clock.setTime(2000);
    expect(cache.has("x")).toBe(false);
    cache.set("warm", "W"); // observes t = 2000
    clock.setTime(0);
    cache.set("a", "A", 1000); // expiresAt is based on 2000, not 0
    clock.setTime(2999);
    expect(cache.has("a")).toBe(true);
    clock.setTime(3000);
    expect(cache.has("a")).toBe(false);
  });

  it("stores undefined values and has() distinguishes them from missing keys", () => {
    const { cache, clock } = setup<string | undefined>();
    cache.set("u", undefined);
    expect(cache.get("u")).toBeUndefined();
    expect(cache.has("u")).toBe(true);
    expect(cache.has("missing")).toBe(false);
    clock.advance(1000);
    expect(cache.has("u")).toBe(false);
  });

  it("returns the stored value by reference", () => {
    const { cache } = setup<{ n: number }>();
    const value = { n: 1 };
    cache.set("a", value);
    expect(cache.get("a")).toBe(value);
  });
});

describe("LRU capacity", () => {
  it("holds exactly maxSize entries and evicts the LRU at maxSize + 1", () => {
    const { cache } = setup({ maxSize: 3 });
    cache.set("a", "A");
    cache.set("b", "B");
    cache.set("c", "C");
    expect(cache.size()).toBe(3);
    expect(["a", "b", "c"].every((k) => cache.has(k))).toBe(true);
    cache.set("d", "D");
    expect(cache.size()).toBe(3);
    expect(cache.has("a")).toBe(false);
    expect(["b", "c", "d"].every((k) => cache.has(k))).toBe(true);
  });

  it("a successful get marks the key as most recently used", () => {
    const { cache } = setup({ maxSize: 2 });
    cache.set("a", "A");
    cache.set("b", "B");
    expect(cache.get("a")).toBe("A");
    cache.set("c", "C");
    expect(cache.has("a")).toBe(true);
    expect(cache.has("b")).toBe(false);
  });

  it("a missed get does not change LRU order", () => {
    const { cache } = setup({ maxSize: 2 });
    cache.set("a", "A");
    cache.set("b", "B");
    expect(cache.get("zzz")).toBeUndefined();
    cache.set("c", "C");
    expect(cache.has("a")).toBe(false);
  });

  it("has() does not change LRU order", () => {
    const { cache } = setup({ maxSize: 2 });
    cache.set("a", "A");
    cache.set("b", "B");
    expect(cache.has("a")).toBe(true);
    cache.set("c", "C");
    expect(cache.has("a")).toBe(false);
    expect(cache.has("b")).toBe(true);
  });

  it("overwriting an existing key does not evict and moves it to most recently used", () => {
    const { cache } = setup({ maxSize: 2 });
    cache.set("a", "A");
    cache.set("b", "B");
    cache.set("a", "A2");
    expect(cache.size()).toBe(2);
    expect(cache.get("b")).toBe("B");
    expect(cache.get("a")).toBe("A2");
    cache.set("c", "C"); // LRU is now "b"
    expect(cache.has("b")).toBe(false);
    expect(cache.has("a")).toBe(true);
  });

  it("maxSize = 1 keeps only the latest key", () => {
    const { cache } = setup({ maxSize: 1 });
    cache.set("a", "A");
    cache.set("b", "B");
    expect(cache.has("a")).toBe(false);
    expect(cache.get("b")).toBe("B");
  });

  it("drops expired entries before evicting a live LRU entry when full", () => {
    const { cache, clock } = setup({ maxSize: 2 });
    cache.set("a", "A", 1000);
    cache.set("b", "B", 10);
    clock.advance(10);
    cache.set("c", "C");
    expect(cache.size()).toBe(2);
    expect(cache.get("a")).toBe("A");
    expect(cache.has("b")).toBe(false);
    expect(cache.get("c")).toBe("C");
  });

  it("evicts the live LRU entry when a newer entry is one millisecond from expiry", () => {
    const { cache, clock } = setup({ maxSize: 2 });
    cache.set("a", "A", 1000);
    cache.set("b", "B", 10);
    clock.advance(9);
    cache.set("c", "C");
    expect(cache.has("a")).toBe(false);
    expect(cache.has("b")).toBe(true);
    expect(cache.has("c")).toBe(true);
  });

  it("reclaims an expired slot whose entry was added to an already-full cache", () => {
    const { cache, clock } = setup({ maxSize: 3 });
    cache.set("a", "A", 1000);
    cache.set("b", "B", 1000);
    cache.set("c", "C", 1000);
    cache.set("d", "D", 5); // evicts "a"
    clock.advance(5);
    cache.set("e", "E");
    expect(cache.has("b")).toBe(true);
    expect(cache.has("c")).toBe(true);
    expect(cache.has("d")).toBe(false);
    expect(cache.has("e")).toBe(true);
  });

  it("reclaims expired slots after the earliest-expiring key was overwritten or deleted", () => {
    const { cache, clock } = setup({ maxSize: 2 });
    cache.set("a", "A", 10);
    cache.set("a", "A2", 1000);
    cache.set("b", "B", 50);
    clock.advance(50);
    cache.set("c", "C");
    expect(cache.get("a")).toBe("A2");
    expect(cache.has("b")).toBe(false);
    expect(cache.delete("a")).toBe(true);
    cache.set("d", "D", 20);
    clock.advance(20);
    cache.set("e", "E");
    expect(cache.has("c")).toBe(true);
    expect(cache.has("d")).toBe(false);
    expect(cache.has("e")).toBe(true);
  });

  it("delete frees a slot so no eviction happens", () => {
    const { cache } = setup({ maxSize: 2 });
    cache.set("a", "A");
    cache.set("b", "B");
    expect(cache.delete("a")).toBe(true);
    cache.set("c", "C");
    expect(cache.has("b")).toBe(true);
    expect(cache.has("c")).toBe(true);
  });
});

describe("prototype-named keys", () => {
  const dangerous = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "prototype", ""];

  it("an empty cache returns nothing for prototype-named keys", () => {
    const { cache } = setup();
    for (const key of dangerous) {
      expect(cache.get(key)).toBeUndefined();
      expect(cache.has(key)).toBe(false);
      expect(cache.delete(key)).toBe(false);
    }
  });

  it("stores and returns prototype-named keys as ordinary entries", () => {
    const { cache } = setup<string>({ maxSize: dangerous.length });
    for (const key of dangerous) cache.set(key, `v:${key}`);
    expect(cache.size()).toBe(dangerous.length);
    for (const key of dangerous) expect(cache.get(key)).toBe(`v:${key}`);
  });

  it("does not pollute Object.prototype", () => {
    const before = Object.getOwnPropertyNames(Object.prototype).sort();
    const { cache } = setup<Record<string, unknown>>();
    cache.set("__proto__", { polluted: true });
    cache.set("constructor", { prototype: { polluted: true } });
    expect(cache.get("__proto__")).toEqual({ polluted: true });
    expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(before);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });
});

describe("bounded memory and cleanup", () => {
  it("never grows past maxSize with many one-off keys", () => {
    const { cache } = setup({ maxSize: 100 });
    for (let i = 0; i < 10_000; i++) cache.set(`k${i}`, "v");
    expect(cache.size()).toBe(100);
    expect(cache.has("k9899")).toBe(false);
    expect(cache.has("k9900")).toBe(true);
    expect(cache.has("k9999")).toBe(true);
  });

  it("prune removes only expired entries and returns the count", () => {
    const { cache, clock } = setup({ maxSize: 5 });
    cache.set("a", "A", 100);
    cache.set("b", "B", 200);
    cache.set("c", "C", 300);
    clock.setTime(99);
    expect(cache.prune()).toBe(0);
    clock.setTime(200);
    expect(cache.prune()).toBe(2);
    expect(cache.has("c")).toBe(true);
    expect(cache.prune()).toBe(0);
  });

  it("prune(now) removes entries expired at the given time", () => {
    const { cache } = setup({ maxSize: 5 });
    cache.set("a", "A", 100);
    cache.set("b", "B", 200);
    cache.set("c", "C", 300);
    expect(cache.prune(99)).toBe(0);
    expect(cache.prune(200)).toBe(2);
    expect(cache.prune(201)).toBe(0);
    expect(cache.has("c")).toBe(true);
  });

  it("prune(now) never moves time backwards", () => {
    const { cache, clock } = setup({ maxSize: 5 });
    cache.set("a", "A", 100);
    clock.setTime(500);
    cache.set("warm", "W", 5000); // observes t = 500
    expect(cache.prune(0)).toBe(1);
    expect(cache.has("warm")).toBe(true);
  });

  it("prune(now) advances the time later operations use", () => {
    const { cache } = setup({ maxSize: 5 });
    cache.set("a", "A", 2000);
    expect(cache.prune(1000)).toBe(0);
    cache.set("b", "B", 1000); // expiresAt is based on 1000, not the clock's 0
    expect(cache.prune(1999)).toBe(0);
    expect(cache.prune(2000)).toBe(2);
  });

  it("prune(now) does not read the clock", () => {
    let calls = 0;
    const cache = new TtlCache<string>({
      defaultTtlMs: 1000,
      maxSize: 2,
      now: () => {
        calls++;
        return 0;
      },
    });
    cache.set("a", "A");
    calls = 0;
    expect(cache.prune(1000)).toBe(1);
    expect(calls).toBe(0);
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, "0", null, {}])(
    "prune rejects now %j without changing state",
    (bad) => {
      const { cache } = setup();
      cache.set("a", "A", 10);
      expect(() => cache.prune(asNumber(bad))).toThrow(RangeError);
      expect(cache.has("a")).toBe(true);
      expect(cache.prune(9)).toBe(0);
      expect(cache.prune(10)).toBe(1);
    },
  );

  it("size counts only live entries", () => {
    const { cache, clock } = setup();
    cache.set("a", "A", 100);
    cache.set("b", "B", 200);
    expect(cache.size()).toBe(2);
    clock.setTime(100);
    expect(cache.size()).toBe(1);
    clock.setTime(200);
    expect(cache.size()).toBe(0);
  });

  it("delete returns true only for live entries", () => {
    const { cache, clock } = setup();
    cache.set("a", "A");
    cache.set("b", "B", 10);
    expect(cache.delete("a")).toBe(true);
    expect(cache.delete("a")).toBe(false);
    clock.advance(10);
    expect(cache.delete("b")).toBe(false);
    expect(cache.prune()).toBe(0); // the expired entry was still removed
  });

  it("clear removes everything", () => {
    const { cache } = setup();
    cache.set("a", "A");
    cache.set("b", "B");
    cache.clear();
    expect(cache.size()).toBe(0);
    expect(cache.has("a")).toBe(false);
  });

  it("schedules no timers", () => {
    vi.useFakeTimers();
    const intervalSpy = vi.spyOn(globalThis, "setInterval");
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const cache = new TtlCache<string>({ defaultTtlMs: 1000, maxSize: 2 });
    cache.set("a", "A");
    cache.get("a");
    cache.has("a");
    cache.prune();
    cache.size();
    cache.delete("a");
    cache.clear();
    expect(vi.getTimerCount()).toBe(0);
    expect(intervalSpy).not.toHaveBeenCalled();
    expect(timeoutSpy).not.toHaveBeenCalled();
  });
});

describe("default clock", () => {
  it("uses Date.now when no clock is injected", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const cache = new TtlCache<string>({ defaultTtlMs: 1000, maxSize: 2 });
    cache.set("a", "A");
    vi.advanceTimersByTime(999);
    expect(cache.get("a")).toBe("A");
    vi.advanceTimersByTime(1);
    expect(cache.get("a")).toBeUndefined();
  });
});
