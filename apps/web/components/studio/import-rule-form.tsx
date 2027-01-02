'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { episodeNumber, numberTemplate } from '@it/shared';
import { postJson } from '@/components/auth/api';
import { Field, Notice } from '@/components/auth/ui';

type Preview = {
  playlistId: string;
  title: string | null;
  via: 'api' | 'rss';
  tailHidden: boolean;
  apiError: string | null;
  newestFirst: boolean;
  total: number;
  fresh: number;
  sample: Array<{ title: string; number: number | null }>;
  collection: { id: string } | null;
  ruleExists: boolean;
};

/** Столько роликов переносится за один проход (см. youtube-sync). */
const PER_PASS = 200;

const primary =
  'min-h-12 self-start rounded-2xl bg-accent px-5 py-2.5 font-semibold text-on-accent disabled:opacity-70';
const radio = 'size-5 shrink-0 accent-accent';

/**
 * Новое правило в два шага: проверить плейлист (что найдётся и с какими
 * номерами), затем выбрать, куда добавлять, как упорядочивать и публиковать ли сразу.
 */
export function ImportRuleForm({
  canPublish,
  targets,
}: {
  canPublish: boolean;
  targets: Array<{ id: string; title: string }>;
}) {
  const t = useTranslations('studio.sync');
  const router = useRouter();
  const ids = useId();
  const [playlist, setPlaylist] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [target, setTarget] = useState('new');
  const [title, setTitle] = useState('');
  const [numbering, setNumbering] = useState<'release' | 'title'>('release');
  const [template, setTemplate] = useState('');
  const [publishMode, setPublishMode] = useState<'publish' | 'draft'>(
    canPublish ? 'publish' : 'draft',
  );
  const [busy, setBusy] = useState<'check' | 'save' | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // ошибку образца показываем после попытки сохранить, а не с первой буквы
  const [templateChecked, setTemplateChecked] = useState(false);
  const summaryRef = useRef<HTMLHeadingElement>(null);
  const savedRef = useRef<HTMLDivElement>(null);
  const templateRef = useRef<HTMLInputElement>(null);

  const errorText = (code: string) =>
    t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic');

  // свой образец номера — сразу видно, какие номера найдутся
  const ownTemplate = numbering === 'title' && template.trim() ? template.trim() : null;
  const templateOk = ownTemplate === null || numberTemplate(ownTemplate) !== null;
  const numberOf = (s: Preview['sample'][number]) =>
    ownTemplate && templateOk ? episodeNumber(s.title, ownTemplate) : s.number;

  // результат проверки появляется ниже кнопки: переводим туда фокус, иначе на
  // телефоне и с экранным диктором его легко не заметить
  useEffect(() => {
    if (preview) summaryRef.current?.focus();
  }, [preview]);
  useEffect(() => {
    if (saved) savedRef.current?.focus();
  }, [saved]);

  /** Ссылку изменили — прежняя проверка больше не про этот плейлист. */
  function changePlaylist(value: string) {
    setPlaylist(value);
    setPreview(null);
    setCheckError(null);
    setSaveError(null);
    setSaved(false);
  }

  async function check(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy('check');
    setCheckError(null);
    setSaveError(null);
    setSaved(false);
    setPreview(null);
    const r = await postJson('/api/studio/import/preview', { playlist });
    setBusy(null);
    if (!r.ok) {
      setCheckError(errorText(r.error));
      return;
    }
    const p = r.data as unknown as Preview;
    setPreview(p);
    setTitle(p.title ?? '');
    setTarget(p.collection ? p.collection.id : 'new');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!preview || busy) return;
    if (!templateOk) {
      // поле с ошибкой получает фокус: диктор прочитает подпись, подсказку и ошибку
      setTemplateChecked(true);
      templateRef.current?.focus();
      return;
    }
    setBusy('save');
    setSaveError(null);
    const found = preview.collection !== null;
    const r = await postJson('/api/studio/import/rules', {
      playlist: preview.playlistId,
      collectionId: found ? null : target === 'new' ? null : target,
      ...(target === 'new' && !found ? { title } : {}),
      numbering,
      numberTemplate: numbering === 'title' && template.trim() ? template.trim() : null,
      publishMode,
    });
    setBusy(null);
    if (!r.ok) {
      setSaveError(errorText(r.error));
      return;
    }
    // следующее правило начинается с чистой формы, а не с настроек предыдущего
    setPreview(null);
    setPlaylist('');
    setTarget('new');
    setTitle('');
    setNumbering('release');
    setTemplate('');
    setTemplateChecked(false);
    setPublishMode(canPublish ? 'publish' : 'draft');
    setSaved(true);
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-5 rounded-3xl border border-line bg-surface p-5">
      <form onSubmit={check} className="flex flex-col gap-3" noValidate>
        <Field
          label={t('step1')}
          hint={t('step1Hint')}
          name="playlist"
          type="url"
          inputMode="url"
          autoComplete="off"
          required
          dir="ltr"
          value={playlist}
          onChange={(e) => changePlaylist(e.target.value)}
        />
        <button
          type="submit"
          className={primary}
          disabled={busy !== null || !playlist.trim()}
          aria-busy={busy === 'check'}
        >
          {busy === 'check' ? t('checking') : t('check')}
        </button>
        {checkError ? <Notice kind="error">{checkError}</Notice> : null}
      </form>

      {saved ? (
        <div ref={savedRef} tabIndex={-1} className="outline-none">
          <Notice kind="success">{t('saved')}</Notice>
        </div>
      ) : null}

      {preview ? (
        <form onSubmit={save} className="flex flex-col gap-5 border-t border-line pt-5" noValidate>
          <div className="flex flex-col gap-2">
            <h3 ref={summaryRef} tabIndex={-1} className="font-semibold outline-none">
              {preview.title
                ? t('found', { title: preview.title, total: preview.total, fresh: preview.fresh })
                : t('foundUntitled', { total: preview.total, fresh: preview.fresh })}
            </h3>
            {preview.tailHidden ? (
              <p className="rounded-xl border border-danger p-3 text-sm text-danger">
                {t('tailHidden')}
              </p>
            ) : null}
            {preview.apiError ? (
              <p className="text-sm text-ink-2">{t('apiFailed')}</p>
            ) : preview.via === 'rss' ? (
              <p className="text-sm text-ink-2">{t('viaRss')}</p>
            ) : null}
            {preview.newestFirst ? <p className="text-sm text-ink-2">{t('newestFirst')}</p> : null}
            {preview.sample.length > 0 ? (
              <>
                <p className="text-sm font-semibold">{t('latest')}</p>
                <ul className="flex flex-col gap-1 text-sm">
                  {preview.sample.map((s, i) => {
                    const n = numberOf(s);
                    return (
                      <li key={i} className="flex flex-wrap gap-x-2">
                        <bdi>{s.title}</bdi>
                        <span className="text-ink-2">
                          ({n === null ? t('noNumber') : t('number', { number: n })})
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : null}
          </div>

          {preview.ruleExists ? (
            <Notice kind="error">{t('ruleExists')}</Notice>
          ) : (
            <>
              <fieldset className="flex min-w-0 flex-col gap-3">
                <legend className="mb-2 font-semibold">{t('target')}</legend>
                {preview.collection ? (
                  <p>
                    {t('targetFound', {
                      title:
                        targets.find((c) => c.id === preview.collection!.id)?.title ??
                        preview.title ??
                        '',
                    })}
                  </p>
                ) : (
                  <>
                    <div className="flex flex-col gap-2">
                      <label htmlFor={`${ids}-target`} className="text-sm font-semibold">
                        {t('targetLabel')}
                      </label>
                      <select
                        id={`${ids}-target`}
                        value={target}
                        onChange={(e) => setTarget(e.target.value)}
                        className="min-h-12 w-full rounded-xl border border-field bg-surface px-4 text-ink"
                      >
                        <option value="new">{t('newCollection')}</option>
                        {targets.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.title}
                          </option>
                        ))}
                      </select>
                    </div>
                    {target === 'new' ? (
                      <Field
                        label={t('newTitle')}
                        name="title"
                        required
                        maxLength={300}
                        dir="auto"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                      />
                    ) : null}
                  </>
                )}
              </fieldset>

              <fieldset className="flex min-w-0 flex-col gap-3">
                <legend className="mb-2 font-semibold">{t('numbering')}</legend>
                {(['release', 'title'] as const).map((value) => (
                  <div key={value} className="flex items-start gap-3">
                    <input
                      id={`${ids}-${value}`}
                      type="radio"
                      name="numbering"
                      value={value}
                      checked={numbering === value}
                      onChange={() => setNumbering(value)}
                      aria-describedby={`${ids}-${value}-hint`}
                      className={`${radio} mt-3`}
                    />
                    <div className="flex flex-col">
                      <label htmlFor={`${ids}-${value}`} className="flex min-h-11 items-center">
                        {t(value === 'release' ? 'byRelease' : 'byTitle')}
                      </label>
                      <p id={`${ids}-${value}-hint`} className="text-sm text-ink-2">
                        {t(value === 'release' ? 'byReleaseHint' : 'byTitleHint')}
                      </p>
                    </div>
                  </div>
                ))}
                {numbering === 'title' ? (
                  <Field
                    label={t('template')}
                    hint={t('templateHint')}
                    name="numberTemplate"
                    dir="auto"
                    maxLength={60}
                    autoComplete="off"
                    value={template}
                    ref={templateRef}
                    error={templateChecked && !templateOk ? t('errors.bad_template') : null}
                    onChange={(e) => setTemplate(e.target.value)}
                  />
                ) : null}
              </fieldset>

              <fieldset className="flex min-w-0 flex-col gap-3">
                <legend className="mb-2 font-semibold">{t('publishMode')}</legend>
                {canPublish ? (
                  (['publish', 'draft'] as const).map((value) => (
                    <label key={value} className="flex min-h-11 items-center gap-3">
                      <input
                        type="radio"
                        name="publishMode"
                        value={value}
                        checked={publishMode === value}
                        onChange={() => setPublishMode(value)}
                        className={radio}
                      />
                      {t(value === 'publish' ? 'publishNow' : 'publishDraft')}
                    </label>
                  ))
                ) : (
                  <p className="text-sm text-ink-2">{t('publishTeacherOnly')}</p>
                )}
              </fieldset>

              <div className="flex flex-col gap-3 rounded-2xl bg-surface-2 p-4 text-sm">
                <p>
                  {preview.fresh > 0
                    ? t('afterSave', { fresh: preview.fresh })
                    : t('afterSaveNone')}
                </p>
                {preview.fresh > PER_PASS ? <p>{t('bigImport')}</p> : null}
              </div>

              {saveError ? <Notice kind="error">{saveError}</Notice> : null}
              <button
                type="submit"
                className={primary}
                disabled={busy !== null}
                aria-busy={busy === 'save'}
              >
                {busy === 'save' ? t('saving') : t('save')}
              </button>
            </>
          )}
        </form>
      ) : null}
    </div>
  );
}
