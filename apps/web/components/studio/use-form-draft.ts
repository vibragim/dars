'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { useLeaveGuard } from '@/components/use-leave-guard';
import { dropDraft, readDraft, same, tabStorage, writeDraft } from '@/lib/draft-store';
import { dropKey } from '@/lib/request-key';

/**
 * Несохранённое в мастере кабинета: переживает обновление страницы в этой вкладке
 * браузера, а при уходе с неё браузер переспросит.
 *
 * Черновик начат с другого состояния (запись с тех пор изменили) — не подставляем
 * его молча и не выбрасываем: offer, и решает человек. Пока он не решил, прежний
 * черновик не затираем.
 */
export function useFormDraft<T extends Record<string, unknown>>({
  box,
  draftKey,
  form,
  initial,
  busy,
  usable,
  apply,
}: {
  /** Мастер целиком: когда кнопка исчезает, фокус переходит на первое поле. */
  box: RefObject<HTMLDivElement | null>;
  draftKey: string;
  form: T;
  initial: T;
  busy: boolean;
  /** Подходит ли черновик к этой форме. */
  usable: (value: T) => boolean;
  /** Поставить поля формы. */
  apply: (value: T) => void;
}) {
  const [restored, setRestored] = useState(false);
  const [offer, setOffer] = useState<T | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [reloading, setReloading] = useState(false);
  const loaded = useRef(false);
  useLeaveGuard(!same(form, initial) && !busy && !leaving && !reloading);

  useEffect(() => {
    if (loaded.current) {
      if (leaving || reloading || offer) return;
      writeDraft(tabStorage, draftKey, { value: form, base: initial });
      // всё стёрли руками: дальше будет другая запись, и ключ у неё — свой (ADR 0022)
      if (same(form, initial)) dropKey(draftKey);
      return;
    }
    loaded.current = true;
    const left = readDraft(tabStorage, draftKey, initial);
    if (!left || !usable(left.value)) return dropKey(draftKey);
    if (!same(left.base, initial)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- запись есть только в браузере
      setOffer(left.value);
      return;
    }
    apply(left.value);
    setRestored(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- usable и apply нужны только при первом показе
  }, [draftKey, form, initial, leaving, reloading, offer]);

  // после того, как снят вопрос браузера «Покинуть страницу?»
  useEffect(() => {
    if (reloading) window.location.reload();
  }, [reloading]);

  function forget() {
    dropDraft(tabStorage, draftKey);
    dropKey(draftKey);
  }
  /** Кнопка исчезла: фокус — на первое поле. */
  function focusFirst() {
    requestAnimationFrame(() =>
      box.current?.querySelector<HTMLElement>('input, textarea')?.focus(),
    );
  }

  return {
    restored,
    offer: offer !== null,
    /** Вернуть свой текст поверх нынешнего. */
    take() {
      if (!offer) return;
      apply(offer);
      setOffer(null);
      setRestored(true);
      focusFirst();
    },
    /** Свой прежний текст не нужен. */
    refuse() {
      forget();
      setOffer(null);
      focusFirst();
    },
    /** «Начать заново»: возвращённое не нужно. */
    startOver() {
      forget();
      setRestored(false);
      focusFirst();
    },
    /** Сохранено: дальше — другая страница. */
    done() {
      setLeaving(true);
      // о прежнем тексте так и не решили — он дождётся следующего раза
      if (offer) dropKey(draftKey);
      else forget();
    },
    /** Загрузить страницу заново; введённое предложим вернуть. */
    reload() {
      // пока висел вопрос о прежнем тексте, новый не записывали: он важнее
      if (offer && !same(form, initial)) {
        writeDraft(tabStorage, draftKey, { value: form, base: initial });
      }
      setReloading(true);
    },
  };
}
