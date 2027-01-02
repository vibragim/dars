import { eq } from 'drizzle-orm';
import { schema, SETTING_SCHEMAS, type Database, type SiteSettings } from '@it/db';
import { audit } from './audit';

const { siteSettings } = schema;
const KEY = 'site.operator';

export type OperatorInfo = NonNullable<SiteSettings['site.operator']>;

/**
 * Кто отвечает за персональные данные слушателей. Хранится отдельно от
 * оформления: «вернуть сайт к прежнему виду» не должно стирать оператора и
 * закрывать регистрацию. Права (site.configure) проверяет вызывающий код.
 */
export function createOperator(db: Database) {
  async function get(): Promise<OperatorInfo | null> {
    const [row] = await db
      .select({ value: siteSettings.value })
      .from(siteSettings)
      .where(eq(siteSettings.key, KEY));
    return SETTING_SCHEMAS[KEY].safeParse(row?.value ?? null).data ?? null;
  }
  return {
    get,
    async save(
      actorId: string,
      input: unknown,
    ): Promise<{ ok: true } | { ok: false; error: 'invalid' }> {
      const parsed = SETTING_SCHEMAS[KEY].safeParse(input);
      // убрать оператора нельзя: данные уже зарегистрированных остались бы ничьими
      if (!parsed.success || !parsed.data) return { ok: false, error: 'invalid' };
      const value = parsed.data;
      await db.transaction(async (tx) => {
        await tx
          .insert(siteSettings)
          .values({ key: KEY, value })
          .onConflictDoUpdate({
            target: siteSettings.key,
            set: { value, updatedAt: new Date() },
          });
        // в журнале только сам факт: адрес и почта человека туда не пишутся
        await audit(tx, { actorId, action: 'site.operator.set', entity: 'site' });
      });
      return { ok: true };
    },
  };
}

export type Operator = ReturnType<typeof createOperator>;
