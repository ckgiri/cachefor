/**
 * cachefor — a small in-memory cache with human-readable TTLs.
 *
 *   const users = cachefor<User>('5m', { max: 1000 })
 *   const user = await users.getOrSet(id, () => db.users.find(id))
 *
 *   const getRates = memoize(fetchRates, { ttl: '1h' })
 */

import { parseTtl, TtlError, type CheckTtl, type TTL } from './ttl';

export { parseTtl, TtlError };
export type { CheckTtl, IsValidTtl, ShortUnit, TTL, TtlString, TtlUnit } from './ttl';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Why an entry left the cache:
 *
 * - `'expired'`: its TTL ran out (also used when an already-expired entry is deleted, replaced or cleared)
 * - `'evicted'`: dropped as least recently used because the cache hit `max`
 * - `'deleted'`: removed with `delete()`
 * - `'replaced'`: overwritten with a different value by `set()` or a reload
 * - `'cleared'`: removed by `clear()`
 */
export type EvictReason = 'expired' | 'evicted' | 'deleted' | 'replaced' | 'cleared';

/** A TTL argument: literal strings are type-checked, everything else is checked at runtime. */
type TtlArg<T> = T extends string ? CheckTtl<T> : T;

export interface CacheOptions<V = unknown, K = string> {
  /**
   * Maximum number of entries. When a new key would exceed it, the least recently used
   * entry is evicted. Default: `Infinity` (no limit).
   */
  max?: number;
  /**
   * Reset an entry's TTL every time it is read with `get()` or a loader hit
   * (sliding expiration, like a session timeout). Default: `false`.
   */
  sliding?: boolean;
  /**
   * After an entry expires, keep it this much longer (`'1m'`, or `true` for no limit) so that
   * `getOrSet()`, `wrap()` and `memoize()` can return the stale value at once while reloading it
   * in the background. `get()` and `has()` never return stale values. Default: off.
   */
  staleWhileRevalidate?: TTL | boolean;
  /**
   * Called after an entry leaves the cache, with the reason. Use it to close or release values.
   * Not called when a key is set to the exact same value again.
   */
  onEvict?: (value: V, key: K, reason: EvictReason) => void;
  /** Clock in milliseconds, for tests. Default: `Date.now`. */
  now?: () => number;
  /**
   * Also remove expired entries every so often (`'1m'`). Off by default: expired entries are
   * removed lazily when touched, or by calling `prune()`. The timer is `unref()`'d and stops
   * when the cache is garbage-collected, so it never keeps a process alive or leaks.
   */
  pruneInterval?: TTL;
}

/** Passed to `getOrSet()` / `getOrSetSync()` loaders. */
export interface LoadContext<V> {
  /** The expired value being refreshed, when there is one (stale-while-revalidate). */
  readonly stale: V | undefined;
  /** Override the TTL for the value being loaded, e.g. from an HTTP `max-age` or token `expires_in`. */
  setTtl(ttl: TTL): void;
}

/** Options for `cache.wrap()`. */
export interface WrapOptions<A extends unknown[], K> {
  /**
   * Cache key for a call. Default: the argument itself for one primitive argument,
   * otherwise `JSON.stringify(args)`.
   */
  key?: (...args: A) => K;
  /** TTL for results of this function. Default: the cache's TTL. */
  ttl?: TTL;
}

