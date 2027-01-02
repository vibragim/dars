'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { flushSync } from 'react-dom';
import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { postJson } from '@/components/auth/api';
import { Notice } from '@/components/auth/ui';
import { SECONDARY } from '@/components/cabinet/styles';
import { focusInProgress, UploadProgress } from '@/components/studio/upload-progress';
import { AUDIO_ACCEPT, uploadErrorKey } from '@/lib/audio-files';
import { focusLost } from '@/lib/focus';
import { uploadFile } from '@/lib/uploader';

/** Другой аудиофайл для этого же урока: название, серия и материалы остаются. */
export function ReplaceFile({ id }: { id: string }) {
  const t = useTranslations('studio');
  const router = useRouter();
  const input = useId();
  const [percent, setPercent] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  async function choose(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || percent !== null) return;
    setError(null);
    flushSync(() => setPercent(0));
    if (focusLost()) box.current?.querySelector('button')?.focus();
    abort.current = new AbortController();
    const up = await uploadFile(file, {
      signal: abort.current.signal,
      onProgress: (p) => setPercent(Math.floor((p.sentBytes / p.totalBytes) * 100)),
    });
    const done = up.ok
      ? await postJson(`/api/studio/lessons/${id}/file`, { assetId: up.assetId })
      : up;
    const refocus = focusInProgress() || (!done.ok && done.error === 'aborted');
    flushSync(() => setPercent(null));
    if (refocus) document.getElementById(input)?.focus();
    if (done.ok) router.refresh();
    else if (done.error !== 'aborted') setError(done.error);
  }

  return (
    <div ref={box} className="flex flex-col gap-3">
      {percent === null ? (
        <label
          htmlFor={input}
          className={`${SECONDARY} cursor-pointer self-start has-focus-visible:outline-3`}
        >
          {t('replaceFile')}
          <input
            id={input}
            type="file"
            accept={AUDIO_ACCEPT}
            onChange={(e) => void choose(e)}
            className="sr-only"
          />
        </label>
      ) : (
        <UploadProgress
          percent={percent}
          label={t('progressLabel')}
          text={(p) => t('uploading', { percent: p })}
          pause={t('pause')}
          onPause={() => abort.current?.abort()}
        />
      )}
      {error ? <Notice kind="error">{t(`errors.${uploadErrorKey(error)}`)}</Notice> : null}
    </div>
  );
}
