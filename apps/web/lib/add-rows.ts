import { hasVisible } from '@it/shared';

/** Одна строка окна «Добавить»: файл или ролик, из которого станет урок. */
export type AddRow = {
  key: string;
  kind: 'file' | 'link';
  /** Что выбрали: имя файла или ссылка. */
  source: string;
  title: string;
  /** Название, которое уже на сервере. */
  saved: string;
  /** id урока: черновик уже создан. */
  lesson: string | null;
  /** Версия урока: с ней его показывают слушателям (ADR 0025); null — надо перечитать. */
  seen: string | null;
  /** Shorts в плейлисты не кладём. */
  short: boolean;
  cover: string | null;
  seconds: number | null;
  state: 'queued' | 'uploading' | 'uploaded' | 'waiting' | 'draft' | 'error' | 'exists';
  /** Код ошибки; у ссылок и файлов свои тексты. */
  error: string | null;
  /** Урок, который уже есть на сайте. */
  exists: { id: string; deleted: boolean } | null;
};

export const newRow = (
  over: Partial<AddRow> & Pick<AddRow, 'key' | 'kind' | 'source'>,
): AddRow => ({
  title: '',
  saved: '',
  lesson: null,
  seen: null,
  short: false,
  cover: null,
  seconds: null,
  state: 'queued',
  error: null,
  exists: null,
  ...over,
});

/** Строки, из которых ещё выйдет урок, но без названия: их впишет человек. */
export const untitled = (rows: readonly AddRow[]): AddRow[] =>
  rows.filter((r) => r.state !== 'exists' && r.state !== 'error' && !hasVisible(r.title));

/** Строки с черновиком: с ними и работает «Готово». */
export const drafts = (rows: readonly AddRow[]) =>
  rows.flatMap((r) => (r.lesson === null ? [] : [{ ...r, lesson: r.lesson }]));

/** Ссылки во вставленном тексте: есть ли что проверять сразу, не дожидаясь кнопки. */
export const looksLikeLinks = (text: string): boolean => /https?:\/\/\S/i.test(text);
