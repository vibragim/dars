/**
 * В открытом коде не должно быть названий, ссылок и каналов конкретного лектора: ни в
 * программе, ни в тестах, ни в документах. Профиль настоящего сайта git не видит (ADR 0035),
 * поэтому проверка ищет имена только там, где этот профиль лежит: на компьютере разработчика.
 * Слова берутся из самих профилей (кроме общих: demo и start), поэтому новый профиль
 * проверяется автоматически. Запуск: pnpm check:brand
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

/** Профили без лектора: пример и начальный для новой установки. */
const NEUTRAL = ['demo', 'start'];

const normalize = (text) => text.toLowerCase().normalize('NFC');

const keys = readdirSync('profiles', { withFileTypes: true })
  .filter((e) => e.isDirectory() && !NEUTRAL.includes(e.name))
  .map((e) => e.name);

const words = new Set();
for (const key of keys) {
  const profile = JSON.parse(readFileSync(`profiles/${key}/profile.json`, 'utf8'));
  words.add(normalize(key));
  // Название из одного слова («Лекции») — обычное слово, по нему искать нельзя.
  for (const name of Object.values(profile.name)) {
    if (/\S\s+\S/.test(name)) words.add(normalize(name));
  }
  for (const url of Object.values(profile.social ?? {})) {
    // Имя канала: часть с @, иначе первая часть адреса; youtube.com/channel/<id> — вторая.
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    const handle = (
      parts.find((p) => p.startsWith('@')) ??
      parts.find((p) => !['channel', 'c', 'user', 's'].includes(p))
    )?.replace(/^@/, '');
    if (handle) words.add(normalize(handle));
  }
}

const escape = (word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const patterns = [...words].map((word) => [
  word,
  new RegExp(`(?<![\\p{L}\\p{N}])${escape(word)}(?![\\p{L}\\p{N}])`, 'u'),
]);

const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  .toString()
  .split('\0')
  .filter((f) => f && existsSync(f));

const found = [];
for (const file of files) {
  const lines = normalize(readFileSync(file, 'utf8')).split('\n');
  lines.forEach((line, i) => {
    for (const [word, pattern] of patterns) {
      if (!pattern.test(line)) continue;
      found.push(`${file}:${i + 1}: «${word}»`);
    }
  });
}

if (found.length > 0) {
  console.error(
    `Имя конкретного лектора в общем коде. Перенесите в profiles/:\n${found.join('\n')}`,
  );
  process.exit(1);
}
console.warn(
  keys.length > 0
    ? `check:brand: ${files.length} файлов, имён лекторов нет (профили: ${keys.join(', ')})`
    : 'check:brand: профилей настоящих сайтов рядом нет, сравнивать не с чем',
);
