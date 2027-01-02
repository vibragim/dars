import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { ROLES, type Role } from '@it/shared';
import { startTestDb } from '../test/db';
import { dateIn } from '@/lib/zone-time';
import {
  createPolls,
  pollActor,
  TEAM_PAGE_SIZE,
  voterKey,
  VOTE_LIMIT,
  type PollActor,
  type PollInput,
  type Polls,
} from './polls';
import { searchPlaces } from './places';
import { ServiceFailure } from './service-failure';

/**
 * Опросы (ADR 0019). Видят все, голосуют вошедшие; итоги — тем, кто голосовал,
 * и всем после завершения. Кто как голосовал, не узнать ни из ответов сервиса,
 * ни из базы. Права по матрице: poll.create — teacher, editor, assistant;
 * poll.publish — teacher и editor; poll.vote — все вошедшие.
 */

const SECRET = 's'.repeat(48);
const ZONE = 'Europe/Moscow';

let db: Database;
let stop: () => Promise<void>;
let clock: Date;
let service: Polls;
const people = new Map<Role, PollActor>();

const SIGNED_IN = ['teacher', 'admin', 'editor', 'moderator', 'assistant', 'listener'] as const;
const CREATORS: Role[] = ['teacher', 'editor', 'assistant'];
const PUBLISHERS: Role[] = ['teacher', 'editor'];
const as = (role: Role): PollActor =>
  people.get(role) ?? { userId: '00000000-0000-4000-8000-000000000000', role };

async function person(role: Exclude<Role, 'guest'>): Promise<PollActor> {
  const [u] = await db.insert(schema.users).values({ role }).returning({ id: schema.users.id });
  return { userId: u!.id, role };
}

const input = (over: Partial<PollInput> = {}): PollInput => ({
  question: 'Какую книгу читать после «Сорок хадисов»?',
  options: ['Рияд ас-салихин', 'Сира', 'Сорок хадисов'],
  multiple: false,
  place: null,
  closesOn: null,
  ...over,
});

async function created(over: Partial<PollInput> = {}, by: Role = 'teacher') {
  const r = await service.create(as(by), input(over), { publish: false });
  if (!r.ok) throw new Error(`create failed: ${JSON.stringify(r)}`);
  return r.id;
}

/** Версия черновика, которую видит публикующий (ADR 0019): с ней он и публикует. */
async function version(id: string): Promise<Date> {
  const poll = await service.teamGet(as('teacher'), id);
  return new Date(poll!.version);
}

async function published(over: Partial<PollInput> = {}) {
  const id = await created(over);
  const r = await service.publish(as('teacher'), id, await version(id));
  if (!r.ok) throw new Error(`publish failed: ${r.error}`);
  return id;
}

async function optionIds(pollId: string): Promise<string[]> {
  const poll = await service.teamGet(as('teacher'), pollId);
  return poll!.options.map((o) => o.id);
}

async function lesson(status: 'draft' | 'published' = 'published', slug = `l-${Date.now()}`) {
  const teacher = as('teacher').userId;
  const [row] = await db
    .insert(schema.contentItems)
    .values({
      type: 'lesson',
      format: 'video',
      slug,
      title: { ru: 'Урок 1' },
      status,
      ...(status === 'published'
        ? { verifiedBy: teacher, verifiedAt: new Date(), publishedAt: new Date() }
        : {}),
    })
    .returning({ id: schema.contentItems.id });
  return { id: row!.id, slug };
}

const today = () => dateIn(ZONE, clock);
const inDays = (days: number) => dateIn(ZONE, new Date(clock.getTime() + days * 86_400_000));

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  for (const role of SIGNED_IN) people.set(role, await person(role));
  await db.insert(schema.siteSettings).values({ key: 'site.time_zone', value: ZONE });
});
afterAll(async () => stop?.());

