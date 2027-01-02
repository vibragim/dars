import { describe, expect, it } from 'vitest';
import { buildPodcastXml, xml } from './rss';

const feed = {
  title: 'Серия «Тафсир» & <вопросы>',
  description: '',
  link: 'https://example.ru/p/tafsir',
  self: 'https://example.ru/feeds/s/tafsir.xml',
  language: 'ru',
  author: 'Лектор',
  image: 'https://example.ru/site/icon-512.png',
  items: [
    {
      title: 'Урок 2',
      description: 'Описание\u0007 с управляющим символом',
      link: 'https://example.ru/l/urok-2',
      audioUrl: 'https://example.ru/media/audio/urok-2',
      audioBytes: 12345,
      durationSec: 754.4,
      publishedAt: new Date('2026-12-21T10:00:00Z'),
    },
  ],
};

describe('RSS подкаста', () => {
  it('экранирует спецсимволы и убирает запрещённые в XML', () => {
    expect(xml(`a & b < c > "d" 'e'\u0000`)).toBe(
      'a &amp; b &lt; c &gt; &quot;d&quot; &apos;e&apos;',
    );
    expect(xml('x\ud800y 😀')).toBe('xy 😀'); // одинокий суррогат убран, пара осталась
  });

  it('содержит обязательное для подкаст-каталогов', () => {
    const out = buildPodcastXml(feed);
    expect(out).toContain('<title>Серия «Тафсир» &amp; &lt;вопросы&gt;</title>');
    expect(out).toContain(
      '<enclosure url="https://example.ru/media/audio/urok-2" length="12345" type="audio/x-m4a"/>',
    );
    expect(out).toContain('<itunes:duration>754</itunes:duration>');
    expect(out).toContain('<pubDate>Mon, 21 Dec 2026 10:00:00 GMT</pubDate>');
    expect(out).toContain('<atom:link href="https://example.ru/feeds/s/tafsir.xml" rel="self"');
    expect(out).toContain('<itunes:category text="Islam"/>');
    expect(out).not.toContain('\u0007');
    // пустое описание канала заменяется названием: пустое каталоги не принимают
    expect(out).toContain('<description>Серия «Тафсир» &amp; &lt;вопросы&gt;</description>');
  });
});
