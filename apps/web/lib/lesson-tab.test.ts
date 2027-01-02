import { afterEach, describe, expect, it, vi } from 'vitest';
import { editLessonUrl, isLessonTab, openTab, tabFromQuery, takeAutoplay } from './lesson-tab';

const both = { video: true, audio: true };
const videoOnly = { video: true, audio: false };
const audioOnly = { video: false, audio: true };
const none = { video: false, audio: false };

describe('вкладка урока, которую открыть первой', () => {
  it('вкладка из адреса (?tab=) — главная, даже если она пустая', () => {
    expect(openTab('audio', videoOnly, 'video')).toBe('audio');
    expect(openTab('video', audioOnly, 'audio')).toBe('video');
  });

  it('чужое значение ?tab= не в счёт', () => {
    expect(isLessonTab('audio')).toBe(true);
    expect(isLessonTab('nonsense')).toBe(false);
    expect(isLessonTab(['audio'])).toBe(false); // ?tab=audio&tab=video
    expect(isLessonTab(undefined)).toBe(false);
    expect(openTab('nonsense', both, 'video')).toBe('video');
    expect(openTab(['audio', 'video'], both, 'video')).toBe('video');
    expect(openTab(undefined, both, 'audio')).toBe('audio');
  });

  it('без ?tab= — вкладка по виду урока или серии, если в ней что-то есть', () => {
    expect(openTab(undefined, both, 'video')).toBe('video');
    expect(openTab(undefined, both, 'audio')).toBe('audio');
    expect(openTab(undefined, audioOnly, 'audio')).toBe('audio');
    expect(openTab(undefined, videoOnly, 'video')).toBe('video');
  });

  it('пустую вкладку первой не открываем, если в другой что-то есть', () => {
    // урок из аудиосерии, у которого аудио убрали
    expect(openTab(undefined, videoOnly, 'audio')).toBe('video');
    // видеоурок без плеера, но с аудио в Telegram
    expect(openTab(undefined, audioOnly, 'video')).toBe('audio');
  });

  it('обе пустые — та, что по виду урока', () => {
    expect(openTab(undefined, none, 'video')).toBe('video');
    expect(openTab(undefined, none, 'audio')).toBe('audio');
  });

  it('автозапуск «следующей серии» с пустой вкладки играет соседнюю, если там есть плеер', () => {
    // playable — что может играть на сайте: встроенное видео или свой аудиофайл
    expect(openTab('audio', videoOnly, 'video', videoOnly)).toBe('video');
    expect(openTab('video', audioOnly, 'audio', audioOnly)).toBe('audio');
    // есть чем играть на выбранной — остаёмся; негде играть — тоже
    expect(openTab('audio', both, 'video', both)).toBe('audio');
    expect(openTab('audio', none, 'video', none)).toBe('audio');
    // аудио только в Telegram: играть на сайте нечему, вкладку не меняем
    expect(openTab('video', audioOnly, 'audio', none)).toBe('video');
    // без автозапуска выбор человека главнее
    expect(openTab('audio', videoOnly, 'video')).toBe('audio');
    expect(openTab('audio', videoOnly, 'video', null)).toBe('audio');
  });
});

describe('вкладка из адреса', () => {
  it('ровно один ?tab= со значением video или audio', () => {
    expect(tabFromQuery(['audio'])).toBe('audio');
    expect(tabFromQuery(['video'])).toBe('video');
    expect(tabFromQuery([])).toBeNull();
    expect(tabFromQuery(['nonsense'])).toBeNull();
    // ?tab=audio&tab=video и даже ?tab=audio&tab=audio — как без вкладки, как на сервере
    expect(tabFromQuery(['audio', 'video'])).toBeNull();
    expect(tabFromQuery(['audio', 'audio'])).toBeNull();
  });
});

describe('правка адреса и автозапуск по ссылке «следующая серия» — один раз', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // Next.js подменяет history.replaceState в эффекте корневого Router, позже эффектов
  // вкладок и плееров: до подмены функция — встроенная, после — своя
  const native = Function.prototype.bind.call(function replaceState() {}, null) as (
    ...a: unknown[]
  ) => void;

  function page(href: string, patched = true) {
    vi.useFakeTimers();
    const location = { href };
    const calls: string[] = [];
    const ours = (_state: unknown, _title: string, url: URL) => {
      calls.push(String(url));
      location.href = String(url);
    };
    const history = { replaceState: patched ? ours : native };
    vi.stubGlobal('window', {
      location: {
        get href() {
          return location.href;
        },
        get pathname() {
          return new URL(location.href).pathname;
        },
      },
      history,
      setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms),
    });
    return { location, calls, patch: () => (history.replaceState = ours) };
  }

  it('забирает ?autoplay=1 сразу, а адрес правит потом; повтор эффекта (StrictMode) не играет снова', () => {
    const { location, calls } = page('https://site.test/l/a?list=p&tab=audio&autoplay=1');
    expect(takeAutoplay()).toBe(true);
    expect(takeAutoplay()).toBe(false);
    expect(calls).toEqual([]);
    vi.runAllTimers();
    expect(location.href).toBe('https://site.test/l/a?list=p&tab=audio');
    expect(calls).toHaveLength(1);
    // вернулись к вкладке или «Назад»: в адресе автозапуска уже нет
    expect(takeAutoplay()).toBe(false);
  });

  it('тот же адрес с автозапуском позже — снова играет (второй переход к той же серии)', () => {
    const { location } = page('https://site.test/l/a?autoplay=1');
    expect(takeAutoplay()).toBe(true);
    vi.runAllTimers();
    location.href = 'https://site.test/l/a?autoplay=1';
    expect(takeAutoplay()).toBe(true);
  });

  it('пока Next не подменил history, адрес не трогаем: иначе сломается «Назад»', () => {
    const { location, calls, patch } = page('https://site.test/l/a?tab=audio&autoplay=1', false);
    expect(takeAutoplay()).toBe(true);
    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(0);
    expect(location.href).toBe('https://site.test/l/a?tab=audio&autoplay=1');
    patch();
    vi.runAllTimers();
    expect(calls).toEqual(['https://site.test/l/a?tab=audio']);
  });

  it('правки считаются по свежему адресу, и ушли на другую страницу — не трогаем', () => {
    const { location, calls } = page('https://site.test/l/a?tab=audio&autoplay=1');
    editLessonUrl((params) => params.delete('autoplay'));
    editLessonUrl((params) => params.set('tab', 'video'));
    vi.runAllTimers();
    expect(location.href).toBe('https://site.test/l/a?tab=video');
    expect(calls).toHaveLength(2);
    // ничего не поменялось — адрес не переписываем
    editLessonUrl((params) => params.set('tab', 'video'));
    vi.runAllTimers();
    expect(calls).toHaveLength(2);
    editLessonUrl((params) => params.set('tab', 'audio'));
    location.href = 'https://site.test/l/b';
    vi.runAllTimers();
    expect(location.href).toBe('https://site.test/l/b');
  });

  it('без ?autoplay=1 адрес не трогает', () => {
    const { calls } = page('https://site.test/l/a?autoplay=0');
    expect(takeAutoplay()).toBe(false);
    vi.runAllTimers();
    expect(calls).toEqual([]);
  });
});
