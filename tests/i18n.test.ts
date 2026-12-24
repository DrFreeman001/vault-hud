import { describe, expect, it } from 'vitest';
import { I18N_DICT, t } from '../src/i18n.js';

describe('i18n dictionary', () => {
  it('has exact key parity between en and fr', () => {
    const enKeys = Object.keys(I18N_DICT.en).sort();
    const frKeys = Object.keys(I18N_DICT.fr).sort();
    expect(frKeys).toEqual(enKeys);
  });

  it('has zero empty or whitespace-only values', () => {
    for (const lang of ['en', 'fr'] as const) {
      for (const [key, value] of Object.entries(I18N_DICT[lang])) {
        expect(value.trim().length, `${lang}.${key} should be non-empty`).toBeGreaterThan(0);
      }
    }
  });

  it('translates known keys and falls back to the key for unknown keys', () => {
    expect(t('en', 'cacheReactor')).toBe('CACHE REACTOR');
    expect(t('fr', 'cacheReactor')).toBe('RÉACTEUR CACHE');
    expect(t('en', 'nonExistentKey')).toBe('nonExistentKey');
    expect(t('fr', 'nonExistentKey')).toBe('nonExistentKey');
  });
});
