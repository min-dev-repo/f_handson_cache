interface Entry<V> {
  value: V;
  expiresAt: number;
}

export class TtlCache<V> {
  private store: Record<string, Entry<V>> = {};
  private timer: NodeJS.Timeout;

  constructor(private defaultTtlMs: number) {
    this.timer = setInterval(() => {
      const now = Date.now();
      for (const key of Object.keys(this.store)) {
        if (this.store[key]!.expiresAt < now) {
          delete this.store[key];
        }
      }
    }, 1000);
  }

  set(key: string, value: V, ttlMs = this.defaultTtlMs): void {
    this.store[key] = { value, expiresAt: Date.now() + ttlMs };
  }

  get(key: string): V | undefined {
    const entry = this.store[key];
    if (!entry || entry.expiresAt < Date.now()) {
      return undefined;
    }
    return entry.value;
  }

  size(): number {
    return Object.keys(this.store).length;
  }
}