beforeEach(async () => {
  clock = new Date();
  // каждый тест — с чистого листа: свой ограничитель частоты и пустые опросы
  service = createPolls({ db, authSecret: SECRET, now: () => clock });
  await db.execute(sql`DELETE FROM polls`);
  await db.execute(sql`DELETE FROM feature_flags WHERE key = 'polls'`);
});

describe('права по матрице', () => {
  it('создают черновик teacher, editor и assistant; остальные — нет', async () => {
    for (const role of ROLES) {
      const r = await service.create(as(role), input(), { publish: false });
      expect([role, r.ok]).toEqual([role, CREATORS.includes(role)]);
      if (!r.ok) expect(r).toEqual({ ok: false, error: 'forbidden' });
    }
  });

  it('публикуют, снимают, завершают и открывают снова только teacher и editor', async () => {
    for (const role of ROLES) {
      const id = await created();
      const allowed = PUBLISHERS.includes(role);
      const r = await service.publish(as(role), id, await version(id));
      expect([role, r.ok]).toEqual([role, allowed]);
      if (!allowed) {
        await service.publish(as('teacher'), id, await version(id));
        for (const action of [
          service.close(as(role), id),
          service.reopen(as(role), id, null, true),
          service.unpublish(as(role), id),
        ]) {
          expect(await action).toEqual({ ok: false, error: 'forbidden' });
        }
      }
    }
  });

  it('сразу опубликовать при создании может только тот, кто публикует', async () => {
    const helper = await service.create(as('assistant'), input(), { publish: true });
    expect(helper).toEqual({ ok: false, error: 'forbidden' });
    const editor = await service.create(as('editor'), input(), { publish: true });
    expect(editor.ok).toBe(true);
    const poll = await service.teamGet(as('editor'), editor.ok ? editor.id : '');
    expect(poll?.status).toBe('open');
  });

  it('список и итоги в кабинете — только тем, кто создаёт опросы', async () => {
    const id = await created();
    for (const role of ROLES) {
      const allowed = CREATORS.includes(role);
      expect([role, (await service.teamList(as(role), { page: 1 })) !== null]).toEqual([
        role,
        allowed,
      ]);
      expect([role, (await service.teamGet(as(role), id)) !== null]).toEqual([role, allowed]);
      const place = { kind: 'lesson', id: '0193d6f0-1111-7000-8000-00000000000a' } as const;
      expect([role, (await service.teamAttached(as(role), place)) !== null]).toEqual([
        role,
        allowed,
      ]);
    }
  });

  it('удалить черновик может создающий, опубликованный — только публикующий', async () => {
    const draft = await created();
    expect(await service.remove(as('assistant'), draft)).toEqual({ ok: true });
    const live = await published();
    expect(await service.remove(as('assistant'), live)).toEqual({
      ok: false,
      error: 'forbidden',
    });
    expect(await service.remove(as('editor'), live)).toEqual({ ok: true });
    expect(await service.teamGet(as('teacher'), live)).toBeNull();
  });

  it('член команды без кода из приложения действует как слушатель', () => {
    const user = { userId: 'u', role: 'teacher', mfaSatisfied: false } as const;
    expect(pollActor(user as never)).toEqual({ userId: 'u', role: 'listener' });
  });
});

