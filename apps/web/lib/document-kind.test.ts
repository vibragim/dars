import { describe, expect, it } from 'vitest';
import { headKind, kindFromName, quickCheck } from './document-kind';

const enc = new TextEncoder();

describe('тип файла по первым байтам', () => {
  it.each([
    [enc.encode('%PDF-1.7\n'), 'pdf'],
    [new Uint8Array([0x50, 0x4b, 3, 4, 20, 0]), 'zip'],
    [new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), 'old_word'],
    [enc.encode(' %PDF-1.7'), 'unknown'],
    [enc.encode('MZ\x90\x00'), 'unknown'],
    [enc.encode('%PD'), 'unknown'],
    [new Uint8Array(), 'unknown'],
  ])('%o → %s', (head, kind) => {
    expect(headKind(head)).toBe(kind);
  });
});

describe('тип по имени файла', () => {
  it.each([
    ['Конспект.PDF', '', 'pdf'],
    ['книга.docx', '', 'document'],
    ['старый.doc', '', 'old_word'],
    ['макрос.docm', '', 'word_macros'],
    ['шаблон.dotm', '', 'word_macros'],
    ['шаблон.dot', '', 'old_word'],
    ['таблица.xlsx', '', null],
    ['песня.mp3', 'audio/mpeg', null],
    ['без расширения', 'application/pdf', 'pdf'],
    [
      'без расширения',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'document',
    ],
    ['без расширения', 'application/octet-stream', null],
  ])('%s (%s) → %s', (name, mime, kind) => {
    expect(kindFromName(name, mime)).toBe(kind);
  });
});

const OLE: Uint8Array<ArrayBuffer> = new Uint8Array([
  0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0,
]);
const MAX = 1000;

describe('быстрая проверка в браузере до загрузки (полная — на сервере)', () => {
  const file = (data: Uint8Array<ArrayBuffer> | string, name: string, type = '') =>
    new File([data], name, { type });
  it.each([
    [file('%PDF-1.7 …', 'Конспект.pdf'), null],
    [file(new Uint8Array([0x50, 0x4b, 3, 4, 20, 0, 0, 0]), 'Вопросы.docx'), null],
    // содержимое важнее имени — как на сервере: PDF под именем .docx примут как PDF
    [file('%PDF-1.7 …', 'Перепутано.docx'), null],
    [file('', 'Пустой.pdf'), 'empty'],
    [file('%PDF-1.7', 'Таблица.xlsx'), 'unsupported'],
    [file('%PDF-1.7', 'Конспект.txt', 'application/pdf'), 'unsupported'],
    [file(OLE, 'Старый.doc'), 'old_word'],
    [file('%PDF-1.7', 'Макрос.docm'), 'word_macros'],
    // старый Word или Word с паролем под новым именем — сразу, без загрузки
    [file(OLE, 'Переименован.docx'), 'old_word'],
    [file('<html><script>', 'Страница.pdf'), 'not_document'],
    [file('MZ\x90\x00\x03\x00\x00\x00', 'Программа.pdf'), 'not_document'],
    [file('%PDF-1.7'.padEnd(MAX + 1, ' '), 'Большой.pdf'), 'too_large'],
    [file('%PDF-1.7', 'без расширения', 'application/pdf'), null],
  ])('%#: %s', async (f, error) => {
    expect(await quickCheck(f, MAX)).toBe(error);
  });
});
