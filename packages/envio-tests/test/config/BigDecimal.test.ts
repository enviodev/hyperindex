import { expect, describe, it } from 'vitest';
import { BigDecimal, S } from "envio";

describe('BigDecimal', () => {
  it('should create BigDecimal from BigInt', () => {
    const bigDecimal = new BigDecimal(123456789123456n);
    expect(bigDecimal.toString()).toBe('123456789123456');
  });

  it('should create BigDecimal from float', () => {
    const bigDecimal = new BigDecimal(123.456);
    expect(bigDecimal.toString()).toBe('123.456');
  });

  it('should create BigDecimal from int', () => {
    const bigDecimal = new BigDecimal(123);
    expect(bigDecimal.toString()).toBe('123');
  });

  it('should create BigDecimal from string (unsafe)', () => {
    const bigDecimal = new BigDecimal('123.456');
    expect(bigDecimal.toString()).toBe('123.456');
  });

  it('should convert BigDecimal to string', () => {
    const bigDecimal = new BigDecimal(123.456);
    expect(bigDecimal.toString()).toBe('123.456');
  });

  it('should convert BigDecimal to fixed string', () => {
    const bigDecimal = new BigDecimal(123.456);
    expect(bigDecimal.toFixed(2)).toBe('123.46'); // Rounding may vary
  });

  it('should convert BigDecimal to int', () => {
    const bigDecimal = new BigDecimal(123.456);
    expect(bigDecimal.toFixed(0)).toBe("123");
  });

  it('should perform addition', () => {
    const a = new BigDecimal(10);
    const b = new BigDecimal(20);
    const result = a.plus(b);
    expect(result.toString()).toBe('30');
  });

  it('should perform subtraction', () => {
    const a = new BigDecimal(20);
    const b = new BigDecimal(10);
    const result = a.minus(b);
    expect(result.toString()).toBe('10');
  });

  it('should perform multiplication', () => {
    const a = new BigDecimal(2);
    const b = new BigDecimal(3);
    const result = a.times(b);
    expect(result.toString()).toBe('6');
  });

  it('should perform division', () => {
    const a = new BigDecimal(6);
    const b = new BigDecimal(2);
    const result = a.div(b);
    expect(result.toString()).toBe('3');
  });

  it('should check equality', () => {
    const a = new BigDecimal(10);
    const b = new BigDecimal(10);
    expect(a.isEqualTo(b)).toBe(true);
  });

  it('should check greater than', () => {
    const a = new BigDecimal(20);
    const b = new BigDecimal(10);
    expect(a.gt(b)).toBe(true);
  });

  it('should check greater than or equal', () => {
    const a = new BigDecimal(20);
    const b = new BigDecimal(10);
    expect(a.gte(b)).toBe(true);
    expect(a.gte(a)).toBe(true);
  });

  it('should check less than', () => {
    const a = new BigDecimal(10);
    const b = new BigDecimal(20);
    expect(a.lt(b)).toBe(true);
  });

  it('should check less than or equal', () => {
    const a = new BigDecimal(10);
    const b = new BigDecimal(20);
    expect(a.lte(b)).toBe(true);
    expect(a.lte(a)).toBe(true);
  });

  it('S.bigDecimal parses decimal strings, NaN and Infinity, and rejects anything else', () => {
    const parse = (input: string) => {
      try {
        return S.parseOrThrow(input, S.bigDecimal).valueOf();
      } catch (e) {
        return `error: ${(e as Error).message}`;
      }
    };
    expect(["1.5", "-0.001", "NaN", "Infinity", "abc", ""].map(parse)).toEqual([
      "1.5",
      "-0.001",
      "NaN",
      "Infinity",
      "error: Failed parsing at root. Reason: The string is not valid BigDecimal",
      "error: Failed parsing at root. Reason: The string is not valid BigDecimal",
    ]);
  });

  // bignumber.js throws a TypeError here, so the fuzz can't compare it.
  it('formats a value that rounds past RANGE as Infinity', () => {
    const Ranged = BigDecimal.clone({ RANGE: 1 });
    expect([Ranged("99.9").toFixed(0), Ranged("-99.9").toPrecision(1), Ranged("0.4").toFixed(0)]).toEqual([
      "Infinity",
      "-Infinity",
      "0",
    ]);
  });
});