describe('черновик: проверка полей', () => {
  it.each([
    [{ question: '   ' }, 'question', 'empty', null],
    [{ question: 'я'.repeat(301) }, 'question', 'too_long', null],
    [{ options: ['Только один'] }, 'options', 'too_few', null],
    [
      { options: Array.from({ length: 11 }, (_, i) => `Вариант ${i}`) },
      'options',
      'too_many',
      null,
    ],
    [{ options: ['Да', 'Нет', 'да '] }, 'options', 'duplicate', 2],
    [{ options: ['Да', ' '] }, 'options', 'empty', 1],
    [{ options: ['Да', 'я'.repeat(201)] }, 'options', 'too_long', 1],
    // так же, как сравнивает база (lower): «İ» и «i» — одна буква
    [{ options: ['İstanbul', 'istanbul'] }, 'options', 'duplicate', 1],
  ] as const)('%j → %s: %s (вариант %s)', async (over, field, reason, option) => {
    expect(await service.create(as('teacher'), input(over), { publish: false })).toEqual({
      ok: false,
      error: 'invalid',
      field,
      ...(option === null ? {} : { option }),
      reason,
    });
  });

  it('тексты очищаются: пробелы по краям, переводы строк в вариантах', async () => {
    const id = await created({
      question: '  Какую книгу\r\nчитать?  ',
      options: [' Сира\n', 'Рияд\tас-салихин'],
    });
    const poll = await service.teamGet(as('teacher'), id);
    expect(poll?.question).toBe('Какую книгу\nчитать?');
    expect(poll?.options.map((o) => o.text)).toEqual(['Сира', 'Рияд ас-салихин']);
  });

  it('срок: не в прошлом и не дальше года; конец выбранного дня по времени сайта', async () => {
    expect(
      await service.create(as('teacher'), input({ closesOn: inDays(-1) }), { publish: false }),
    ).toMatchObject({ field: 'closesOn', reason: 'past' });
    expect(
      await service.create(as('teacher'), input({ closesOn: inDays(367) }), { publish: false }),
    ).toMatchObject({ field: 'closesOn', reason: 'too_far' });
    expect(
      await service.create(as('teacher'), input({ closesOn: '2026-02-30' }), { publish: false }),
    ).toMatchObject({ field: 'closesOn', reason: 'bad_date' });

    const id = await created({ closesOn: today() });
    const poll = await service.teamGet(as('teacher'), id);
    expect(poll?.closesOn).toBe(today());
    // открыт весь выбранный день: до полуночи следующего по Москве
    expect(dateIn(ZONE, new Date(poll!.closesAt!.getTime() - 1))).toBe(today());
    expect(dateIn(ZONE, poll!.closesAt!)).toBe(inDays(1));
  });

  it('урок или плейлист — только существующий', async () => {
    const r = await service.create(
      as('teacher'),
      input({ place: { kind: 'lesson', id: '0193d6f0-1111-7000-8000-00000000000a' } }),
      { publish: false },
    );
    expect(r).toMatchObject({ field: 'place', reason: 'not_found' });
    const l = await lesson('draft');
    const id = await created({ place: { kind: 'lesson', id: l.id } });
    expect((await service.teamGet(as('teacher'), id))?.place).toMatchObject({
      kind: 'lesson',
      id: l.id,
    });
  });

  it('урок в корзине: правка опроса его не отвязывает, новый опрос к нему не привязать', async () => {
    const l = await lesson('draft');
    const place = { kind: 'lesson', id: l.id } as const;
    const id = await created({ place });
    await db
      .update(schema.contentItems)
      .set({ deletedAt: new Date() })
      .where(eq(schema.contentItems.id, l.id));
    expect((await service.teamGet(as('teacher'), id))?.place).toMatchObject({
      ...place,
      trashed: true,
    });
    expect(
      await service.update(as('teacher'), id, input({ question: 'Исправлено?', place })),
    ).toEqual({ ok: true });
    expect((await service.teamGet(as('teacher'), id))?.place).toMatchObject(place);
    expect(await service.create(as('teacher'), input({ place }), { publish: false })).toMatchObject(
      { field: 'place', reason: 'not_found' },
    );
  });

  it('черновик правится целиком; опубликованный — нет', async () => {
    const id = await created();
    expect(
      await service.update(as('assistant'), id, input({ options: ['Да', 'Нет'], multiple: true })),
    ).toEqual({ ok: true });
    const poll = await service.teamGet(as('teacher'), id);
    expect(poll?.options.map((o) => o.text)).toEqual(['Да', 'Нет']);
    expect(poll?.multiple).toBe(true);

    await service.publish(as('teacher'), id, await version(id));
    expect(await service.update(as('teacher'), id, input())).toEqual({
      ok: false,
      error: 'published',
    });
  });

  it('публикация с прошедшим сроком не проходит (по часам базы)', async () => {
    const id = await created({ closesOn: today() });
    await db.execute(
      sql`UPDATE polls SET closes_at = now() - interval '1 minute' WHERE id = ${id}::uuid`,
    );
    expect(await service.publish(as('teacher'), id, await version(id))).toEqual({
      ok: false,
      error: 'closes_past',
    });
  });
});

