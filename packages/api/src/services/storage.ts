// File storage for tenant uploads (Phase 1: logos only). Keys are ALWAYS built by the server from the
// verified tenant id; a client never supplies a path. Layout: tenants/<tenant_id>/logo-<hash>.png
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const LOGO_KEY =
  /^tenants\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/logo-[0-9a-f]{16}\.png$/;

export function logoKey(tenantId: string, contentHash: string): string {
  const key = `tenants/${tenantId}/logo-${contentHash.slice(0, 16)}.png`;
  if (!LOGO_KEY.test(key)) throw new Error('invalid logo key');
  return key;
}

/** True only if `key` is a logo key that belongs to `tenantId`. */
export function isTenantLogoKey(key: string | null | undefined, tenantId: string): key is string {
  return !!key && LOGO_KEY.test(key) && key.startsWith(`tenants/${tenantId}/`);
}

export interface Storage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer | null>;
}

export class LocalDiskStorage implements Storage {
  private root: string;
  constructor(dir: string) {
    this.root = resolve(dir);
  }
  private path(key: string): string {
    if (!LOGO_KEY.test(key)) throw new Error('invalid storage key');
    return join(this.root, ...key.split('/'));
  }
  async put(key: string, data: Buffer): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data);
  }
  async get(key: string): Promise<Buffer | null> {
    try {
      return await readFile(this.path(key));
    } catch {
      return null;
    }
  }
}

export class MemoryStorage implements Storage {
  readonly files = new Map<string, Buffer>();
  async put(key: string, data: Buffer): Promise<void> {
    this.files.set(key, data);
  }
  async get(key: string): Promise<Buffer | null> {
    return this.files.get(key) ?? null;
  }
}
