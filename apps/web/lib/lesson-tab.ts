/**
 * Вкладки урока «Видео» и «Аудио» и автозапуск следующей серии (ADR 0016).
 * Отдельно от компонентов: чистые правила с тестами, общие для вкладок,
 * плееров и ссылок на соседние уроки.
 */
export type LessonTab = 'video' | 'audio';

export const LESSON_TABS: readonly LessonTab[] = ['video', 'audio'];

export const isLessonTab = (value: unknown): value is LessonTab =>
  value === 'video' || value === 'audio';

/**
 * Вкладка, названная в адресе: ровно один ?tab= со значением video или audio.
 * ?tab=audio&tab=video — как без вкладки (сервер получает такое списком).
 */
export function tabFromQuery(values: readonly string[]): LessonTab | null {
  return values.length === 1 && isLessonTab(values[0]) ? values[0] : null;
}

const otherTab = (tab: LessonTab): LessonTab => (tab === 'audio' ? 'video' : 'audio');

/**
 * Какую вкладку открыть первой. Выбор из адреса (?tab=) главнее всего,
 * даже если вкладка пустая. Только автозапуск «следующей серии» (playable —
 * что может играть на сайте: встроенное видео или свой аудиофайл) с вкладки,
 * где играть нечему, переходит на соседнюю с плеером; ссылка на Telegram
 * плеером не считается. Без выбора — по виду урока (prefer: у аудиоурока и
 * в аудиосерии «Аудио»), но пустую вкладку первой не открываем, если в
 * другой что-то есть.
 */
export function openTab(
  requested: unknown,
  has: Readonly<Record<LessonTab, boolean>>,
  prefer: LessonTab,
  playable: Readonly<Record<LessonTab, boolean>> | null = null,
): LessonTab {
  if (isLessonTab(requested)) {
    const other = otherTab(requested);
    return playable && !playable[requested] && playable[other] ? other : requested;
  }
  const other = otherTab(prefer);
  return has[prefer] || !has[other] ? prefer : other;
}

const isNative = (fn: unknown) =>
  typeof fn === 'function' && /\[native code\]/.test(Function.prototype.toString.call(fn));

/**
 * Next.js встраивает свой history.replaceState только в эффекте корневого
 * Router. При первой загрузке страницы эффекты вкладок и плееров выполняются
 * раньше, и прямой вызов стёр бы состояние роутера в записи истории: «Назад»
 * на эту страницу перестал бы работать, а ссылки читали бы старый адрес.
 * Поэтому ждём подмены (обычно хватает одного шага цикла событий).
 */
function afterRouter(fn: () => void, tries = 50): void {
  window.setTimeout(() => {
    if (tries > 0 && isNative(window.history.replaceState)) afterRouter(fn, tries - 1);
    else fn();
  }, 0);
}

/**
 * Поправить параметры адреса страницы урока, не перезагружая её. Правка
 * считается по адресу в момент записи (их может быть несколько подряд) и
 * пропускается, если человек уже ушёл на другую страницу. Только в браузере.
 */
export function editLessonUrl(edit: (params: URLSearchParams) => void, then?: () => void): void {
  const { pathname } = window.location;
  afterRouter(() => {
    if (window.location.pathname === pathname) {
      const url = new URL(window.location.href);
      const before = url.search;
      edit(url.searchParams);
      if (url.search !== before) window.history.replaceState(null, '', url);
    }
    then?.();
  });
}

/** Адрес, автозапуск по которому уже взят, пока его ?autoplay=1 не убран. */
let autoplayTaken: string | null = null;

/**
 * Автозапуск по ссылке «следующая серия» срабатывает один раз: плеер забирает
 * ?autoplay=1 из адреса. Иначе урок заиграл бы снова, когда человек вернётся
 * на вкладку или на страницу кнопкой «Назад». Решение — сразу, правка адреса —
 * после подмены history (editLessonUrl); повторный вызов до неё (StrictMode
 * повторяет эффект) получает false. Только в браузере.
 */
export function takeAutoplay(): boolean {
  const href = window.location.href;
  if (new URL(href).searchParams.get('autoplay') !== '1' || autoplayTaken === href) return false;
  autoplayTaken = href;
  editLessonUrl(
    (params) => params.delete('autoplay'),
    () => {
      autoplayTaken = null;
    },
  );
  return true;
}
