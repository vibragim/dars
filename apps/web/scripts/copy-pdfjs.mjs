/**
 * Файлы pdf.js, которые браузер берёт сам, мимо сборщика: обработчик (worker),
 * шрифты, таблицы символов и декодеры картинок. Кладём на свой сервер в
 * public/pdfjs/<версия>/ (без внешних CDN, ADR 0028). Запускается перед dev и
 * build; в git папка не попадает.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const { version } = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
const root = fileURLToPath(new URL('../public/pdfjs', import.meta.url));
const target = join(root, version);

// прежние версии не нужны: страница просит файлы своей версии
for (const name of existsSync(root) ? readdirSync(root) : []) {
  if (name !== version) rmSync(join(root, name), { recursive: true });
}
mkdirSync(target, { recursive: true });
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  cpSync(join(source, dir), join(target, dir), { recursive: true });
}
for (const file of ['legacy/build/pdf.worker.min.mjs', 'LICENSE']) {
  cpSync(join(source, file), join(target, file.split('/').at(-1)));
}
