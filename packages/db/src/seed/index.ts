import { createDb } from '../client';
import { loadProfile } from './profile';
import { seed } from './seed';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');

const profile = await loadProfile(process.env.SITE_PROFILE);
const db = createDb(url, { max: 1 });
try {
  const report = await seed(db, profile);
  console.warn('seed done', { profile: profile.key, ...report });
} finally {
  await db.$client.end();
}
