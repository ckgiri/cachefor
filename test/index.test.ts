import { afterEach, describe, expect, it, expectTypeOf, vi } from 'vitest';
import main, {
  cachefor, memoize, parseTtl, TtlError,
  type Cache, type CacheOptions, type EvictReason, type Memoized,
} from '../src/index';

/** A controllable clock. */
function clock(start = 1_000_000) {
  let t = start;
  const now = () => t;
  return { now, tick: (ms: number) => void (t += ms), set: (ms: number) => void (t = ms) };
}

type Ev = [unknown, unknown, EvictReason];
function setup<V = unknown, K = string>(ttl: Parameters<typeof cachefor>[0], opts: CacheOptions<V, K> = {}) {
  const c = clock();
  const evicted: Ev[] = [];
  const cache = cachefor<V, K>(ttl as never, { now: c.now, onEvict: (v, k, r) => evicted.push([v, k, r]), ...opts });
  return { cache, evicted, ...c };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('default export', () => {
  it('creates a cache and has the helpers attached', () => {
    const cache = main('5m');
    cache.set('a', 1);
    expect(cache.get('a')).toBe(1);
    expect(main.cachefor).toBe(cachefor);
    expect(main.memoize).toBe(memoize);
    expect(main.parseTtl).toBe(parseTtl);
    expect(main.TtlError).toBe(TtlError);
  });
});

describe('basics', () => {
  it('get / set / has / delete / clear / size', () => {
    const { cache } = setup<number>('5m');
    expect(cache.get('a')).toBeUndefined();
    expect(cache.has('a')).toBe(false);
    expect(cache.size).toBe(0);
    expect(cache.set('a', 1)).toBe(cache);
    cache.set('b', 2).set('c', 3);
    expect(cache.get('a')).toBe(1);
    expect(cache.has('b')).toBe(true);
    expect(cache.size).toBe(3);
    expect(cache.delete('b')).toBe(true);
    expect(cache.delete('b')).toBe(false);
    expect(cache.has('b')).toBe(false);
    expect(cache.size).toBe(2);
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get('a')).toBeUndefined();
  });

  it('stores falsy values and undefined', () => {
    const { cache } = setup<unknown>('1m');
    cache.set('zero', 0).set('empty', '').set('null', null).set('undef', undefined).set('false', false);
    expect(cache.get('zero')).toBe(0);
    expect(cache.get('empty')).toBe('');
    expect(cache.get('null')).toBe(null);
    expect(cache.has('undef')).toBe(true);
    expect(cache.get('false')).toBe(false);
    expect(cache.size).toBe(5);
  });

  it('supports non-string keys', () => {
    const { cache } = setup<string, object | number>('1m');
    const k = {};
    cache.set(k, 'obj').set(1, 'one');
    expect(cache.get(k)).toBe('obj');
    expect(cache.get({})).toBeUndefined();
    expect(cache.get(1)).toBe('one');
  });

  it('accepts numbers and strings as TTLs', () => {
    const { cache, tick } = setup<number>(1500);
    cache.set('a', 1);
    tick(1499);
    expect(cache.get('a')).toBe(1);
    tick(1);
    expect(cache.get('a')).toBeUndefined();
  });

  it('works with the real clock by default', () => {
    vi.useFakeTimers();
    const cache = cachefor<number>('1s');
    cache.set('a', 1);
    vi.advanceTimersByTime(999);
    expect(cache.get('a')).toBe(1);
    vi.advanceTimersByTime(1);
    expect(cache.get('a')).toBeUndefined();
  });

  it('follows fake timers installed after the cache was created', () => {
    const cache = cachefor<number>('1s');
    vi.useFakeTimers();
    cache.set('a', 1);
    vi.advanceTimersByTime(1000);
    expect(cache.get('a')).toBeUndefined();
  });

  it('validates arguments', () => {
    expect(() => cachefor('5 parsecs' as '5m')).toThrow(TtlError);
    expect(() => cachefor(-1)).toThrow(TtlError);
    expect(() => cachefor('1m', { max: 0 })).toThrow(RangeError);
    expect(() => cachefor('1m', { max: 1.5 })).toThrow(RangeError);
    expect(() => cachefor('1m', { max: NaN })).toThrow(RangeError);
    expect(() => cachefor('1m', { now: 5 as never })).toThrow(TypeError);
    expect(() => cachefor('1m', { onEvict: 'x' as never })).toThrow(TypeError);
    expect(() => cachefor('1m', { staleWhileRevalidate: 'later' as never })).toThrow(TtlError);
    expect(() => cachefor('1m', { pruneInterval: 0 })).toThrow(RangeError);
    expect(() => cachefor('1m', { pruneInterval: '30d' })).toThrow(RangeError);
    expect(() => cachefor('1m', { pruneInterval: Infinity })).toThrow(RangeError);
    expect(cachefor('1m', { max: Infinity })).toBeDefined();
    const { cache } = setup('1m');
    expect(() => cache.set('a', 1, 'soon' as never)).toThrow(TtlError);
    expect(() => cache.set('a', 1, -5)).toThrow(TtlError);
    expect(cache.has('a')).toBe(false);
  });
});

