import { readFile, writeFile } from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import type { ObjectStorage } from '../server/storage';

/** ETag как у S3: меняется вместе с содержимым. */
const etagOf = (o: Uint8Array) => `"${crc32(o).toString(16)}-${o.byteLength}"`;

/** Хранилище в памяти для тестов: тот же интерфейс, что у S3. */
export function createMemoryStorage(): ObjectStorage & {
  objects: Map<string, Uint8Array>;
  uploads: Map<string, { key: string; parts: Map<number, Uint8Array> }>;
} {
  const objects = new Map<string, Uint8Array>();
  const uploads = new Map<string, { key: string; parts: Map<number, Uint8Array> }>();
  let seq = 0;
  const upload = (key: string, id: string) => {
    const u = uploads.get(id);
    if (!u || u.key !== key)
      throw Object.assign(new Error('NoSuchUpload'), { $metadata: { httpStatusCode: 404 } });
    return u;
  };
  return {
    objects,
    uploads,
    async createMultipart(key) {
      const id = `up-${++seq}`;
      uploads.set(id, { key, parts: new Map() });
      return id;
    },
    async uploadPart(key, id, n, body) {
      upload(key, id).parts.set(n, body.slice());
      return `"etag-${n}-${body.byteLength}"`;
    },
    async listParts(key, id) {
      return [...upload(key, id).parts.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([partNumber, b]) => ({
          partNumber,
          size: b.byteLength,
          etag: `"etag-${partNumber}-${b.byteLength}"`,
        }));
    },
    async completeMultipart(key, id, parts) {
      const u = upload(key, id);
      const chunks = parts.map((p) => u.parts.get(p.partNumber)!);
      const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
      let offset = 0;
      for (const c of chunks) {
        out.set(c, offset);
        offset += c.byteLength;
      }
      objects.set(key, out);
      uploads.delete(id);
    },
    async abortMultipart(_key, id) {
      uploads.delete(id);
    },
    async head(key) {
      const o = objects.get(key);
      return o ? { size: o.byteLength, etag: etagOf(o) } : null;
    },
    async get(key, range) {
      const o = objects.get(key);
      if (!o) return null;
      let start = 0;
      let end = o.byteLength - 1;
      const m = range?.match(/^bytes=(\d*)-(\d*)$/);
      if (m) {
        if (m[1]) start = Number(m[1]);
        if (m[2]) end = Math.min(Number(m[2]), end);
        if (!m[1] && m[2]) {
          start = Math.max(0, o.byteLength - Number(m[2]));
          end = o.byteLength - 1;
        }
      }
      const part = o.slice(start, end + 1);
      return {
        body: new Blob([part]).stream(),
        size: o.byteLength,
        length: part.byteLength,
        etag: etagOf(o),
        ...(m ? { contentRange: `bytes ${start}-${end}/${o.byteLength}` } : {}),
      };
    },
    async downloadToFile(key, path) {
      const o = objects.get(key);
      if (!o) throw new Error('missing');
      await writeFile(path, o);
    },
    async uploadFile(key, path) {
      objects.set(key, new Uint8Array(await readFile(path)));
    },
    async put(key, body) {
      objects.set(key, body.slice());
    },
    async delete(key) {
      objects.delete(key);
    },
    async list(prefix) {
      return new Map(
        [...objects].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, v.byteLength]),
      );
    },
  };
}
