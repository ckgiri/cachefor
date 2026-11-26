# Changelog

All notable changes to this package are documented here. This project follows [Semantic Versioning](https://semver.org/).

## 1.0.1 - Unreleased

Package metadata only. No code or behavior changes.

- Added the GitHub repository, homepage, issue tracker and author to `package.json`.
- Added the copyright holder to `LICENSE`.

## 1.0.0 - 2026-11-26

First release.

- `cachefor(ttl, options?)` creates an in-memory cache with a human-readable default TTL: `'30s'`, `'5m'`, `'1h 30m'`, `'2 days'`, `'forever'` or milliseconds.
- `get`, `set` (with a per-entry TTL), `has`, `peek` (no LRU or sliding update), `delete`, `clear`, `size`, `ttl(key)` (remaining milliseconds), `prune()`, and `keys` / `values` / `entries` / `for...of` iteration over unexpired entries.
- `getOrSet(key, loader, ttl?)`: concurrent misses share one in-flight promise, rejections are not cached, and `delete` / `clear` / `set` during a load stop its stale result from being cached. Loaders can set the TTL from the result with `ctx.setTtl()`. `getOrSetSync()` for synchronous loaders.
- `staleWhileRevalidate`: serve the expired value at once and refresh it in the background, once.
- `max` for LRU eviction, `sliding` expiration, and `onEvict(value, key, reason)` with reasons `'expired'`, `'evicted'`, `'deleted'`, `'replaced'` and `'cleared'`.
- Lazy expiry with no timers by default; optional `pruneInterval` uses an `unref()`'d timer that stops when the cache is garbage-collected.
- `now` option to inject a clock in tests; the default `Date.now` also follows fake timers.
- `memoize(fn, ttl | options)` and `cache.wrap(fn)` for sync and async functions, with custom `key`, in-flight dedup and `fn.cache` for invalidation.
- `parseTtl()` and `TtlError` for invalid TTLs (thrown when the cache is created).
- Strong TypeScript generics (`cachefor<User, number>('5m')`); TTL string literals are type-checked, so `'5 minuts'` is a compile error.
- ESM + CommonJS (`require('cachefor')('5m')` works), zero dependencies.