export interface Cache<V = unknown, K = string> extends Iterable<[K, V]> {
  /** The value for `key`, or `undefined` if missing or expired. Marks it as recently used. */
  get(key: K): V | undefined;
  /** Like `get()`, but does not mark it as recently used, reset a sliding TTL or remove anything. */
  peek(key: K): V | undefined;
  /** `true` if `key` holds a value that has not expired. Does not mark it as recently used. */
  has(key: K): boolean;
  /** Stores a value. `ttl` overrides the cache's TTL for this entry; `0` means do not store. */
  set<T extends string | number = string | number>(key: K, value: V, ttl?: TtlArg<T>): this;
  /** Removes `key`. Returns `true` if it held an unexpired value. Also cancels caching of an in-flight load. */
  delete(key: K): boolean;
  /** Removes everything, including in-flight loads. */
  clear(): void;
  /** Milliseconds until `key` expires: `Infinity` if it never does, `undefined` if missing or expired. */
  ttl(key: K): number | undefined;
  /** Number of unexpired entries. */
  readonly size: number;
  /** Removes all expired entries now. Returns how many were removed. */
  prune(): number;
  /**
   * Returns the cached value, or calls `loader` once and caches what it resolves to.
   * Concurrent calls for the same key share one promise. Rejections are not cached.
   * With `staleWhileRevalidate`, an expired value is returned at once and reloaded in the background.
   */
  getOrSet<T extends string | number = string | number>(
    key: K,
    loader: (key: K, context: LoadContext<V>) => V | PromiseLike<V>,
    ttl?: TtlArg<T>,
  ): Promise<V>;
  /** Synchronous `getOrSet()`: returns the cached value, or calls `loader` and caches its result. */
  getOrSetSync<T extends string | number = string | number>(
    key: K,
    loader: (key: K, context: LoadContext<V>) => V,
    ttl?: TtlArg<T>,
  ): V;
  /**
   * Returns a cached version of `fn` that stores its results in this cache.
   * Async functions get in-flight dedup and stale-while-revalidate, like `getOrSet()`.
   */
  wrap<A extends unknown[], R extends V | PromiseLike<V>, This = unknown>(
    fn: (this: This, ...args: A) => R,
    options?: WrapOptions<A, K>,
  ): (this: This, ...args: A) => R;
  /** Unexpired keys, least recently used first. */
  keys(): IterableIterator<K>;
  /** Unexpired values, least recently used first. */
  values(): IterableIterator<V>;
  /** Unexpired `[key, value]` pairs, least recently used first. */
  entries(): IterableIterator<[K, V]>;
  [Symbol.iterator](): IterableIterator<[K, V]>;
}

interface Entry<V> {
  /** value */
  v: V;
  /** expires at */
  e: number;
  /** ttl in ms (for sliding) */
  t: number;
  /** stored by an async loader */
  p: boolean;
}

type Eviction<V, K> = [V, K, EvictReason];

const isThenable = (x: unknown): x is PromiseLike<unknown> =>
  x !== null && (typeof x === 'object' || typeof x === 'function') && typeof (x as PromiseLike<unknown>).then === 'function';

const noop = () => {};

const MAX_TIMER = 2 ** 31 - 1;

/** Default `wrap()` / `memoize()` key: the argument itself for one primitive, otherwise JSON. */
function defaultKey(args: readonly unknown[]): unknown {
  if (args.length === 1) {
    const a = args[0];
    if (a === null || (typeof a !== 'object' && typeof a !== 'function')) return a;
  }
  return JSON.stringify(args);
}

type Prunable = { prune(): number };

const weak = (target: Prunable): { deref(): Prunable | undefined } =>
  typeof WeakRef === 'function' ? new WeakRef(target) : { deref: () => target };

// Kept outside cachefor() (and away from any strong reference) so the interval closure
// cannot keep the cache alive: once the cache is garbage-collected, the timer stops.
function startPruning(ref: { deref(): Prunable | undefined }, ms: number): void {
  const timer = setInterval(() => {
    const cache = ref.deref();
    if (cache) cache.prune();
    else clearInterval(timer);
  }, ms);
  (timer as { unref?: () => void }).unref?.();
}

// ---------------------------------------------------------------------------
// cachefor(ttl, options)
// ---------------------------------------------------------------------------

/**
 * Creates a cache whose entries live for `ttl`.
 *
 *   const cache = cachefor('5m')
 *   const users = cachefor<User>('1h', { max: 500 })
 *   const forever = cachefor(Infinity, { max: 100 }) // plain LRU
 */
