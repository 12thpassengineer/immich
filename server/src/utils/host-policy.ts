import { BadRequestException } from '@nestjs/common';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import z from 'zod';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import type { DiskUsage } from 'src/repositories/storage.repository.js';
import { isWindows } from 'src/utils/platform.js';

const HostPolicySchema = z.object({
  storageLimitInBytes: z.int().min(1).nullable(),
  reservedInBytes: z.int().min(0),
  otherUsageInBytes: z.int().min(0).default(0),
  writableFolders: z.array(z.string()),
});

export type HostPolicy = z.infer<typeof HostPolicySchema>;

type HostStorageRepos = {
  user: { getTotalUsage(): Promise<number> };
  storage: { checkDiskUsage(folder: string): Promise<DiskUsage> };
};

let cached: { file: string; modifiedAt: number; policy: HostPolicy } | undefined;

const getStorageEnv = () => new ConfigRepository().getEnv().storage;

export const getHostPolicy = (): HostPolicy | undefined => {
  const { policyFile } = getStorageEnv();
  if (!policyFile) {
    return;
  }

  const { mtimeMs } = statSync(policyFile);
  if (cached?.file !== policyFile || cached.modifiedAt !== mtimeMs) {
    const policy = HostPolicySchema.parse(JSON.parse(readFileSync(policyFile, 'utf8')));
    cached = { file: policyFile, modifiedAt: mtimeMs, policy };
  }

  return cached.policy;
};

const asFolder = (path: string) => {
  const absolute = isWindows ? resolve(path).replaceAll('\\', '/').toLowerCase() : resolve(path);
  return absolute.endsWith('/') ? absolute : `${absolute}/`;
};

export const canWrite = (path: string): boolean => {
  const policy = getHostPolicy();
  if (!policy) {
    return true;
  }

  const target = asFolder(path);
  const folders = [getStorageEnv().mediaLocation, ...policy.writableFolders];
  return folders.some((folder) => folder !== undefined && target.startsWith(asFolder(folder)));
};

export const requireWritable = (...paths: string[]) => {
  for (const path of paths) {
    if (!canWrite(path)) {
      throw Object.assign(new Error(`EROFS: read-only folder, write '${path}'`), { code: 'EROFS', path });
    }
  }
};

export const getHostStorage = async ({ user, storage }: HostStorageRepos) => {
  const policy = getHostPolicy();
  const { mediaLocation } = getStorageEnv();
  if (!policy || !mediaLocation) {
    return;
  }

  const [uploaded, disk] = await Promise.all([user.getTotalUsage(), storage.checkDiskUsage(mediaLocation)]);
  const used = Number(uploaded) + policy.otherUsageInBytes;
  const spare = Math.max(0, disk.available - policy.reservedInBytes);
  const total = policy.storageLimitInBytes ?? used + spare;
  return { used, total, spare, available: Math.max(0, Math.min(total - used, spare)) };
};

export const requireHostStorage = async (
  repos: HostStorageRepos,
  size: number,
  { isStored }: { isStored: boolean },
) => {
  const hostStorage = await getHostStorage(repos);
  if (!hostStorage) {
    return;
  }

  const { used, total, spare } = hostStorage;
  const isDiskFull = isStored ? spare === 0 : spare < size;
  if (isDiskFull || used + size > total) {
    throw new BadRequestException('Quota has been exceeded!');
  }
};

export const hasHostRoom = async (repos: HostStorageRepos) => {
  const hostStorage = await getHostStorage(repos);
  return !hostStorage || hostStorage.available > 0;
};
