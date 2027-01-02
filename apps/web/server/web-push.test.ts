import { createPublicKey, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { browser, decrypt } from '../test/push';
import {
  allowedPushEndpoint,
  encryptPayload,
  generatePushKeys,
  isPushPublicKey,
  MAX_PAYLOAD_BYTES,
  pushRequest,
  pushTargetKeys,
  vapidAuthorization,
  vapidKeys,
} from './web-push';

const hex = (value: string) => Buffer.from(value, 'hex');
const b64 = (value: Buffer) => value.toString('base64url');

describe('шифрование содержимого (RFC 8291)', () => {
  it('совпадает с примером из RFC 8291, приложение A', () => {
    // данные примера RFC (те же, что в тестах mozilla/rust-ece)
    const body = encryptPayload(
      {
        p256dh: b64(
          hex(
            '042571b2becdfde360551aaf1ed0f4cd366c11cebe555f89bcb7b186a53339173168ece2ebe018597bd30479b86e3c8f8eced577ca59187e9246990db682008b0e',
          ),
        ),
        auth: b64(hex('05305932a1c7eabe13b6cec9fda48882')),
      },
      Buffer.from('When I grow up, I want to be a watermelon'),
      {
        localPrivate: hex('c9f58f89813e9f8e872e71f42aa64e1757c9254dcc62b72ddc010bb4043ea11c'),
        salt: hex('0c6bfaadad67958803092d454676f397'),
      },
    );
    expect(body.toString('hex')).toBe(
      '0c6bfaadad67958803092d454676f397000010004104fe33f4ab0dea71914db55823f73b54948f41306d920732dbb9a59a53286482200e597a7b7bc260ba1c227998580992e93973002f3012a28ae8f06bbb78e5ec0ff297de5b429bba7153d3a4ae0caa091fd425f3b4b5414add8ab37a19c1bbb05cf5cb5b2a2e0562d558635641ec52812c6c8ff42e95ccb86be7cd',
    );
  });

  it('браузер подписчика расшифровывает текст, в том числе русский и арабский', () => {
    const b = browser();
    const text = Buffer.from(JSON.stringify({ title: 'Эфир сегодня в 19:00', body: 'درس جديد' }));
    expect(decrypt(encryptPayload(b.target, text), b.privateKey, b.auth).equals(text)).toBe(true);
  });

  it('каждое уведомление шифруется заново: соль и одноразовый ключ случайны', () => {
    const b = browser();
    const text = Buffer.from('одно и то же');
    expect(encryptPayload(b.target, text).equals(encryptPayload(b.target, text))).toBe(false);
  });

  it('слишком длинный текст не шифруется', () => {
    const b = browser();
    expect(() => encryptPayload(b.target, Buffer.alloc(MAX_PAYLOAD_BYTES + 1))).toThrow(
      /too large/,
    );
    expect(
      decrypt(encryptPayload(b.target, Buffer.alloc(MAX_PAYLOAD_BYTES, 0x61)), b.privateKey, b.auth)
        .length,
    ).toBe(MAX_PAYLOAD_BYTES);
  });
});

describe('ключи VAPID', () => {
  it('новая пара проходит проверку; открытый ключ — 65 байт с 0x04', () => {
    const keys = generatePushKeys();
    expect(keys.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);
    expect(keys.privateKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(isPushPublicKey(keys.publicKey)).toBe(true);
    expect(vapidKeys(keys.publicKey, keys.privateKey).publicRaw[0]).toBe(4);
  });

  it('чужая пара и испорченные строки отвергаются, в ошибке нет ключей', () => {
    const a = generatePushKeys();
    const b = generatePushKeys();
    const mismatch = (() => {
      try {
        vapidKeys(a.publicKey, b.privateKey);
      } catch (error) {
        return (error as Error).message;
      }
      return null;
    })();
    expect(mismatch).toMatch(/не пара/);
    expect(mismatch).not.toContain(b.privateKey);
    expect(() => vapidKeys(a.publicKey.slice(1), a.privateKey)).toThrow(/PUBLIC_KEY повреждён/);
    expect(() => vapidKeys(a.publicKey, `${a.privateKey}=`)).toThrow(/PRIVATE_KEY повреждён/);
    // 65 байт, но точка не на кривой
    expect(isPushPublicKey(b64(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)])))).toBe(
      false,
    );
  });

  it('подпись запроса проверяется открытым ключом; служба — по адресу подписки', () => {
    const keys = generatePushKeys();
    const vapid = vapidKeys(keys.publicKey, keys.privateKey);
    const now = new Date('2026-12-24T12:00:00Z');
    const header = vapidAuthorization(
      'https://updates.push.services.mozilla.com/wpush/v2/xyz',
      vapid,
      {
        subject: 'https://example.ru',
        now,
      },
    );
    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=([A-Za-z0-9_-]+)$/.exec(header);
    expect(match).not.toBeNull();
    const [, h, c, s, k] = match!;
    expect(k).toBe(keys.publicKey);
    expect(JSON.parse(Buffer.from(h!, 'base64url').toString())).toEqual({
      typ: 'JWT',
      alg: 'ES256',
    });
    expect(JSON.parse(Buffer.from(c!, 'base64url').toString())).toEqual({
      aud: 'https://updates.push.services.mozilla.com',
      exp: now.getTime() / 1000 + 12 * 3600,
      sub: 'https://example.ru',
    });
    const raw = Buffer.from(keys.publicKey, 'base64url');
    const pub = createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: b64(raw.subarray(1, 33)), y: b64(raw.subarray(33)) },
      format: 'jwk',
    });
    expect(
      verify(
        'sha256',
        Buffer.from(`${h}.${c}`),
        { key: pub, dsaEncoding: 'ieee-p1363' },
        Buffer.from(s!, 'base64url'),
      ),
    ).toBe(true);
  });

  it('запрос к службе push: заголовки стандарта и тело, которое прочтёт браузер', () => {
    const keys = generatePushKeys();
    const b = browser();
    const message = { title: 'Новый урок', body: 'Глава 3', url: '/l/glava-3', tag: 'lesson' };
    const req = pushRequest(b.target, message, vapidKeys(keys.publicKey, keys.privateKey), {
      subject: 'https://example.ru',
      now: new Date(),
      ttlSeconds: 86_400,
      urgency: 'normal',
    });
    expect(req.url).toBe(b.target.endpoint);
    expect(req.headers).toMatchObject({
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '86400',
      Urgency: 'normal',
    });
    expect(JSON.parse(decrypt(req.body, b.privateKey, b.auth).toString())).toEqual(message);
  });
});

