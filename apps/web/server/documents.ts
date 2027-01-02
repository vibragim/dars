import { crc32, inflateRawSync } from 'node:zlib';
import { headKind, type DocumentKind } from '@/lib/document-kind';

/**
 * Проверка загруженного PDF или Word по содержимому, а не по имени и типу от
 * браузера (ADR 0013). Файл — чужие данные: читаем начало, конец с оглавлением
 * ZIP и маленькие служебные файлы архива ([Content_Types].xml и связи частей),
 * остальное не распаковываем и не открываем.
 *
 * - PDF: файл начинается с «%PDF-». Маркер дальше от начала не принимаем: так
 *   прячут программу или страницу под видом PDF. PDF, в конце которого ZIP
 *   (полиглот), тоже не принимаем — и строгий, и такой, какой открывают
 *   нестрогие программы.
 * - Word (.docx): ZIP, в котором есть [Content_Types].xml и word/document.xml.
 *   Архив проверяется строго: один том, без ZIP64, оглавление вплотную к записи
 *   конца, без повторяющихся и неправильных имён (по правилам OPC) и
 *   зашифрованных записей; у прочитанных записей заголовок совпадает с
 *   оглавлением, а контрольная сумма — с содержимым. Иначе разные программы
 *   видели бы в архиве разное.
 * - Служебные XML разбираются строго: что разбор не понял, не пропускаем.
 *   Префикс пространства имён любой, сравнивается локальное имя, как у Word.
 * - Макросы и ActiveX (по именам частей, по их типам в [Content_Types].xml и по
 *   типам связей) не принимаем; встроенные объекты OLE (в них бывают программы и
 *   макросы) — тоже.
 * - Связи с внешними файлами (шаблон, объект, рамка, картинка по адресу или из
 *   сетевой папки) не принимаем: Word загрузил бы их при открытии. Гиперссылки —
 *   только на сайты, почту, телефон и мессенджеры, без сетевых папок и адресов,
 *   которые запускают программы; «база гиперссылки» в свойствах — так же.
 * - Вставку из другого файла (altChunk: HTML, RTF, другой документ) Word собирает
 *   при открытии, а мы её не разбираем: просим открыть документ в Word и сохранить.
 * - Старый Word (.doc) и Word с паролем — составной файл OLE: просим сохранить
 *   как .docx или PDF. В нём бывают макросы, а проверить их без разбора OLE нельзя.
 */

export type DocumentError =
  | 'not_document'
  | 'old_word'
  | 'word_macros'
  | 'word_objects'
  | 'word_external'
  | 'word_link'
  | 'word_chunk';

/** Сколько читаем с начала файла. */
export const HEAD_BYTES = 1024;
/** Запись конца оглавления ZIP (22 байта) плюс комментарий до 65 535 байт. */
const EOCD_SEARCH = 22 + 0xffff;
/** Оглавление .docx — сотни записей; больше 4 МиБ у настоящего документа не бывает. */
const MAX_DIRECTORY_BYTES = 4 * 1024 * 1024;
const MAX_ENTRIES = 20_000;
/** Служебные файлы архива ([Content_Types].xml, связи частей) у Word — пара КиБ каждый. */
const MAX_PART_PACKED = 1024 * 1024;
const MAX_PART_BYTES = 4 * 1024 * 1024;
/** Файлов связей — по одному на часть со связями (колонтитулы, сноски, диаграммы). */
const MAX_RELS_FILES = 200;
const MAX_RELS_BYTES = 8 * 1024 * 1024;
/** Сколько служебных файлов читаем из хранилища одновременно. */
const PARALLEL_READS = 8;
/**
 * Части разметки (текст, колонтитулы, стили, диаграммы), в которых ищем вставку
 * altChunk: у документа Word их десятки, а текст книги — единицы МиБ.
 */
const MAX_MARKUP_PARTS = 1000;
const MAX_MARKUP_BYTES = 64 * 1024 * 1024;
/** Частей со свойствами документа у Word одна; больше трёх — подделка. */
const MAX_PROPERTY_PARTS = 3;
/** Поле «extra» в заголовке записи бывает длиннее, чем в оглавлении: читаем с запасом. */
const LOCAL_EXTRA_SLACK = 256;
/** Связи части: «word/_rels/document.xml.rels» и т. п. Других Word не читает. */
const RELS = /(^|\/)_rels\/[^/]*\.rels$/;
/**
 * Путь на диске автора (шаблон, из которого сделан документ, или ссылка на свой
 * файл): у слушателя такого файла нет, по сети ничего не загружается. C:\…,
 * file:///C:/…, а на Mac и Linux — file:///Users/… (после «///» — буква или цифра:
 * не «/» и не «\», с которых начинается сетевой путь, и не %-код).
 */
