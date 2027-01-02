/** Аудиофайлы, выбранные в кабинете: какие принимаем и как назвать урок. */
export const AUDIO_ACCEPT = 'audio/*,.mp3,.m4a,.ogg,.opus,.wav,.flac,.amr';

const UPLOAD_ERRORS = [
  'too_large',
  'unsupported',
  'empty',
  'title_required',
  'aborted',
  'too_many_uploads',
  'unreadable',
  'unauthorized',
] as const;
export type UploadErrorKey = (typeof UPLOAD_ERRORS)[number] | 'generic';
/** Код ошибки загрузки → ключ текста studio.errors. */
export const uploadErrorKey = (code: string): UploadErrorKey =>
  UPLOAD_ERRORS.find((k) => k === code) ?? 'generic';

const EXTENSION = /\.(mp3|m4a|m4b|aac|ogg|oga|opus|wav|flac|amr|wma|mp4|webm|3gp)$/i;

/**
 * Название урока из имени файла: без расширения, «_» — пробелы. Имена, которые
 * даёт диктофон или мессенджер («AUD-20261223-WA0001»), ничего не говорят — для
 * них пустая строка, название впишет человек.
 */
export function titleFromFile(name: string): string {
  const title = name
    .normalize('NFC') // macOS хранит «й» как две буквы
    .replace(EXTENSION, '')
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
  if (/^(aud|ptt|rec|voice|audio|record(ing)?|новая запись)?[\s\d:.()wa-]*$/i.test(title))
    return '';
  return title;
}

/** Порядок файлов пачки: по имени, числа — как числа («2» раньше «10»). */
export function byFileName<T extends { name: string }>(files: readonly T[]): T[] {
  const order = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
  return [...files].sort((a, b) => order.compare(a.name, b.name));
}
