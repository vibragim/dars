import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../src/client';
import {
  answers,
  questionAuthorLinks,
  questionNotifications,
  questions,
  questionTopics,
  users,
} from '../src/schema';
import { startTestDb } from './setup-db';

/**
 * Правила вопросов и ответов в самой базе (ADR 0018): даже ошибка в коде сайта
 * не даст записать ответ не преподавателю, сменить номер ответа или показать
 * автору чужой вопрос.
 */

let db: Database;
let stop: () => Promise<void>;
let teacher: string;
let editor: string;

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  teacher = await createUser('teacher');
  editor = await createUser('editor');
});
afterAll(async () => stop?.());

type PgError = { code?: string | undefined; message: string };

/** Ошибка Postgres: у запроса Drizzle — в cause, у запроса драйвера — сама ошибка. */
async function pgError(promise: Promise<unknown>): Promise<PgError> {
  try {
    await promise;
  } catch (error) {
    const e = error as PgError & { cause?: PgError };
    return e.cause ?? { code: e.code, message: e.message };
  }
  throw new Error('expected a database error');
}

async function createUser(role: 'teacher' | 'editor' | 'listener'): Promise<string> {
  const [row] = await db.insert(users).values({ role }).returning({ id: users.id });
  return row!.id;
}

const LOOKUP = 'a'.repeat(43);
const BODY = 'Можно ли читать Коран без омовения?';

async function ask(body = BODY, lookup = LOOKUP): Promise<string> {
  const [row] = await db
    .insert(questions)
    .values({ body, authorLookup: lookup })
    .returning({ id: questions.id });
  return row!.id;
}

async function answer(visibility: 'public' | 'private', by = teacher) {
  const [row] = await db
    .insert(answers)
    .values({
      visibility,
      questionText: BODY,
      body: 'Ответ преподавателя.',
      verifiedBy: by,
      verifiedAt: new Date(),
    })
    .returning();
  return row!;
}

async function link(questionId: string, answerId: string | null) {
  await db
    .update(questions)
    .set({ answerId, status: answerId ? 'answered' : 'new' })
    .where(eq(questions.id, questionId));
}

