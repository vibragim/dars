import { eq } from 'drizzle-orm';
import { schema, type Database } from '@it/db';

/** Модули сайта (feature_flags), которые включает и выключает конструктор. */
export type ModuleKey = 'questions' | 'polls' | 'quizzes' | 'news' | 'live' | 'downloads';

/** Модуль включён; флага нет — включён (как в начальных настройках). */
export async function moduleOn(db: Pick<Database, 'select'>, key: ModuleKey): Promise<boolean> {
  const [flag] = await db
    .select({ enabled: schema.featureFlags.enabled })
    .from(schema.featureFlags)
    .where(eq(schema.featureFlags.key, key));
  return flag?.enabled ?? true;
}
