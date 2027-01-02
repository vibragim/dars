import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema, type Database } from '@it/db';
import { createSiteUpdates } from '@/server/site-updates';
import { startTestDb } from './db';

/**
 * Автообновление на сервере (deploy/site.sh tick, ADR 0036): настоящий сценарий и
 * настоящая база, а docker, сеть и сборка сайта — подставные.
 */
const OLD = '202701010000-aaaaaaa';
const NEW = '202701050000-bbbbbbb';
const SITE_SH = join(import.meta.dirname, '../../../deploy/site.sh');

let db: Database;
let stop: () => Promise<void>;
let container: string;
let root: string;
let hour: string;

beforeAll(async () => {
  let url: string;
  ({ db, url, stop } = await startTestDb());
  container = execFileSync('docker', ['ps', '-q', '--filter', `publish=${new URL(url).port}`], {
    encoding: 'utf8',
  }).trim();
});
afterAll(async () => stop?.());

const path = (...parts: string[]) => join(root, ...parts);
const put = (file: string, text: string) => {
  mkdirSync(join(path(file), '..'), { recursive: true });
  writeFileSync(path(file), text);
  chmodSync(path(file), 0o755);
};
const read = (file: string) => (existsSync(path(file)) ? readFileSync(path(file), 'utf8') : '');

/** Файлы сайта; up — что случится при запуске deploy/up.sh. */
function code(dir: string, version: string, up: string) {
  put(`${dir}/VERSION`, `${version}\n`);
  put(`${dir}/deploy/up.sh`, `#!/usr/bin/env bash\necho "up ${version}" >> "$LOG"\n${up}\n`);
  put(`${dir}/deploy/rollback.sh`, '#!/usr/bin/env bash\necho rollback >> "$LOG"\n');
  put(
    `${dir}/deploy/compose.sh`,
    `#!/usr/bin/env bash
[ "$1 $4" = 'exec psql' ] || exit 0
exec docker-real exec "$CONTAINER" psql -U test -d test "\${@:9}"
`,
  );
  cpSync(SITE_SH, path(dir, 'deploy/site.sh'));
}

/** Выпуск на «GitHub»; sum — контрольная сумма, если она должна не сойтись. */
function release(version: string, { up = 'exit 0', sum = '', inside = version } = {}) {
  rmSync(path('build'), { recursive: true, force: true });
  code('build', inside, up);
  mkdirSync(path('github'), { recursive: true });
  execFileSync('tar', [
    '-czf',
    path('github/site.tar.gz'),
    '-C',
    path('build'),
    'VERSION',
    'deploy',
  ]);
  const real = createHash('sha256')
    .update(readFileSync(path('github/site.tar.gz')))
    .digest('hex');
  writeFileSync(path('github/site.txt'), `VERSION=${version}\nSHA256=${sum || real}\n`);
}

function tick(command = ['tick']) {
  execFileSync('bash', [path('app/deploy/site.sh'), ...command], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PATH: `${path('bin')}:${process.env.PATH}`,
      SITE_APP_DIR: path('app'),
      SITE_STATE_DIR: path('state'),
      SITE_UNIT_DIR: path('units'),
      DEMO_ENV: path('site.env'),
      LOG: path('log'),
      GITHUB: path('github'),
      CONTAINER: container,
      HOUR: hour,
    },
  });
}

/** «Прошло столько часов»: сценарий судит о времени по датам этих файлов. */
function pass(hours: number) {
  const at = new Date(Date.now() - hours * 3_600_000);
  for (const name of ['latest', 'tried']) {
    if (existsSync(path('state', name))) utimesSync(path('state', name), at, at);
  }
}
const row = async () => (await db.select().from(schema.siteUpdate))[0]!;
const ask = () => db.update(schema.siteUpdate).set({ requestedAt: new Date() });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'site-tick-'));
  hour = '01';
  for (const dir of ['state', 'units']) mkdirSync(path(dir));
  const docker = execFileSync('bash', ['-c', 'command -v docker'], { encoding: 'utf8' }).trim();
  const sh = (name: string, text: string) => put(`bin/${name}`, `#!/usr/bin/env bash\n${text}\n`);
  sh('docker-real', `exec ${docker} "$@"`);
  sh('docker', 'exit 0');
  sh('systemctl', 'echo "systemctl $*" >> "$LOG"');
  sh('id', 'echo 0');
  sh('sleep', 'exec /bin/sleep 0.05');
  sh('df', "printf 'x\\nx x x 50000\\n'");
  sh('date', 'if [ "$*" = "-u +%H" ]; then echo "$HOUR"; else exec /bin/date "$@"; fi');
  sh(
    'curl',
    `out=/dev/stdout
while [ $# -gt 1 ]; do [ "$1" != -o ] || out="$2"; shift; done
case "$1" in
  */api/health) exit 0 ;;
  */latest/download/site.txt) cat "$GITHUB/site.txt" ;;
  */download/v*/site.tar.gz) echo "download $1" >> "$LOG"; cat "$GITHUB/site.tar.gz" > "$out" ;;
  *) exit 1 ;;
esac`,
  );
  put('site.env', "SITE_MODE='live'\nSITE_HOST='example.test'\nSITE_PROFILE='start'\n");
  code('app', OLD, 'exit 0');
  put('state/version', `${OLD}\n`);
  await db.delete(schema.siteUpdate);
  await db.insert(schema.siteUpdate).values({});
});

