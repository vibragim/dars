import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COVER } from '@/server/cover-file';
import type * as StudioRoute from '@/server/studio-route';

const set = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const unpublish = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const guard = vi.fn();
vi.mock('@/server/services', () => ({
  lessonCover: () => ({ set }),
  studio: () => ({ unpublish }),
}));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: string) => guard(request, permission),
}));
const { POST, DELETE } = await import('./route');
const hide = await import('../unpublish/route');

const ID = '0193d6f0-1111-7000-8000-000000000001';
const props = { params: Promise.resolve({ id: ID }) };
const send = (body: BodyInit, type = 'image/jpeg', query = '') =>
  POST(
    new Request(`http://localhost:3000/api/studio/lessons/${ID}/cover${query}`, {
      method: 'POST',
      headers: { 'content-type': type },
      body,
    }),
    props,
  );
beforeEach(() => {
  set.mockReset().mockResolvedValue({ ok: true, coverAssetId: 'a', seen: 'v2' });
  unpublish.mockReset().mockResolvedValue({ ok: true });
  guard.mockReset();
  guard.mockResolvedValue({
    ok: true,
    user: { userId: 'u', role: 'editor', mfaSatisfied: true },
  });
});

describe('/api/studio/lessons/[id]/cover', () => {
  it('нужно право content.edit; помощник идёт в сервис без права публиковать', async () => {
    guard.mockResolvedValueOnce({ ok: false, response: Response.json({}, { status: 403 }) });
    expect((await send('x')).status).toBe(403);
    expect(guard).toHaveBeenCalledWith(expect.any(Request), 'content.edit');
    expect(set).not.toHaveBeenCalled();
    expect((await send('x', 'image/jpeg', '?seen=v1')).status).toBe(200);
    expect(set).toHaveBeenCalledWith(
      { userId: 'u', canPublish: false },
      ID,
      expect.any(Uint8Array),
      'v1',
    );
  });
  it('другой тип и слишком большой файл до сервиса не доходят', async () => {
    expect((await send('<svg/>', 'image/svg+xml')).status).toBe(415);
    expect((await send(new Uint8Array(COVER.maxBytes + 1))).status).toBe(415);
    expect(set).not.toHaveBeenCalled();
  });
  it('DELETE убирает обложку', async () => {
    await DELETE(new Request('http://localhost:3000/x', { method: 'DELETE' }), props);
    expect(set).toHaveBeenCalledWith(expect.anything(), ID, null, undefined);
  });
});

describe('/api/studio/lessons/[id]/unpublish', () => {
  const call = (body: unknown) =>
    hide.POST(
      new Request(`http://localhost:3000/api/studio/lessons/${ID}/unpublish`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      props,
    );
  it('только с правом публиковать; «показать» этим адресом нельзя', async () => {
    await call({});
    expect(guard).toHaveBeenCalledWith(expect.any(Request), 'content.publish');
    await call({ to: 'draft' });
    expect(unpublish.mock.calls.map((c) => c[2])).toEqual([undefined, 'draft']);
    expect((await call({ to: 'published' })).status).toBeGreaterThanOrEqual(400);
    expect(unpublish).toHaveBeenCalledTimes(2);
  });
});
