import { Fragment } from 'react';
import { linkParts } from '@/lib/linkify';

/** Буквы арабского письма (основной блок, дополнения, формы представления). */
const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
/** Буквы других письменностей: кириллица, латиница. */
const OTHER = /[A-Za-z\u00C0-\u024F\u0400-\u04FF\u0500-\u052F]/;

/** Строка целиком по-арабски (аят, хадис, дуа) — шрифт и произношение арабские. */
const arabicLine = (line: string) => ARABIC.test(line) && !OTHER.test(line);

/**
 * Текст вопроса или ответа как есть, без разметки: пустая строка начинает абзац,
 * перенос внутри абзаца сохраняется. Направление — у каждой строки своё, по её
 * тексту (unicode-bidi: plaintext): аят по-арабски внутри русского ответа
 * читается справа налево. Арабская строка помечена lang="ar": у неё арабский
 * шрифт, и диктор читает её по-арабски. В арабском интерфейсе все строки стоят
 * справа, как и остальная страница.
 * links — https-адреса в тексте нажимаются (записи «Новостей»); newTab —
 * подсказка диктору, что ссылка откроется в новой вкладке.
 */
export function Paragraphs({ text, links }: { text: string; links?: { newTab: string } }) {
  const parts = text.split(/\n{2,}/).filter((part) => part.trim() !== '');
  return (
    <div className="flex flex-col gap-3">
      {parts.map((part, i) => (
        <p
          key={i}
          dir="auto"
          className="whitespace-pre-line wrap-anywhere [unicode-bidi:plaintext] rtl:align-page"
        >
          {part.split('\n').map((line, j) => (
            <Fragment key={j}>
              {j > 0 ? '\n' : null}
              {arabicLine(line) ? (
                <span lang="ar" className="ar">
                  {line}
                </span>
              ) : links ? (
                linkParts(line).map((part, k) =>
                  part.href ? (
                    <a
                      key={k}
                      href={part.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      dir="ltr"
                      className="text-accent underline underline-offset-4"
                    >
                      {part.text}
                      <span className="sr-only"> {links.newTab}</span>
                    </a>
                  ) : (
                    <Fragment key={k}>{part.text}</Fragment>
                  ),
                )
              ) : (
                line
              )}
            </Fragment>
          ))}
        </p>
      ))}
    </div>
  );
}
