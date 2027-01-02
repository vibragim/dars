import { describe, expect, it } from 'vitest';
import { cleanSocial, socialUrl } from './social';

describe('ссылки на соцсети', () => {
  it.each([
    ['telegram', 't.me/school', 'https://t.me/school'],
    ['youtube', 'http://www.youtube.com/@school', 'https://www.youtube.com/@school'],
    ['vk', ' https://m.vk.com/school ', 'https://m.vk.com/school'],
  ] as const)('%s: %s', (key, input, url) => expect(socialUrl(key, input)).toBe(url));

  it.each([
    'https://evil.example/t.me',
    'https://t.me@evil.example/',
    'https://user:pw@t.me/x',
    'https:foo',
    'javascript:alert(1)',
    'https://t.me.evil.example/x',
    'https://t.me:8443/x',
    'просто текст',
  ])('не Telegram: %s', (input) => expect(socialUrl('telegram', input)).toBeNull());

  it('пустые пропускаются, одна плохая — отказ', () => {
    expect(cleanSocial({ telegram: 't.me/a', vk: ' ' })).toEqual({ telegram: 'https://t.me/a' });
    expect(cleanSocial({ telegram: 't.me/a', vk: 't.me/a' })).toBeNull();
  });
});
