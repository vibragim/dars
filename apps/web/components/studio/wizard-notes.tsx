'use client';

import { useTranslations } from 'next-intl';
import type { ApiResult } from '@/components/auth/api';
import { Notice } from '@/components/auth/ui';
import Link from '@/components/link';

const NOTE = 'rounded-xl border border-line bg-surface-2 px-3 py-1 text-sm';
const LINK = 'min-h-11 text-start text-accent underline underline-offset-4';

/** «Мы вернули то, что вы ввели» и выход, если возвращать было не нужно. */
export function RestoredNote({
  text,
  action,
  onDiscard,
}: {
  text: string;
  /** Подпись кнопки; по умолчанию «Убрать это и начать заново». */
  action?: string;
  onDiscard: () => void;
}) {
  const t = useTranslations('cabinet.wizard');
  return (
    <div className={`${NOTE} flex flex-wrap items-center gap-x-3`}>
      <p role="status" className="py-2">
        {text}
      </p>
      <button type="button" onClick={onDiscard} className={LINK}>
        {action ?? t('startOver')}
      </button>
    </div>
  );
}

/** Остался несохранённый текст, а запись с тех пор другая: вернуть его или убрать. */
export function DraftOffer({
  edited,
  onTake,
  onRefuse,
}: {
  /** Правка сохранённой записи: свой текст заменит нынешний. */
  edited: boolean;
  onTake: () => void;
  onRefuse: () => void;
}) {
  const t = useTranslations('cabinet.wizard');
  return (
    <div className={NOTE}>
      <p role="status" className="py-2">
        {t(edited ? 'offerEdited' : 'offer')}
      </p>
      <div className="flex flex-wrap gap-x-5">
        <button type="button" onClick={onTake} className={LINK}>
          {t('take')}
        </button>
        <button type="button" onClick={onRefuse} className={LINK}>
          {t('refuse')}
        </button>
      </div>
    </div>
  );
}

/** Что стало с несохранённым текстом: вернули сами или спрашиваем. */
export function DraftNotes({
  draft,
  edited,
  restored,
  onDiscard,
}: {
  draft: { offer: boolean; restored: boolean; take: () => void; refuse: () => void };
  edited: boolean;
  /** «Мы вернули то, что вы ввели…»; null — уже сказали на первом шаге. */
  restored: string | null;
  onDiscard: () => void;
}) {
  if (draft.offer) {
    return <DraftOffer edited={edited} onTake={draft.take} onRefuse={draft.refuse} />;
  }
  return draft.restored && restored ? <RestoredNote text={restored} onDiscard={onDiscard} /> : null;
}

export type WizardFailure = {
  text: string;
  /** Номер: та же ошибка ещё раз — новое сообщение, и диктор прочтёт его снова. */
  seq: number;
  /** Запись, которая уже есть с прошлой отправки. */
  saved?: string;
  /** Здесь теперь другое: можно сохранить отдельной записью. */
  separate?: boolean;
  /** Запись изменили в другом месте: нужна свежая страница. */
  reload?: boolean;
};

type Texts = { (key: string): string; has: (key: string) => boolean };

/** Отказ сервера — словами мастера (errors.*) и с выходом, если он есть. */
export function failureOf(
  r: ApiResult,
  t: Texts,
  /** Раздел кабинета, где лежат такие записи. */
  section: string,
  before: WizardFailure | null,
): WizardFailure {
  const seq = (before?.seq ?? 0) + 1;
  if (r.ok) return { text: t('errors.generic'), seq };
  const taken = r.error === 'already_saved';
  const published = r.data?.published === true;
  const code =
    r.status === 401
      ? 'unauthorized'
      : r.error === 'changed'
        ? 'changedForm'
        : !taken
          ? r.error
          : r.data?.same === true
            ? published
              ? 'already_published'
              : 'already_draft'
            : published
              ? 'already_saved_published'
              : 'already_saved';
  return {
    text: t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic'),
    seq,
    ...(taken ? { saved: `${section}/${r.data?.id}`, separate: r.data?.same !== true } : {}),
    ...(code === 'changedForm' ? { reload: true } : {}),
  };
}

/** Почему не сохранилось и что с этим сделать. */
export function FailureNote({
  failure,
  onReload,
  onSeparate,
}: {
  failure: WizardFailure;
  onReload?: () => void;
  onSeparate: () => void;
}) {
  const t = useTranslations('cabinet.wizard');
  return (
    <div key={failure.seq} className="flex flex-col gap-1">
      <Notice kind="error">{failure.text}</Notice>
      <div className="flex flex-wrap items-center gap-x-5">
        {failure.saved ? (
          <Link href={failure.saved} className={`${LINK} flex items-center`}>
            {t('openSaved')}
          </Link>
        ) : null}
        {failure.separate ? (
          <button type="button" onClick={onSeparate} className={LINK}>
            {t('separate')}
          </button>
        ) : null}
        {failure.reload ? (
          <button type="button" onClick={onReload} className={LINK}>
            {t('reload')}
          </button>
        ) : null}
      </div>
    </div>
  );
}
