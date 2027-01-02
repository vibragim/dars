/** Всё, что сохраняет одна кнопка «Сохранить» на странице урока (кроме картинки). */
export type LessonForm = {
  title: string;
  description: string;
  /** id плейлистов и серий, по возрастанию: порядок отметок не важен. */
  playlists: string[];
  access: Access;
};
export type Access = 'published' | 'draft' | 'archived';

/** Состояния «на проверке» и «запланирован» сайт не ставит: для команды это черновик. */
export const accessOf = (status: string): Access =>
  status === 'published' || status === 'archived' ? status : 'draft';

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const sameForm = (a: LessonForm, b: LessonForm) =>
  (Object.keys(a) as Array<keyof LessonForm>).every((k) => equal(a[k], b[k]));

/**
 * Страница обновилась, пока урок правили (добавили файл, обработалось аудио).
 * Чего человек не трогал — берём новое. Что менял — оставляем вместе с прежней
 * основой: по ней сервер заметит, что то же самое изменил кто-то другой.
 */
export function adoptFresh(
  value: LessonForm,
  base: LessonForm,
  fresh: LessonForm,
): { value: LessonForm; base: LessonForm } {
  const next = { value: { ...value }, base: { ...base } };
  const take = <K extends keyof LessonForm>(k: K) => {
    if (!equal(value[k], base[k])) return;
    next.value[k] = fresh[k];
    next.base[k] = fresh[k];
  };
  take('title');
  take('description');
  take('playlists');
  take('access');
  return next;
}

/** Что отметили и что сняли: остальные плейлисты урока не трогаем. */
export const playlistChanges = (base: readonly string[], value: readonly string[]) => ({
  add: value.filter((id) => !base.includes(id)),
  remove: base.filter((id) => !value.includes(id)),
});
