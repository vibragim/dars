import { describe, expect, it } from 'vitest';
import {
  cleanLine,
  cleanMultiline,
  cleanTitle,
  cutText,
  hasVisible,
  textLength,
  wellFormed,
} from './text';

describe('обрезка текста', () => {
  it('не разрывает эмодзи на границе', () => {
    const text = 'а'.repeat(199) + '📖' + 'хвост';
    const cut = cutText(text, 200);
    expect(Array.from(cut)).toHaveLength(200);
    expect(cut.endsWith('📖')).toBe(true);
    // строка снова кодируется в JSON без одиночных половинок
    expect(JSON.stringify(cut)).not.toMatch(/\\ud[89ab]/i);
    expect(cutText('а'.repeat(200) + '📖', 200)).toBe('а'.repeat(200));
  });

  it('короткий текст не меняется', () => {
    expect(cutText('Конспект урока', 200)).toBe('Конспект урока');
    expect(cutText('', 10)).toBe('');
  });

  it('одиночные половинки пар заменяются на U+FFFD, а U+0000 убирается', () => {
    expect(wellFormed('a\ud800b')).toBe('a\ufffdb');
    expect(wellFormed('a\udc00b')).toBe('a\ufffdb');
    expect(wellFormed('📖')).toBe('📖');
    expect(wellFormed('a\u0000b\u0000')).toBe('ab');
    expect(cutText('Конспект \ud800', 200)).toBe('Конспект \ufffd');
  });
});

describe('текст из одних невидимых знаков', () => {
  it('считается пустым', () => {
    for (const s of [
      '\u200b',
      '\u200f \u200e',
      '\u3164',
      '\u2800\u2800',
      '\ufeff',
      '\u2060',
      '\u00ad',
      '',
      ' \n',
    ]) {
      expect([s, hasVisible(s), cleanTitle(s, 10), cleanLine(s), cleanMultiline(s)]).toEqual([
        s,
        false,
        '',
        '',
        '',
      ]);
    }
  });
  it('видимый знак оставляет текст как есть: арабский с метками, эмодзи, цифры', () => {
    for (const s of ['درس\u200f', '📖', '1', 'Урок', '?', 'بِسْمِ']) {
      expect([hasVisible(s), cleanTitle(` ${s} `, 50)]).toEqual([true, s]);
    }
    expect(cleanTitle('а'.repeat(299) + '📖📖', 300)).toBe('а'.repeat(299) + '📖');
  });
});

describe('многострочный текст', () => {
  it('переводы строк, пробелы в конце строк и лишние пустые строки', () => {
    expect(cleanMultiline('  Вопрос \r\nвторая строка\t \r\r\n\n\n\nконец  ')).toBe(
      'Вопрос\nвторая строка\n\nконец',
    );
    expect(cleanMultiline('a\u2028b\u2029c\u0085d')).toBe('a\nb\nc\nd');
  });

  it('управляющие символы и переворот направления убираются, RLM и ZWJ остаются', () => {
    expect(cleanMultiline('a\u0007b\u001bc\u009bd\ufeffe\u200bf')).toBe('abcdef');
    expect(cleanMultiline('abc\u202edcba\u2066x\u2069')).toBe('abcdcbax');
    expect(cleanMultiline('سؤال\u200fمع\u200c👨\u200d👩')).toBe('سؤال\u200fمع\u200c👨\u200d👩');
    expect(cleanMultiline('\tотступ\tвнутри')).toBe('отступ\tвнутри');
  });

  it('пустой и пробельный текст становится пустым', () => {
    expect(cleanMultiline(' \n\t \u00a0\u3000 ')).toBe('');
  });

  it('NFC: «й» из двух знаков — один символ, как в базе', () => {
    const decomposed = 'и\u0306';
    expect(cleanMultiline(decomposed)).toBe('й');
    expect(textLength(cleanMultiline(decomposed))).toBe(1);
  });

  it('длина — в кодовых точках, эмодзи — один символ', () => {
    expect(textLength('📖аб')).toBe(3);
    expect(textLength('')).toBe(0);
  });
});

describe('однострочный текст', () => {
  it('переводы строк и пробелы подряд — один пробел, края обрезаны', () => {
    expect(cleanLine('  Пять\r\n  молитв\t в день \n')).toBe('Пять молитв в день');
    expect(cleanLine('Да\u202e')).toBe('Да');
    expect(cleanLine('\n\n')).toBe('');
    // арабский текст и метка направления остаются
    expect(cleanLine('\u200fالصلاة')).toBe('\u200fالصلاة');
  });
});
