'use client';

import Link from '@/components/link';
import { useSearchParams } from 'next/navigation';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  LESSON_TABS as TABS,
  editLessonUrl,
  openTab,
  tabFromQuery,
  type LessonTab,
} from '@/lib/lesson-tab';
import { Icon } from './icons';
import { TabSwitched } from './player/shared';

const ICONS: Record<LessonTab, string> = { video: 'play', audio: 'headphones' };

/**
 * Вкладки «Видео» и «Аудио» урока (ADR 0016). Обе видны всегда, даже если
 * одна пустая (решение владельца). Открытая вкладка попадает в адрес (?tab=),
 * чтобы ссылкой можно было поделиться и соседний урок открылся так же.
 * Скрытая вкладка плеер не держит: видео не играет за закрытой вкладкой.
 */
export function LessonTabs({
  has,
  playable,
  prefer,
  label,
  names,
  video,
  audio,
}: {
  /** В какой вкладке есть что смотреть или слушать. */
  has: Readonly<Record<LessonTab, boolean>>;
  /** Где есть плеер на сайте (встроенное видео, свой аудиофайл): туда идёт автозапуск. */
  playable: Readonly<Record<LessonTab, boolean>>;
  /** Вкладка по виду урока — когда адрес не называет вкладку. */
  prefer: LessonTab;
  /** Подпись для экранного диктора: что выбирают вкладками. */
  label: string;
  names: Record<LessonTab, string>;
  video: ReactNode;
  audio: ReactNode;
}) {
  const query = useSearchParams();
  // Вкладку выбираем по адресу здесь, а не берём готовой с сервера: «Назад»
  // показывает страницу с прежними данными сервера, а адрес помнит вкладку.
  const [active, setActive] = useState<LessonTab>(() =>
    openTab(
      tabFromQuery(query.getAll('tab')),
      has,
      prefer,
      query.get('autoplay') === '1' ? playable : null,
    ),
  );
  const [switched, setSwitched] = useState(false);
  const ids = useId();
  const buttons = useRef<Partial<Record<LessonTab, HTMLButtonElement | null>>>({});

  useEffect(() => {
    editLessonUrl((params) => {
      // автозапуск мог открыть соседнюю вкладку (у выбранной нет плеера):
      // адрес называет открытую, чтобы «Назад» и «Обновить» вернули её же
      const named = tabFromQuery(params.getAll('tab'));
      if (named !== null && named !== active) params.set('tab', active);
      // плеер открытой вкладки уже решил, играть ли (его эффект раньше нашего);
      // без плеера автозапуску здесь нечего делать — в адресе его не оставляем
      params.delete('autoplay');
    });
    // только при первом показе: дальше адрес меняет open()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function open(tab: LessonTab, focus: boolean) {
    if (focus) buttons.current[tab]?.focus();
    // вкладка уже открыта: ничего не меняем, иначе плеер потерял бы момент из ссылки
    if (tab === active) return;
    setActive(tab);
    setSwitched(true);
    editLessonUrl((params) => {
      params.set('tab', tab);
      // автозапуск и момент из ссылки относятся к вкладке, с которой урок открыли:
      // без них в адресе «Назад» и «Обновить» не вернут их снова
      params.delete('autoplay');
      params.delete('t');
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, tab: LessonTab) {
    // Alt+← — «Назад» браузера, Ctrl и ⌘ со стрелками — свои действия системы
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const index = TABS.indexOf(tab);
    // в RTL стрелки меняются местами: «следующая» вкладка — слева
    const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
    const step =
      event.key === 'ArrowRight' ? (rtl ? -1 : 1) : event.key === 'ArrowLeft' ? (rtl ? 1 : -1) : 0;
    const target =
      event.key === 'Home'
        ? TABS[0]
        : event.key === 'End'
          ? TABS[TABS.length - 1]
          : step
            ? TABS[(index + step + TABS.length) % TABS.length]
            : undefined;
    if (!target) return;
    event.preventDefault();
    open(target, true);
  }

  return (
    <div className="flex flex-col gap-4">
      <div
        role="tablist"
        aria-label={label}
        className="flex flex-wrap gap-1 self-start rounded-2xl border border-line bg-surface p-1"
      >
        {TABS.map((tab) => (
          <button
            key={tab}
            ref={(el) => {
              buttons.current[tab] = el;
            }}
            type="button"
            role="tab"
            id={`${ids}-${tab}-tab`}
            aria-controls={`${ids}-${tab}`}
            aria-selected={active === tab}
            tabIndex={active === tab ? 0 : -1}
            onClick={() => open(tab, false)}
            onKeyDown={(event) => onKeyDown(event, tab)}
            className={`flex min-h-11 min-w-28 items-center justify-center gap-2 rounded-xl px-4 font-semibold ${
              // в режиме высокой контрастности фон пропадает: открытую видно по подчёркиванию
              active === tab
                ? 'bg-accent text-on-accent forced-colors:underline forced-colors:decoration-2 forced-colors:underline-offset-4'
                : 'text-ink-2 hover:text-ink'
            }`}
          >
            <Icon name={ICONS[tab]} width={18} height={18} />
            {names[tab]}
          </button>
        ))}
      </div>
      <TabSwitched value={switched}>
        {TABS.map((tab) => (
          <div
            key={tab}
            role="tabpanel"
            id={`${ids}-${tab}`}
            aria-labelledby={`${ids}-${tab}-tab`}
            tabIndex={0}
            hidden={active !== tab}
            className="flex flex-col gap-5"
          >
            {active === tab ? (tab === 'video' ? video : audio) : null}
          </div>
        ))}
      </TabSwitched>
    </div>
  );
}

/**
 * Ссылка на соседний урок: если человек сам выбрал вкладку «Видео» или
 * «Аудио», следующий урок откроется на ней же.
 */
export function KeepTabLink({ href, ...props }: ComponentProps<typeof Link> & { href: string }) {
  const tab = tabFromQuery(useSearchParams().getAll('tab'));
  const target = tab ? `${href}${href.includes('?') ? '&' : '?'}tab=${tab}` : href;
  return <Link href={target} {...props} />;
}
