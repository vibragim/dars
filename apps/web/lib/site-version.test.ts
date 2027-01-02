import { describe, expect, it } from 'vitest';
import { releaseUrl, versionDate } from './site-version';

describe('номер версии сайта', () => {
  it('показывается датой', () => {
    expect(versionDate('202701020040-b483c02', 'ru')).toBe('2 января 2027');
    expect(versionDate('202701022359-b483c02', 'ru')).toBe('2 января 2027');
  });
  it('непонятный номер датой не становится', () => {
    for (const bad of [null, '', 'dev', '202713450040-b483c02']) {
      expect(versionDate(bad, 'ru')).toBeNull();
    }
  });
  it('ссылка ведёт на выпуск этой версии', () => {
    expect(releaseUrl('202701020040-b483c02')).toMatch(/\/releases\/tag\/v202701020040-b483c02$/);
  });
});
