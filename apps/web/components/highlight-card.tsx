import Link from '@/components/link';
import { Icon } from '@/components/icons';

/**
 * Опрос, тест, объявление или эфир в «Что нового» на Главной. Картинки у них нет,
 * поэтому название стоит в самой карточке; высота — как у новых уроков рядом.
 * Эфир выделен: его легко пропустить.
 */
export function HighlightCard({
  href,
  icon,
  kind,
  title,
  hint,
  strong = false,
}: {
  href: string;
  icon: string;
  /** «Опрос», «Тест», «Объявление», «Скоро эфир». */
  kind: string;
  title: string;
  hint: string;
  strong?: boolean;
}) {
  return (
    <li className="w-64 shrink-0 snap-start">
      <Link
        href={href}
        className={`group flex h-full min-h-40 flex-col gap-3 rounded-2xl border p-4 ${
          strong
            ? 'border-accent bg-accent text-on-accent'
            : 'border-line bg-surface hover:border-accent'
        }`}
      >
        <span
          className={`flex items-center gap-2.5 text-sm font-semibold ${strong ? '' : 'text-accent'}`}
        >
          <span
            className={`grid size-9 shrink-0 place-items-center rounded-xl ${
              strong ? 'bg-on-accent text-accent' : 'bg-surface-2'
            }`}
          >
            <Icon name={icon} width={20} height={20} />
          </span>
          {kind}
        </span>
        <span
          dir="auto"
          className="line-clamp-3 font-semibold leading-snug wrap-anywhere group-hover:underline"
        >
          {title}
        </span>
        {/* «Голосование до 31 декабря включительно» в одну строку не помещается */}
        <span className={`mt-auto line-clamp-2 text-sm ${strong ? '' : 'text-ink-2'}`}>{hint}</span>
      </Link>
    </li>
  );
}
