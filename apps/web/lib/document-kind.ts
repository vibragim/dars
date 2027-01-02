/**
 * Тип материала (PDF, Word) по имени и по первым байтам — общее для браузера и
 * сервера. В браузере — быстрая проверка до загрузки, чтобы не отправлять сотни
 * мегабайт заведомо неподходящего файла; на сервере — первый шаг полной
 * проверки по содержимому (server/documents.ts, ADR 0013).
 */

export type DocumentKind = 'pdf' | 'document';

export const DOCUMENT_MIME: Record<DocumentKind, string> = {
  pdf: 'application/pdf',
  document: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
export const DOCUMENT_EXT: Record<DocumentKind, string> = { pdf: 'pdf', document: 'docx' };

/** Тип по имени файла — только чтобы сразу отказать .doc, файлам с макросами и чужим файлам. */
export function kindFromName(
  name: string,
  mime: string,
): DocumentKind | 'old_word' | 'word_macros' | null {
  const ext = /\.([a-z0-9]{1,8})$/i.exec(name.trim())?.[1]?.toLowerCase();
  if (ext === 'pdf') return 'pdf';
  if (ext === 'docx') return 'document';
  if (ext === 'doc' || ext === 'dot') return 'old_word';
  if (ext === 'docm' || ext === 'dotm') return 'word_macros';
  if (ext) return null;
  // без расширения — по типу от браузера
  if (mime === DOCUMENT_MIME.pdf) return 'pdf';
  if (mime === DOCUMENT_MIME.document) return 'document';
  return null;
}

export type HeadKind = 'pdf' | 'zip' | 'old_word' | 'unknown';

const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const ZIP = [0x50, 0x4b, 0x03, 0x04]; // PK\3\4
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]; // .doc и Word с паролем

/** Сколько байт начала нужно, чтобы узнать тип. */
export const HEAD_KIND_BYTES = 8;

const startsWith = (data: Uint8Array, sig: readonly number[]) =>
  data.length >= sig.length && sig.every((b, i) => data[i] === b);

export function headKind(head: Uint8Array): HeadKind {
  if (startsWith(head, PDF)) return 'pdf';
  if (startsWith(head, ZIP)) return 'zip';
  if (startsWith(head, OLE)) return 'old_word';
  return 'unknown';
}

export type QuickCheckError =
  'empty' | 'unsupported' | 'old_word' | 'word_macros' | 'too_large' | 'not_document';

/**
 * Проверка в браузере до загрузки: те же правила имени, что у сервера, и первые
 * байты. Что пропустила она, сервер всё равно проверит целиком.
 */
export async function quickCheck(
  file: Pick<File, 'name' | 'type' | 'size' | 'slice'>,
  maxBytes: number,
): Promise<QuickCheckError | null> {
  if (file.size === 0) return 'empty';
  const byName = kindFromName(file.name, file.type);
  if (byName === null) return 'unsupported';
  if (byName === 'old_word' || byName === 'word_macros') return byName;
  if (file.size > maxBytes) return 'too_large';
  const head = headKind(new Uint8Array(await file.slice(0, HEAD_KIND_BYTES).arrayBuffer()));
  // старый Word и Word с паролем под новым именем; содержимое важнее имени — как на сервере
  if (head === 'old_word') return 'old_word';
  return head === 'unknown' ? 'not_document' : null;
}