describe('подписка браузера', () => {
  it('ключи приводятся к base64url без «=», чужие и битые отвергаются', () => {
    const b = browser();
    const padded = Buffer.from(b.target.p256dh, 'base64url').toString('base64');
    expect(
      pushTargetKeys(`${padded}`, `${Buffer.from(b.target.auth, 'base64url').toString('base64')}`),
    ).toEqual({
      p256dh: b.target.p256dh,
      auth: b.target.auth,
    });
    expect(pushTargetKeys(b.target.p256dh.slice(2), b.target.auth)).toBeNull();
    expect(pushTargetKeys(b.target.p256dh, 'short')).toBeNull();
    expect(
      pushTargetKeys(b64(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)])), b.target.auth),
    ).toBeNull();
  });

  it('адреса — только служб push браузеров, https и без порта', () => {
    for (const ok of [
      'https://fcm.googleapis.com/fcm/send/abc:def',
      'https://updates.push.services.mozilla.com/wpush/v2/gAAA',
      'https://web.push.apple.com/QGx0ZXN0',
      'https://wns2-par02p.notify.windows.com/w/?token=BQYAAA',
    ]) {
      expect([ok, allowedPushEndpoint(ok)]).toEqual([ok, true]);
    }
    for (const bad of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://fcm.googleapis.com:8443/fcm/send/abc',
      'https://user:pass@fcm.googleapis.com/x',
      'https://fcm.googleapis.com.evil.example/x',
      'https://evil-fcm.googleapis.com/x',
      'https://storage.googleapis.com/x',
      'https://notify.windows.com.evil.example/x',
      'https://10.0.0.1/x',
      'https://localhost/x',
      'https://[::1]/x',
      'file:///etc/passwd',
      'not a url',
      `https://fcm.googleapis.com/${'a'.repeat(2000)}`,
    ]) {
      expect([bad, allowedPushEndpoint(bad)]).toEqual([bad, false]);
    }
  });
});
