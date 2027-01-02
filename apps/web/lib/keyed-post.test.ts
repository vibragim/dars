import { afterEach, describe, expect, it, vi } from 'vitest';
import { postWithKey } from '@/components/keyed-post';
import { failureOf } from '@/components/studio/wizard-notes';

afterEach(() => vi.unstubAllGlobals());

/** Сайт отвечает по очереди; какие ключи пришли — в ответе. */
function site(...answers: Array<{ status: number; body: unknown }>) {
  const keys: string[] = [];
  const map = new Map<string, string>();
  vi.stubGlobal('window', {
    sessionStorage: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    },
  });
  vi.stubGlobal('fetch', async (_: string, init: { body: string }) => {
    keys.push((JSON.parse(init.body) as { key: string }).key);
    const next = answers.shift()!;
    return Response.json(next.body, { status: next.status });
  });
  return keys;
}
const taken = { status: 409, body: { error: 'key_taken' } };

describe('отправка с ключом формы (ADR 0022)', () => {
  it('ключ чужой — новый ключ и ещё одна попытка, но только одна', async () => {
    const keys = site(taken, { status: 200, body: { ok: true, id: 'x' } });
    expect((await postWithKey('/x', 'poll:new', {})).ok).toBe(true);
    expect(new Set(keys).size).toBe(2);
    const again = site(taken, taken);
    expect(await postWithKey('/x', 'poll:new', {})).toMatchObject({ error: 'key_taken' });
    expect(again).toHaveLength(2);
  });

  it('сбой сервера ключ не меняет: повтор узнаёт первую отправку', async () => {
    const keys = site({ status: 500, body: {} }, { status: 409, body: { error: 'already_saved' } });
    await postWithKey('/x', 'poll:new', {});
    await postWithKey('/x', 'poll:new', {});
    expect(keys[0]).toBe(keys[1]);
  });
});

describe('отказ мастера', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  const refuse = (error: string, data: Record<string, unknown> = {}) =>
    failureOf({ ok: false, status: 409, error, data }, t, '/studio/polls', null);

  it('что уже сохранено и чем оно отличается', () => {
    expect(refuse('already_saved', { id: 'p1', published: false, same: false })).toEqual({
      text: 'errors.already_saved',
      seq: 1,
      saved: '/studio/polls/p1',
      separate: true,
    });
    expect(refuse('already_saved', { id: 'p1', published: true, same: false }).text).toBe(
      'errors.already_saved_published',
    );
    // тот же текст: отдельно сохранять нечего
    expect(refuse('already_saved', { id: 'p1', published: false, same: true })).toMatchObject({
      text: 'errors.already_draft',
      separate: false,
    });
    expect(refuse('already_saved', { id: 'p1', published: true, same: true }).text).toBe(
      'errors.already_published',
    );
  });

  it('изменили в другом месте — предложить свежую страницу', () => {
    expect(refuse('changed')).toEqual({ text: 'errors.changedForm', seq: 1, reload: true });
  });
});
