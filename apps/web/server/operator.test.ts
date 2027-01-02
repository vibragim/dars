import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { consentSections, policySections } from '@/lib/privacy';
import { startTestDb } from '../test/db';
import { createOperator, type Operator } from './operator';

const VALUE = {
  name: 'Иванов Иван Иванович',
  address: 'г. Грозный, ул. Примерная, 1',
  email: 'site@example.ru',
  registry: null,
};
let db: Database;
let stop: () => Promise<void>;
let operator: Operator;
let teacher: string;

beforeAll(async () => {
  ({ db, stop } = await startTestDb());
  operator = createOperator(db);
  const [user] = await db
    .insert(schema.users)
    .values({ role: 'teacher' })
    .returning({ id: schema.users.id });
  teacher = user!.id;
});
afterAll(async () => stop?.());

describe('оператор персональных данных', () => {
  it('сначала его нет; неполные данные и пустое значение не принимаются', async () => {
    expect(await operator.get()).toBeNull();
    for (const bad of [null, {}, { ...VALUE, name: ' ' }, { ...VALUE, email: 'не почта' }]) {
      expect(await operator.save(teacher, bad)).toEqual({ ok: false, error: 'invalid' });
    }
    expect(await operator.get()).toBeNull();
  });

  it('сохраняется и правится; в журнале нет ни имени, ни адреса, ни почты', async () => {
    expect(await operator.save(teacher, VALUE)).toEqual({ ok: true });
    expect(await operator.save(teacher, { ...VALUE, registry: '77-26-000001' })).toEqual({
      ok: true,
    });
    expect(await operator.get()).toEqual({ ...VALUE, registry: '77-26-000001' });
    const log = JSON.stringify(await db.select().from(schema.auditLog));
    expect(log).toContain('site.operator.set');
    for (const secret of [VALUE.name, VALUE.address, VALUE.email])
      expect(log).not.toContain(secret);
  });

  it('в политике и в согласии названы оператор, его адрес и почта', () => {
    const site = { name: 'Школа', url: 'https://example.ru' };
    for (const build of [policySections, consentSections]) {
      const text = JSON.stringify(build(VALUE, site));
      for (const part of [VALUE.name, VALUE.address, VALUE.email, site.name]) {
        expect(text).toContain(part);
      }
    }
  });
});