describe('expiry', () => {
  it('expires entries lazily after the TTL', () => {
    const { cache, tick, evicted } = setup<number>('5m');
    cache.set('a', 1);
    tick(5 * 60_000 - 1);
    expect(cache.get('a')).toBe(1);
    expect(cache.has('a')).toBe(true);
    tick(1);
    expect(evicted).toEqual([]);
    expect(cache.has('a')).toBe(false);
    expect(evicted).toEqual([[1, 'a', 'expired']]);
    expect(cache.get('a')).toBeUndefined();
    expect(evicted).toHaveLength(1);
  });

  it('per-entry TTL overrides the default', () => {
    const { cache, tick } = setup<number>('1h');
    cache.set('short', 1, '10s');
    cache.set('long', 2, '2h');
    cache.set('ms', 3, 500);
    cache.set('forever', 4, 'forever');
    tick(500);
    expect(cache.get('ms')).toBeUndefined();
    tick(9_500);
    expect(cache.get('short')).toBeUndefined();
    tick(60 * 60_000);
    expect(cache.get('long')).toBe(2);
    tick(60 * 60_000);
    expect(cache.get('long')).toBeUndefined();
    tick(1e12);
    expect(cache.get('forever')).toBe(4);
  });

  it('Infinity never expires', () => {
    const { cache, tick } = setup<number>(Infinity);
    cache.set('a', 1);
    tick(1e15);
    expect(cache.get('a')).toBe(1);
    expect(cache.ttl('a')).toBe(Infinity);
    expect(cache.size).toBe(1);
  });

  it('ttl 0 does not store (and removes the old value)', () => {
    const { cache, evicted } = setup<number>('1m');
    cache.set('a', 1);
    cache.set('a', 2, 0);
    expect(cache.has('a')).toBe(false);
    expect(evicted).toEqual([[1, 'a', 'replaced']]);
    const zero = cachefor<number>(0);
    zero.set('a', 1);
    expect(zero.has('a')).toBe(false);
    expect(zero.size).toBe(0);
  });

  it('re-setting a key restarts its TTL', () => {
    const { cache, tick } = setup<number>('10s');
    cache.set('a', 1);
    tick(8_000);
    cache.set('a', 2);
    tick(8_000);
    expect(cache.get('a')).toBe(2);
  });

  it('ttl(key) returns the remaining time', () => {
    const { cache, tick } = setup<number>('1m');
    expect(cache.ttl('missing')).toBeUndefined();
    cache.set('a', 1);
    expect(cache.ttl('a')).toBe(60_000);
    tick(15_000);
    expect(cache.ttl('a')).toBe(45_000);
    tick(45_000);
    expect(cache.ttl('a')).toBeUndefined();
  });

  it('size and iteration skip expired entries', () => {
    const { cache, tick } = setup<number>('1m');
    cache.set('a', 1).set('b', 2, '10s').set('c', 3);
    tick(10_000);
    expect(cache.size).toBe(2);
    expect([...cache.keys()]).toEqual(['a', 'c']);
    expect([...cache.values()]).toEqual([1, 3]);
    expect([...cache.entries()]).toEqual([['a', 1], ['c', 3]]);
    expect([...cache]).toEqual([['a', 1], ['c', 3]]);
    expect(new Map(cache).get('c')).toBe(3);
  });

  it('peek does not remove expired entries', () => {
    const { cache, tick, evicted } = setup<number>('1m');
    cache.set('a', 1);
    tick(60_000);
    expect(cache.peek('a')).toBeUndefined();
    expect(evicted).toEqual([]);
  });

  it('prune() removes expired entries and reports them', () => {
    const { cache, tick, evicted } = setup<number>('1m');
    cache.set('a', 1).set('b', 2, '2m').set('c', 3, '10s');
    expect(cache.prune()).toBe(0);
    tick(60_000);
    expect(cache.prune()).toBe(2);
    expect(evicted).toEqual([[1, 'a', 'expired'], [3, 'c', 'expired']]);
    expect([...cache.keys()]).toEqual(['b']);
    expect(cache.prune()).toBe(0);
  });

  it('sliding resets the TTL on get and getOrSet hits, but not peek or has', async () => {
    const { cache, tick } = setup<number>('10s', { sliding: true });
    cache.set('a', 1);
    tick(8_000);
    expect(cache.get('a')).toBe(1);
    tick(8_000);
    expect(cache.peek('a')).toBe(1);
    expect(cache.has('a')).toBe(true);
    tick(1_000);
    expect(await cache.getOrSet('a', () => 99)).toBe(1);
    tick(9_999);
    expect(cache.ttl('a')).toBe(1);
    tick(1);
    expect(cache.get('a')).toBeUndefined();
  });

  it('sliding keeps per-entry TTLs', () => {
    const { cache, tick } = setup<number>('1h', { sliding: true });
    cache.set('a', 1, '1s');
    tick(900);
    cache.get('a');
    expect(cache.ttl('a')).toBe(1000);
  });
});

