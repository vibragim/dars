// Запускается внутри контейнера web, см. demo-accounts.sh.
import { and, eq } from 'drizzle-orm';
import { createDb, schema } from '@it/db';
import { createOwnerLink } from './server/auth/owner.ts';
import { hashPassword } from './server/auth/password.ts';
import { deleteUserSessions } from './server/auth/session.ts';

const { authIdentities, emailTokens, users } = schema;
const { APP_URL, DATABASE_URL, DEMO_ACCOUNT_PASSWORD: password } = process.env;
const domain = process.env.DEMO_LOGIN_DOMAIN;
if (!domain) throw new Error('Это не сервер показа: DEMO_LOGIN_DOMAIN не задан');
if (!password || password.length < 8)
  throw new Error('Пароль короче 8 символов, ничего не изменено');

const db = createDb(DATABASE_URL, { max: 1 });
const byEmail = (email) =>
  and(eq(authIdentities.provider, 'email'), eq(authIdentities.subject, email));
const admin = `admin@${domain}`;
const student = `student@${domain}`;
try {
  // Привязывает адрес к учётной записи преподавателя; её ссылка ниже гасится.
  const owner = await createOwnerLink({ db, appUrl: APP_URL, email: admin });
  if (!owner.ok) throw new Error(owner.error);
  const passwordHash = await hashPassword(password);
  await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(authIdentities).where(byEmail(student));
    if (!existing) {
      const [user] = await tx
        .insert(users)
        .values({ displayName: 'Student', role: 'listener' })
        .returning({ id: users.id });
      await tx.insert(authIdentities).values({
        userId: user.id,
        provider: 'email',
        subject: student,
        email: student,
        passwordHash,
      });
    }
    const now = new Date();
    for (const email of [admin, student]) {
      const [row] = await tx
        .update(authIdentities)
        .set({ passwordHash, emailVerifiedAt: now })
        .where(byEmail(email))
        .returning({ userId: authIdentities.userId });
      await tx.update(emailTokens).set({ usedAt: now }).where(eq(emailTokens.userId, row.userId));
      await deleteUserSessions(tx, row.userId);
    }
  });
  console.warn('Готово: входы admin и student работают');
} finally {
  await db.$client.end();
}
