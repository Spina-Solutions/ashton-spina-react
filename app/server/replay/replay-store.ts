/**
 * Where replay chunks live. In AWS: the private observability bucket under `replays/`, expired
 * after REPLAY_RETENTION_DAYS by a lifecycle rule (cdk/lib/observability.ts). Local dev writes to a
 * folder under the OS temp dir, so the recorder and the player work without AWS.
 */
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { errorTableNames, errorTrackingPrefix } from '../errors/error-tracking-config';

export interface StoredObject {
  key: string;
  size: number;
  lastModified: number;
}

export interface ReplayStore {
  put(key: string, body: Uint8Array): Promise<void>;
  /** Every object under the prefix, up to `cap` (newest pages last; callers sort). */
  list(prefix: string, cap: number): Promise<{ objects: StoredObject[]; truncated: boolean }>;
  get(key: string): Promise<Uint8Array | null>;
}

export function s3ReplayStore(bucket: string, client: S3Client = new S3Client({ region: process.env.AWS_REGION || 'eu-central-1' })): ReplayStore {
  return {
    async put(key, body) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'application/json', ContentEncoding: 'gzip' }));
    },
    async list(prefix, cap) {
      const objects: StoredObject[] = [];
      let token: string | undefined;
      do {
        const res = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token, MaxKeys: 1000 }));
        for (const o of res.Contents ?? []) {
          if (o.Key) objects.push({ key: o.Key, size: o.Size ?? 0, lastModified: o.LastModified?.getTime() ?? 0 });
        }
        token = res.IsTruncated ? res.NextContinuationToken : undefined;
      } while (token && objects.length < cap);
      return { objects: objects.slice(0, cap), truncated: Boolean(token) || objects.length > cap };
    },
    async get(key) {
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        return res.Body ? new Uint8Array(await res.Body.transformToByteArray()) : null;
      } catch (err) {
        if ((err as { name?: string }).name === 'NoSuchKey') return null;
        throw err;
      }
    },
  };
}

export function fileReplayStore(root: string): ReplayStore {
  const pathFor = (key: string) => join(root, ...key.split('/'));
  return {
    async put(key, body) {
      const file = pathFor(key);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, body);
    },
    async list(prefix, cap) {
      const objects: StoredObject[] = [];
      const walk = async (dir: string): Promise<void> => {
        let entries;
        try {
          entries = await readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of entries) {
          const full = join(dir, e.name);
          if (e.isDirectory()) await walk(full);
          else {
            const key = relative(root, full).split(sep).join('/');
            if (!key.startsWith(prefix)) continue;
            const s = await stat(full);
            objects.push({ key, size: s.size, lastModified: s.mtimeMs });
          }
        }
      };
      await walk(root);
      return { objects: objects.slice(0, cap), truncated: objects.length > cap };
    },
    async get(key) {
      try {
        return new Uint8Array(await readFile(pathFor(key)));
      } catch {
        return null;
      }
    },
  };
}

export function memoryReplayStore(): ReplayStore & { objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async put(key, body) {
      objects.set(key, body);
    },
    async list(prefix, cap) {
      const all = [...objects.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, body]) => ({ key, size: body.byteLength, lastModified: 0 }));
      return { objects: all.slice(0, cap), truncated: all.length > cap };
    },
    async get(key) {
      return objects.get(key) ?? null;
    },
  };
}

let defaultStore: ReplayStore | null = null;

/** S3 only inside Lambda; REPLAY_STORE=s3 opts a local server in (to watch production recordings). */
export function getReplayStore(): ReplayStore {
  if (defaultStore) return defaultStore;
  const prefix = errorTrackingPrefix();
  const inLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME) || process.env.REPLAY_STORE === 's3';
  defaultStore = prefix && inLambda ? s3ReplayStore(errorTableNames(prefix).sourceMapBucket) : fileReplayStore(join(tmpdir(), 'ashtonspina-replays'));
  return defaultStore;
}

export function setReplayStoreForTests(store: ReplayStore | null): void {
  defaultStore = store;
}
