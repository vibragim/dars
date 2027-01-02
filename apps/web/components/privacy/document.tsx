import type { ReactNode } from 'react';
import { CONSENT_VERSION, type Section } from '@/lib/privacy';
import { longDate } from '@/lib/format';

/** Юридический текст: всегда по-русски и слева направо, на каком бы языке ни был сайт. */
export function LegalDocument({
  title,
  sections,
  children,
}: {
  title: string;
  sections: Section[];
  children?: ReactNode;
}) {
  return (
    <article lang="ru" dir="ltr" className="flex flex-col gap-6 wrap-anywhere">
      <header className="flex flex-col gap-2">
        <h1 className="font-serif text-3xl font-bold">{title}</h1>
        <p className="text-sm text-ink-2">
          Редакция от {longDate(new Date(`${CONSENT_VERSION}T12:00:00Z`), 'Europe/Moscow', 'ru')}
        </p>
      </header>
      {sections.map((s) => (
        <section key={s.title} className="flex flex-col gap-2">
          <h2 className="font-serif text-xl font-bold">{s.title}</h2>
          {s.text?.map((p) => (
            <p key={p}>{p}</p>
          ))}
          {s.list ? (
            <ul className="flex list-disc flex-col gap-2 ps-5">
              {s.list.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ))}
      {children}
    </article>
  );
}