describe('pruneInterval', () => {
  it('prunes on an unref()d interval', () => {
    vi.useFakeTimers();
    const unref = vi.fn();
    const real = globalThis.setInterval;
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms: number) => {
      const t = real(fn, ms) as unknown as { unref?: () => void };
      const original = t.unref?.bind(t);
      t.unref = () => {
        unref();
        original?.();
      };
      return t;
    }) as typeof setInterval);
    const evicted: Ev[] = [];
    const cache = cachefor<number>('1m', { pruneInterval: '30s', onEvict: (v, k, r) => evicted.push([v, k, r]) });
    expect(unref).toHaveBeenCalledOnce();
    cache.set('a', 1);
    vi.advanceTimersByTime(30_000);
    expect(evicted).toEqual([]);
    vi.advanceTimersByTime(30_000);
    expect(evicted).toEqual([[1, 'a', 'expired']]);
  });

  it('does not start a timer unless asked', () => {
    const spy = vi.spyOn(globalThis, 'setInterval');
    const spyT = vi.spyOn(globalThis, 'setTimeout');
    const cache = cachefor<number>('1m', { max: 10, staleWhileRevalidate: '1m', sliding: true });
    cache.set('a', 1);
    cache.get('a');
    expect(spy).not.toHaveBeenCalled();
    expect(spyT).not.toHaveBeenCalled();
  });
});

describe('LRU (max)', () => {
  it('evicts the least recently used entry', () => {
    const { cache, evicted } = setup<number>('1h', { max: 3 });
    cache.set('a', 1).set('b', 2).set('c', 3);
    cache.get('a'); // a is now most recent
    cache.set('d', 4);
    expect(evicted).toEqual([[2, 'b', 'evicted']]);
    expect([...cache.keys()]).toEqual(['c', 'a', 'd']);
    expect(cache.size).toBe(3);
  });

  it('peek and has do not count as use', () => {
    const { cache } = setup<number>('1h', { max: 2 });
    cache.set('a', 1).set('b', 2);
    cache.peek('a');
    cache.has('a');
    cache.set('c', 3);
    expect(cache.has('a')).toBe(false);
    expect(cache.has('b')).toBe(true);
  });

  it('updating a key makes it most recent and does not evict', () => {
    const { cache, evicted } = setup<number>('1h', { max: 2 });
    cache.set('a', 1).set('b', 2).set('a', 10);
    expect(evicted).toEqual([[1, 'a', 'replaced']]);
    cache.set('c', 3);
    expect(evicted[1]).toEqual([2, 'b', 'evicted']);
    expect([...cache]).toEqual([['a', 10], ['c', 3]]);
  });

  it('reports already-expired victims as expired', () => {
    const { cache, evicted, tick } = setup<number>('1h', { max: 2 });
    cache.set('a', 1, '1s').set('b', 2);
    tick(1_000);
    cache.set('c', 3);
    expect(evicted).toEqual([[1, 'a', 'expired']]);
  });

  it('max: 1', () => {
    const { cache } = setup<number>('1h', { max: 1 });
    cache.set('a', 1).set('b', 2);
    expect([...cache.keys()]).toEqual(['b']);
  });

  it('getOrSet hits count as use', async () => {
    const { cache } = setup<number>('1h', { max: 2 });
    cache.set('a', 1).set('b', 2);
    await cache.getOrSet('a', () => 0);
    cache.set('c', 3);
    expect([...cache.keys()]).toEqual(['a', 'c']);
  });
});

