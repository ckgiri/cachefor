import { describe, expect, it, expectTypeOf } from 'vitest';
import { parseTtl, TtlError, type IsValidTtl, type TTL } from '../src/index';

const S = 1000;
const M = 60 * S;
const H = 60 * M;
const D = 24 * H;

describe('parseTtl', () => {
  it('passes numbers through as milliseconds', () => {
    expect(parseTtl(0)).toBe(0);
    expect(parseTtl(1500)).toBe(1500);
    expect(parseTtl(0.5)).toBe(0.5);
    expect(parseTtl(Infinity)).toBe(Infinity);
  });

  it('parses short units', () => {
    expect(parseTtl('250ms')).toBe(250);
    expect(parseTtl('30s')).toBe(30 * S);
    expect(parseTtl('5m')).toBe(5 * M);
    expect(parseTtl('2h')).toBe(2 * H);
    expect(parseTtl('2d')).toBe(2 * D);
    expect(parseTtl('1w')).toBe(7 * D);
  });

  it('parses long and abbreviated units, any case, with or without a space', () => {
    expect(parseTtl('5 minutes')).toBe(5 * M);
    expect(parseTtl('1 minute')).toBe(M);
    expect(parseTtl('10 sec')).toBe(10 * S);
    expect(parseTtl('10secs')).toBe(10 * S);
    expect(parseTtl('3 hrs')).toBe(3 * H);
    expect(parseTtl('2 Days')).toBe(2 * D);
    expect(parseTtl('1 WEEK')).toBe(7 * D);
    expect(parseTtl('2 wks')).toBe(14 * D);
    expect(parseTtl('100 milliseconds')).toBe(100);
    expect(parseTtl('5 msec')).toBe(5);
    expect(parseTtl('  5m  ')).toBe(5 * M);
    expect(parseTtl('5M')).toBe(5 * M);
  });

  it('parses decimals', () => {
    expect(parseTtl('1.5h')).toBe(1.5 * H);
    expect(parseTtl('.5s')).toBe(500);
    expect(parseTtl('0.25 days')).toBe(6 * H);
  });

  it('parses compound durations', () => {
    expect(parseTtl('1h 30m')).toBe(90 * M);
    expect(parseTtl('1h30m')).toBe(90 * M);
    expect(parseTtl('1d 2h 3m 4s 5ms')).toBe(D + 2 * H + 3 * M + 4 * S + 5);
    expect(parseTtl('1 hour, 30 minutes')).toBe(90 * M);
    expect(parseTtl('1 hour and 30 minutes')).toBe(90 * M);
    expect(parseTtl('1 hour, and 30 minutes')).toBe(90 * M);
    expect(parseTtl('1m 1m')).toBe(2 * M);
  });

  it('parses plain number strings as milliseconds', () => {
    expect(parseTtl('1500')).toBe(1500);
    expect(parseTtl('0')).toBe(0);
    expect(parseTtl('2.5')).toBe(2.5);
  });

  it('parses forever / infinity', () => {
    expect(parseTtl('forever')).toBe(Infinity);
    expect(parseTtl('Infinity')).toBe(Infinity);
    expect(parseTtl(' FOREVER ')).toBe(Infinity);
  });

  it('rejects invalid input with a TtlError', () => {
    const bad: unknown[] = [
      -1, NaN, -Infinity, '', '   ', 'abc', '5 parsecs', '-5m', '+5m', '5m abc', 'm', '1.', '5mx',
      '1h 30', 'and 5m', '5m and', '1h,,30m', 'forever and ever', null, undefined, {}, [], true, 5n,
    ];
    for (const input of bad) {
      expect(() => parseTtl(input as TTL), String(input)).toThrow(TtlError);
    }
  });

  it('gives helpful messages and keeps the input', () => {
    expect(() => parseTtl('5 parsecs' as TTL)).toThrow(/Unknown TTL unit 'parsecs'/);
    expect(() => parseTtl('soon' as TTL)).toThrow(/Invalid TTL 'soon'/);
    expect(() => parseTtl(-1)).toThrow(/>= 0/);
    expect(() => parseTtl(null as unknown as TTL)).toThrow(/got null/);
    try {
      parseTtl('bad' as TTL);
    } catch (e) {
      expect(e).toBeInstanceOf(TypeError);
      expect((e as TtlError).name).toBe('TtlError');
      expect((e as TtlError).input).toBe('bad');
    }
  });

  it('type-checks literal strings', () => {
    expectTypeOf<IsValidTtl<'5m'>>().toEqualTypeOf<true>();
    expectTypeOf<IsValidTtl<'1h 30m'>>().toEqualTypeOf<true>();
    expectTypeOf<IsValidTtl<'1h30m'>>().toEqualTypeOf<true>();
    expectTypeOf<IsValidTtl<'500ms'>>().toEqualTypeOf<true>();
    expectTypeOf<IsValidTtl<'2 Days'>>().toEqualTypeOf<true>();
    expectTypeOf<IsValidTtl<'1 hour and 30 minutes'>>().toEqualTypeOf<true>();
    expectTypeOf<IsValidTtl<'1 hour, 30 minutes'>>().toEqualTypeOf<true>();
    expectTypeOf<IsValidTtl<'forever'>>().toEqualTypeOf<true>();
    expectTypeOf<IsValidTtl<'1500'>>().toEqualTypeOf<true>();
    expectTypeOf<IsValidTtl<'5 minuts'>>().toEqualTypeOf<false>();
    expectTypeOf<IsValidTtl<'5'>>().toEqualTypeOf<true>();
    expectTypeOf<IsValidTtl<'-5m'>>().toEqualTypeOf<false>();
    expectTypeOf<IsValidTtl<'1hour30'>>().toEqualTypeOf<false>();
    expectTypeOf<IsValidTtl<'soon'>>().toEqualTypeOf<false>();

    parseTtl('5m');
    parseTtl('1h 30m');
    // @ts-expect-error typo in unit
    expect(() => parseTtl('5 minuts')).toThrow(TtlError);
    // @ts-expect-error not a duration
    expect(() => parseTtl('soon')).toThrow(TtlError);
    const fromEnv: string = '10s';
    expect(parseTtl(fromEnv)).toBe(10 * S);
    const typed: TTL = '1h';
    expect(parseTtl(typed)).toBe(H);
  });
});