describe('голосование', () => {
  it('гость видит вопрос и варианты, но не итоги открытого опроса', async () => {
    const id = await published();
    const poll = await service.get(null, id);
    expect(poll?.question).toBe(input().question);
    expect(poll?.open).toBe(true);
    expect(poll?.results).toBe(false);
    expect(poll?.mine).toBeNull();
    expect(poll?.options.every((o) => o.votes === null)).toBe(true);
  });

  it('черновик слушателю не виден', async () => {
    const id = await created();
    expect(await service.get(as('listener'), id)).toBeNull();
    expect(await service.vote(as('listener'), id, [(await optionIds(id))[0]!])).toEqual({
      ok: false,
      error: 'not_found',
    });
  });

  it('голосуют все вошедшие; после голоса видны итоги и свой выбор', async () => {
    const id = await published();
    const [a, b] = await optionIds(id);
    for (const role of SIGNED_IN) {
      const r = await service.vote(as(role), id, [role === 'listener' ? b! : a!]);
      expect([role, r.ok]).toEqual([role, true]);
    }
    const poll = await service.get(as('listener'), id);
    expect(poll?.voters).toBe(SIGNED_IN.length);
    expect(poll?.results).toBe(true);
    expect(poll?.mine).toEqual([b]);
    expect(poll?.options.map((o) => o.votes)).toEqual([SIGNED_IN.length - 1, 1, 0]);
  });

  it('гостю голосовать нельзя', async () => {
    const id = await published();
    expect(await service.vote(null, id, [(await optionIds(id))[0]!])).toEqual({
      ok: false,
      error: 'forbidden',
    });
  });

  it('ответ можно изменить; голос остаётся один', async () => {
    const id = await published();
    const [a, b] = await optionIds(id);
    await service.vote(as('listener'), id, [a!]);
    const r = await service.vote(as('listener'), id, [b!]);
    expect(r.ok && r.poll.mine).toEqual([b]);
    expect(r.ok && r.poll.voters).toBe(1);
    expect(r.ok && r.poll.options.map((o) => o.votes)).toEqual([0, 1, 0]);
  });

  it('выбор: варианты этого опроса, без повторов, в обычном опросе — один', async () => {
    const id = await published();
    const other = await published();
    const [a, b] = await optionIds(id);
    for (const choice of [[], [a!, a!], [a!, b!], [(await optionIds(other))[0]!], ['nope']]) {
      expect(await service.vote(as('listener'), id, choice)).toEqual({
        ok: false,
        error: 'bad_choice',
      });
    }
    const many = await published({ multiple: true });
    const [x, , z] = await optionIds(many);
    const r = await service.vote(as('listener'), many, [x!, z!]);
    expect(r.ok && r.poll.mine?.toSorted()).toEqual([x!, z!].toSorted());
  });

  it('завершённый опрос: голосовать нельзя, итоги видны всем', async () => {
    const id = await published();
    const [a] = await optionIds(id);
    await service.vote(as('editor'), id, [a!]);
    expect(await service.close(as('teacher'), id)).toEqual({ ok: true });
    expect(await service.vote(as('listener'), id, [a!])).toEqual({ ok: false, error: 'closed' });
    const guest = await service.get(null, id);
    expect(guest?.open).toBe(false);
    expect(guest?.results).toBe(true);
    expect(guest?.options[0]?.votes).toBe(1);

    // у соседа страница открыта с тех пор, как опрос ещё шёл: он менял срок, а не открывал заново
    expect(await service.reopen(as('editor'), id, null, true)).toEqual({
      ok: false,
      error: 'changed',
    });
    expect((await service.get(null, id))?.open).toBe(false);
    expect(await service.reopen(as('teacher'), id, null, false)).toEqual({ ok: true });
    expect((await service.vote(as('listener'), id, [a!])).ok).toBe(true);
  });

  it('модуль «Опросы» выключен — слушатель опросов не видит и не голосует', async () => {
    const id = await published();
    await db.insert(schema.featureFlags).values({ key: 'polls', enabled: false });
    expect(await service.get(null, id)).toBeNull();
    expect(await service.open(null)).toEqual([]);
    expect(await service.vote(as('listener'), id, [(await optionIds(id))[0]!])).toEqual({
      ok: false,
      error: 'module_off',
    });
    // кабинет работает: опросы можно готовить заранее
    expect(await service.teamGet(as('teacher'), id)).not.toBeNull();
  });

  it('частые голоса одного человека — пауза', async () => {
    const id = await published();
    const [a, b] = await optionIds(id);
    for (let i = 0; i < VOTE_LIMIT.max; i++) {
      expect((await service.vote(as('listener'), id, [i % 2 ? a! : b!])).ok).toBe(true);
    }
    expect(await service.vote(as('listener'), id, [a!])).toMatchObject({
      ok: false,
      error: 'too_many',
    });
    clock = new Date(clock.getTime() + VOTE_LIMIT.windowMs + 1);
    expect((await service.vote(as('listener'), id, [a!])).ok).toBe(true);
  });

  it('id в другом регистре — тот же опрос и тот же голос, а не новый', async () => {
    const id = await published();
    const [a, b] = await optionIds(id);
    expect((await service.vote(as('listener'), id, [a!])).ok).toBe(true);
    const upper = id.toUpperCase();
    const r = await service.vote(as('listener'), upper, [b!.toUpperCase()]);
    expect(r.ok).toBe(true);
    if (r.ok) expect([r.poll.id, r.poll.voters, r.poll.mine]).toEqual([id, 1, [b]]);
    const { rows } = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM poll_votes WHERE poll_id = ${id}::uuid`,
    );
    expect(Number(rows[0]!.n)).toBe(1);
    expect((await service.get(as('listener'), upper))?.mine).toEqual([b]);
    expect((await service.teamGet(as('teacher'), upper))?.id).toBe(id);
  });

  it('частые неверные запросы тоже упираются в паузу', async () => {
    const id = await published();
    const stranger = '00000000-0000-4000-8000-000000000001';
    for (let i = 0; i < VOTE_LIMIT.max; i++) {
      expect(await service.vote(as('listener'), id, [stranger])).toEqual({
        ok: false,
        error: 'bad_choice',
      });
    }
    expect(await service.vote(as('listener'), id, [stranger])).toMatchObject({
      ok: false,
      error: 'too_many',
    });
  });

  it('с голосами опрос не снять с публикации; без голосов — можно', async () => {
    const empty = await published();
    expect(await service.unpublish(as('teacher'), empty)).toEqual({ ok: true });
    const id = await published();
    await service.vote(as('listener'), id, [(await optionIds(id))[0]!]);
    expect(await service.unpublish(as('teacher'), id)).toEqual({ ok: false, error: 'has_votes' });
  });
});

describe('кто как голосовал, не узнать', () => {
  it('в базе нет id голосующего, а метка своя в каждом опросе', async () => {
    const a = await published();
    const b = await published();
    const me = as('listener');
    await service.vote(me, a, [(await optionIds(a))[0]!]);
    await service.vote(me, b, [(await optionIds(b))[0]!]);
    const { rows } = await db.execute<{ row: string }>(
      sql`SELECT row_to_json(v)::text AS row FROM poll_votes v`,
    );
    expect(rows).toHaveLength(2);
    for (const { row } of rows) expect(row).not.toContain(me.userId);
    expect(new Set(rows.map((r) => JSON.parse(r.row).voter)).size).toBe(2);
    expect(voterKey(SECRET, a, me.userId)).not.toBe(voterKey(SECRET, b, me.userId));
    expect(voterKey(SECRET, a, me.userId)).not.toBe(voterKey(SECRET, a, as('editor').userId));
    expect(voterKey(SECRET, a, me.userId)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('итоги для команды — только числа, без голосующих', async () => {
    const id = await published();
    await service.vote(as('listener'), id, [(await optionIds(id))[1]!]);
    const poll = await service.teamGet(as('teacher'), id);
    expect(poll?.options.map((o) => o.votes)).toEqual([0, 1, 0]);
    const text = JSON.stringify(poll);
    expect(text).not.toContain(as('listener').userId);
    expect(text).not.toContain(voterKey(SECRET, id, as('listener').userId));
  });

  it('сбой базы не уносит в журнал метку и id голосующего', async () => {
    const id = await published();
    const broken = createPolls({
      db: new Proxy(db, {
        get(target, key, receiver) {
          if (key === 'transaction' || key === 'select' || key === 'execute') {
            return () => {
              throw new Error(
                `query failed params: ${voterKey(SECRET, id, as('listener').userId)}`,
              );
            };
          }
          return Reflect.get(target, key, receiver);
        },
      }),
      authSecret: SECRET,
    });
    let caught: unknown;
    try {
      await broken.vote(as('listener'), id, [(await optionIds(id))[0]!]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ServiceFailure);
    const printed = inspect(caught);
    expect(printed).not.toContain(voterKey(SECRET, id, as('listener').userId));
    expect(printed).not.toContain(as('listener').userId);
  });
});

describe('где виден опрос', () => {
  it('открытые — сверху, новые первыми; завершённые и черновики — нет', async () => {
    const first = await published();
    const second = await published();
    const closed = await published();
    await service.close(as('teacher'), closed);
    await created();
    expect((await service.open(null)).map((p) => p.id)).toEqual([second, first]);
  });

  it('у урока — его опросы; ссылка на урок — только на опубликованный', async () => {
    const live = await lesson('published', 'live-lesson');
    const draft = await lesson('draft', 'draft-lesson');
    const a = await published({ place: { kind: 'lesson', id: live.id } });
    const b = await published({ place: { kind: 'lesson', id: draft.id } });
    expect(
      (await service.attached(null, { kind: 'lesson', id: live.id })).map((p) => p.id),
    ).toEqual([a]);
    expect((await service.get(null, a))?.place).toMatchObject({ kind: 'lesson', slug: live.slug });
    expect((await service.get(null, b))?.place).toBeNull();
  });

  it('в кабинете у урока — все его опросы, и черновики, и завершённые', async () => {
    const mine = await lesson('draft', 'team-lesson');
    const other = await lesson('published', 'other-lesson');
    const draft = await created({ place: { kind: 'lesson', id: mine.id } });
    const open = await published({ place: { kind: 'lesson', id: mine.id } });
    const closed = await published({ place: { kind: 'lesson', id: mine.id } });
    await service.close(as('teacher'), closed);
    await published({ place: { kind: 'lesson', id: other.id } });
    await published();
    const found = await service.teamAttached(as('assistant'), { kind: 'lesson', id: mine.id });
    expect(found?.items.map((r) => [r.id, r.status])).toEqual([
      [draft, 'draft'],
      [open, 'open'],
      [closed, 'closed'],
    ]);
    expect(found?.total).toBe(3);
    expect(await service.teamAttached(as('teacher'), { kind: 'lesson', id: 'nope' })).toEqual({
      items: [],
      total: 0,
    });
  });

  it('в кабинете у урока: опросов больше страницы — число всех, а не страницы', async () => {
    const mine = await lesson('draft', 'many-polls');
    for (let i = 0; i < TEAM_PAGE_SIZE + 2; i++)
      await created({ place: { kind: 'lesson', id: mine.id } });
    const found = await service.teamAttached(as('teacher'), { kind: 'lesson', id: mine.id });
    expect([found?.items.length, found?.total]).toEqual([TEAM_PAGE_SIZE, TEAM_PAGE_SIZE + 2]);
  });

  it('views сохраняет порядок и пропускает лишнее', async () => {
    const a = await published();
    const b = await published();
    const draft = await created();
    const views = await service.views(null, [b, draft, a, '0193d6f0-1111-7000-8000-00000000000a']);
    expect(views.map((v) => v.id)).toEqual([b, a]);
  });
});

describe('публикуется то, что видел публикующий', () => {
  it('черновик изменили после того, как его открыли, — публикация не проходит', async () => {
    const id = await created({}, 'assistant');
    const seen = await version(id);
    await new Promise((r) => setTimeout(r, 5));
    const changed = input({ question: 'Другой вопрос?' });
    expect(await service.update(as('assistant'), id, changed)).toEqual({ ok: true });
    expect(await service.publish(as('teacher'), id, seen)).toEqual({
      ok: false,
      error: 'changed',
    });
    expect((await service.teamGet(as('teacher'), id))?.status).toBe('draft');
    expect(await service.publish(as('teacher'), id, await version(id))).toEqual({ ok: true });
  });

  it('сохранить и опубликовать — одним действием; без права публиковать черновик не меняется', async () => {
    const id = await created({}, 'assistant');
    const next = input({ question: 'Новый вопрос?' });
    expect(await service.update(as('teacher'), id, next, { publish: true })).toEqual({ ok: true });
    const poll = await service.teamGet(as('teacher'), id);
    expect([poll?.status, poll?.question]).toEqual(['open', 'Новый вопрос?']);

    const other = await created({}, 'assistant');
    expect(
      await service.update(as('assistant'), other, input({ question: 'Ещё?' }), { publish: true }),
    ).toEqual({ ok: false, error: 'forbidden' });
    expect((await service.teamGet(as('teacher'), other))?.question).toBe(input().question);
  });
});

describe('журнал действий', () => {
  it('новый срок у открытого опроса — «срок», у завершённого — «открыт снова»', async () => {
    const id = await published();
    await service.reopen(as('teacher'), id, inDays(3), true);
    await service.close(as('teacher'), id);
    await service.reopen(as('teacher'), id, null, false);
    const log = await db
      .select({ action: schema.auditLog.action })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.entityId, id))
      .orderBy(schema.auditLog.id);
    expect(log.map((l) => l.action)).toEqual([
      'poll.create',
      'poll.publish',
      'poll.deadline',
      'poll.close',
      'poll.reopen',
    ]);
  });

  it('действия команды пишутся в журнал; голоса — нет', async () => {
    const id = await published();
    await service.vote(as('listener'), id, [(await optionIds(id))[0]!]);
    await service.close(as('teacher'), id);
    const log = await db
      .select({ action: schema.auditLog.action, actorId: schema.auditLog.actorId })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.entityId, id));
    expect(log.map((l) => l.action).toSorted()).toEqual(
      ['poll.close', 'poll.create', 'poll.publish'].toSorted(),
    );
    expect(log.every((l) => l.actorId === as('teacher').userId)).toBe(true);
  });
});

describe('повтор и одновременная работа (ADR 0022)', () => {
  const key = randomUUID();

  it('повтор с тем же ключом не создаёт второй опрос; другой текст — «уже сохранён»', async () => {
    const first = await service.create(as('teacher'), input(), { publish: true, key });
    expect(first).toEqual({ ok: true, id: key });
    expect(await service.create(as('teacher'), input(), { publish: true, key })).toEqual(first);
    const saved = { ok: false, error: 'already_saved', id: key, published: true, same: false };
    expect(
      await service.create(as('teacher'), input({ question: 'Другой?' }), { publish: true, key }),
    ).toEqual(saved);
    // тот же текст, но теперь черновиком — это уже не повтор
    expect(await service.create(as('teacher'), input(), { publish: false, key })).toEqual({
      ...saved,
      same: true,
    });
    expect(await db.$count(schema.polls)).toBe(1);
  });

  it('чужой ключ ничего не рассказывает о чужом опросе', async () => {
    await service.create(as('teacher'), input(), { publish: false, key });
    expect(await service.create(as('editor'), input(), { publish: false, key })).toEqual({
      ok: false,
      error: 'key_taken',
    });
  });

  it('два одинаковых запроса разом — один опрос', async () => {
    const both = await Promise.all(
      [1, 2].map(() => service.create(as('teacher'), input(), { publish: true, key })),
    );
    expect(both).toEqual([
      { ok: true, id: key },
      { ok: true, id: key },
    ]);
  });

  it('чужую правку черновика форма не затирает; повтор своей — не ошибка', async () => {
    const id = await created();
    const seen = await version(id);
    const mine = input({ question: 'Моя правка?' });
    expect(await service.update(as('editor'), id, mine, { seen })).toEqual({ ok: true });
    expect(await service.update(as('editor'), id, mine, { seen })).toEqual({ ok: true });
    expect(
      await service.update(as('teacher'), id, input({ question: 'Чужая?' }), { seen }),
    ).toEqual({ ok: false, error: 'changed' });
    expect((await service.teamGet(as('teacher'), id))!.question).toBe('Моя правка?');
    // опубликовали, а ответ потерялся: повтор — успех
    const now = await version(id);
    const publish = { publish: true, seen: now };
    expect(await service.update(as('teacher'), id, mine, publish)).toEqual({ ok: true });
    expect(await service.update(as('teacher'), id, mine, publish)).toEqual({ ok: true });
    expect(await service.update(as('teacher'), id, input(), publish)).toEqual({
      ok: false,
      error: 'published',
    });
  });

  it('много правок черновиков разом не ждут друг друга из-за соединений с базой', async () => {
    const ids = await Promise.all(Array.from({ length: 12 }, () => created()));
    const start = Date.now();
    const all = await Promise.all(
      ids.map((id) => service.update(as('teacher'), id, input({ closesOn: inDays(3) }))),
    );
    expect(all.every((r) => r.ok)).toBe(true);
    expect(Date.now() - start).toBeLessThan(5000);
  }, 20_000);

  it('удаление опроса во время голосования не заканчивается ошибкой', async () => {
    const voters = await Promise.all(Array.from({ length: 6 }, () => person('listener')));
    for (let round = 0; round < 8; round += 1) {
      const id = await published();
      const [option] = await optionIds(id);
      const done = await Promise.all([
        ...voters.map((v) => service.vote(v, id, [option!])),
        service.remove(as('teacher'), id),
      ]);
      expect(done.at(-1)).toMatchObject({ ok: true });
    }
  }, 20_000);
});

describe('место опроса', () => {
  it('урок в скрытом разделе слушателю не показываем: ссылка вела бы на «не найдено»', async () => {
    const [section] = await db
      .insert(schema.sections)
      .values({
        key: 'poll-hidden',
        kind: 'playlists',
        navKey: 'lectures',
        label: { ru: 'Скрытый' },
        position: 900,
        visible: false,
      })
      .returning();
    const item = await lesson('published', 'l-hidden');
    const id = await published({ place: { kind: 'lesson', id: item.id } });
    expect((await service.get(null, id))!.place).toMatchObject({ slug: 'l-hidden' });
    await db
      .update(schema.contentItems)
      .set({ sectionId: section!.id })
      .where(eq(schema.contentItems.id, item.id));
    expect((await service.get(null, id))!.place).toBeNull();
    // команда своё место видит
    expect((await service.teamGet(as('teacher'), id))!.place).toMatchObject({ slug: 'l-hidden' });
  });

  it('нулевой символ в поиске места не роняет его', async () => {
    await lesson('published', 'l-null');
    expect((await searchPlaces(db, 'Урок\0')).length).toBeGreaterThan(0);
  });
});