const LOCAL_PATH = /^(?:(?:file:\/\/\/)?[a-z]:[\\/]|file:\/\/\/[a-z0-9])/;
/** Путь Windows NT («\??\UNC\сервер\…»): Windows открывает его и по сети. */
const NT_PATH = /[\\/]\?\?[\\/]/;
/** Адрес со схемой (https:, mhtml:, file:) или сетевой путь (//сервер, \\сервер). */
const NOT_RELATIVE = /^(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/;
/** Гиперссылка, по которой можно перейти: сайт, почта, телефон, мессенджер. */
const WEB_LINK = /^(?:https?|mailto|tel|sms|tg|whatsapp|viber):/;
/** Связи, по которым Word читает текст: документ, колонтитулы, сноски, примечания. */
const STORY_RELS = new Set([
  'officedocument',
  'header',
  'footer',
  'footnotes',
  'endnotes',
  'comments',
  'glossarydocument',
]);
/** Связи на диаграмму и её тип части. */
const CHART_RELS = new Set(['chart', 'chartex']);
const CHART_TYPE = /(?:drawingml\.chart|chartex)\+xml$/;
/** Тип части — XML: application/xml, text/xml, …+xml. */
const XML_TYPE = /[+/]xml$/;
/** Элемент вставки из другого файла, с любым префиксом. */
const ALT_CHUNK = /<(?:[^\s<>/:"'=]+:)?altChunk(?=[\s/>])/;
/** Часть, разрезанная на куски (OPC, «[0].piece»): её собирают не все программы. */
const PIECE = /(^|\/)\[\d+\](\.last)?\.piece$/;
/**
 * Поля «extra» записи ZIP, с которыми разные программы прочтут архив по-разному:
 * ZIP64 (другие размеры и смещение), имя в Юникоде (другое имя записи), шифрование.
 */
const ZIP64_EXTRA = 0x0001;
const RISKY_EXTRA = new Set([
  ZIP64_EXTRA,
  0x7075,
  0x9901,
  0x0014,
  0x0015,
  0x0016,
  0x0017,
  0x0018,
  0x0019,
]);
/** Типы связей с макросами и ActiveX — последняя часть адреса типа, в нижнем регистре. */
const MACRO_RELS = new Set(['control', 'wordvbadata', 'keymapcustomizations', 'attachedtoolbars']);

const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_END = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;

/** Вложенные документы Office с макросами. */
const MACRO_EMBEDDING =
  /(^|\/)embeddings\/[^/]*\.(docm|dotm|xlsm|xltm|xlsb|xlam|pptm|potm|ppsm|ppam|sldm)$/;
/** Встроенный объект OLE. */
const OLE_EMBEDDING = /(^|\/)embeddings\/[^/]*\.bin$/;

export type ReadRange = (start: number, end: number) => Promise<Uint8Array | null>;

/** Байт, который бывает в хвосте после архива: ноль, пробел, перевод строки. */
const isPadding = (b: number) => b === 0 || b === 0x20 || b === 0x0a || b === 0x0d;

/** Запись оглавления ZIP: всё, что нужно проверке. */
export type ZipEntry = {
  /** Имя в нижнем регистре, обратная косая черта заменена на «/». */
  name: string;
  /** Имя байтами, как в оглавлении: заголовок записи должен совпасть с ним. */
  rawName: Uint8Array;
  flags: number;
  method: number;
  crc: number;
  packedSize: number;
  size: number;
  offset: number;
};

/**
 * Оглавление ZIP. tail — последние байты файла (до 64 КиБ + 22), readRange —
 * дочитать оглавление, если оно не поместилось в tail. null — не ZIP, повреждённый
 * ZIP или ZIP, который разные программы прочтут по-разному.
 */
export async function readZipDirectory(
  size: number,
  tail: Uint8Array,
  readRange: ReadRange,
): Promise<{ entries: ZipEntry[]; dirOffset: number } | null> {
  if (tail.byteLength < 22) return null;
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let end = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === ZIP_END) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  // после комментария архива ничего нет: разве что перевод строки или нули, которые
  // дописывают программы пересылки, — в них не спрятать второй архив
  const after = end + 22 + view.getUint16(end + 20, true);
  if (after > tail.byteLength || !tail.subarray(after).every(isPadding)) return null;
  const disk = view.getUint16(end + 4, true);
  const dirDisk = view.getUint16(end + 6, true);
  const entriesHere = view.getUint16(end + 8, true);
  const entries = view.getUint16(end + 10, true);
  const dirSize = view.getUint32(end + 12, true);
  const dirOffset = view.getUint32(end + 16, true);
  // один том и без ZIP64: больше 4 ГБ или 65 535 записей у документа Word не бывает
  if (disk !== 0 || dirDisk !== 0 || entriesHere !== entries) return null;
  if (entries === 0xffff || dirSize === 0xffffffff || dirOffset === 0xffffffff) return null;
  if (entries === 0 || entries > MAX_ENTRIES || dirSize > MAX_DIRECTORY_BYTES) return null;
  // оглавление стоит вплотную перед записью конца — между ними нечему быть
  const tailStart = size - tail.byteLength;
  if (dirOffset + dirSize !== tailStart + end) return null;

  const dir =
    dirOffset >= tailStart
      ? tail.subarray(dirOffset - tailStart, dirOffset - tailStart + dirSize)
      : await readRange(dirOffset, dirOffset + dirSize - 1);
  if (!dir || dir.byteLength !== dirSize) return null;
  const d = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  // указатель ZIP64 прямо перед записью конца: другие программы прочли бы другое оглавление
  if (dirSize >= 20 && d.getUint32(dirSize - 20, true) === ZIP64_LOCATOR) return null;

  const list: ZipEntry[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let at = 0;
  for (let i = 0; i < entries; i++) {
    if (at + 46 > dir.byteLength || d.getUint32(at, true) !== ZIP_CENTRAL) return null;
    const nameLength = d.getUint16(at + 28, true);
    const extraLength = d.getUint16(at + 30, true);
    const commentLength = d.getUint16(at + 32, true);
    const offset = d.getUint32(at + 42, true);
    if (at + 46 + nameLength + extraLength + commentLength > dir.byteLength) return null;
    if (d.getUint16(at + 34, true) !== 0 || offset + 30 > dirOffset) return null;
    const rawName = dir.subarray(at + 46, at + 46 + nameLength);
    const extra = dir.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength);
    if (!goodExtra(extra)) return null;
    list.push({
      name: decoder.decode(rawName).toLowerCase().replace(/\\/g, '/'),
      rawName,
      flags: d.getUint16(at + 8, true),
      method: d.getUint16(at + 10, true),
      crc: d.getUint32(at + 16, true),
      packedSize: d.getUint32(at + 20, true),
      size: d.getUint32(at + 24, true),
      offset,
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  // записи занимают оглавление целиком: спрятанных за ними нет
  if (at !== dir.byteLength) return null;
  return { entries: list, dirOffset };
}

/**
 * ZIP в конце файла так, как его ищут нестрогие программы: запись конца, а перед
 * ней на своём месте оглавление, даже если смещения в записи не сходятся (архив
 * дописан к другому файлу) или после неё есть лишние байты. Смотрим несколько
 * последних записей конца — больше настоящему архиву не нужно.
 */
async function zipInside(tail: Uint8Array, tailStart: number, read: ReadRange): Promise<boolean> {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let seen = 0;
  for (let i = tail.byteLength - 22; i >= 0 && seen < 4; i--) {
    if (view.getUint32(i, true) !== ZIP_END) continue;
    seen += 1;
    const dirSize = view.getUint32(i + 12, true);
    const dir = tailStart + i - dirSize;
    if (dirSize < 46 || dir < 0) continue;
    const sig =
      dir >= tailStart
        ? tail.subarray(dir - tailStart, dir - tailStart + 4)
        : await read(dir, dir + 3);
    if (sig?.byteLength !== 4) continue;
    if (new DataView(sig.buffer, sig.byteOffset, 4).getUint32(0, true) === ZIP_CENTRAL) return true;
  }
  return false;
}

/**
 * Имя записи по правилам OPC (ECMA-376, часть 2): без управляющих символов, без
 * «/» в начале, пустых отрезков и отрезков, которые кончаются точкой («.», «..»),
 * и без %-кодов букв, цифр, точки и косых черт: ими имя прячут от проверки, а
 * Word такой документ считает испорченным. Запись папки («word/») — без
 * содержимого (это проверяет вызывающий), её пропускают все программы. Куски
 * части («[0].piece») не принимаем: их собирают не все программы.
 */
function badName(name: string): boolean {
  if (/[\u0000-\u001f\u007f]/.test(name) || name.startsWith('/') || PIECE.test(name)) return true;
  for (const [, hex] of name.matchAll(/%(.{0,2})/g)) {
    if (!/^[0-9a-f]{2}$/i.test(hex!)) return true;
    if (/[a-z0-9\-._~/\\]/i.test(String.fromCharCode(parseInt(hex!, 16)))) return true;
  }
  const segments = name.split('/');
  if (segments.length > 1 && segments.at(-1) === '') segments.pop();
  return segments.some((s) => s === '' || s.endsWith('.'));
}

/**
 * Поле «extra» записи: блоки «тип, длина, данные» сходятся по длине, опасных типов
 * нет. В заголовке записи (local) ZIP64 можно: его оставляет там Commons Compress,
 * а размеры в самом заголовке мы сверяем с оглавлением.
 */
function goodExtra(extra: Uint8Array, local = false): boolean {
  const v = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  let at = 0;
  while (at < extra.byteLength) {
    if (at + 4 > extra.byteLength) return false;
    const id = v.getUint16(at, true);
    const length = v.getUint16(at + 2, true);
    if (at + 4 + length > extra.byteLength) return false;
    if (RISKY_EXTRA.has(id) && !(local && id === ZIP64_EXTRA)) return false;
    at += 4 + length;
  }
  return true;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.byteLength === b.byteLength && a.every((x, i) => x === b[i]);

function joined(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a);
  out.set(b, a.byteLength);
  return out;
}

/** Служебный XML после строгого разбора: корень и элементы первого уровня. */
type Xml = {
  root: string;
  rootAttrs: Map<string, string>;
  children: Array<{ name: string; attrs: Map<string, string> }>;
};
type XmlEncoding = 'utf-8' | 'utf-16le' | 'utf-16be';

/** Пределы для служебного файла: пара КиБ у Word. */
const SERVICE_PART = { bytes: MAX_PART_BYTES, packed: MAX_PART_PACKED };
/** Пределы для части разметки: их общий размер и так не больше MAX_MARKUP_BYTES. */
const MARKUP_PART = { bytes: MAX_MARKUP_BYTES, packed: MAX_MARKUP_BYTES * 2 };

/**
 * Содержимое записи архива (сжатой deflate или без сжатия). null — запись или её
 * содержимое не такие, как обещает оглавление: такой документ не пропускаем.
 */
async function readEntryBytes(
  entry: ZipEntry,
  dirOffset: number,
  read: ReadRange,
  limit: { bytes: number; packed: number },
): Promise<Uint8Array | null> {
  // бит 0 — шифрование; у документа Word его нет
  if (entry.flags & 1) return null;
  if (entry.packedSize > limit.packed || entry.size > limit.bytes) return null;
  // сжатое не больше несжатого с небольшим запасом: набивку за концом потока не читаем
  const fits =
    entry.method === 0
      ? entry.packedSize === entry.size
      : entry.method === 8 && entry.packedSize <= entry.size + (entry.size >>> 3) + 1024;
  if (!fits) return null;
  // заголовок записи и данные — одним запросом; длинное «extra» в заголовке — дочитываем
  const want = 30 + entry.rawName.byteLength + LOCAL_EXTRA_SLACK + entry.packedSize;
  let chunk = await read(entry.offset, Math.min(entry.offset + want, dirOffset) - 1);
  if (!chunk || chunk.byteLength < 30) return null;
  const lv = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  const flags = lv.getUint16(6, true);
  const nameLength = lv.getUint16(26, true);
  const start = 30 + nameLength + lv.getUint16(28, true);
  // Заголовок записи говорит то же, что оглавление: программы, которые читают
  // архив подряд, а не по оглавлению, иначе увидели бы другое имя или содержимое.
  // При бите 3 размеры и сумма идут после данных, а в заголовке — нули.
  if (
    lv.getUint32(0, true) !== ZIP_LOCAL ||
    flags & 1 ||
    lv.getUint16(8, true) !== entry.method ||
    !sameBytes(chunk.subarray(30, 30 + nameLength), entry.rawName) ||
    (!(flags & 8) &&
      (lv.getUint32(14, true) !== entry.crc ||
        lv.getUint32(18, true) !== entry.packedSize ||
        lv.getUint32(22, true) !== entry.size))
  ) {
    return null;
  }
  if (entry.offset + start + entry.packedSize > dirOffset) return null;
  if (chunk.byteLength < start + entry.packedSize) {
    const rest = await read(
      entry.offset + chunk.byteLength,
      entry.offset + start + entry.packedSize - 1,
    );
    if (!rest) return null;
    chunk = joined(chunk, rest);
  }
  // и в заголовке записи поле «extra» без блоков, которые меняют имя или размеры
  if (!goodExtra(chunk.subarray(30 + nameLength, start), true)) return null;
  const packed = chunk.subarray(start, start + entry.packedSize);
  if (packed.byteLength !== entry.packedSize) return null;
  let raw: Uint8Array = packed;
  if (entry.method === 8) {
    try {
      // на байт больше записанного в оглавлении: так видно и «больше», и «меньше»
      raw = inflateRawSync(packed, { maxOutputLength: entry.size + 1 });
    } catch {
      return null;
    }
  }
  // размер и контрольная сумма — как в оглавлении, иначе это не тот файл, что видит Word
  if (raw.byteLength !== entry.size || crc32(raw) !== entry.crc) return null;
  return raw;
}

/**
 * Небольшой служебный файл из архива как текст. null — запись не такая, как обещает
 * оглавление, или байты — не UTF-8 и не UTF-16.
 */
async function readEntryText(
  entry: ZipEntry,
  dirOffset: number,
  read: ReadRange,
): Promise<{ text: string; encoding: XmlEncoding } | null> {
  const raw = await readEntryBytes(entry, dirOffset, read, SERVICE_PART);
  return raw ? decodeXml(raw) : null;
}

/**
 * Часть разметки как текст для поиска тегов: UTF-16 — по метке или первому «<»,
 * иначе побайтно (latin1). Имена тегов — ASCII, а неправильный UTF-8 здесь не
 * повод отказать: так не отклоним настоящий документ из-за кодировки customXml.
 */
function markupText(raw: Uint8Array): string {
  const [a, b] = [raw[0], raw[1]];
  if ((a === 0xff && b === 0xfe) || (a === 0x3c && b === 0x00)) {
    return new TextDecoder('utf-16le').decode(raw);
  }
  if ((a === 0xfe && b === 0xff) || (a === 0x00 && b === 0x3c)) {
    return new TextDecoder('utf-16be').decode(raw);
  }
  return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('latin1');
}

/** Служебный XML из архива, разобранный строго; null — не разобрался. */
async function readEntryXml(
  entry: ZipEntry,
  dirOffset: number,
  read: ReadRange,
): Promise<Xml | null> {
  const decoded = await readEntryText(entry, dirOffset, read);
  return decoded ? parseXml(decoded.text, decoded.encoding) : null;
}

/** XML в UTF-8 или UTF-16 — других кодировок OPC не допускает. Неправильные байты — null. */
function decodeXml(raw: Uint8Array): { text: string; encoding: XmlEncoding } | null {
  const [a, b] = raw;
  const encoding: XmlEncoding =
    (a === 0xff && b === 0xfe) || (a === 0x3c && b === 0x00)
      ? 'utf-16le'
      : (a === 0xfe && b === 0xff) || (a === 0x00 && b === 0x3c)
        ? 'utf-16be'
        : 'utf-8';
  try {
    return { text: new TextDecoder(encoding, { fatal: true }).decode(raw), encoding };
  } catch {
    return null;
  }
}

/** Как файл может назвать свою кодировку в объявлении XML. */
const DECLARED: Record<XmlEncoding, readonly string[]> = {
  'utf-8': ['utf-8', 'utf8'],
  'utf-16le': ['utf-16', 'utf-16le'],
  'utf-16be': ['utf-16', 'utf-16be'],
};

/** Символов, которых в XML 1.0 нет, в настоящем служебном файле не бывает. */
const NOT_XML_CHAR = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/;
const isXmlChar = (cp: number) =>
  cp === 0x9 ||
  cp === 0xa ||
  cp === 0xd ||
  (cp >= 0x20 && cp <= 0xd7ff) ||
  (cp >= 0xe000 && cp <= 0xfffd) ||
  (cp >= 0x10000 && cp <= 0x10ffff);

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
/** Ссылка на символ или стандартную сущность, как в XML: «x» строчная, имена строчными. */
const REF = /&(?:#x([0-9a-fA-F]{1,6})|#([0-9]{1,7})|(lt|gt|quot|apos|amp));/g;

/**
 * Значение атрибута, как его прочтёт Word: переводы строк и табуляция — пробелы,
 * ссылки на символы (&#80;) и сущности раскрыты за один проход (ими прячут слово
 * от простого поиска). null — «&» без правильной ссылки или ссылка на символ,
 * которого в XML нет.
 */
function attrValue(text: string): string | null {
  if ((text.match(/&/g)?.length ?? 0) !== (text.match(REF)?.length ?? 0)) return null;
  let bad = false;
  const value = text
    .replace(/[\t\n\r]/g, ' ')
    .replace(REF, (_, hex?: string, dec?: string, named?: string) => {
      if (named) return ENTITIES[named]!;
      const cp = hex ? parseInt(hex, 16) : Number(dec);
      if (isXmlChar(cp)) return String.fromCodePoint(cp);
      bad = true;
      return '';
    });
  return bad ? null : value;
}

/** Имя без префикса пространства имён, в нижнем регистре. */
const localName = (qname: string) => qname.slice(qname.lastIndexOf(':') + 1).toLowerCase();
/** Имя тега: до пробела, «=», «/», «>» и кавычек. */
const TAG_NAME = /[^\s=/>"'<]+/y;
const ATTRIBUTE = /\s+([^\s=/>"'<]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;

/**
 * Атрибуты тега по порядку, с позиции from. Ключ — локальное имя в нижнем
 * регистре; объявления пространств имён пропускаются. null — не разобралось или
 * атрибут повторяется, в том числе с другим префиксом: какой из них прочтёт Word,
 * неизвестно. Выражения без вложенных повторов и «липкие»: один проход.
 */
function attributes(tag: string, from: number): Map<string, string> | null {
  const attrs = new Map<string, string>();
  const names = new Set<string>();
  let at = from;
  for (;;) {
    ATTRIBUTE.lastIndex = at;
    const m = ATTRIBUTE.exec(tag);
    if (!m) break;
    at = ATTRIBUTE.lastIndex;
    const full = m[1]!;
    if (names.has(full)) return null;
    names.add(full);
    if (full === 'xmlns' || full.startsWith('xmlns:')) continue;
    const key = localName(full);
    const value = attrValue(m[2] ?? m[3] ?? '');
    if (value === null || attrs.has(key)) return null;
    attrs.set(key, value);
  }
  return /^\s*$/.test(tag.slice(at)) ? attrs : null;
}

/** Где кончается тег: «>» вне кавычек. -1 — тег не закрыт или в нём «<». */
function tagEnd(xml: string, from: number): number {
  let quote = '';
  for (let j = from; j < xml.length; j++) {
    const c = xml[j];
    if (quote) {
      if (c === quote) quote = '';
      else if (c === '<') return -1;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return j;
    else if (c === '<') return -1;
  }
  return -1;
}

/**
 * Строгий разбор небольшого служебного файла архива ([Content_Types].xml, связи
 * частей): корень и элементы первого уровня по порядку. Префикс пространства
 * имён любой — сравнивается локальное имя, как у Word. Что строгий разбор не
 * понял (DTD, CDATA, текст между тегами, незакрытый или вложенный глубже первого
 * уровня тег, неизвестная сущность, повтор атрибута, кодировка в объявлении не
 * та, что у файла), — null: такой файл не пропускаем, а не пропускаем молча то,
 * чего в нём не нашли.
 */
function parseXml(xml: string, encoding: XmlEncoding): Xml | null {
  if (NOT_XML_CHAR.test(xml)) return null;
  const children: Xml['children'] = [];
  const open: string[] = [];
  let root: string | null = null;
  let rootAttrs = new Map<string, string>();
  let at = 0;
  for (;;) {
    const lt = xml.indexOf('<', at);
    // между тегами — только пробелы и переводы строк: текста в этих файлах нет
    if (/\S/.test(lt < 0 ? xml.slice(at) : xml.slice(at, lt))) return null;
    if (lt < 0) break;
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end < 0) return null;
      // только объявление XML — в самом начале и с той кодировкой, что у файла;
      // других инструкций Word в этих файлах не пишет
      if (lt !== 0 || !/^<\?xml(?:\s|\?)/.test(xml.slice(0, 6))) return null;
      const decl = attributes(xml.slice(0, end), 5);
      const declared = decl?.get('encoding')?.toLowerCase();
      if (!decl || (declared !== undefined && !DECLARED[encoding].includes(declared))) {
        return null;
      }
      at = end + 2;
      continue;
    }
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      // «--» внутри комментария XML не допускает: другие программы прочтут его иначе
      if (
        end < 0 ||
        xml.slice(lt + 4, end).includes('--') ||
        (end > lt + 4 && xml[end - 1] === '-')
      ) {
        return null;
      }
      at = end + 3;
      continue;
    }
    // DTD, свои сущности и CDATA Word в служебных файлах не пишет
    if (xml.startsWith('<!', lt)) return null;
    const end = tagEnd(xml, lt + 1);
    if (end < 0) return null;
    if (xml[lt + 1] === '/') {
      // закрывающий тег — того элемента, что открыт последним
      if (open.pop() !== xml.slice(lt + 2, end).trimEnd()) return null;
      at = end + 1;
      continue;
    }
    const empty = xml[end - 1] === '/';
    const tag = xml.slice(lt + 1, empty ? end - 1 : end);
    TAG_NAME.lastIndex = 0;
    const qname = TAG_NAME.exec(tag)?.[0];
    const attrs = qname ? attributes(tag, qname.length) : null;
    if (!qname || !attrs) return null;
    if (open.length === 0) {
      if (root !== null) return null; // второй корень
      root = localName(qname);
      rootAttrs = attrs;
    } else if (open.length === 1) children.push({ name: localName(qname), attrs });
    else return null; // глубже первого уровня в этих файлах ничего нет
    if (!empty) open.push(qname);
    at = end + 1;
  }
  return root !== null && open.length === 0 ? { root, rootAttrs, children } : null;
}

/** Какие атрибуты бывают у элементов служебных файлов. Других (xml:base и т. п.) Word не ждёт. */
const KNOWN_ATTRS: Record<string, readonly string[]> = {
  types: [],
  default: ['extension', 'contenttype'],
  override: ['partname', 'contenttype'],
  relationships: [],
  relationship: ['id', 'type', 'target', 'targetmode'],
};
// Object.hasOwn: элемент «constructor» или «__proto__» — не свойство объекта
const onlyKnown = (name: string, attrs: Map<string, string>) =>
  [...attrs.keys()].every(
    (a) => Object.hasOwn(KNOWN_ATTRS, name) && KNOWN_ATTRS[name]!.includes(a),
  );
const knownAttributes = (doc: Xml) =>
  onlyKnown(doc.root, doc.rootAttrs) && doc.children.every((e) => onlyKnown(e.name, e.attrs));

/** Для сравнения: без пробелов и управляющих символов, в нижнем регистре. */
const squash = (value: string | undefined) =>
  (value ?? '').replace(/[\s\u0000-\u001f\u007f]/g, '').toLowerCase();

/** Какие типы частей объявлены в [Content_Types].xml. */
function typesVerdict(doc: Xml, names: readonly string[]): DocumentError | null {
  if (doc.root !== 'types' || doc.children.length > MAX_ENTRIES) return 'not_document';
  if (doc.children.some((e) => e.name !== 'default' && e.name !== 'override')) {
    return 'not_document';
  }
  if (!knownAttributes(doc)) return 'not_document';
  // в любом атрибуте: какое значение Word прочтёт как тип части, решает он, а не мы
  const macros = /vbaproject|macroenabled|activex/;
  if (doc.children.some((e) => [...e.attrs.values()].some((v) => macros.test(squash(v))))) {
    return 'word_macros';
  }
  // Расширения собраны заранее: перебор всех имён на каждую строку подвесил бы сайт.
  const extensions = new Set(
    names.filter((n) => n.includes('.')).map((n) => n.slice(n.lastIndexOf('.') + 1)),
  );
  for (const e of doc.children) {
    if (!squash(e.attrs.get('contenttype')).includes('oleobject')) continue;
    if (e.name === 'override') return 'word_objects';
    // объявление по расширению без такого файла ничего не значит
    const ext = squash(e.attrs.get('extension'));
    // точки в расширении формат не допускает: что прочтёт Word, неизвестно
    if (ext.includes('.') || extensions.has(ext)) return 'word_objects';
  }
  return null;
}

/**
 * Связи частей. Внешние (шаблон, рамка, картинка), которые Word загрузит при
 * открытии по сети, — нельзя: так подкладывают вредный шаблон (уязвимость
 * Follina) и узнают пароль Windows через сетевую папку. Путь на диске автора
 * можно: у слушателя такого файла нет. Объекты, макросы и ActiveX — нельзя по
 * типу связи, куда бы она ни вела. Гиперссылки можно: по ним переходят только по
 * нажатию, но и тогда — не в сетевую папку и не по адресу, который запускает
 * программу (ms-msdt:, search-ms:). chart — это связи настоящей диаграммы (см. isChart).
 */
function relsVerdict(doc: Xml, chart: boolean): DocumentError | null {
  if (doc.root !== 'relationships') return 'not_document';
  if (!knownAttributes(doc)) return 'not_document';
  for (const e of doc.children) {
    if (e.name !== 'relationship') return 'not_document';
    const kind = relKind(e.attrs);
    if (MACRO_RELS.has(kind) || kind.startsWith('vbaproject') || kind.includes('activex')) {
      return 'word_macros';
    }
    const target = squash(e.attrs.get('target'));
    const local = isLocal(target);
    const external = squash(e.attrs.get('targetmode')) === 'external';
    // данные диаграммы из книги Excel на диске автора: Word их только читает, и то по
    // кнопке «Изменить данные»; из сети — нельзя, как любую внешнюю связь
    if (kind === 'oleobject' && external && chart) {
      if (local) continue;
      return 'word_external';
    }
    // объект другой программы — по типу связи, как бы ни назывался его файл и
    // куда бы ни вела связь: и вставленный, и связанный с файлом
    if (kind === 'oleobject') return 'word_objects';
    // вложенный документ и рамка — всегда чужие файлы, которые Word откроет сам
    if (kind === 'subdocument' || kind === 'frame') return 'word_external';
    // вставка из другого файла (HTML, RTF, документ Word): Word собирает её при открытии
    if (kind === 'afchunk') return 'word_chunk';
    if (external) {
      if (kind === 'hyperlink') {
        if (local || WEB_LINK.test(target)) continue;
        return 'word_link';
      }
      // шаблон, источник рассылки или картинка с диска автора — можно
      if (local) continue;
      return 'word_external';
    }
    // внутренняя связь — путь внутри архива; адрес в ней не нужен и подозрителен
    if (!local) return 'word_external';
  }
  return null;
}

/** Тип связи — по последней части адреса: …/relationships/hyperlink → hyperlink. */
function relKind(attrs: Map<string, string>): string {
  const type = squash(attrs.get('type')).replace(/\/+$/, '');
  return type.slice(type.lastIndexOf('/') + 1);
}

/**
 * Путь на диске (C:\…) или рядом с документом (Normal.dotm): у слушателя такого
 * файла нет, по сети ничего не загружается. Не путь NT вида \??\UNC\сервер.
 */
const isLocal = (target: string) =>
  !NT_PATH.test(target) && (LOCAL_PATH.test(target) || !NOT_RELATIVE.test(target));

/** Куда ведёт ссылка: можно ли по ней перейти (как у гиперссылок). */
const safeLink = (target: string) => target === '' || isLocal(target) || WEB_LINK.test(target);

/**
 * «База гиперссылки» в свойствах документа (docProps/app.xml): Word подставляет её
 * перед каждой относительной гиперссылкой, и разрешённая «x.docx» стала бы
 * «\\сервер\папка\x.docx». Проверяем её как гиперссылку. Части свойств — по
 * связям пакета, как их находит Word. null — можно; ошибка — нельзя или не разобрали.
 */
function hyperlinkBase(text: string): DocumentError | null {
  const tag = /<(?:[^\s<>/:]+:)?hyperlinkbase(?=[\s/>])/gi;
  for (const m of text.matchAll(tag)) {
    // Только «<HyperlinkBase>» и «<HyperlinkBase/>»: атрибутов Word у него не пишет,
    // а в их значениях прячут «>» и «/>», и простой поиск конца тега ошибся бы.
    const open = /\s*(\/?)>/y;
    open.lastIndex = m.index + m[0].length;
    const end = open.exec(text);
    if (!end) return 'not_document';
    if (end[1]) continue; // пустой элемент
    const from = open.lastIndex;
    const to = text.indexOf('<', from);
    // внутри — только текст (без CDATA и вложенных тегов), а за ним — закрывающий тег
    if (to < 0 || !/^<\/(?:[^\s<>/:]+:)?hyperlinkbase\s*>/i.test(text.slice(to))) {
      return 'not_document';
    }
    const value = attrValue(text.slice(from, to));
    if (value === null) return 'not_document';
    if (!safeLink(squash(value))) return 'word_link';
  }
  return null;
}

/** Путь части по связи пакета (_rels/.rels): от корня архива, «/» в начале не нужна. */
const packagePart = (target: string) =>
  target.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();

/** Чьи это связи: «word/_rels/document.xml.rels» → «word/document.xml»; у пакета — «». */
const sourceOf = (rels: string) => rels.replace(/(^|\/)_rels\/([^/]*)\.rels$/, '$1$2');

/**
 * Куда ведёт внутренняя связь части source: путь от корня архива (в нижнем регистре,
 * как имена в оглавлении). null — путь не разобрать или он выходит за корень.
 */
function resolveTarget(source: string, target: string): string | null {
  const path = target.replace(/\\/g, '/');
  const out = path.startsWith('/') ? [] : source.split('/').slice(0, -1);
  for (const segment of path.replace(/^\/+/, '').split('/')) {
    if (segment === '' || (segment === '..' && out.length === 0)) return null;
    if (segment === '..') out.pop();
    else if (segment !== '.') out.push(segment);
  }
  return out.join('/').toLowerCase();
}

type RelsFile = { name: string; doc: Xml | null };

/** Кто на какую часть ссылается: часть → типы внутренних связей на неё. */
function linkGraph(files: readonly RelsFile[]): Map<string, Set<string>> {
  const graph = new Map<string, Set<string>>();
  for (const { name, doc } of files) {
    for (const e of doc?.children ?? []) {
      if (squash(e.attrs.get('targetmode')) === 'external') continue;
      const part = resolveTarget(sourceOf(name), squash(e.attrs.get('target')));
      if (part === null) continue;
      graph.set(part, (graph.get(part) ?? new Set()).add(relKind(e.attrs)));
    }
  }
  return graph;
}

/** Тип части по [Content_Types].xml: Override по имени, иначе Default по расширению. */
function contentTypes(doc: Xml): (part: string) => string {
  const overrides = new Map<string, string>();
  const defaults = new Map<string, string>();
  for (const e of doc.children) {
    const type = squash(e.attrs.get('contenttype'));
    if (e.name === 'override') overrides.set(packagePart(e.attrs.get('partname') ?? ''), type);
    else defaults.set(squash(e.attrs.get('extension')), type);
  }
  return (part) => overrides.get(part) ?? defaults.get(part.slice(part.lastIndexOf('.') + 1)) ?? '';
}

/**
 * Части разметки, в которых ищем вставку altChunk: всё, что объявлено как XML, и
 * всё, на что ведут связи текста (документ, колонтитулы, сноски) — как бы часть ни
 * называлась. И части свойств документа: в них бывает «база гиперссылки» — по связи
 * пакета (так их находит Word), на обычном месте и по типу части. null — связь
 * ведёт на часть, которой нет, или частей слишком много.
 */
function markupParts(
  entries: readonly ZipEntry[],
  typeOf: (part: string) => string,
  graph: Map<string, Set<string>>,
  packageRels: Xml | null,
): { parts: ZipEntry[]; properties: Set<string> } | null {
  const properties = new Set(['docprops/app.xml']);
  for (const e of entries) {
    if (typeOf(e.name).includes('extended-properties+xml')) properties.add(e.name);
  }
  const names = new Set(entries.map((e) => e.name));
  for (const e of packageRels?.children ?? []) {
    // …/extended-properties, в строгом варианте формата — …/extendedProperties
    if (!/^extended-?properties$/.test(relKind(e.attrs))) continue;
    const part = resolveTarget('', squash(e.attrs.get('target')));
    if (part === null || !names.has(part)) return null;
    properties.add(part);
  }
  const parts = entries.filter(
    (e) =>
      e.name !== '[content_types].xml' &&
      !RELS.test(e.name) &&
      !e.name.endsWith('/') &&
      (XML_TYPE.test(typeOf(e.name)) ||
        properties.has(e.name) ||
        [...(graph.get(e.name) ?? [])].some((kind) => STORY_RELS.has(kind))),
  );
  const bytes = parts.reduce((n, e) => n + e.size, 0);
  const found = parts.filter((e) => properties.has(e.name)).length;
  if (parts.length > MAX_MARKUP_PARTS || bytes > MAX_MARKUP_BYTES || found > MAX_PROPERTY_PARTS) {
    return null;
  }
  return { parts, properties };
}

/** Что за файл на самом деле. readRange(start, end) — байты с start по end включительно. */
export async function checkDocument(
  size: number,
  readRange: ReadRange,
): Promise<{ ok: true; kind: DocumentKind } | { ok: false; error: DocumentError }> {
  const fail = (error: DocumentError) => ({ ok: false, error }) as const;
  if (!Number.isSafeInteger(size) || size <= 0) return fail('not_document');
  const head = await readRange(0, Math.min(size, HEAD_BYTES) - 1);
  if (!head || head.byteLength === 0) return fail('not_document');
  const kind = headKind(head);
  if (kind === 'old_word') return fail('old_word');
  if (kind === 'unknown') return fail('not_document');

  const tailStart = Math.max(0, size - EOCD_SEARCH);
  const tail = await readRange(tailStart, size - 1);
  if (!tail) return fail('not_document');
  // что уже прочитано в tail (маленький файл — целиком), берём оттуда, без лишних запросов
  const read: ReadRange = (start, end) =>
    start >= tailStart && end < size
      ? Promise.resolve(tail.subarray(start - tailStart, end - tailStart + 1))
      : readRange(start, end);
  const zip = await readZipDirectory(size, tail, read);

  if (kind === 'pdf') {
    const polyglot = zip !== null || (await zipInside(tail, tailStart, read));
    return polyglot ? fail('not_document') : { ok: true, kind: 'pdf' };
  }

  if (!zip) return fail('not_document');
  const names = zip.entries.map((e) => e.name);
  if (names.some(badName) || new Set(names).size !== names.length) return fail('not_document');
  if (zip.entries.some((e) => e.flags & 1)) return fail('not_document');
  // запись папки — без содержимого: иначе её прочтут как файл
  if (zip.entries.some((e) => e.name.endsWith('/') && e.size !== 0)) return fail('not_document');
  if (
    names.some(
      (n) => n.endsWith('vbaproject.bin') || n.includes('activex/') || MACRO_EMBEDDING.test(n),
    )
  ) {
    return fail('word_macros');
  }
  if (names.some((n) => OLE_EMBEDDING.test(n))) return fail('word_objects');
  const types = zip.entries.find((e) => e.name === '[content_types].xml');
  if (!types || !names.includes('word/document.xml')) return fail('not_document');
  const typesXml = await readEntryXml(types, zip.dirOffset, read);
  if (!typesXml) return fail('not_document');
  const verdict = typesVerdict(typesXml, names);
  if (verdict) return fail(verdict);
  const rels = zip.entries.filter((e) => RELS.test(e.name));
  if (rels.length > MAX_RELS_FILES || rels.reduce((n, e) => n + e.size, 0) > MAX_RELS_BYTES) {
    return fail('not_document');
  }
  // все связи — сначала прочитать: что можно связям диаграммы, зависит от того, кто
  // и как ссылается на саму диаграмму
  const files: RelsFile[] = [];
  for (let i = 0; i < rels.length; i += PARALLEL_READS) {
    const part = rels.slice(i, i + PARALLEL_READS);
    const batch = await Promise.all(part.map((e) => readEntryXml(e, zip.dirOffset, read)));
    batch.forEach((doc, j) => files.push({ name: part[j]!.name, doc }));
  }
  const typeOf = contentTypes(typesXml);
  const graph = linkGraph(files);
  // Настоящая диаграмма: на неё ссылаются только как на диаграмму, и тип у неё —
  // диаграммы. Иначе под видом диаграммы прошёл бы колонтитул со связанным объектом.
  const isChart = (part: string) => {
    const kinds = [...(graph.get(part) ?? [])];
    return (
      kinds.length > 0 && kinds.every((k) => CHART_RELS.has(k)) && CHART_TYPE.test(typeOf(part))
    );
  };
  for (const { name, doc } of files) {
    const found = doc ? relsVerdict(doc, isChart(sourceOf(name))) : 'not_document';
    if (found) return fail(found);
  }
  const packageRels = files.find((f) => f.name === '_rels/.rels')?.doc ?? null;
  const markup = markupParts(zip.entries, typeOf, graph, packageRels);
  if (!markup) return fail('not_document');
  // по одной: части разметки бывают по нескольку МиБ
  for (const entry of markup.parts) {
    const raw = await readEntryBytes(entry, zip.dirOffset, read, MARKUP_PART);
    if (!raw) return fail('not_document');
    if (markup.properties.has(entry.name)) {
      const props = decodeXml(raw);
      if (!props || NOT_XML_CHAR.test(props.text)) return fail('not_document');
      const base = hyperlinkBase(props.text);
      if (base) return fail(base);
    }
    // вставку из другого файла Word (и LibreOffice — через связь любого типа)
    // собирает при открытии, а мы её не разбираем
    if (ALT_CHUNK.test(markupText(raw))) return fail('word_chunk');
  }
  return { ok: true, kind: 'document' };
}

/** Прочитать поток целиком, но не больше limit байт (иначе null). */
export async function readLimited(
  body: ReadableStream<Uint8Array>,
  limit: number,
): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}
