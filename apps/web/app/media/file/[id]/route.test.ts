import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryStorage } from '@/test/memory-storage';

type File = {
  key: string;
  kind: 'pdf' | 'document';
  title: Record<string, string>;
  sizeBytes: number;
  published: boolean;
};
const files = new Map<string, File>();
const drafts = new Map<string, File>();
const attachmentFile = vi.fn(async (id: string, opts: { preview?: boolean } = {}) =>
  opts.preview ? (files.get(id) ?? drafts.get(id) ?? null) : (files.get(id) ?? null),
);
const storage = createMemoryStorage();
let user: { role: string; mfaSatisfied: boolean } | null = null;
vi.mock('@/server/services', () => ({
  library: () => ({ attachmentFile }),
  storage: () => storage,
}));
vi.mock('@/server/auth/cookies', () => ({ currentUser: async () => user }));
vi.mock('@/server/site-config', () => ({
  getTextContext: async () => ({ locale: 'ru', main: 'ru' }),
}));

const { GET } = await import('./route');
const PDF_ID = '0193d6f0-1111-7000-8000-000000000001';
const DOC_ID = '0193d6f0-2222-7000-8000-000000000002';
const DRAFT_ID = '0193d6f0-3333-7000-8000-000000000003';
const get = (id: string, init: { range?: string; query?: string } = {}) =>
  GET(
    new Request(`http://localhost:3000/media/file/${id}${init.query ?? ''}`, {
      headers: init.range ? { range: init.range } : {},
    }),
    { params: Promise.resolve({ id }) },
  );

beforeEach(() => {
  user = null;
  attachmentFile.mockClear();
  files.clear();
  drafts.clear();
  storage.objects.set('uploads/pdf', new TextEncoder().encode('%PDF-1.7 0123456789'));
  storage.objects.set('uploads/doc', new Uint8Array([0x50, 0x4b, 3, 4, 9, 9]));
  files.set(PDF_ID, {
    key: 'uploads/pdf',
    kind: 'pdf',
    title: { ru: 'Глава 1: "Мекка" / начало' },
    sizeBytes: 19,
    published: true,
  });
  files.set(DOC_ID, {
    key: 'uploads/doc',
    kind: 'document',
    title: { ru: 'Конспект' },
    sizeBytes: 6,
    published: true,
  });
  drafts.set(DRAFT_ID, {
    key: 'uploads/pdf',
    kind: 'pdf',
    title: { ru: 'Черновик' },
    sizeBytes: 19,
    published: false,
  });
});

describe('GET /media/file/[id]', () => {
  it('PDF открывается в браузере; тип — по проверенному содержимому; имя на русском', async () => {
    const res = await get(PDF_ID);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
    const disposition = res.headers.get('content-disposition')!;
    expect(disposition).toMatch(
      /^inline; filename="glava-1-mekka-nachalo\.pdf"; filename\*=UTF-8''/,
    );
    // кавычки, двоеточие и разделитель пути из названия в имя файла не попадают
    expect(decodeURIComponent(disposition.split("UTF-8''")[1]!)).toBe('Глава 1 Мекка начало.pdf');
    expect(await res.text()).toBe('%PDF-1.7 0123456789');
  });

  it('«Скачать» отдаёт PDF файлом; Word — всегда файлом и в песочнице', async () => {
    expect(
      (await get(PDF_ID, { query: '?download=1' })).headers.get('content-disposition'),
    ).toMatch(/^attachment;/);
    const doc = await get(DOC_ID);
    expect(doc.headers.get('content-type')).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(doc.headers.get('content-disposition')).toMatch(
      /^attachment; filename="konspekt\.docx"/,
    );
    expect(doc.headers.get('content-security-policy')).toBe('sandbox');
  });

  it('большой PDF отдаётся кусками (Range)', async () => {
    const res = await get(PDF_ID, { range: 'bytes=0-7' });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 0-7/19');
    expect(await res.text()).toBe('%PDF-1.7');
    expect((await get(PDF_ID, { range: 'bytes=9-3' })).status).toBe(416);
  });

  it('неподтверждённый материал: слушателю 404, команде — без кэша', async () => {
    expect((await get(DRAFT_ID)).status).toBe(404);
    user = { role: 'listener', mfaSatisfied: false };
    expect((await get(DRAFT_ID)).status).toBe(404);
    // член команды без пройденного TOTP — тоже не команда
    user = { role: 'editor', mfaSatisfied: false };
    expect((await get(DRAFT_ID)).status).toBe(404);
    user = { role: 'editor', mfaSatisfied: true };
    const res = await get(DRAFT_ID);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('неверный id или неизвестный файл — 404 без обращения к хранилищу', async () => {
    expect((await get('../../etc/passwd')).status).toBe(404);
    expect(attachmentFile).not.toHaveBeenCalled();
    expect((await get('0193d6f0-9999-7000-8000-000000000009')).status).toBe(404);
  });
});
