// ---------------------------------------------------------------------------
// TTL parsing: '30s', '5m', '1h 30m', '2 days', 1500, Infinity
// ---------------------------------------------------------------------------

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

/** Short unit spellings. */
export type ShortUnit = 'ms' | 's' | 'm' | 'h' | 'd' | 'w';

/** Every unit spelling accepted in TTL strings (case-insensitive at runtime). */
export type TtlUnit =
  | ShortUnit
  | 'msec' | 'msecs' | 'millisecond' | 'milliseconds'
  | 'sec' | 'secs' | 'second' | 'seconds'
  | 'min' | 'mins' | 'minute' | 'minutes'
  | 'hr' | 'hrs' | 'hour' | 'hours'
  | 'day' | 'days'
  | 'wk' | 'wks' | 'week' | 'weeks';

const UNITS: Record<string, number> = {
  ms: 1, msec: 1, msecs: 1, millisecond: 1, milliseconds: 1,
  s: SECOND, sec: SECOND, secs: SECOND, second: SECOND, seconds: SECOND,
  m: MINUTE, min: MINUTE, mins: MINUTE, minute: MINUTE, minutes: MINUTE,
  h: HOUR, hr: HOUR, hrs: HOUR, hour: HOUR, hours: HOUR,
  d: DAY, day: DAY, days: DAY,
  w: WEEK, wk: WEEK, wks: WEEK, week: WEEK, weeks: WEEK,
};

/** Loose shape of a TTL string, for typing config objects. */
export type TtlString = `${number}${string}` | 'forever' | 'infinity' | 'Infinity';

/**
 * A time-to-live: milliseconds (`5000`, `Infinity`) or a readable string
 * (`'30s'`, `'5m'`, `'1h 30m'`, `'2 days'`, `'forever'`).
 */
export type TTL = number | TtlString;

// A tiny type-level parser that mirrors the runtime grammar, so typos like
// '5 minuts' or '1hour30' are compile errors when the TTL is a literal.
type Words<S extends string, Acc extends string[] = []> = S extends `${infer W} ${infer R}`
  ? Words<R, W extends '' ? Acc : [...Acc, W]>
  : S extends '' ? Acc : [...Acc, S];
type NoComma<W extends string> = W extends `${infer X},` ? X : W;
type Glued<S extends string, U extends ShortUnit = ShortUnit> = U extends ShortUnit
  ? S extends `${number}${U}${infer R}` ? (R extends '' ? true : Glued<R>) : false
  : never;
type IsPart<S extends string> = S extends `-${string}` | `+${string}`
  ? false
  : S extends `${number}${TtlUnit}` ? true : true extends Glued<S> ? true : false;
type CheckWords<W extends string[], Started extends boolean = false> = W extends []
  ? Started
  : W extends ['and', ...infer R extends string[]]
    ? Started extends true ? CheckWords<R, true> : false
    : W extends [infer A extends string, ...infer R extends string[]]
      ? IsPart<NoComma<A>> extends true
        ? CheckWords<R, true>
        : A extends `-${string}` | `+${string}`
          ? false
          : A extends `${number}`
            ? R extends [infer U extends string, ...infer R2 extends string[]]
              ? NoComma<U> extends TtlUnit ? CheckWords<R2, true> : false
              : false
            : false
      : false;

type Trim<S extends string> = S extends ` ${infer R}` ? Trim<R> : S extends `${infer R} ` ? Trim<R> : S;
type IsValidTrimmed<S extends string> = S extends 'forever' | 'infinity'
  ? true
  : S extends `-${string}` | `+${string}`
    ? false
    : S extends `${number}`
      ? true
      : CheckWords<Words<S>>;

/** `true` if the string literal `S` is a valid TTL. */
export type IsValidTtl<S extends string> = IsValidTrimmed<Trim<Lowercase<S>>>;

/**
 * Literal TTL strings are type-checked; values typed as plain `string` or `TTL`
 * (env vars, config files) are accepted and checked at runtime.
 */
export type CheckTtl<T> = [T] extends [number]
  ? T
  : string extends T
    ? T
    : `${number}${string}` extends T
      ? T
      : T extends string
        ? IsValidTtl<T> extends true ? T : `Invalid TTL - use e.g. '30s', '5m', '1h 30m' or '2 days'`
        : T;

/** Thrown for an invalid TTL. The bad value is in `error.input`. */
export class TtlError extends TypeError {
  readonly input: unknown;
  constructor(message: string, input: unknown) {
    super(message);
    this.name = 'TtlError';
    this.input = input;
  }
}

const show = (input: unknown): string => (typeof input === 'string' ? `'${input}'` : String(input));

const PART = /(\d*\.?\d+)\s*([a-z]+)/g;
const GAP = /^\s*,?\s*(?:and\s+)?$/;

/**
 * Parses a TTL into milliseconds.
 *
 *   parseTtl('5m')       // 300000
 *   parseTtl('1h 30m')   // 5400000
 *   parseTtl('2 days')   // 172800000
 *   parseTtl(1500)       // 1500
 *   parseTtl('forever')  // Infinity
 *
 * Throws a `TtlError` for negative numbers, `NaN` and unknown units.
 */
export function parseTtl<T extends string | number>(input: T extends string ? CheckTtl<T> : T): number;
export function parseTtl(input: unknown): number {
  if (typeof input === 'number') {
    if (input >= 0) return input; // also rejects NaN
    throw new TtlError(`TTL must be a number of milliseconds >= 0 (or Infinity), got ${input}.`, input);
  }
  if (typeof input !== 'string') {
    throw new TtlError(`TTL must be a string like '5m' or a number of milliseconds, got ${input === null ? 'null' : typeof input}.`, input);
  }
  const s = input.trim().toLowerCase();
  if (s === 'forever' || s === 'infinity') return Infinity;
  if (/^\d*\.?\d+$/.test(s)) return Number(s);
  let total = 0;
  let last = 0;
  PART.lastIndex = 0;
  for (let m = PART.exec(s); m; m = PART.exec(s)) {
    const gap = s.slice(last, m.index);
    if (last === 0 ? gap !== '' : !GAP.test(gap)) break;
    const unit = UNITS[m[2]!];
    if (unit === undefined) {
      throw new TtlError(`Unknown TTL unit '${m[2]}' in ${show(input)}. Use ms, s, m, h, d or w, e.g. '30s', '5m', '1h 30m'.`, input);
    }
    total += Number(m[1]) * unit;
    last = PART.lastIndex;
  }
  if (last === 0 || last !== s.length) {
    throw new TtlError(`Invalid TTL ${show(input)}. Use e.g. '30s', '5m', '1h 30m', '2 days', 'forever' or a number of milliseconds.`, input);
  }
  return total;
}
