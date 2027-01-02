import { cutText, wellFormed } from '@it/shared';
import type { ObjectStorage } from './storage';

/**
 * Отдать файл из хранилища через наш сервер (ADR 0008): адрес и ключи хранилища
 * наружу не попадают. Range — чтобы плеер перематывал, а программа просмотра PDF
 * открывала большую книгу без загрузки всего файла.
 *
 * Один диапазон bytes=a-b, a- или -n. Несколько диапазонов не поддерживаем —
 * тогда, как разрешает RFC 9110, отдаём файл целиком.
 */
const RANGE = /^bytes=(\d*)-(\d*)$/;

/**
 * Кусок, которым отдаём звук плееру: около четырёх минут. Плеер просит «от
 * сюда и до конца» и потом читает не спеша, а на паузе не читает вовсе; отдавая
 * всё сразу, мы держали бы соединение с хранилищем всё это время. Сервер вправе
 * ответить меньшим куском (RFC 9110, 15.3.7), плеер попросит следующий.
 */
export const PLAYER_CHUNK = 2 * 1024 * 1024;

export function notFound(): Response {
  return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
}

async function unsatisfiable(s: ObjectStorage, key: string): Promise<Response> {
  const size = (await s.head(key))?.size;
  return new Response(null, {
    status: 416,
    headers: { 'Content-Range': `bytes */${size ?? '*'}`, 'Cache-Control': 'no-store' },
  });
}

/** If-None-Match (RFC 9110): слабое сравнение, список меток или «*». */
function etagMatches(header: string, etag: string): boolean {
  const opaque = (tag: string) => tag.trim().replace(/^W\//, '');
  return header.split(',').some((tag) => tag.trim() === '*' || opaque(tag) === opaque(etag));
}

export async function serveObject(
  request: Request,
  s: ObjectStorage,
  key: string,
  headers: Record<string, string>,
  /** Для плеера: ограничить ответ на открытый диапазон. Скачиванию не задавать. */
  opts: { chunk?: number } = {},
): Promise<Response> {
  // файл уже у браузера (no-cache — он спрашивает каждый раз): 304 без тела,
  // иначе книга на сотни мегабайт скачивалась бы заново при каждом открытии
  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch) {
    const head = await s.head(key);
    if (!head) return notFound();
    if (head.etag && etagMatches(ifNoneMatch, head.etag)) {
      return new Response(null, {
        status: 304,
        headers: { ...headers, ETag: head.etag, 'X-Content-Type-Options': 'nosniff' },
      });
    }
  }

  const header = request.headers.get('range');
  const m = header?.match(RANGE);
  let range: string | undefined;
  let chunked = false;
  if (m && (m[1] || m[2])) {
    if (m[1] && m[2] && Number(m[1]) > Number(m[2])) return unsatisfiable(s, key);
    range = header!;
    const from = Number(m[1]);
    if (opts.chunk && m[1] && !m[2] && Number.isSafeInteger(from + opts.chunk)) {
      chunked = true;
      range = `bytes=${from}-${from + opts.chunk - 1}`;
    }
  }
  const object = await s.get(key, range).catch((error: unknown) => {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (status === 416) return 'unsatisfiable' as const;
    throw error;
  });
  if (object === 'unsatisfiable') return unsatisfiable(s, key);
  if (!object) return notFound();

  const out = new Headers({
    ...headers,
    'Content-Length': String(object.length),
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
  });
  if (object.etag) out.set('ETag', object.etag);
  if (object.contentRange) out.set('Content-Range', object.contentRange);
  // кусок для плеера забираем целиком: соединение с хранилищем сразу свободно
  const body = chunked ? await new Response(object.body).arrayBuffer() : object.body;
  return new Response(body, { status: object.contentRange ? 206 : 200, headers: out });
}

/** Длина имени файла без расширения, в символах. */
const NAME_MAX = 150;

/**
 * Content-Disposition с именем на любом языке (RFC 6266 и RFC 8187): латинский
 * запасной вариант для старых программ и имя в UTF-8 для остальных.
 *
 * Имя = название + расширение по проверенному содержимому (ext). Расширение
 * добавляется после обрезки, поэтому название вроде «….exe» не станет
 * исполняемым файлом. Убираются невидимые символы (смена направления текста,
 * нулевой ширины), управляющие, кавычки, разделители пути и знаки, запрещённые
 * в именах файлов Windows; точки и пробелы в конце названия — тоже.
 */
export function contentDisposition(
  type: 'inline' | 'attachment',
  title: string,
  ext: string,
  fallback: string,
): string {
  const clean = wellFormed(title)
    .replace(/\p{Cf}/gu, '')
    .replace(/[\p{Cc}"\\/<>:|?*]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const stem = cutText(clean, NAME_MAX).replace(/[\s.]+$/u, '');
  const ascii = fallback.replace(/[^\w-]/g, '').slice(0, NAME_MAX) || 'file';
  const encoded = encodeURIComponent(`${stem || ascii}.${ext}`).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${ascii}.${ext}"; filename*=UTF-8''${encoded}`;
}
