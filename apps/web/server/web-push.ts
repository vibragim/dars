import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto';

/**
 * Push-уведомления в браузер (Web Push, ADR 0020) без сторонних библиотек.
 *
 * - Содержимое шифруется по RFC 8291 (aes128gcm, RFC 8188): прочитать его может
 *   только браузер подписчика, служба push браузера видит лишь шифртекст.
 * - Сайт подписывает запрос по RFC 8292 (VAPID, ES256): служба push принимает
 *   уведомления для подписки только от сервера с этим ключом.
 *
 * Ключи VAPID — пара P-256 в base64url: открытый (65 байт, 0x04||x||y) нужен
 * сайту и браузеру, закрытый (32 байта) — только обработчику уведомлений.
 */

/** Сколько байт текста помещается в одну запись (4096 минус служебное, с запасом). */
export const MAX_PAYLOAD_BYTES = 3_800;
const RECORD_SIZE = 4096;

export type PushKeys = { publicKey: string; privateKey: string };
export type VapidKeys = { readonly publicRaw: Buffer; readonly privateKey: KeyObject };
/** Подписка браузера: адрес службы push и ключи браузера (base64url). */
export type PushTarget = { endpoint: string; p256dh: string; auth: string };

const b64 = (data: Buffer | Uint8Array) => Buffer.from(data).toString('base64url');
const fromB64 = (value: string) => Buffer.from(value, 'base64url');

/** Строка — base64url без заполнения (= и других знаков). */
const isB64Url = (value: string, length: number) =>
  value.length === length && /^[A-Za-z0-9_-]+$/.test(value);

function jwkOf(publicRaw: Buffer, privateRaw?: Buffer) {
  return {
    kty: 'EC',
    crv: 'P-256',
    x: b64(publicRaw.subarray(1, 33)),
    y: b64(publicRaw.subarray(33, 65)),
    ...(privateRaw ? { d: b64(privateRaw) } : {}),
  };
}

/** Новая пара ключей VAPID для .env (pnpm push:keys). */
export function generatePushKeys(): PushKeys {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const publicRaw = Buffer.concat([Buffer.from([4]), fromB64(jwk.x!), fromB64(jwk.y!)]);
  return { publicKey: b64(publicRaw), privateKey: jwk.d! };
}

/** Открытый ключ VAPID корректен (для сайта: его отдают браузеру). */
export function isPushPublicKey(value: string): boolean {
  if (!isB64Url(value, 87)) return false;
  const raw = fromB64(value);
  if (raw.length !== 65 || raw[0] !== 4) return false;
  try {
    createPublicKey({ key: jwkOf(raw), format: 'jwk' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Ключи обработчика. Ошибка — если строки повреждены или не пара: тогда ни одно
 * уведомление не дошло бы, а служба push ответила бы отказом без объяснений.
 * В тексте ошибки нет самих ключей.
 */
export function vapidKeys(publicKey: string, privateKey: string): VapidKeys {
  if (!isPushPublicKey(publicKey)) {
    throw new Error('PUSH_VAPID_PUBLIC_KEY повреждён: нужна строка из pnpm push:keys');
  }
  if (!isB64Url(privateKey, 43)) {
    throw new Error('PUSH_VAPID_PRIVATE_KEY повреждён: нужна строка из pnpm push:keys');
  }
  const publicRaw = fromB64(publicKey);
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: jwkOf(publicRaw, fromB64(privateKey)), format: 'jwk' });
  } catch {
    throw new Error(
      'PUSH_VAPID_PUBLIC_KEY и PUSH_VAPID_PRIVATE_KEY не пара: задайте обе строки из одного запуска pnpm push:keys',
    );
  }
  // createPrivateKey не сверяет x и y с d: проверяем пару подписью
  const probe = Buffer.from('vapid-pair-check');
  const signature = sign('sha256', probe, { key, dsaEncoding: 'ieee-p1363' });
  const pub = createPublicKey({ key: jwkOf(publicRaw), format: 'jwk' });
  if (!verify('sha256', probe, { key: pub, dsaEncoding: 'ieee-p1363' }, signature)) {
    throw new Error(
      'PUSH_VAPID_PUBLIC_KEY и PUSH_VAPID_PRIVATE_KEY не пара: задайте обе строки из одного запуска pnpm push:keys',
    );
  }
  return { publicRaw, privateKey: key };
}

/** Ключи подписки, которые прислал браузер, — в каноническом виде; null — не годятся. */
export function pushTargetKeys(
  p256dh: string,
  auth: string,
): { p256dh: string; auth: string } | null {
  // браузеры отдают base64url, иногда с «=»; обычный base64 тоже приводим к url-виду
  const norm = (v: string) => v.trim().replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const key = norm(p256dh);
  const secret = norm(auth);
  if (!isB64Url(key, 87) || !isB64Url(secret, 22)) return null;
  const raw = fromB64(key);
  if (raw.length !== 65 || raw[0] !== 4) return null;
  try {
    createPublicKey({ key: jwkOf(raw), format: 'jwk' });
  } catch {
    return null; // точка не на кривой
  }
  return { p256dh: key, auth: secret };
}

/**
 * Службы push браузеров. Сайт сам отправляет запрос на адрес из подписки, поэтому
 * принимает только эти адреса: иначе подписка с адресом внутренней сети
 * превратила бы обработчик в прокси (SSRF).
 */
const PUSH_HOSTS = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
];
const PUSH_HOST_SUFFIXES = ['.push.services.mozilla.com', '.push.apple.com', '.notify.windows.com'];