describe('onEvict', () => {
  it('reports every reason', () => {
    const { cache, evicted, tick } = setup<number>('1m', { max: 2 });
    cache.set('a', 1);
    cache.set('a', 2); // replaced
    cache.delete('a'); // deleted
    cache.set('b', 1).set('c', 2).set('d', 3); // b evicted
    tick(60_000);
    cache.get('c'); // expired
    cache.set('e', 5);
    cache.clear(); // d already expired, e cleared
    expect(evicted).toEqual([
      [1, 'a', 'replaced'],
      [2, 'a', 'deleted'],
      [1, 'b', 'evicted'],
      [2, 'c', 'expired'],
      [3, 'd', 'expired'],
      [5, 'e', 'cleared'],
    ]);
  });

  it('is not called when the same value is set again', () => {
    const { cache, evicted } = setup<object>('1m');
    const v = {};
    cache.set('a', v).set('a', v);
    expect(evicted).toEqual([]);
  });

  it('delete of an expired entry reports expired and returns false', () => {
    const { cache, evicted, tick } = setup<number>('1m');
    cache.set('a', 1);
    tick(60_000);
    expect(cache.delete('a')).toBe(false);
    expect(evicted).toEqual([[1, 'a', 'expired']]);
  });

  it('runs after the cache is updated, so it can use the cache', () => {
    const seen: unknown[] = [];
    const cache: Cache<number> = cachefor<number>('1m', {
      max: 1,
      onEvict: (_v, k) => seen.push([k, cache.has(k), cache.size]),
    });
    cache.set('a', 1).set('b', 2);
    expect(seen).toEqual([['a', false, 1]]);
  });

  it('calls every callback even if one throws, then rethrows the first error', () => {
    const calls: string[] = [];
    const cache = cachefor<number>('1m', {
      onEvict: (_v, k) => {
        calls.push(k);
        throw new Error(`boom ${k}`);
      },
    });
    cache.set('a', 1).set('b', 2);
    expect(() => cache.clear()).toThrow('boom a');
    expect(calls).toEqual(['a', 'b']);
    expect(cache.size).toBe(0);
  });
});

