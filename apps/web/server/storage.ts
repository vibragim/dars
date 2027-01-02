import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  ListPartsCommand,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { createReadStream, createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * Хранилище файлов (S3-совместимое: локально SeaweedFS, в проде российский
 * провайдер). Браузер к хранилищу напрямую не ходит: загрузка и выдача идут
 * через наш сервер, поэтому ключи доступа и адрес хранилища наружу не попадают.
 */
export type StoredObject = {
  body: ReadableStream<Uint8Array>;
  /** Размер всего файла. */
  size: number;
  /** Размер отданного куска (при Range меньше size). */
  length: number;
  /** Например bytes 0-99/1000, если запрошен кусок. */
  contentRange?: string;
  etag?: string;
};

export interface ObjectStorage {
  createMultipart(key: string, contentType: string): Promise<string>;
  uploadPart(key: string, uploadId: string, partNumber: number, body: Uint8Array): Promise<string>;
  listParts(
    key: string,
    uploadId: string,
  ): Promise<Array<{ partNumber: number; size: number; etag: string }>>;
  completeMultipart(
    key: string,
    uploadId: string,
    parts: Array<{ partNumber: number; etag: string }>,
  ): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
  head(key: string): Promise<{ size: number; etag?: string } | null>;
  /** range — как в заголовке Range: bytes=0-99. */
  get(key: string, range?: string): Promise<StoredObject | null>;
  downloadToFile(key: string, path: string): Promise<void>;
  uploadFile(key: string, path: string, contentType: string): Promise<void>;
  /** Небольшой файл целиком из памяти. */
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  delete(key: string): Promise<void>;
  /** Все объекты с таким началом ключа: ключ → размер. */
  list(prefix: string): Promise<Map<string, number>>;
}

export type S3Config = {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};

/** Настройки S3 из окружения: S3_* — файлы сайта, BACKUP_S3_* — резервная копия. */
export function s3ConfigFrom(
  env: Record<string, string | undefined>,
  prefix: string,
): S3Config | null {
  const endpoint = env[`${prefix}ENDPOINT`];
  const bucket = env[`${prefix}BUCKET`];
  const accessKeyId = env[`${prefix}ACCESS_KEY`];
  const secretAccessKey = env[`${prefix}SECRET_KEY`];
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  const region = env[`${prefix}REGION`] || 'ru-central1';
  return { endpoint, region, bucket, accessKeyId, secretAccessKey };
}

function isMissing(error: unknown): boolean {
  return (
    error instanceof NoSuchKey ||
    error instanceof NotFound ||
    (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404
  );
}

/** Сколько файлов одновременно читаем из хранилища. */
const MAX_SOCKETS = 500;

export function createS3Storage(config: S3Config): ObjectStorage {
  const s3 = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: true, // SeaweedFS и большинство российских S3 — адреса вида host/bucket/key
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    // По умолчанию соединений 50 и ждать можно вечно: полсотни медленных слушателей
    // занимали их все, и файлы переставали открываться остальным.
    requestHandler: {
      connectionTimeout: 5_000,
      socketTimeout: 5 * 60_000,
      httpAgent: { keepAlive: true, maxSockets: MAX_SOCKETS },
      httpsAgent: { keepAlive: true, maxSockets: MAX_SOCKETS },
    },
  });
  const Bucket = config.bucket;

  return {
    async createMultipart(key, contentType) {
      const out = await s3.send(
        new CreateMultipartUploadCommand({ Bucket, Key: key, ContentType: contentType }),
      );
      if (!out.UploadId) throw new Error('storage: no UploadId');
      return out.UploadId;
    },

    async uploadPart(key, uploadId, partNumber, body) {
      const out = await s3.send(
        new UploadPartCommand({
          Bucket,
          Key: key,
          UploadId: uploadId,
          PartNumber: partNumber,
          Body: body,
          ContentLength: body.byteLength,
        }),
      );
      if (!out.ETag) throw new Error('storage: no ETag');
      return out.ETag;
    },

    async listParts(key, uploadId) {
      const parts: Array<{ partNumber: number; size: number; etag: string }> = [];
      let marker: string | undefined;
      do {
        const out = await s3.send(
          new ListPartsCommand({
            Bucket,
            Key: key,
            UploadId: uploadId,
            ...(marker ? { PartNumberMarker: marker } : {}),
          }),
        );
        for (const p of out.Parts ?? []) {
          if (p.PartNumber && p.ETag) {
            parts.push({ partNumber: p.PartNumber, size: p.Size ?? 0, etag: p.ETag });
          }
        }
        marker = out.IsTruncated ? out.NextPartNumberMarker : undefined;
      } while (marker);
      return parts;
    },

    async completeMultipart(key, uploadId, parts) {
      await s3.send(
        new CompleteMultipartUploadCommand({
          Bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: {
            Parts: parts.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
          },
        }),
      );
    },

    async abortMultipart(key, uploadId) {
      try {
        await s3.send(new AbortMultipartUploadCommand({ Bucket, Key: key, UploadId: uploadId }));
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    },

    async head(key) {
      try {
        const out = await s3.send(new HeadObjectCommand({ Bucket, Key: key }));
        return { size: out.ContentLength ?? 0, ...(out.ETag ? { etag: out.ETag } : {}) };
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },

    async get(key, range) {
      try {
        const out = await s3.send(
          new GetObjectCommand({ Bucket, Key: key, ...(range ? { Range: range } : {}) }),
        );
        if (!out.Body) return null;
        const length = out.ContentLength ?? 0;
        const total = out.ContentRange ? Number(out.ContentRange.split('/')[1]) : length;
        return {
          body: out.Body.transformToWebStream(),
          size: Number.isFinite(total) ? total : length,
          length,
          ...(out.ContentRange ? { contentRange: out.ContentRange } : {}),
          ...(out.ETag ? { etag: out.ETag } : {}),
        };
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },

    async downloadToFile(key, path) {
      const out = await s3.send(new GetObjectCommand({ Bucket, Key: key }));
      if (!out.Body) throw new Error('storage: empty body');
      await pipeline(out.Body as Readable, createWriteStream(path));
    },

    async uploadFile(key, path, contentType) {
      const { size } = await stat(path);
      await s3.send(
        new PutObjectCommand({
          Bucket,
          Key: key,
          Body: createReadStream(path),
          ContentType: contentType,
          ContentLength: size,
        }),
      );
    },

    async put(key, body, contentType) {
      await s3.send(
        new PutObjectCommand({
          Bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          ContentLength: body.byteLength,
        }),
      );
    },

    async delete(key) {
      await s3.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },

    async list(prefix) {
      const out = new Map<string, number>();
      let token: string | undefined;
      do {
        const page = await s3.send(
          new ListObjectsV2Command({
            Bucket,
            Prefix: prefix,
            ...(token ? { ContinuationToken: token } : {}),
          }),
        );
        for (const o of page.Contents ?? []) if (o.Key) out.set(o.Key, o.Size ?? 0);
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return out;
    },
  };
}