export function cachefor<V = unknown, K = string, T extends string | number = string | number>(
  ttl: TtlArg<T>,
  options: CacheOptions<V, K> = {},
): Cache<V, K> {
  const defaultTtl = parseTtl(ttl as TTL);
  const { onEvict, sliding = false, pruneInterval } = options;
  const max = options.max ?? Infinity;
  if (!(max >= 1) || (max !== Infinity && !Number.isInteger(max))) {
    throw new RangeError(`cachefor: max must be a positive integer or Infinity, got ${String(options.max)}.`);
  }
  const swrOpt = options.staleWhileRevalidate;
  const swr = swrOpt === true ? Infinity : swrOpt === false || swrOpt === undefined ? 0 : parseTtl(swrOpt);
  const clock = options.now ?? (() => Date.now());
  if (typeof clock !== 'function') throw new TypeError('cachefor: now must be a function returning milliseconds.');
  if (onEvict !== undefined && typeof onEvict !== 'function') throw new TypeError('cachefor: onEvict must be a function.');

  const map = new Map<K, Entry<V>>();
  const inflight = new Map<K, Promise<V>>();
  // Becomes true once any entry can expire; until then `size` is just map.size.
  let anyFinite = defaultTtl !== Infinity;

  const ms = (t: TTL | undefined): number => (t === undefined ? defaultTtl : parseTtl(t));

  const emit = (list: Eviction<V, K>[]): void => {
    if (!onEvict || !list.length) return;
    let error: unknown;
    let failed = false;
    for (const [v, k, reason] of list) {
      try {
        onEvict(v, k, reason);
      } catch (e) {
        if (!failed) {
          failed = true;
          error = e;
        }
      }
    }
    if (failed) throw error;
  };

  const isDead = (e: Entry<V>, now: number) => now >= e.e + swr;

  /** The entry if fresh; removes it if past the stale window. */
  const fresh = (key: K, now: number): Entry<V> | undefined => {
    const e = map.get(key);
    if (!e) return undefined;
    if (now < e.e) return e;
    if (isDead(e, now)) {
      map.delete(key);
      emit([[e.v, key, 'expired']]);
    }
    return undefined;
  };

  const touch = (key: K, e: Entry<V>, now: number): void => {
    if (sliding) e.e = now + e.t;
    if (max !== Infinity) {
      map.delete(key);
      map.set(key, e);
    }
  };

  const store = (key: K, v: V, t: number, p: boolean): void => {
    const now = clock();
    const old = map.get(key);
    const out: Eviction<V, K>[] = [];
    if (old) {
      map.delete(key);
      if (!Object.is(old.v, v)) out.push([old.v, key, now < old.e ? 'replaced' : 'expired']);
    }
    if (t > 0) {
      if (t !== Infinity) anyFinite = true;
      map.set(key, { v, e: now + t, t, p });
      while (map.size > max) {
        const [k, x] = map.entries().next().value as [K, Entry<V>];
        map.delete(k);
        out.push([x.v, k, now < x.e ? 'evicted' : 'expired']);
      }
    }
    emit(out);
  };

  /**
   * The shared engine behind getOrSet (mode 1: always a promise), getOrSetSync (mode 0: never)
   * and wrap (mode 2: a promise when the function is async).
   */
  const load = (
    key: K,
    call: (ctx: LoadContext<V>) => unknown,
    ttl: number,
    mode: 0 | 1 | 2,
    asyncFn: boolean,
  ): unknown => {
    const now = clock();
    let e = map.get(key);
    if (e) {
      if (now < e.e) {
        touch(key, e, now);
        return mode === 1 || (mode === 2 && (asyncFn || e.p)) ? Promise.resolve(e.v) : e.v;
      }
      if (isDead(e, now)) {
        map.delete(key);
        const dead = e;
        e = undefined;
        emit([[dead.v, key, 'expired']]);
      }
    }
    if (mode !== 0) {
      const pending = inflight.get(key);
      if (pending) return e ? Promise.resolve(e.v) : pending;
    }

    let t = ttl;
    const ctx: LoadContext<V> = {
      stale: e?.v,
      setTtl: (x) => {
        t = parseTtl(x);
      },
    };

    if (mode === 0) {
      const r = call(ctx) as V;
      inflight.delete(key);
      store(key, r, t, false);
      return r;
    }

    const r = call(ctx);
    if (!isThenable(r)) {
      store(key, r as V, t, mode === 1);
      return mode === 1 ? Promise.resolve(r) : r;
    }

    const p: Promise<V> = Promise.resolve(r as PromiseLike<V>).then(
      (v) => {
        // Only cache it if nothing (set, delete, clear) superseded this load meanwhile.
        if (inflight.get(key) === p) {
          inflight.delete(key);
          store(key, v, t, true);
        }
        return v;
      },
      (err: unknown) => {
        if (inflight.get(key) === p) inflight.delete(key);
        throw err;
      },
    );
    inflight.set(key, p);
    if (e) {
      p.catch(noop); // background refresh: keep serving the stale value if it fails
      return Promise.resolve(e.v);
    }
    return p;
  };

  function* iterate<R>(pick: (k: K, v: V) => R): IterableIterator<R> {
    const now = clock();
    for (const [k, e] of map) if (now < e.e) yield pick(k, e.v);
  }

  const cache: Cache<V, K> = {
    get(key) {
      const now = clock();
      const e = fresh(key, now);
      if (!e) return undefined;
      touch(key, e, now);
      return e.v;
    },
    peek(key) {
      const e = map.get(key);
      return e && clock() < e.e ? e.v : undefined;
    },
    has(key) {
      return fresh(key, clock()) !== undefined;
    },
    set(key, value, ttl) {
      const t = ms(ttl as TTL | undefined);
      inflight.delete(key);
      store(key, value, t, false);
      return this;
    },
    delete(key) {
      inflight.delete(key);
      const e = map.get(key);
      if (!e) return false;
      map.delete(key);
      const live = clock() < e.e;
      emit([[e.v, key, live ? 'deleted' : 'expired']]);
      return live;
    },
    clear() {
      inflight.clear();
      const now = clock();
      const out: Eviction<V, K>[] = [];
      for (const [k, e] of map) out.push([e.v, k, now < e.e ? 'cleared' : 'expired']);
      map.clear();
      emit(out);
    },
    ttl(key) {
      const now = clock();
      const e = fresh(key, now);
      return e ? e.e - now : undefined;
    },
    get size() {
      if (!anyFinite) return map.size;
      const now = clock();
      let n = 0;
      for (const e of map.values()) if (now < e.e) n++;
      return n;
    },
    prune() {
      const now = clock();
      const out: Eviction<V, K>[] = [];
      for (const [k, e] of map) {
        if (isDead(e, now)) {
          map.delete(k);
          out.push([e.v, k, 'expired']);
        }
      }
      emit(out);
      return out.length;
    },
    getOrSet(key, loader, ttl) {
      try {
        const t = ms(ttl as TTL | undefined);
        return load(key, (ctx) => loader(key, ctx), t, 1, false) as Promise<V>;
      } catch (err) {
        return Promise.reject(err);
      }
    },
    getOrSetSync(key, loader, ttl) {
      return load(key, (ctx) => loader(key, ctx), ms(ttl as TTL | undefined), 0, false) as V;
    },
    wrap<A extends unknown[], R extends V | PromiseLike<V>, This>(
      fn: (this: This, ...args: A) => R,
      opts: WrapOptions<A, K> = {},
    ): (this: This, ...args: A) => R {
      if (typeof fn !== 'function') throw new TypeError('cachefor: wrap() needs a function.');
      const t = ms(opts.ttl);
      const keyOf = opts.key ?? ((...args: A) => defaultKey(args) as K);
      let asyncFn = Object.prototype.toString.call(fn) === '[object AsyncFunction]';
      return function (this: This, ...args: A): R {
        const result = load(keyOf(...args), () => fn.apply(this, args), t, 2, asyncFn);
        if (!asyncFn && isThenable(result)) asyncFn = true;
        return result as R;
      };
    },
    keys: () => iterate((k) => k),
    values: () => iterate((_, v) => v),
    entries: () => iterate((k, v): [K, V] => [k, v]),
    [Symbol.iterator]: () => iterate((k, v): [K, V] => [k, v]),
  };

  if (pruneInterval !== undefined) {
    const every = parseTtl(pruneInterval);
    if (!(every >= 1 && every <= MAX_TIMER)) {
      throw new RangeError(`cachefor: pruneInterval must be between 1ms and ~24.8 days, got ${String(pruneInterval)}.`);
    }
    startPruning(weak(cache), every);
  }

  return cache;
}

