import { describe, expect, it } from 'vitest';
import {
  findAllowRule,
  maskEmail,
  matchesPattern,
  normalizeEmail,
  normalizePattern,
} from '../src/lib/domains.js';

describe('normalizeEmail', () => {
  it('lowercases and trims', () => {
    expect(normalizeEmail('  ShR123@Pitt.EDU ')?.email).toBe('shr123@pitt.edu');
  });

  it('strips plus addressing so one mailbox cannot mint many identities', () => {
    expect(normalizeEmail('shr123+alt@pitt.edu')?.email).toBe('shr123@pitt.edu');
    expect(normalizeEmail('shr123+a+b@pitt.edu')?.email).toBe('shr123@pitt.edu');
  });

  it('keeps dots, which are significant outside Gmail', () => {
    expect(normalizeEmail('first.last@pitt.edu')?.email).toBe('first.last@pitt.edu');
  });

  it('rejects a bare @ inside the local part rather than guessing', () => {
    expect(normalizeEmail('a@b@pitt.edu')).toBeNull();
  });

  it('rejects malformed input', () => {
    for (const bad of ['', '   ', 'nope', '@pitt.edu', 'shr@', 'shr@pitt', 'a b@pitt.edu', '+tag@pitt.edu']) {
      expect(normalizeEmail(bad), bad).toBeNull();
    }
  });

  it('rejects absurdly long input', () => {
    expect(normalizeEmail(`${'a'.repeat(300)}@pitt.edu`)).toBeNull();
    expect(normalizeEmail(`${'a'.repeat(65)}@pitt.edu`)).toBeNull();
  });
});

describe('normalizePattern', () => {
  it('accepts bare, at-prefixed and wildcard forms', () => {
    expect(normalizePattern('pitt.edu')).toBe('pitt.edu');
    expect(normalizePattern('@Pitt.edu ')).toBe('pitt.edu');
    expect(normalizePattern('*.edu')).toBe('*.edu');
    expect(normalizePattern('@*.EDU')).toBe('*.edu');
  });

  it('rejects patterns that are not domains', () => {
    for (const bad of ['', '*', '*.', 'pitt', 'pi tt.edu', '*.*.edu', 'pitt..edu']) {
      expect(normalizePattern(bad), bad).toBeNull();
    }
  });
});

describe('matchesPattern', () => {
  it('matches an exact domain and nothing else', () => {
    expect(matchesPattern('pitt.edu', 'pitt.edu')).toBe(true);
    expect(matchesPattern('notpitt.edu', 'pitt.edu')).toBe(false);
    expect(matchesPattern('mail.pitt.edu', 'pitt.edu')).toBe(false);
  });

  it('anchors wildcards at a label boundary', () => {
    expect(matchesPattern('pitt.edu', '*.edu')).toBe(true);
    expect(matchesPattern('mail.pitt.edu', '*.edu')).toBe(true);
    expect(matchesPattern('ccac.edu', '*.edu')).toBe(true);
  });

  it('does not let a lookalike domain slip through a wildcard', () => {
    expect(matchesPattern('pitt.edu.example.com', '*.edu')).toBe(false);
    expect(matchesPattern('notedu', '*.edu')).toBe(false);
    expect(matchesPattern('fakepitt.edu', '*.pitt.edu')).toBe(false);
  });
});

describe('findAllowRule', () => {
  const rows = [
    { pattern: '*.edu', role_id: 'generic' },
    { pattern: 'pitt.edu', role_id: 'student' },
    { pattern: 'ccac.edu', role_id: null },
  ];

  it('prefers the exact pattern over a wildcard', () => {
    expect(findAllowRule('pitt.edu', rows).role_id).toBe('student');
  });

  it('falls back to the wildcard', () => {
    expect(findAllowRule('cmu.edu', rows).role_id).toBe('generic');
  });

  it('returns a matching row with no role so the default applies', () => {
    expect(findAllowRule('ccac.edu', rows)).toEqual({ pattern: 'ccac.edu', role_id: null });
  });

  it('returns null when nothing matches', () => {
    expect(findAllowRule('gmail.com', rows)).toBeNull();
    expect(findAllowRule('pitt.edu', [])).toBeNull();
  });

  it('prefers the more specific wildcard', () => {
    const nested = [{ pattern: '*.edu', role_id: 'a' }, { pattern: '*.pitt.edu', role_id: 'b' }];
    expect(findAllowRule('mail.pitt.edu', nested).role_id).toBe('b');
  });
});

describe('maskEmail', () => {
  it('keeps the domain and hides most of the local part', () => {
    const masked = maskEmail('shreyash@pitt.edu');
    expect(masked.endsWith('@pitt.edu')).toBe(true);
    expect(masked).not.toContain('shreyash');
    expect(masked.startsWith('sh')).toBe(true);
  });

  it('handles very short local parts', () => {
    expect(maskEmail('ab@pitt.edu')).toBe('a\u2022\u2022\u2022@pitt.edu');
  });

  it('never uses characters Discord treats as markdown', () => {
    for (const address of ['ab@pitt.edu', 'shreyash@pitt.edu', 'first.last@pitt.edu']) {
      expect(maskEmail(address)).not.toMatch(/[*_~`|]/);
    }
  });
});
