import { describe, expect, it } from 'vitest';
import { officeReadingSurface, readOfficeTheme } from './officeTheme';

describe('Office derives display-only colors from HIVE', () => {
  it('uses legible light paper derived from dark, light and nearly white palettes', () => {
    expect(officeReadingSurface('#262c25', '#c3b57d')).toBe('#e3e3e0');
    expect(officeReadingSurface('#fdfdf8', '#755f29')).toBe('#f9f8f6');
    expect(officeReadingSurface('#ffffff', '#ffffff')).toBe('#f5f4f0');
  });

  it('reads existing CSS roles and rejects an incomplete or untrusted palette', () => {
    const makeRoot = (missing = '') => ({
      ownerDocument: { defaultView: {
        getComputedStyle: () => ({
          getPropertyValue: (name: string) => name === missing ? 'url(javascript:invalid)' :
            name === '--hive-document-bg' ? '#262c25' : name === '--hive-accent' ? '#c3b57d' : '#88775577',
        }),
      } },
    }) as unknown as HTMLElement;
    expect(readOfficeTheme(makeRoot())).toMatchObject({ panelText: '#88775577', paper: '#e3e3e0' });
    expect(readOfficeTheme(makeRoot('--text'))).toBeNull();
  });
});
