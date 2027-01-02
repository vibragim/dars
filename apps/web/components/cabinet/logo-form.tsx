'use client';

import { useTranslations } from 'next-intl';
import { noteStudioResponse } from '@/lib/session-ended';
import { useEffect, useId, useState, type ChangeEvent, type FormEvent } from 'react';
import type { ApiResult } from '@/components/auth/api';
import { Notice } from '@/components/auth/ui';
import { BRAND_FILE_NAMES, BRAND_FILES } from '@/lib/site-assets';
import { SaveBar, useSave } from './use-save';

/** Картинка целиком в квадрате на белом фоне; scale < 1 — поля для круглых иконок. */
async function square(image: ImageBitmap, side: number, scale: number): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = side;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, side, side);
  ctx.imageSmoothingQuality = 'high';
  const k = (side * scale) / Math.max(image.width, image.height);
  const [w, h] = [image.width * k, image.height * k];
  ctx.drawImage(image, (side - w) / 2, (side - h) / 2, w, h);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('png'))), 'image/png'),
  );
}

export function LogoForm({ current }: { current: string }) {
  const t = useTranslations('cabinet.logo');
  const id = useId();
  const [files, setFiles] = useState<FormData | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const { busy, result, reset, run } = useSave();
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  async function choose(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    reset();
    setUnreadable(false);
    setFiles(null);
    setPreview(null);
    try {
      const image = await createImageBitmap(file);
      const form = new FormData();
      for (const name of BRAND_FILE_NAMES) {
        const blob = await square(image, BRAND_FILES[name], name.includes('maskable') ? 0.7 : 1);
        form.set(name, blob, name);
        if (name === 'icon-192.png') setPreview(URL.createObjectURL(blob));
      }
      image.close();
      setFiles(form);
    } catch {
      setUnreadable(true);
    }
  }

  async function send(): Promise<ApiResult> {
    try {
      const response = await fetch('/api/studio/site/logo', { method: 'POST', body: files });
      noteStudioResponse('/api/studio/site/logo', response.status);
      const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (response.ok) return { ok: true, data };
      const error = typeof data.error === 'string' ? data.error : 'generic';
      return { ok: false, status: response.status, error };
    } catch {
      return { ok: false, status: 0, error: 'generic' };
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (files && (await run(send))) setFiles(null);
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <h2 className="font-serif text-xl font-bold">{t('title')}</h2>
      <div className="flex items-center gap-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={preview ?? current}
          alt={t(preview ? 'altNew' : 'alt')}
          width={80}
          height={80}
          className="size-20 shrink-0 rounded-2xl border border-line"
        />
        <div className="flex min-w-0 flex-col gap-2">
          <label htmlFor={id} className="font-semibold">
            {t('choose')}
          </label>
          <input
            id={id}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-describedby={`${id}-hint`}
            onChange={(e) => void choose(e)}
            className="min-h-12 max-w-full text-sm file:me-3 file:min-h-11 file:rounded-xl file:border file:border-line file:bg-surface file:px-4 file:font-semibold file:text-ink"
          />
        </div>
      </div>
      <p id={`${id}-hint`} className="text-sm text-ink-2">
        {t('hint')}
      </p>
      {unreadable ? <Notice kind="error">{t('unreadable')}</Notice> : null}
      {files || result ? (
        <SaveBar busy={busy} result={result} label={t('save')} hideButton={!files} />
      ) : null}
    </form>
  );
}