describe('staleWhileRevalidate', () => {
  it('serves the stale value from getOrSet and refreshes once in the background', async () => {
    const { cache, tick, evicted } = setup<string>('1m', { staleWhileRevalidate: '30s' });
    cache.set('a', 'v1');
    tick(60_000);
    expect(cache.get('a')).toBeUndefined(); // get never returns stale
    expect(cache.has('a')).toBe(false);
    expect(cache.size).toBe(0);
    const d = deferred<string>();
    const loader = vi.fn((_k: string, ctx: { stale: string | undefined }) => {
      expect(ctx.stale).toBe('v1');
      return d.promise;
    });
    expect(await cache.getOrSet('a', loader)).toBe('v1');
    expect(await cache.getOrSet('a', loader)).toBe('v1');
    expect(loader).toHaveBeenCalledOnce();
    d.resolve('v2');
    await flush();
    expect(cache.get('a')).toBe('v2');
    expect(cache.ttl('a')).toBe(60_000);
    expect(evicted).toEqual([['v1', 'a', 'expired']]);
  });

  it('keeps serving the stale value if the refresh fails, and retries', async () => {
    const { cache, tick } = setup<string>('1m', { staleWhileRevalidate: '30s' });
    cache.set('a', 'v1');
    tick(60_000);
    const failing = vi.fn(() => Promise.reject(new Error('down')));
    expect(await cache.getOrSet('a', failing)).toBe('v1');
    await flush();
    expect(await cache.getOrSet('a', failing)).toBe('v1');
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it('loads normally once the stale window has passed', async () => {
    const { cache, tick, evicted } = setup<string>('1m', { staleWhileRevalidate: '30s' });
    cache.set('a', 'v1');
    tick(90_000);
    expect(await cache.getOrSet('a', async () => 'v2')).toBe('v2');
    expect(evicted).toEqual([['v1', 'a', 'expired']]);
  });

  it('prune keeps entries that are still within the stale window', () => {
    const { cache, tick } = setup<string>('1m', { staleWhileRevalidate: '30s' });
    cache.set('a', 'v1');
    tick(60_000);
    expect(cache.prune()).toBe(0);
    tick(30_000);
    expect(cache.prune()).toBe(1);
  });

  it('true means stale values are kept until replaced', async () => {
    const { cache, tick } = setup<string>('1m', { staleWhileRevalidate: true });
    cache.set('a', 'v1');
    tick(1e12);
    expect(cache.prune()).toBe(0);
    expect(await cache.getOrSet('a', () => new Promise(() => {}))).toBe('v1');
  });

  it('a sync loader replaces the stale value at once', async () => {
    const { cache, tick } = setup<string>('1m', { staleWhileRevalidate: '1m' });
    cache.set('a', 'v1');
    tick(60_000);
    expect(await cache.getOrSet('a', () => 'v2')).toBe('v2');
    expect(cache.getOrSetSync('b', () => 'x')).toBe('x');
  });

  it('works with memoize', async () => {
    const c = clock();
    let n = 0;
    const fn = memoize(async (id: number) => `${id}:${++n}`, { ttl: '1m', staleWhileRevalidate: '1m', now: c.now });
    expect(await fn(1)).toBe('1:1');
    c.tick(60_000);
    expect(await fn(1)).toBe('1:1'); // stale
    await flush();
    expect(await fn(1)).toBe('1:2');
  });
});

describe('getOrSet', () => {
  it('loads on a miss and caches the result', async () => {
    const { cache } = setup<number>('1m');
    const loader = vi.fn(async (k: string) => k.length);
    expect(await cache.getOrSet('abc', loader)).toBe(3);
    expect(await cache.getOrSet('abc', loader)).toBe(3);
    expect(loader).toHaveBeenCalledOnce();
    expect(cache.get('abc')).toBe(3);
  });

  it('always returns a promise, even on a hit or with a sync loader', async () => {
    const { cache } = setup<number>('1m');
    const p1 = cache.getOrSet('a', () => 1);
    expect(p1).toBeInstanceOf(Promise);
    expect(await p1).toBe(1);
    const p2 = cache.getOrSet('a', () => 2);
    expect(p2).toBeInstanceOf(Promise);
    expect(await p2).toBe(1);
  });

  it('dedupes concurrent misses into one call', async () => {
    const { cache } = setup<number>('1m');
    const d = deferred<number>();
    const loader = vi.fn(() => d.promise);
    const a = cache.getOrSet('k', loader);
    const b = cache.getOrSet('k', loader);
    const c = cache.getOrSet('other', async () => 7);
    expect(a).toBe(b);
    expect(cache.has('k')).toBe(false);
    d.resolve(42);
    expect(await Promise.all([a, b, c])).toEqual([42, 42, 7]);
    expect(loader).toHaveBeenCalledOnce();
    expect(cache.get('k')).toBe(42);
  });

  it('does not cache rejections; concurrent callers share the rejection', async () => {
    const { cache } = setup<number>('1m');
    const d = deferred<number>();
    const loader = vi.fn(() => d.promise);
    const a = cache.getOrSet('k', loader);
    const b = cache.getOrSet('k', loader);
    d.reject(new Error('nope'));
    await expect(a).rejects.toThrow('nope');
    await expect(b).rejects.toThrow('nope');
    expect(cache.has('k')).toBe(false);
    expect(await cache.getOrSet('k', async () => 1)).toBe(1);
    expect(loader).toHaveBeenCalledOnce();
  });

  it('turns a synchronous throw into a rejection', async () => {
    const { cache } = setup<number>('1m');
    const p = cache.getOrSet('k', () => {
      throw new Error('sync');
    });
    expect(p).toBeInstanceOf(Promise);
    await expect(p).rejects.toThrow('sync');
    await expect(cache.getOrSet('k', () => 1, 'nope' as never)).rejects.toThrow(TtlError);
  });

  it('uses the TTL argument, and setTtl() from the loader wins', async () => {
    const { cache } = setup<number>('1h');
    await cache.getOrSet('a', async () => 1, '10s');
    expect(cache.ttl('a')).toBe(10_000);
    await cache.getOrSet('b', async (_k, ctx) => {
      ctx.setTtl('5s');
      return 2;
    }, '10s');
    expect(cache.ttl('b')).toBe(5_000);
    await cache.getOrSet('c', (_k, ctx) => {
      ctx.setTtl(0); // e.g. a response with max-age=0
      return 3;
    });
    expect(cache.has('c')).toBe(false);
    expect(cache.getOrSetSync('d', (_k, ctx) => (ctx.setTtl(250), 4))).toBe(4);
    expect(cache.ttl('d')).toBe(250);
  });

  it('measures the TTL from when the value arrives', async () => {
    const { cache, tick } = setup<number>('10s');
    const d = deferred<number>();
    const p = cache.getOrSet('a', () => d.promise);
    tick(5_000);
    d.resolve(1);
    await p;
    expect(cache.ttl('a')).toBe(10_000);
  });

  it('delete() or clear() during a load stops it from being cached', async () => {
    const { cache } = setup<number>('1m');
    const d1 = deferred<number>();
    const p1 = cache.getOrSet('a', () => d1.promise);
    cache.delete('a');
    const d2 = deferred<number>();
    const p2 = cache.getOrSet('a', () => d2.promise);
    expect(p2).not.toBe(p1);
    d1.resolve(1);
    expect(await p1).toBe(1);
    expect(cache.has('a')).toBe(false);
    d2.resolve(2);
    expect(await p2).toBe(2);
    expect(cache.get('a')).toBe(2);

    const d3 = deferred<number>();
    const p3 = cache.getOrSet('b', () => d3.promise);
    cache.clear();
    d3.resolve(3);
    expect(await p3).toBe(3);
    expect(cache.has('b')).toBe(false);
  });

  it('set() during a load wins over the load', async () => {
    const { cache } = setup<number>('1m');
    const d = deferred<number>();
    const p = cache.getOrSet('a', () => d.promise);
    cache.set('a', 99);
    d.resolve(1);
    expect(await p).toBe(1);
    expect(cache.get('a')).toBe(99);
  });

  it('a failed load does not clear a newer load', async () => {
    const { cache } = setup<number>('1m');
    const d1 = deferred<number>();
    const p1 = cache.getOrSet('a', () => d1.promise);
    cache.delete('a');
    const d2 = deferred<number>();
    const p2 = cache.getOrSet('a', () => d2.promise);
    d1.reject(new Error('old'));
    await expect(p1).rejects.toThrow('old');
    expect(cache.getOrSet('a', () => 0)).toBe(p2);
    d2.resolve(2);
    expect(await p2).toBe(2);
  });

  it('reloads after expiry and reports the old value as expired', async () => {
    const { cache, tick, evicted } = setup<number>('1m');
    await cache.getOrSet('a', async () => 1);
    tick(60_000);
    expect(await cache.getOrSet('a', async () => 2)).toBe(2);
    expect(evicted).toEqual([[1, 'a', 'expired']]);
  });

  it('works with ttl 0 as pure in-flight dedup', async () => {
    const cache = cachefor<number>(0);
    const d = deferred<number>();
    const loader = vi.fn(() => d.promise);
    const a = cache.getOrSet('k', loader);
    const b = cache.getOrSet('k', loader);
    d.resolve(1);
    expect(await a).toBe(1);
    expect(await b).toBe(1);
    expect(loader).toHaveBeenCalledOnce();
    expect(cache.has('k')).toBe(false);
    expect(await cache.getOrSet('k', async () => 2)).toBe(2);
  });

  it('supports PromiseLike (thenable) results', async () => {
    const { cache } = setup<number>('1m');
    const thenable = { then: (ok: (v: number) => void) => ok(5) };
    expect(await cache.getOrSet('a', () => thenable as PromiseLike<number>)).toBe(5);
    expect(cache.get('a')).toBe(5);
  });
});

describe('getOrSetSync', () => {
  it('returns the cached value or computes and stores it', () => {
    const { cache, tick } = setup<number>('1m');
    const loader = vi.fn((k: string) => k.length);
    expect(cache.getOrSetSync('abc', loader)).toBe(3);
    expect(cache.getOrSetSync('abc', loader)).toBe(3);
    expect(loader).toHaveBeenCalledOnce();
    tick(60_000);
    expect(cache.getOrSetSync('abc', loader, '5s')).toBe(3);
    expect(loader).toHaveBeenCalledTimes(2);
    expect(cache.ttl('abc')).toBe(5_000);
  });

  it('does not cache when the loader throws', () => {
    const { cache } = setup<number>('1m');
    expect(() => cache.getOrSetSync('a', () => {
      throw new Error('x');
    })).toThrow('x');
    expect(cache.has('a')).toBe(false);
  });

  it('can cache promises as values when V is a promise', async () => {
    const cache = cachefor<Promise<number>>('1m');
    const p = Promise.resolve(1);
    expect(cache.getOrSetSync('a', () => p)).toBe(p);
    expect(cache.get('a')).toBe(p);
  });
});

describe('wrap', () => {
  it('caches a sync function by its argument', () => {
    const { cache } = setup<number, unknown>('1m');
    const square = vi.fn((n: number) => n * n);
    const cached = cache.wrap(square);
    expect(cached(3)).toBe(9);
    expect(cached(3)).toBe(9);
    expect(cached(4)).toBe(16);
    expect(square).toHaveBeenCalledTimes(2);
    expect([...cache.keys()]).toEqual([3, 4]);
  });

  it('caches an async function, returning promises on hits too', async () => {
    const { cache } = setup<string, unknown>('1m');
    const fn = vi.fn(async (id: number) => `user${id}`);
    const cached = cache.wrap(fn);
    const a = cached(1);
    const b = cached(1);
    expect(a).toBe(b);
    expect(await a).toBe('user1');
    const hit = cached(1);
    expect(hit).toBeInstanceOf(Promise);
    expect(await hit).toBe('user1');
    expect(fn).toHaveBeenCalledOnce();
  });

  it('detects promise-returning (non-async) functions', async () => {
    const { cache } = setup<number, unknown>('1m');
    const cached = cache.wrap((n: number) => Promise.resolve(n + 1));
    expect(await cached(1)).toBe(2);
    expect(cached(1)).toBeInstanceOf(Promise);
  });

  it('uses a custom key and ttl', () => {
    const { cache, tick } = setup<string>('1h');
    const fn = vi.fn((user: { id: string; name: string }) => user.name.toUpperCase());
    const cached = cache.wrap(fn, { key: (u) => u.id, ttl: '1s' });
    expect(cached({ id: '1', name: 'ann' })).toBe('ANN');
    expect(cached({ id: '1', name: 'other' })).toBe('ANN');
    expect(cache.get('1')).toBe('ANN');
    expect(cache.ttl('1')).toBe(1000);
    tick(1000);
    expect(cached({ id: '1', name: 'bob' })).toBe('BOB');
  });

  it('default key: primitives by value, everything else as JSON', () => {
    const { cache } = setup<string, unknown>('1m');
    const fn = vi.fn((...args: unknown[]) => JSON.stringify(args));
    const cached = cache.wrap(fn);
    cached(1);
    cached('1');
    cached(1, 2);
    cached({ a: 1 });
    cached({ a: 1 });
    cached();
    cached(null);
    cached(undefined);
    expect(fn).toHaveBeenCalledTimes(7);
    expect([...cache.keys()]).toEqual([1, '1', '[1,2]', '[{"a":1}]', '[]', null, undefined]);
  });

  it('preserves this', () => {
    const { cache } = setup<number, unknown>('1m');
    const obj = {
      base: 10,
      add: cache.wrap(function (this: { base: number }, n: number) {
        return this.base + n;
      }),
    };
    expect(obj.add(1)).toBe(11);
  });

  it('rejects non-functions', () => {
    const { cache } = setup('1m');
    expect(() => cache.wrap(5 as never)).toThrow(TypeError);
  });
});

describe('memoize', () => {
  it('memoizes a sync function forever by default', () => {
    const fn = vi.fn((a: number, b: number) => a + b);
    const add = memoize(fn);
    expect(add(1, 2)).toBe(3);
    expect(add(1, 2)).toBe(3);
    expect(add(2, 1)).toBe(3);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(add.cache.size).toBe(2);
    expect(add.cache.ttl('[1,2]')).toBe(Infinity);
  });

  it('accepts a TTL directly or in options', () => {
    const c = clock();
    const fn = vi.fn((n: number) => n);
    const a = memoize(fn, { ttl: '1s', now: c.now });
    a(1);
    c.tick(999);
    a(1);
    expect(fn).toHaveBeenCalledOnce();
    c.tick(1);
    a(1);
    expect(fn).toHaveBeenCalledTimes(2);
    const b = memoize((n: number) => n, '5m');
    b(1);
    expect(b.cache.ttl(1)).toBeGreaterThan(299_000);
  });

  it('dedupes async calls and does not cache rejections', async () => {
    let calls = 0;
    const fetchUser = memoize(async (id: string) => {
      calls++;
      await flush();
      if (id === 'bad') throw new Error('not found');
      return { id };
    }, { ttl: '5m' });
    const [a, b] = await Promise.all([fetchUser('1'), fetchUser('1')]);
    expect(a).toBe(b);
    expect(calls).toBe(1);
    await expect(fetchUser('bad')).rejects.toThrow('not found');
    await expect(fetchUser('bad')).rejects.toThrow('not found');
    expect(calls).toBe(3);
    expect(fetchUser.cache.has('bad')).toBe(false);
    expect(fetchUser.cache.get('1')).toEqual({ id: '1' });
  });

  it('supports key, max and onEvict', () => {
    const evicted: unknown[] = [];
    const fn = memoize((o: { id: number }) => o.id * 2, {
      key: (o) => o.id,
      max: 2,
      onEvict: (v, k, r) => evicted.push([v, k, r]),
    });
    fn({ id: 1 });
    fn({ id: 2 });
    fn({ id: 3 });
    expect(evicted).toEqual([[2, 1, 'evicted']]);
    expect([...fn.cache.keys()]).toEqual([2, 3]);
  });

  it('keeps name and length, and exposes the cache for invalidation', () => {
    function getThing(a: number, b: number) {
      return a + b;
    }
    const m = memoize(getThing);
    expect(m.name).toBe('getThing');
    expect(m.length).toBe(2);
    m(1, 1);
    m.cache.clear();
    expect(m.cache.size).toBe(0);
  });

  it('rejects non-functions', () => {
    expect(() => memoize(null as never)).toThrow(TypeError);
  });
});

describe('types', () => {
  it('infers and checks types', async () => {
    const users = cachefor<{ name: string }>('5m');
    expectTypeOf(users).toEqualTypeOf<Cache<{ name: string }, string>>();
    expectTypeOf(users.get('a')).toEqualTypeOf<{ name: string } | undefined>();
    expectTypeOf(users.getOrSet('a', async () => ({ name: 'x' }))).toEqualTypeOf<Promise<{ name: string }>>();
    expectTypeOf(users.getOrSetSync('a', () => ({ name: 'x' }))).toEqualTypeOf<{ name: string }>();
    expectTypeOf([...users.entries()]).toEqualTypeOf<[string, { name: string }][]>();

    // @ts-expect-error wrong value type
    users.set('a', 5);
    // @ts-expect-error wrong key type
    users.get(5);
    // @ts-expect-error loader returns the wrong type
    void users.getOrSet('a', async () => 5).catch(() => {});

    const byId = cachefor<string, number>('1m');
    byId.set(1, 'x');
    // @ts-expect-error key must be a number
    byId.set('1', 'x');

    // TTL literals are checked
    cachefor('1h 30m');
    cachefor(5000);
    // @ts-expect-error typo
    expect(() => cachefor('5 minuts')).toThrow(TtlError);
    users.set('a', { name: 'x' }, '10s');
    // @ts-expect-error typo
    expect(() => users.set('a', { name: 'x' }, '10 secs!')).toThrow(TtlError);
    const fromEnv: string = '10m';
    cachefor<number>(fromEnv).set('a', 1, fromEnv);

    const annotated: Cache<{ name: string }, number> = cachefor('5m');
    annotated.set(1, { name: 'x' });
    expectTypeOf(annotated.get(1)).toEqualTypeOf<{ name: string } | undefined>();

    const memo = memoize(async (id: number) => ({ id }), { ttl: '1m' });
    expectTypeOf(memo).parameters.toEqualTypeOf<[number]>();
    expectTypeOf(memo).returns.toEqualTypeOf<Promise<{ id: number }>>();
    expectTypeOf(memo.cache).toEqualTypeOf<Cache<{ id: number }, unknown>>();
    const keyed = memoize((u: { id: string }) => u.id, { key: (u) => u.id });
    expectTypeOf(keyed).toMatchTypeOf<Memoized<(u: { id: string }) => string, string>>();
    expectTypeOf(keyed.cache.keys()).toEqualTypeOf<IterableIterator<string>>();
    await memo(1);
  });
});
