/**
 * Собирает программу: код (esbuild) и файлы сайта, которые она повезёт на сервер.
 * SITE_PROFILE выбирает профиль сайта; по умолчанию start — новый сайт любого лектора.
 * Чужие профили в архив не попадают (ADR 0027).
 */
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const out = join(here, 'out');
const profile = process.env.SITE_PROFILE || 'start';
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });

const file = join(root, 'profiles', profile, 'profile.json');
if (!/^[a-z0-9-]+$/.test(profile) || !existsSync(file)) {
  throw new Error(`SITE_PROFILE: профиля «${profile}» нет`);
}
const { assets, name } = JSON.parse(readFileSync(file, 'utf8'));

// Программа со своим профилем обновляет только его сайт, поэтому и называется иначе.
const title = profile === 'start' ? 'Сайт лектора' : `Сайт ${name.ru}`;

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'site'), { recursive: true });

// На сервер едет только то, что нужно сборке сайта, и только закоммиченное или готовое к этому.
const SKIP = ['.github/', '.claude/', 'apps/installer/', 'docs/', 'CLAUDE.md', 'docker-compose'];
const own = (path, dir, name) => !path.startsWith(dir) || path.startsWith(`${dir}${name}/`);
const listed = git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0');
// Профиль настоящего сайта git не видит (ADR 0035): его файлы берём прямо из папки.
const folder = (path) =>
  existsSync(join(root, path))
    ? readdirSync(join(root, path), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    : [];
const mine = [`profiles/${profile}`, `apps/web/public/site/${assets.split('/').pop()}`];
const files = [...new Set([...listed, ...mine.flatMap(folder)])].filter(
  (path) =>
    path &&
    existsSync(join(root, path)) &&
    !SKIP.some((prefix) => path.startsWith(prefix)) &&
    !/\.test\.tsx?$/.test(path) &&
    (own(path, 'profiles/', profile) || path === 'profiles/README.md') &&
    own(path, 'apps/web/public/site/', assets.split('/').pop()),
);

// Версии сравниваются как строки, поэтому впереди дата последнего изменения.
const dirty = git('status', '--porcelain').trim() ? '-dev' : '';
const date = git('log', '-1', '--format=%cd', '--date=format-local:%Y%m%d%H%M').trim();
const version = `${date}-${git('rev-parse', '--short', 'HEAD').trim()}${dirty}`;

// Через отдельную папку и с относительными путями: так одинаково работают tar в Linux,
// macOS и Windows. Права на сценарии ставит сам сервер (deploy/site.sh).
const stage = join(out, 'stage');
for (const path of files) cpSync(join(root, path), join(stage, path));
writeFileSync(join(stage, 'VERSION'), `${version}\n`);
execFileSync('tar', ['-czf', '../site/site.tar.gz', ...readdirSync(stage)], {
  cwd: stage,
  stdio: 'inherit',
  env: { ...process.env, COPYFILE_DISABLE: '1' },
});
rmSync(stage, { recursive: true });
cpSync(join(root, 'deploy/site.sh'), join(out, 'site/site.sh'));
writeFileSync(join(out, 'site/bundle.json'), JSON.stringify({ version, profile, title }));

const common = { bundle: true, minify: false, logLevel: 'warning', absWorkingDir: here };
await build({
  ...common,
  entryPoints: { main: 'src/main.ts', preload: 'src/preload.ts' },
  outdir: 'out',
  outExtension: { '.js': '.cjs' },
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  // необязательные ускорители ssh2: без них он работает на встроенной криптографии
  external: ['electron', 'cpu-features', '*.node'],
});
await build({
  ...common,
  entryPoints: { ui: 'src/ui/ui.ts' },
  outdir: 'out',
  platform: 'browser',
  format: 'iife',
  target: 'chrome140',
});
for (const name of ['index.html', 'ui.css']) cpSync(join(here, 'src/ui', name), join(out, name));
console.warn(`installer: ${files.length} файлов сайта, профиль ${profile}, версия ${version}`);
