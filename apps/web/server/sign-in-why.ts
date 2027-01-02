import { getTranslations } from 'next-intl/server';
import { attempt } from './attempt';
import { moduleOn, type ModuleKey } from './modules';
import { db } from './services';

/** Разделы, для которых нужен вход, в порядке фразы. */
const NAMED = ['questions', 'quizzes', 'polls'] as const satisfies readonly ModuleKey[];

/**
 * «Вход нужен, чтобы…» на страницах входа и регистрации: разделы названы, только
 * когда они включены. Не узнали — говорим без них: вход от этого не ломается.
 */
export async function signInWhy(): Promise<string> {
  const t = await getTranslations('auth');
  const on = await attempt(
    'auth: modules',
    () => Promise.all(NAMED.map((key) => moduleOn(db(), key))),
    NAMED.map(() => false),
  );
  return t('why', Object.fromEntries(NAMED.map((key, i) => [key, on.value[i] ? 'on' : 'off'])));
}
