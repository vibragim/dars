import { crc32, deflateRawSync } from 'node:zlib';

/** Тестовые файлы ZIP (.docx) без сторонних библиотек. */

const enc = new TextEncoder();

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/** [Content_Types].xml обычного документа Word. */
export const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Default Extension="png" ContentType="image/png"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
  '</Types>';

/** Связи части без единой связи — как у Word. */
export const EMPTY_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>';

/** Запись архива: имя (содержимое по умолчанию) или имя с содержимым и способом сжатия. */
export type ZipEntry =
  | string
  | {
      name: string;
      data?: string | Uint8Array;
      /** Сжать deflate, как Word. */
      deflate?: boolean;
      /** Подменить способ сжатия в оглавлении. */
      method?: number;
      flags?: number;
      /** Подменить размер без сжатия в оглавлении (как у подделки). */
      size?: number;
      /** Подменить контрольную сумму (и в заголовке записи, и в оглавлении). */
      crc?: number;
      /** Другое имя в заголовке записи, чем в оглавлении. */
      localName?: string;
      /** Другой способ сжатия в заголовке записи, чем в оглавлении. */
      localMethod?: number;
      /** Размеры и сумма после данных (бит 3), как пишут Java и LibreOffice. */
      descriptor?: boolean;
      /** Мусор после сжатых данных, учтённый в размере сжатого. */
      padding?: number;
      /** Поле «extra» в оглавлении (блоки из extraField). */
      extra?: Uint8Array;
      /** Поле «extra» в заголовке записи. */
      localExtra?: Uint8Array;
    };

/** Блок поля «extra»: тип, длина, данные (или столько нулей). */
export function extraField(id: number, data: Uint8Array | number): Uint8Array {
  const body = typeof data === 'number' ? new Uint8Array(data) : data;
  const out = new Uint8Array(4 + body.byteLength);
  const v = new DataView(out.buffer);
  v.setUint16(0, id, true);
  v.setUint16(2, body.byteLength, true);
  out.set(body, 4);
  return out;
}

export type ZipOptions = {
  comment?: string;
  /** Число записей 0xFFFF в конце архива — признак ZIP64. */
  zip64?: boolean;
  /** Указатель ZIP64 (20 байт) прямо перед записью конца — в комментарии последней записи оглавления. */
  zip64Locator?: boolean;
  /** Байты между оглавлением и записью конца. */
  gap?: number;
  /** Байты после записи конца и комментария: столько нулей или эти байты. */
  trailing?: number | Uint8Array;
  /** Номер тома в записи конца (многотомный архив). */
  disk?: number;
  /** Байты перед архивом (например, «%PDF-»): смещения в оглавлении учитывают их. */
  prefix?: Uint8Array;
};

const isTypes = (name: string) => name.toLowerCase() === '[content_types].xml';
const isRels = (name: string) => /\.rels$/i.test(name);
/** Содержимое по умолчанию: у папки («word/») — пусто, как у настоящей записи папки. */
const defaultData = (name: string) =>
  name.endsWith('/') ? '' : isTypes(name) ? CONTENT_TYPES : isRels(name) ? EMPTY_RELS : '<x/>';

/** Небольшой ZIP, как настоящий .docx: записи файлов, оглавление и запись конца. */
export function zip(entries: ZipEntry[], options: ZipOptions = {}): Uint8Array {
  const prefix = options.prefix ?? new Uint8Array();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = prefix.byteLength;
  entries.forEach((entry, index) => {
    const e = typeof entry === 'string' ? { name: entry } : entry;
    const n = enc.encode(e.name);
    const raw =
      typeof e.data === 'string' ? enc.encode(e.data) : (e.data ?? enc.encode(defaultData(e.name)));
    const packed = concat(
      e.deflate ? new Uint8Array(deflateRawSync(raw)) : raw,
      new Uint8Array(e.padding ?? 0).fill(0x41),
    );
    const method = e.method ?? (e.deflate ? 8 : 0);
    const flags = (e.flags ?? 0) | (e.descriptor ? 8 : 0);
    const crc = e.crc ?? crc32(raw);
    const ln = e.localName === undefined ? n : enc.encode(e.localName);
    const descriptor = e.descriptor ? new Uint8Array(16) : new Uint8Array();
    const lx = e.localExtra ?? new Uint8Array();
    const cx = e.extra ?? new Uint8Array();
    const local = new Uint8Array(30 + ln.length + lx.length + packed.length + descriptor.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, e.localMethod ?? method, true);
    if (!e.descriptor) {
      lv.setUint32(14, crc, true);
      lv.setUint32(18, packed.length, true);
      lv.setUint32(22, raw.length, true);
    }
    lv.setUint16(26, ln.length, true);
    lv.setUint16(28, lx.length, true);
    local.set(ln, 30);
    local.set(lx, 30 + ln.length);
    local.set(packed, 30 + ln.length + lx.length);
    if (e.descriptor) {
      const dv = new DataView(descriptor.buffer);
      dv.setUint32(0, 0x08074b50, true);
      dv.setUint32(4, crc, true);
      dv.setUint32(8, packed.length, true);
      dv.setUint32(12, raw.length, true);
      local.set(descriptor, 30 + ln.length + lx.length + packed.length);
    }
    const last = index === entries.length - 1;
    // указатель ZIP64 в комментарии последней записи окажется ровно перед записью конца
    const comment = last && options.zip64Locator ? zip64Locator() : new Uint8Array();
    const central = new Uint8Array(46 + n.length + cx.length + comment.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, packed.length, true);
    cv.setUint32(24, e.size ?? raw.length, true);
    cv.setUint16(28, n.length, true);
    cv.setUint16(30, cx.length, true);
    cv.setUint16(32, comment.length, true);
    cv.setUint32(42, offset, true);
    central.set(n, 46);
    central.set(cx, 46 + n.length);
    central.set(comment, 46 + n.length + cx.length);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  });
  const dirSize = centrals.reduce((s, c) => s + c.length, 0);
  const comment = enc.encode(options.comment ?? '');
  const end = new Uint8Array(22 + comment.length);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, options.disk ?? 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, options.zip64 ? 0xffff : entries.length, true);
  ev.setUint32(12, dirSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, comment.length, true);
  end.set(comment, 22);
  return concat(
    prefix,
    ...locals,
    ...centrals,
    new Uint8Array(options.gap ?? 0),
    end,
    typeof options.trailing === 'object' ? options.trailing : new Uint8Array(options.trailing ?? 0),
  );
}

function zip64Locator(): Uint8Array {
  const out = new Uint8Array(20);
  new DataView(out.buffer).setUint32(0, 0x07064b50, true);
  return out;
}
