import { app, BrowserWindow, dialog, ipcMain, Menu, net, session, shell } from 'electron';
import { createWriteStream, readFileSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Api, ConnectForm, Reply, SavedServer, View } from './api';
import { ERRORS, InstallerError } from './core/errors';
import { parseLetter } from './core/letter';
import { mailInput, mailServer } from './core/mail';
import {
  normalizeHost,
  publicIp,
  Server,
  temporaryHost,
  updateState,
  type Bundle,
  type Job,
  type Status,
} from './core/server';

const site = join(__dirname, 'site').replace('app.asar', 'app.asar.unpacked');
const bundle: Bundle & { title: string } = {
  ...(JSON.parse(readFileSync(join(site, 'bundle.json'), 'utf8')) as Pick<
    Bundle,
    'version' | 'profile'
  > & { title: string }),
  archive: join(site, 'site.tar.gz'),
  script: join(site, 'site.sh'),
};
const HELP: Record<string, string> = {
  yandex: 'https://yandex.ru/support/id/ru/authorization/app-passwords',
  mailru: 'https://help.mail.ru/mail',
};

let window: BrowserWindow | null = null;
let server: Server | null = null;
let status: Status | null = null;
let current: Saved | null = null;

/** Что помним между запусками: адреса и отпечатки серверов. Паролей здесь нет. */
type Saved = SavedServer & { hostKey: string };
const savedFile = () => join(app.getPath('userData'), 'servers.json');
function saved(): Saved[] {
  try {
    const list = JSON.parse(readFileSync(savedFile(), 'utf8')) as Saved[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
async function remember(change: Partial<Saved>): Promise<void> {
  if (!current) return;
  Object.assign(current, change);
  const others = saved().filter((s) => s.ip !== current!.ip || s.port !== current!.port);
  await writeFile(savedFile(), JSON.stringify([current, ...others], null, 2), { mode: 0o600 });
}

function connected(): Server {
  if (!server) throw new InstallerError('connection');
  return server;
}

function view(): View {
  const { ip, check } = connected();
  return {
    ip,
    check,
    temporaryHost: temporaryHost(ip),
    status,
    update: status ? updateState(status, bundle) : 'latest',
    email: current?.email ?? '',
  };
}

async function refresh(): Promise<View> {
  status = await connected().status();
  if (status.host) await remember({ site: status.host });
  return view();
}

async function follow(): Promise<View> {
  await connected().wait((now) => {
    status = now;
    window?.webContents.send('status', now);
  });
  return refresh();
}

async function run(job: Job, input?: Record<string, string>): Promise<View> {
  await connected().start(job, input);
  return follow();
}

async function connect(form: ConnectForm): Promise<View> {
  const port = Number(form.port);
  const user = form.user.trim();
  if (!form.host.trim() || !user || !form.password || !(port > 0 && port < 65_536)) {
    throw new InstallerError('bad_input');
  }
  server?.close();
  server = null;
  status = null;
  const ip = await publicIp(form.host.trim());
  const known = saved().find((s) => s.ip === ip && s.port === port);
  const opened = await Server.connect({ host: ip, port, user, password: form.password }, bundle, {
    knownKey: form.trust ? undefined : known?.hostKey,
    ip,
  });
  server = opened;
  current = { site: '', email: '', ...known, ip, port, user, hostKey: opened.hostKey };
  await remember({});
  // Установка могла прерваться на полпути: тогда сайта ещё нет, а задача уже есть.
  if (opened.check.used) {
    await opened.prepare();
    status = await opened.status();
  }
  if (status?.host) await remember({ site: status.host });
  return view();
}

async function saveAs(name: string, write: (path: string) => Promise<void>) {
  const { filePath, canceled } = await dialog.showSaveDialog(window!, {
    defaultPath: join(app.getPath('downloads'), name),
  });
  if (canceled || !filePath) return null;
  const part = `${filePath}.part`;
  try {
    await write(part);
    await rename(part, filePath);
  } catch (error) {
    await rm(part, { force: true });
    throw error instanceof InstallerError ? error : new InstallerError('save');
  }
  return filePath;
}

const siteUrl = () => {
  if (!status?.host) throw new InstallerError('not_installed');
  return `https://${status.host}/`;
};
const today = () => new Date().toISOString().slice(0, 10);

type Handlers = {
  [K in keyof Api]: (
    ...args: Parameters<Api[K]>
  ) => ReturnType<Api[K]> | Promise<ReturnType<Api[K]>>;
};
const handlers: Handlers = {
  info: () => ({ title: bundle.title, version: bundle.version, saved: saved() }),
  parseLetter: (text) => parseLetter(String(text)),
  mailServer: (email) => mailServer(String(email)),
  connect,
  disconnect: () => {
    server?.close();
    server = null;
    status = null;
  },
  refresh,
  install: async () => {
    await connected().install();
    return follow();
  },
  update: () => run('update'),
  rollback: () => run('rollback'),
  resume: follow,
  domain: (host) => run('domain', { HOST: normalizeHost(String(host)), IP: connected().ip }),
  mail: (form) => run('mail', mailInput(form)),
  reachable: async () => {
    try {
      const response = await net.fetch(`${siteUrl()}api/health`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      });
      return response.ok;
    } catch {
      return false;
    }
  },
  ownerLink: async (email) => {
    const link = await connected().ownerLink(String(email));
    if (!link.startsWith(siteUrl())) throw new InstallerError('link');
    await remember({ email: String(email).trim() });
    await shell.openExternal(link);
    return link;
  },
  openSite: () => shell.openExternal(siteUrl()),
  openHelp: async (topic) => {
    const url = HELP[String(topic)];
    if (url) await shell.openExternal(url);
  },
  backup: () =>
    saveAs(`site-${today()}.tar.gz`, (path) =>
      connected().backup(createWriteStream(path, { mode: 0o600 })),
    ),
  saveLog: () =>
    saveAs(`site-log-${today()}.txt`, async (path) => writeFile(path, await connected().log())),
};

ipcMain.handle('call', async (event, name: string, args: unknown[]): Promise<Reply<unknown>> => {
  if (event.senderFrame !== window?.webContents.mainFrame || !Object.hasOwn(handlers, name)) {
    return { ok: false, code: 'other', text: ERRORS.other };
  }
  try {
    const handler = handlers[name as keyof Api] as (...args: unknown[]) => unknown;
    return { ok: true, data: await handler(...args) };
  } catch (error) {
    if (!(error instanceof InstallerError)) console.error(error);
    const known = error instanceof InstallerError ? error : new InstallerError('other');
    return { ok: false, code: known.code, text: known.message };
  }
});

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  if (window?.isMinimized()) window.restore();
  window?.focus();
});
app.on('window-all-closed', () => {
  server?.close();
  app.quit();
});
void app.whenReady().then(() => {
  // В macOS без меню не работают Cmd+C и Cmd+V.
  Menu.setApplicationMenu(
    process.platform === 'darwin'
      ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }])
      : null,
  );
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  window = new BrowserWindow({
    width: 860,
    height: 760,
    minWidth: 420,
    minHeight: 520,
    title: bundle.title,
    webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, spellcheck: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  // правая кнопка мыши: многие вставляют пароль ею
  window.webContents.on('context-menu', (_event, params) => {
    if (!params.isEditable && !params.selectionText) return;
    Menu.buildFromTemplate([
      { role: 'cut', label: 'Вырезать', visible: params.isEditable },
      { role: 'copy', label: 'Копировать' },
      { role: 'paste', label: 'Вставить', visible: params.isEditable },
    ]).popup();
  });
  void window.loadFile(join(__dirname, 'index.html'));
});