// ---------------------------------------------------------------------------
// memoize(fn, { ttl, key })
// ---------------------------------------------------------------------------

export interface MemoizeOptions<A extends unknown[] = unknown[], V = unknown, K = unknown> extends CacheOptions<V, K> {
  /** How long results are cached. Default: `Infinity` (until evicted by `max`). */
  ttl?: TTL;
  /**
   * Cache key for a call. Default: the argument itself for one primitive argument,
   * otherwise `JSON.stringify(args)`.
   */
  key?: (...args: A) => K;
}

/** A memoized function: same signature, plus the `cache` holding its results. */
export type Memoized<F extends (...args: any[]) => any, K = unknown> = F & {
  /** The cache behind this function: `fn.cache.clear()`, `fn.cache.delete(key)`, ... */
  readonly cache: Cache<Awaited<ReturnType<F>>, K>;
};

/**
 * Caches a function's results. Works with sync and async functions; async ones get
 * in-flight dedup (concurrent calls share one promise) and rejections are not cached.
 *
 *   const getUser = memoize(fetchUser, { ttl: '5m' })
 *   const slugify = memoize(slowSlugify, { max: 1000 })
 *   const getRates = memoize(fetchRates, '1h')
 */
export function memoize<F extends (...args: any[]) => any, K = unknown>(
  fn: F,
  options?: TTL | MemoizeOptions<Parameters<F>, Awaited<ReturnType<F>>, K>,
): Memoized<F, K> {
  if (typeof fn !== 'function') throw new TypeError('memoize: expected a function.');
  const opts = typeof options === 'object' && options !== null ? options : { ttl: options };
  const { ttl = Infinity, key, ...cacheOptions } = opts as MemoizeOptions<Parameters<F>, Awaited<ReturnType<F>>, K>;
  const cache = cachefor<Awaited<ReturnType<F>>, K>(ttl, cacheOptions);
  const wrapped = cache.wrap(fn as (...args: Parameters<F>) => Awaited<ReturnType<F>>, key ? { key } : {});
  Object.defineProperty(wrapped, 'cache', { value: cache, enumerable: true });
  Object.defineProperty(wrapped, 'name', { value: fn.name, configurable: true });
  Object.defineProperty(wrapped, 'length', { value: fn.length, configurable: true });
  return wrapped as unknown as Memoized<F, K>;
}

// ---------------------------------------------------------------------------
// Default export: cachefor('5m'), with the named helpers attached
// ---------------------------------------------------------------------------

export interface CacheFor {
  <V = unknown, K = string, T extends string | number = string | number>(ttl: TtlArg<T>, options?: CacheOptions<V, K>): Cache<V, K>;
  cachefor: typeof cachefor;
  memoize: typeof memoize;
  parseTtl: typeof parseTtl;
  TtlError: typeof TtlError;
}

const main = ((ttl: TTL, options?: CacheOptions<any, any>) => cachefor(ttl, options)) as CacheFor;

Object.assign(main, { cachefor, memoize, parseTtl, TtlError });

export default main;
