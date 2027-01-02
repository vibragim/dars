'use client';

import { useTranslations } from 'next-intl';
import { useRef, useState, type FormEvent } from 'react';
import { Field } from '@/components/auth/ui';
import { cleanSocial, SOCIAL, SOCIAL_KEYS, socialUrl, type SocialKey } from '@/lib/social';
import { SaveBar, useSave } from './use-save';

export function SocialForm({ initial }: { initial: Partial<Record<SocialKey, string>> }) {
  const t = useTranslations('cabinet.social');
  const [links, setLinks] = useState(initial);
  const [checked, setChecked] = useState(false);
  const { busy, result, restored, discard, reset, save } = useSave(
    { social: initial },
    { value: { social: links }, restore: (v) => setLinks(v.social) },
  );
  const inputs = useRef(new Map<SocialKey, HTMLInputElement>());
  const bad = (key: SocialKey) => Boolean(links[key]?.trim()) && !socialUrl(key, links[key]!);

  function submit(e: FormEvent) {
    e.preventDefault();
    setChecked(true);
    const wrong = SOCIAL_KEYS.find(bad);
    if (wrong) inputs.current.get(wrong)?.focus();
    else {
      const social = cleanSocial(links) ?? links; // null не бывает: ссылки проверены выше
      setLinks(social);
      void save({ social });
    }
  }
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-5">
      {SOCIAL_KEYS.map((key) => (
        <Field
          key={key}
          ref={(el) => {
            if (el) inputs.current.set(key, el);
            else inputs.current.delete(key);
          }}
          label={SOCIAL[key].name}
          placeholder={SOCIAL[key].example}
          value={links[key] ?? ''}
          inputMode="url"
          dir="ltr"
          autoCapitalize="none"
          maxLength={500}
          error={checked && bad(key) ? t('notLink', { example: SOCIAL[key].example }) : null}
          onChange={(e) => {
            reset();
            const value = e.target.value;
            setLinks((prev) => ({ ...prev, [key]: value }));
          }}
        />
      ))}
      <SaveBar busy={busy} result={result} restored={restored} discard={discard} />
    </form>
  );
}
