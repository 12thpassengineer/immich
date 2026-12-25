import { ChecksumAlgorithm } from 'src/enum.js';
import type { AssetRepository } from 'src/repositories/asset.repository.js';
import type { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { getHostPolicy } from 'src/utils/host-policy.js';

type LibraryCopyRepos = {
  asset: Pick<AssetRepository, 'getLibraryAssetsBySize' | 'update'>;
  crypto: Pick<CryptoRepository, 'hashFile'>;
};

type UploadedFile = { ownerId: string; name: string; size: number; checksum: Buffer };

export const findLibraryCopy = async (
  { asset, crypto }: LibraryCopyRepos,
  { ownerId, name, size, checksum }: UploadedFile,
): Promise<string | undefined> => {
  if (!getHostPolicy()) {
    return;
  }

  for (const { id, originalPath } of await asset.getLibraryAssetsBySize(ownerId, size, name)) {
    const actual = await crypto.hashFile(originalPath).catch(() => null);
    if (!actual?.equals(checksum)) {
      continue;
    }

    await asset.update({ id, checksum, checksumAlgorithm: ChecksumAlgorithm.sha1File }).catch(() => {});
    return id;
  }
};
