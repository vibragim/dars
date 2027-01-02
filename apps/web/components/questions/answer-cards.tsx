import Link from '@/components/link';
import { getTranslations } from 'next-intl/server';
import type { AnswerCard } from '@/server/questions';

/** Список опубликованных ответов: номер, тема и сам вопрос, ссылка на ответ. */
export async function AnswerCards({ items }: { items: readonly AnswerCard[] }) {
  const t = await getTranslations('questions');
  return (
    <ul className="flex flex-col gap-3">
      {items.map((a) => (
        <li key={a.number}>
          <Link
            href={`/q/${a.number}`}
            className="flex min-h-16 flex-col gap-1 rounded-2xl border border-line bg-surface p-4 hover:border-accent"
          >
            <span className="text-sm text-ink-2">
              {/* номер — строкой: «№ 1024», а не «№ 1 024» */}
              {t('number', { number: String(a.number) })}
              {a.topic ? (
                <>
                  {' · '}
                  <bdi>{a.topic}</bdi>
                </>
              ) : null}
            </span>
            <span dir="auto" className="align-page line-clamp-3 font-semibold wrap-anywhere">
              {a.questionText}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