describe('сайт обновляется сам', () => {
  it('новую версию сначала только показывает, а ставит ночью через сутки', async () => {
    release(NEW);
    tick();
    expect(await row()).toMatchObject({ currentVersion: OLD, latestVersion: NEW, state: 'idle' });
    expect((await row()).checkedAt).not.toBeNull();
    expect(read('log')).toBe('');
    pass(23);
    tick();
    pass(25);
    hour = '12';
    tick();
    expect(read('log')).toBe('');
    hour = '02';
    tick();
    expect(read('log')).toContain(`download https://github.com/`);
    expect(read('log')).toContain(`/download/v${NEW}/site.tar.gz`);
    expect(read('log')).toContain(`up ${NEW}`);
    expect(read('log')).toContain('systemctl enable --now lectures-update.timer');
    expect(await row()).toMatchObject({ currentVersion: NEW, state: 'ok', error: null });
    expect((await row()).finishedAt).not.toBeNull();
    writeFileSync(path('log'), '');
    pass(25);
    tick();
    expect(read('log')).toBe('');
  });

  it('выключено — ждёт кнопки; по кнопке ставит сразу и днём', async () => {
    release(NEW);
    await createSiteUpdates(db).setAuto(null as unknown as string, false);
    tick();
    pass(48);
    tick();
    expect(read('log')).toBe('');
    hour = '12';
    await ask();
    tick();
    expect(await row()).toMatchObject({ currentVersion: NEW, state: 'ok', requestedAt: null });
  });

  it('старая просьба не срабатывает, а без новой версии сборки нет', async () => {
    release(OLD);
    hour = '12';
    await ask();
    tick();
    expect(await row()).toMatchObject({ state: 'ok', latestVersion: OLD });
    release(NEW);
    await db.update(schema.siteUpdate).set({ requestedAt: new Date(Date.now() - 7_200_000) });
    tick();
    expect(await row()).toMatchObject({ requestedAt: null, latestVersion: OLD });
    expect(read('log')).toBe('');
  });

  it('чужой или испорченный архив не ставится', async () => {
    for (const bad of [{ sum: '0'.repeat(64) }, { inside: '202709090000-ccccccc' }]) {
      release(NEW, bad);
      await ask();
      tick();
      expect(await row()).toMatchObject({ state: 'fail', error: 'download', currentVersion: OLD });
    }
    writeFileSync(path('github/site.txt'), `VERSION=$(id)\nSHA256=${'0'.repeat(64)}\n`);
    await ask();
    tick();
    expect(await row()).toMatchObject({ state: 'fail', error: 'check' });
    expect(read('log')).not.toContain('up ');
  });

  it('не собралась — остаётся прежняя; сама пробует три ночи, не чаще раза за ночь', async () => {
    release(NEW, { up: 'echo build > "$SITE_STEP_FILE"; exit 1' });
    tick();
    pass(25);
    tick();
    tick();
    expect(await row()).toMatchObject({ state: 'fail', error: 'update_kept', currentVersion: OLD });
    expect(read('app/VERSION').trim()).toBe(OLD);
    expect(read('log').match(/^up /gm)).toHaveLength(1);
    for (const count of [2, 3, 3]) {
      const tried = read('state/attempts').split(' ');
      writeFileSync(path('state/attempts'), `${tried[0]} ${tried[1]} 2027-01-01\n`);
      tick();
      expect(read('log').match(/^up /gm)).toHaveLength(count);
    }
  });

  it('не запустилась — возвращается прежняя', async () => {
    release(NEW, { up: 'echo start > "$SITE_STEP_FILE"; exit 1' });
    await ask();
    tick();
    expect(read('log')).toContain('rollback');
    expect(await row()).toMatchObject({ state: 'fail', error: 'update_kept', currentVersion: OLD });
  });

  it('версию, от которой вернулись, сам больше не ставит', async () => {
    release(NEW);
    await ask();
    tick();
    tick(['start', 'rollback']);
    for (let i = 0; i < 100 && read('state/result').trim() === 'running'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    writeFileSync(path('log'), '');
    pass(48);
    tick();
    expect(read('log')).toBe('');
    expect(await row()).toMatchObject({ currentVersion: null, latestVersion: NEW });
    await ask();
    tick();
    expect(await row()).toMatchObject({ currentVersion: NEW, state: 'ok' });
  });

  it('сервер перезагрузили посередине — кабинет не ждёт вечно', async () => {
    await db.update(schema.siteUpdate).set({ state: 'running' });
    put('state/job', 'update\n');
    put('state/result', 'running\n');
    tick();
    expect(await row()).toMatchObject({ state: 'fail', error: 'interrupted' });
  });

  it('свой профиль сайта переживает общий выпуск', async () => {
    release(NEW);
    put('app/profiles/shkola/profile.json', '{}');
    put('app/apps/web/public/site/shkola/icon.svg', '<svg/>');
    await ask();
    tick();
    expect(read('app/profiles/shkola/profile.json')).toBe('{}');
    expect(read('app/apps/web/public/site/shkola/icon.svg')).toBe('<svg/>');
  });

  it('временный показ не трогает', async () => {
    release(NEW);
    put('site.env', "SITE_HOST='example.test'\n");
    await ask();
    tick();
    expect((await row()).seenAt).toBeNull();
  });
});
