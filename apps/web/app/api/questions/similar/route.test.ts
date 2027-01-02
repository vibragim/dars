import { beforeEach, describe, expect, it, vi } from 'vitest';

const similar = vi.fn();
const requirePermission = vi.fn();
vi.mock('@/server/services', () => ({ questions: () => ({ similar }) }));
vi.mock('@/server/auth/guard', () => ({
  requirePermission: (permission: string) => requirePermission(permission),
}));
vi.mock('@/server/auth/route-helpers', async () => {
  const { error, isSameOrigin } = await import('@/server/http');
  return {
    rejectCrossSite: (r: Request) =>
      isSameOrigin(r, 'http://localhost:3000') ? null : error(403, 'forbidden_origin'),
  };
});

const { POST } = await import('./route');
const call = (body: unknown) =>
  POST(
    new Request('http://localhost:3000/api/questions/similar', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
      body: JSON.stringify(body),
    }),
  );
const userN = (n: number) => ({
  ok: true,
  user: { userId: `user-${n}`, role: 'listener', mfaSatisfied: true },
});

beforeEach(() => {
  similar.mockReset();
  similar.mockResolvedValue([
    {
      number: 12,
      questionText: 'Вопрос '.repeat(100),
      topic: 'Намаз',
      publishedAt: new Date('2026-12-01T00:00:00Z'),
    },
  ]);
  requirePermission.mockReset();
  requirePermission.mockResolvedValue(userN(1));
});

describe('POST /api/questions/similar', () => {
  it('текст — в теле запроса (не в адресе), ответ — номер, вопрос и тема', async () => {
    const res = await call({ text: 'Можно ли читать Коран с телефона?' });
    expect(res.status).toBe(200);
    expect(requirePermission).toHaveBeenCalledWith('question.ask');
    expect(similar).toHaveBeenCalledWith('Можно ли читать Коран с телефона?');
    const body = (await res.json()) as { items: Array<Record<string, unknown>> };
    expect(Object.keys(body.items[0]!).sort()).toEqual(['number', 'questionText', 'topic']);
    expect(Array.from(body.items[0]!.questionText as string).length).toBeLessThanOrEqual(301);
  });

  it('частые запросы одного человека — 429; другого это не задевает', async () => {
    requirePermission.mockResolvedValue(userN(2));
    for (let i = 0; i < 30; i++) expect((await call({ text: 'Похожий вопрос' })).status).toBe(200);
    expect((await call({ text: 'Похожий вопрос' })).status).toBe(429);
    requirePermission.mockResolvedValue(userN(3));
    expect((await call({ text: 'Похожий вопрос' })).status).toBe(200);
  });

  it('без входа — отказ; неверное тело — 400', async () => {
    requirePermission.mockResolvedValueOnce({
      ok: false,
      response: Response.json({ ok: false }, { status: 401 }),
    });
    expect((await call({ text: 'Вопрос' })).status).toBe(401);
    expect((await call({})).status).toBe(400);
    expect(similar).not.toHaveBeenCalled();
  });
});
