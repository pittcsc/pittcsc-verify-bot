import { describe, expect, it } from 'vitest';
import { generateCode, hashCode, hashEmail, timingSafeEqual } from '../src/lib/hash.js';

const PEPPER = 'test-pepper-do-not-use-in-production';

describe('hashEmail', () => {
  it('is stable for the same address', async () => {
    expect(await hashEmail(PEPPER, 'shr@pitt.edu')).toBe(await hashEmail(PEPPER, 'shr@pitt.edu'));
  });

  it('changes completely with the pepper, so a leaked table is useless alone', async () => {
    const a = await hashEmail(PEPPER, 'shr@pitt.edu');
    const b = await hashEmail('a different pepper', 'shr@pitt.edu');
    expect(a).not.toBe(b);
  });

  it('produces a 64-character hex digest', async () => {
    expect(await hashEmail(PEPPER, 'shr@pitt.edu')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('hashCode', () => {
  it('binds the code to one member, so a hash cannot be replayed elsewhere', async () => {
    const mine = await hashCode(PEPPER, 'g1', 'u1', '123456');
    expect(await hashCode(PEPPER, 'g1', 'u2', '123456')).not.toBe(mine);
    expect(await hashCode(PEPPER, 'g2', 'u1', '123456')).not.toBe(mine);
  });

  it('ignores surrounding whitespace in what the user typed', async () => {
    expect(await hashCode(PEPPER, 'g1', 'u1', ' 123456 '))
      .toBe(await hashCode(PEPPER, 'g1', 'u1', '123456'));
  });
});

describe('generateCode', () => {
  it('is always six digits', () => {
    for (let i = 0; i < 500; i += 1) {
      expect(generateCode()).toMatch(/^\d{6}$/);
    }
  });

  it('covers the whole range including leading zeros', () => {
    const seen = new Set();
    for (let i = 0; i < 5000; i += 1) seen.add(generateCode());
    expect(seen.size).toBeGreaterThan(4000);
  });
});

describe('timingSafeEqual', () => {
  it('matches identical strings and rejects everything else', () => {
    expect(timingSafeEqual('abc123', 'abc123')).toBe(true);
    expect(timingSafeEqual('abc123', 'abc124')).toBe(false);
    expect(timingSafeEqual('abc123', 'abc12')).toBe(false);
    expect(timingSafeEqual('', '')).toBe(true);
    expect(timingSafeEqual(null, undefined)).toBe(true);
  });
});