export function allowedPushEndpoint(endpoint: string): boolean {
  if (endpoint.length > 2000) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.includes(host) || PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s));
}

/**
 * Шифрование содержимого для браузера (RFC 8291, одна запись aes128gcm).
 * local и salt задают только тесты (пример из RFC); иначе — случайные.
 */
export function encryptPayload(
  target: Pick<PushTarget, 'p256dh' | 'auth'>,
  plaintext: Buffer,
  test?: { localPrivate: Buffer; salt: Buffer },
): Buffer {
  if (plaintext.length > MAX_PAYLOAD_BYTES) throw new Error('push payload is too large');
  const uaPublic = fromB64(target.p256dh);
  const authSecret = fromB64(target.auth);
  const ecdh = createECDH('prime256v1');
  if (test) ecdh.setPrivateKey(test.localPrivate);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = test?.salt ?? randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16),
  );
  const nonce = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12),
  );

  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  // последняя (и единственная) запись: после текста — разделитель 0x02 без заполнения
  const body = Buffer.concat([
    cipher.update(plaintext),
    cipher.update(Buffer.from([2])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

/**
 * Заголовок Authorization по RFC 8292: JWT ES256 на 12 часов для службы push
 * этого адреса. sub — адрес сайта: по нему служба свяжется с владельцем.
 */
export function vapidAuthorization(
  endpoint: string,
  keys: VapidKeys,
  opts: { subject: string; now: Date },
): string {
  const header = b64(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64(
    Buffer.from(
      JSON.stringify({
        aud: new URL(endpoint).origin,
        exp: Math.floor(opts.now.getTime() / 1000) + 12 * 3600,
        sub: opts.subject,
      }),
    ),
  );
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), {
    key: keys.privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return `vapid t=${header}.${claims}.${b64(signature)}, k=${b64(keys.publicRaw)}`;
}

export type PushMessage = {
  /** Что показать: заголовок, текст, куда ведёт нажатие (путь на сайте), метка замены. */
  title: string;
  body: string;
  url: string;
  tag: string;
  /** Значок сайта (путь на сайте). */
  icon?: string;
  /** Повтор о той же записи (после правки): показать заново и со звуком, метка та же. */
  renotify?: boolean;
};

/** Запрос к службе push: адрес, заголовки и тело. Сеть — у вызывающего. */
export function pushRequest(
  target: PushTarget,
  message: PushMessage,
  keys: VapidKeys,
  opts: { subject: string; now: Date; ttlSeconds: number; urgency: 'low' | 'normal' | 'high' },
): { url: string; headers: Record<string, string>; body: Buffer } {
  const payload = Buffer.from(JSON.stringify(message));
  return {
    url: target.endpoint,
    headers: {
      Authorization: vapidAuthorization(target.endpoint, keys, opts),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(opts.ttlSeconds),
      Urgency: opts.urgency,
    },
    body: encryptPayload(target, payload),
  };
}