describe('ответы', () => {
  it('пишет только действующий преподаватель', async () => {
    const e = await pgError(answer('public', editor));
    expect(e.code).toBe('23514');
    expect(e.message).toMatch(/only a teacher/);

    const former = await createUser('teacher');
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, former));
    expect((await pgError(answer('private', former))).message).toMatch(/only a teacher/);
  });

  it('у публичного ответа номер и дата публикации от базы; у личного их нет', async () => {
    const a = await answer('public');
    const b = await answer('public');
    const p = await answer('private');
    expect(a.number).toBeGreaterThan(0);
    expect(b.number).toBe(a.number! + 1);
    expect(a.publishedAt).toBeInstanceOf(Date);
    expect(p.number).toBeNull();
    expect(p.publishedAt).toBeNull();
  });

  it('свой номер и свою дату публикации поставить нельзя', async () => {
    const e = await pgError(
      db.insert(answers).values({
        number: 999,
        visibility: 'public',
        questionText: BODY,
        body: 'Ответ.',
        verifiedBy: teacher,
        verifiedAt: new Date(),
      }),
    );
    expect(e.message).toMatch(/assigned by the database/);

    const [row] = await db
      .insert(answers)
      .values({
        visibility: 'public',
        questionText: BODY,
        body: 'Ответ.',
        verifiedBy: teacher,
        verifiedAt: new Date(),
        publishedAt: new Date('2020-01-01T00:00:00Z'),
      })
      .returning();
    expect(row!.publishedAt!.getFullYear()).toBeGreaterThan(2020);
  });

  it('номер не меняется; снятый с публикации ответ сохраняет номер и дату', async () => {
    const a = await answer('public');
    const changeNumber = db
      .update(answers)
      .set({ number: a.number! + 1000, verifiedAt: new Date() })
      .where(eq(answers.id, a.id));
    expect((await pgError(changeNumber)).message).toMatch(/never changes/);

    const [hidden] = await db
      .update(answers)
      .set({ visibility: 'private', verifiedBy: teacher, verifiedAt: new Date() })
      .where(eq(answers.id, a.id))
      .returning();
    expect(hidden!.number).toBe(a.number);
    expect(hidden!.publishedAt).toEqual(a.publishedAt);

    const [again] = await db
      .update(answers)
      .set({ visibility: 'public', verifiedBy: teacher, verifiedAt: new Date() })
      .where(eq(answers.id, a.id))
      .returning();
    expect(again!.number).toBe(a.number);
    expect(again!.publishedAt).toEqual(a.publishedAt);
  });

  it('личный ответ при публикации получает следующий номер', async () => {
    const p = await answer('private');
    const before = await answer('public');
    const [published] = await db
      .update(answers)
      .set({ visibility: 'public', verifiedAt: new Date() })
      .where(eq(answers.id, p.id))
      .returning();
    expect(published!.number).toBe(before.number! + 1);
    expect(published!.publishedAt).toBeInstanceOf(Date);
  });

  it('каждое изменение подтверждается заново, и только преподавателем', async () => {
    const a = await answer('public');
    const silent = db.update(answers).set({ body: 'Другой ответ.' }).where(eq(answers.id, a.id));
    expect((await pgError(silent)).message).toMatch(/verified again/);

    const byEditor = db
      .update(answers)
      .set({ body: 'Другой ответ.', verifiedBy: editor, verifiedAt: new Date() })
      .where(eq(answers.id, a.id));
    expect((await pgError(byEditor)).message).toMatch(/only a teacher/);
  });

  it('удаление темы снимает её с ответов, не требуя нового подтверждения', async () => {
    const [topic] = await db
      .insert(questionTopics)
      .values({ title: { ru: 'Намаз' } })
      .returning({ id: questionTopics.id });
    const [row] = await db
      .insert(answers)
      .values({
        visibility: 'public',
        questionText: BODY,
        body: 'Ответ.',
        topicId: topic!.id,
        verifiedBy: teacher,
        verifiedAt: new Date(),
      })
      .returning({ id: answers.id });
    await db.delete(questionTopics).where(eq(questionTopics.id, topic!.id));
    const [after] = await db.select().from(answers).where(eq(answers.id, row!.id));
    expect(after!.topicId).toBeNull();
  });

  it('пустой или необрезанный текст не сохраняется', async () => {
    for (const values of [
      { questionText: '   ', body: 'Ответ.' },
      { questionText: BODY, body: ' \n ' },
      { questionText: BODY, body: 'я'.repeat(20_001) },
      { questionText: ` ${BODY}`, body: 'Ответ.' },
      { questionText: BODY, body: 'Ответ.\n' },
    ]) {
      const e = await pgError(
        db.insert(answers).values({
          visibility: 'private',
          ...values,
          verifiedBy: teacher,
          verifiedAt: new Date(),
        }),
      );
      expect(e.code).toBe('23514');
    }
  });

  it('поисковые поля нормализованы: регистр, ё, палочка', async () => {
    const [row] = await db
      .insert(answers)
      .values({
        visibility: 'public',
        questionText: 'Ёлка и ДIога?',
        body: 'Ответ.',
        verifiedBy: teacher,
        verifiedAt: new Date(),
      })
      .returning({ questionSearch: answers.questionSearch, searchText: answers.searchText });
    expect(row!.questionSearch).toBe('елка и дӏога?');
    expect(row!.searchText).toBe('елка и дӏога? ответ.');
  });
});

