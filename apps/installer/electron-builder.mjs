import { readFileSync } from 'node:fs';

const { version, profile, title } = JSON.parse(
  readFileSync(new URL('./out/site/bundle.json', import.meta.url), 'utf8'),
);
// 202612251030-abc123 → 2026.1225.1030: номер виден в свойствах файла.
const [, year, day, time] = /^(\d{4})(\d{4})(\d{4})/.exec(version);
const number = [year, day, time].map(Number).join('.');

// С кириллицей в имени файла программа на Mac падает при запуске (Electron 45), поэтому там латиница.
const macName = profile === 'start' ? 'Sayt lektora' : `Sayt ${profile}`;

/** @type {import('electron-builder').Configuration} */
const config = {
  appId: `site.installer.${profile}`,
  productName: process.platform === 'darwin' ? macName : title,
  directories: { output: 'dist', buildResources: 'assets' },
  files: ['out/**', 'package.json', '!node_modules'],
  // архив сайта читается обычными средствами, внутри asar он был бы недоступен
  asarUnpack: ['out/site/**'],
  electronLanguages: ['ru', 'en-US'],
  npmRebuild: false,
  extraMetadata: { version: number, name: `site-installer-${profile}` },
  artifactName: `site-installer-${profile}-${version}-\${os}-\${arch}.\${ext}`,
  win: { target: [{ target: 'portable', arch: ['x64'] }] },
  // Один файл, который ничего не устанавливает: скачал, открыл, работает.
  portable: { requestExecutionLevel: 'user' },
  mac: {
    target: [{ target: 'dmg', arch: ['universal'] }],
    category: 'public.app-category.utilities',
    // Подпись без сертификата Apple: совсем без неё Mac на Apple silicon пишет «файл повреждён».
    identity: '-',
    hardenedRuntime: false,
  },
  dmg: { title },
  linux: { target: ['AppImage'], category: 'Utility' },
};

export default config;
