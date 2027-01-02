'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import { Modal } from '@/components/cabinet/modal';
import { Toast, useToast } from '@/components/cabinet/toast';
import { AddLessons, type AddLessonsProps } from './add-lessons';

/**
 * «Добавить» в «Материалах»: окно поверх списка. Окно можно закрыть, загрузка
 * продолжится, а готовые черновики появятся в списке.
 */
export function AddDialog(props: Omit<AddLessonsProps, 'onFiles' | 'onFinish' | 'onPending'>) {
  const t = useTranslations('cabinet.addLessons');
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(0);
  const { toast, show, hide } = useToast();
  const onFiles = useCallback(() => setOpen(true), []);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex min-h-12 items-center rounded-2xl bg-accent px-5 py-2.5 font-semibold text-on-accent"
      >
        {pending > 0 ? t('openPending', { count: pending }) : t('open')}
      </button>
      <Modal
        open={open}
        wide
        title={t('title')}
        onClose={() => {
          setOpen(false);
          router.refresh();
        }}
      >
        <AddLessons
          {...props}
          onFiles={onFiles}
          onPending={setPending}
          onFinish={(text) => {
            setOpen(false);
            show(text);
            router.refresh();
          }}
        />
      </Modal>
      <Toast toast={toast} onHide={hide} />
    </>
  );
}