describe('вопросы', () => {
  it('id случайный (v4), время — с точностью до часа', async () => {
    const id = await ask();
    const [row] = await db.select().from(questions).where(eq(questions.id, id));
    expect(id[14]).toBe('4');
    expect(row!.createdAt.getUTCMinutes()).toBe(0);
    expect(row!.createdAt.getUTCSeconds()).toBe(0);
    expect(row!.createdAt.getUTCMilliseconds()).toBe(0);
    expect(row!.status).toBe('new');
  });

  it('точное время записать нельзя', async () => {
    const e = await pgError(
      db.insert(questions).values({
        body: BODY,
        authorLookup: LOOKUP,
        createdAt: new Date('2026-12-24T10:17:00Z'),
      }),
    );
    expect(e.message).toMatch(/questions_created_hour/);
  });

  it('текст обрезан по краям и длиной от 15 до 2000 символов', async () => {
    expect((await pgError(ask('   Коротко?     '))).message).toMatch(/questions_body/);
    expect((await pgError(ask(`${BODY}\n`))).message).toMatch(/questions_body/);
    expect((await pgError(ask('я'.repeat(14)))).message).toMatch(/questions_body/);
    expect((await pgError(ask('я'.repeat(2001)))).message).toMatch(/questions_body/);
    await ask('я'.repeat(15));
    await ask('я'.repeat(2000));
  });

  it('метка автора — только вид HMAC, а не id или email', async () => {
    for (const lookup of [teacher, 'user@example.com', 'a'.repeat(42), `${'a'.repeat(42)}=`]) {
      expect((await pgError(ask(BODY, lookup))).message).toMatch(/questions_author_lookup/);
    }
  });

  it('текст, метка автора и время вопроса не меняются', async () => {
    const id = await ask();
    for (const set of [
      { body: `${BODY} (изменено)` },
      { authorLookup: 'b'.repeat(43) },
      { createdAt: new Date('2020-01-01T00:00:00Z') },
    ]) {
      const e = await pgError(db.update(questions).set(set).where(eq(questions.id, id)));
      expect(e.message).toMatch(/never change/);
    }
  });

  it('«отвечен» ровно тогда, когда есть ответ', async () => {
    const id = await ask();
    const a = await answer('public');
    for (const set of [{ status: 'answered' as const }, { answerId: a.id }]) {
      const e = await pgError(db.update(questions).set(set).where(eq(questions.id, id)));
      expect(e.message).toMatch(/questions_answered/);
    }
    await link(id, a.id);
    await link(id, null);
  });

  it('личный ответ принадлежит одному вопросу; публичный — сколько угодно', async () => {
    const p = await answer('private');
    const [q1, q2, q3] = [await ask(), await ask(), await ask()];
    await link(q1, p.id);
    expect((await pgError(link(q2, p.id))).message).toMatch(/private answer belongs to one/);

    // повторная запись того же вопроса — не второй вопрос
    await db.update(questions).set({ status: 'answered' }).where(eq(questions.id, q1));

    const pub = await answer('public');
    await link(q2, pub.id);
    await link(q3, pub.id);

    // снятый с публикации ответ уже был у всех на виду: связи сохраняются и добавляются
    await db
      .update(answers)
      .set({ visibility: 'private', verifiedAt: new Date() })
      .where(eq(answers.id, pub.id));
    await link(await ask(), pub.id);
  });

  it('два одновременных связывания с личным ответом: второе ждёт первое и отклоняется', async () => {
    const p = await answer('private');
    const [q1, q2] = [await ask(), await ask()];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = db.transaction(async (tx) => {
      await tx
        .update(questions)
        .set({ answerId: p.id, status: 'answered' })
        .where(eq(questions.id, q1));
      await gate; // первая транзакция держит ответ, пока не отпустим
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const second = pgError(link(q2, p.id));
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await first;
    expect((await second).message).toMatch(/private answer belongs to one/);
  });

  it('при REPEATABLE READ второе связывание не проходит по старому снимку', async () => {
    const p = await answer('private');
    const [q1, q2] = [await ask(), await ask()];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = db.transaction(async (tx) => {
      await tx
        .update(questions)
        .set({ answerId: p.id, status: 'answered' })
        .where(eq(questions.id, q1));
      await gate;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const second = pgError(
      db.transaction(
        async (tx) => {
          // снимок берётся здесь, до того как первая транзакция зафиксирована
          await tx.execute(sql`SELECT 1`);
          await tx
            .update(questions)
            .set({ answerId: p.id, status: 'answered' })
            .where(eq(questions.id, q2));
        },
        { isolationLevel: 'repeatable read' },
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await first;
    expect((await second).code).toBe('40001');
    const linked = await db.$count(questions, eq(questions.answerId, p.id));
    expect(linked).toBe(1);
  });

  it('ответ, на который ссылается вопрос, не удаляется', async () => {
    const a = await answer('public');
    await link(await ask(), a.id);
    expect((await pgError(db.delete(answers).where(eq(answers.id, a.id)))).code).toBe('23503');
  });
});

describe('связь «вопрос → автор» и очередь писем', () => {
  const sealed = `q1.${'A'.repeat(43)}.${'B'.repeat(16)}.${'C'.repeat(22)}.${'D'.repeat(48)}`;

  it('конверт только своего вида и не меняется', async () => {
    const id = await ask();
    for (const value of [teacher, 'plain text', sealed.replace('q1', 'v1')]) {
      const e = await pgError(
        db.insert(questionAuthorLinks).values({ questionId: id, sealed: value }),
      );
      expect(e.message).toMatch(/question_author_links_sealed/);
    }
    await db.insert(questionAuthorLinks).values({ questionId: id, sealed });
    const e = await pgError(
      db
        .update(questionAuthorLinks)
        .set({ sealed: sealed.replace('D', 'E') })
        .where(eq(questionAuthorLinks.questionId, id)),
    );
    expect(e.message).toMatch(/never changes/);
    await db.delete(questionAuthorLinks).where(eq(questionAuthorLinks.questionId, id));
  });

  it('удаление вопроса удаляет конверт и письмо в очереди', async () => {
    const id = await ask();
    await db.insert(questionAuthorLinks).values({ questionId: id, sealed });
    await db.insert(questionNotifications).values({ questionId: id });
    await db.delete(questions).where(eq(questions.id, id));
    const { rows } = await db.execute<{ n: string }>(sql`
      SELECT (SELECT count(*) FROM question_author_links WHERE question_id = ${id})
           + (SELECT count(*) FROM question_notifications WHERE question_id = ${id}) AS n`);
    expect(Number(rows[0]!.n)).toBe(0);
  });

  it('до решения пачки у письма нет ни повторов, ни захвата обработчиком', async () => {
    const id = await ask();
    for (const values of [
      { attempts: 1 },
      { leaseUntil: new Date() },
      { attempts: 2, leaseUntil: new Date() },
    ]) {
      const e = await pgError(
        db.insert(questionNotifications).values({ questionId: id, ...values }),
      );
      expect([values, e.code, e.message]).toEqual([
        values,
        '23514',
        expect.stringMatching(/question_notifications_released/),
      ]);
    }
    // после решения пачки — можно
    await db.insert(questionNotifications).values({
      questionId: id,
      attempts: 1,
      releasedAt: new Date(),
      leaseUntil: new Date(),
    });
    await db.delete(questions).where(eq(questions.id, id));
  });

  it('в таблицах вопросов нет столбцов с id пользователя, кроме подписи преподавателя', async () => {
    const rows = await db.execute<{ table_name: string; column_name: string }>(sql`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_name IN ('questions', 'question_author_links', 'question_notifications', 'answers', 'question_topics')
        AND (column_name LIKE '%user%' OR column_name LIKE '%author%' OR column_name LIKE '%email%'
             OR column_name LIKE '%_by')
      ORDER BY table_name, column_name`);
    expect(rows.rows.map((r) => `${r.table_name}.${r.column_name}`)).toEqual([
      'answers.verified_by',
      'questions.author_lookup',
    ]);
  });
});

describe('приём вопросов', () => {
  it('старого флага questions_intake больше нет: приём — настройка questions.intake', async () => {
    const { rows } = await db.execute<{ n: string }>(
      sql`SELECT count(*) AS n FROM feature_flags WHERE key = 'questions_intake'`,
    );
    expect(Number(rows[0]!.n)).toBe(0);
  });
});
