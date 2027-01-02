import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from 'node:crypto';
import { deriveKey } from './crypto';

/**
 * Связь «вопрос → автор» (ADR 0018).
 *
 * Сайт знает только открытый ключ и может связь лишь зашифровать. Закрытый ключ
 * есть только у обработчика уведомлений: он открывает связь, чтобы сообщить
 * автору об ответе. Схема — «запечатанный конверт»: одноразовый ключ X25519,
 * общий секрет → HKDF-SHA256 → AES-256-GCM. Номер вопроса — дополнительные данные
 * (AAD): конверт нельзя переложить к другому вопросу.
 *
 * Формат: q1.<одноразовый открытый ключ>.<iv>.<tag>.<шифртекст>, всё в base64url.
 *
 * Ключи в .env — с приставкой вида: qpk1_ — открытый, qsk1_ — закрытый. Без неё
 * обе строки выглядят одинаково, и закрытый ключ легко по ошибке отдать сайту.
 */

/** Заголовки DER для «сырого» ключа X25519 (OID 1.3.101.110). */
const SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const HKDF_INFO = 'lecture-platform:question-author:v1';
const VERSION = 'q1';
const PUBLIC_PREFIX = 'qpk1_';
const PRIVATE_PREFIX = 'qsk1_';

export type AuthorPublicKey = { readonly kind: 'author-public'; key: KeyObject; raw: Buffer };
export type AuthorPrivateKey = {
  readonly kind: 'author-private';
  key: KeyObject;
  publicRaw: Buffer;
};

/** Ровно size байт в каноничном base64url: иначе — ошибка с понятным текстом. */
function exactBytes(value: string, size: number, what: string): Buffer {
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.length !== size || decoded.toString('base64url') !== value) {
    throw new Error(`${what}: ожидается ${size} байта в base64url`);
  }
  return decoded;
}

const bytes32 = (value: string, what: string) => exactBytes(value, 32, what);

/**
 * Длина метки GCM задана явно: без этого Node принимает и укороченную метку
 * (4 байта), а подделать её намного проще.
 */
const GCM = { authTagLength: 16 } as const;

function publicFromRaw(raw: Buffer): KeyObject {
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
}

function rawPublic(key: KeyObject): Buffer {
  const x = key.export({ format: 'jwk' }).x;
  if (!x) throw new Error('X25519: нет открытой части');
  return Buffer.from(x, 'base64url');
}

/** Строка ключа без приставки вида; чужая приставка — понятная ошибка. */
function unprefixed(value: string, own: string, other: string, what: string): string {
  if (value.startsWith(other)) {
    throw new Error(
      `${what}: здесь ключ другого вида (${other}…), нужен ${own}… из pnpm questions:keys`,
    );
  }
  if (!value.startsWith(own)) {
    throw new Error(`${what}: ожидается строка ${own}… из pnpm questions:keys`);
  }
  return value.slice(own.length);
}

/** Открытый ключ из QUESTION_AUTHOR_PUBLIC_KEY. */
export function authorPublicKey(value: string): AuthorPublicKey {
  const what = 'QUESTION_AUTHOR_PUBLIC_KEY';
  const raw = bytes32(unprefixed(value, PUBLIC_PREFIX, PRIVATE_PREFIX, what), what);
  // каноничный ключ X25519 (RFC 7748) — с нулевым старшим битом; иной вид того
  // же ключа дал бы другую соль HKDF, и обработчик не открыл бы ни одного конверта
  if ((raw[31]! & 0x80) !== 0) throw new Error(`${what}: ключ не в каноничном виде`);
  return { kind: 'author-public', key: publicFromRaw(raw), raw };
}

/** Закрытый ключ из QUESTION_AUTHOR_PRIVATE_KEY (только обработчик уведомлений). */
export function authorPrivateKey(value: string): AuthorPrivateKey {
  const what = 'QUESTION_AUTHOR_PRIVATE_KEY';
  const raw = bytes32(unprefixed(value, PRIVATE_PREFIX, PUBLIC_PREFIX, what), what);
  const key = createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, raw]),
    format: 'der',
    type: 'pkcs8',
  });
  return { kind: 'author-private', key, publicRaw: rawPublic(createPublicKey(key)) };
}

/** Строка открытого ключа, парного закрытому, — как в QUESTION_AUTHOR_PUBLIC_KEY. */
export function authorPublicKeyOf(key: AuthorPrivateKey): string {
  return PUBLIC_PREFIX + key.publicRaw.toString('base64url');
}

/** Новая пара ключей для .env (pnpm questions:keys). */
export function generateAuthorKeys(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  const d = privateKey.export({ format: 'jwk' }).d;
  if (!d) throw new Error('X25519: нет закрытой части');
  return {
    publicKey: PUBLIC_PREFIX + rawPublic(publicKey).toString('base64url'),
    privateKey: PRIVATE_PREFIX + d,
  };
}

function envelopeKey(shared: Buffer, ephemeralRaw: Buffer, recipientRaw: Buffer): Buffer {
  return Buffer.from(
    hkdfSync('sha256', shared, Buffer.concat([ephemeralRaw, recipientRaw]), HKDF_INFO, 32),
  );
}

/** Запечатать номер автора для вопроса questionId. Каждый раз новый конверт. */
export function sealAuthor(recipient: AuthorPublicKey, userId: string, questionId: string): string {
  const ephemeral = generateKeyPairSync('x25519');
  const ephemeralRaw = rawPublic(ephemeral.publicKey);
  const shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipient.key });
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    'aes-256-gcm',
    envelopeKey(shared, ephemeralRaw, recipient.raw),
    iv,
    GCM,
  );
  cipher.setAAD(Buffer.from(questionId, 'utf8'));
  const data = Buffer.concat([cipher.update(userId, 'utf8'), cipher.final()]);
  return [
    VERSION,
    ...[ephemeralRaw, iv, cipher.getAuthTag(), data].map((part) => part.toString('base64url')),
  ].join('.');
}

/** Открыть конверт. Бросает ошибку при чужом ключе, подмене или другом вопросе. */
export function openAuthor(
  recipient: AuthorPrivateKey,
  sealed: string,
  questionId: string,
): string {
  const parts = sealed.split('.');
  const [version, ephemeral, iv, tag, data] = parts;
  if (parts.length !== 5 || version !== VERSION || !ephemeral || !iv || !tag || !data) {
    throw new Error('question author: неверный формат');
  }
  const ephemeralRaw = bytes32(ephemeral, 'question author');
  const ivRaw = exactBytes(iv, 12, 'question author');
  const tagRaw = exactBytes(tag, 16, 'question author');
  const shared = diffieHellman({
    privateKey: recipient.key,
    publicKey: publicFromRaw(ephemeralRaw),
  });
  const decipher = createDecipheriv(
    'aes-256-gcm',
    envelopeKey(shared, ephemeralRaw, recipient.publicRaw),
    ivRaw,
    GCM,
  );
  decipher.setAAD(Buffer.from(questionId, 'utf8'));
  decipher.setAuthTag(tagRaw);
  return Buffer.concat([
    decipher.update(Buffer.from(data, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

/**
 * Метка «Мои вопросы» (author_lookup): HMAC номера пользователя. Ключ выводится
 * из AUTH_SECRET с отдельной меткой, в базе его нет.
 */
export function authorLookup(authSecret: string, userId: string): string {
  return createHmac('sha256', deriveKey(authSecret, 'question-lookup'))
    .update(userId, 'utf8')
    .digest('base64url');
}
