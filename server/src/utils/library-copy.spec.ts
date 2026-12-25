import { ChecksumAlgorithm } from 'src/enum.js';
import { getHostPolicy } from 'src/utils/host-policy.js';
import { findLibraryCopy } from 'src/utils/library-copy.js';

vi.mock('src/utils/host-policy.js', () => ({ getHostPolicy: vi.fn() }));

const checksum = Buffer.from('content');
const file = { ownerId: 'owner', name: 'a.jpg', size: 100, checksum };

const newRepos = (files: Record<string, Buffer | Error>) => ({
  asset: {
    getLibraryAssetsBySize: vi
      .fn()
      .mockResolvedValue(Object.keys(files).map((path) => ({ id: `id:${path}`, originalPath: path }))),
    update: vi.fn().mockResolvedValue(undefined),
  },
  crypto: {
    hashFile: vi.fn((path) => {
      const result = files[path as string];
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
    }),
  },
});

describe('findLibraryCopy', () => {
  beforeEach(() => {
    vi.mocked(getHostPolicy).mockReturnValue({
      storageLimitInBytes: null,
      reservedInBytes: 0,
      otherUsageInBytes: 0,
      writableFolders: [],
    });
  });

  it('should do nothing without a host policy', async () => {
    vi.mocked(getHostPolicy).mockReturnValue(undefined);
    const repos = newRepos({ '/a.jpg': checksum });

    await expect(findLibraryCopy(repos, file)).resolves.toBeUndefined();
    expect(repos.asset.getLibraryAssetsBySize).not.toHaveBeenCalled();
  });

  it('should find a file with the same content and remember its checksum', async () => {
    const repos = newRepos({ '/other.jpg': Buffer.from('other'), '/a.jpg': checksum });

    await expect(findLibraryCopy(repos, file)).resolves.toBe('id:/a.jpg');
    expect(repos.asset.getLibraryAssetsBySize).toHaveBeenCalledWith('owner', 100, 'a.jpg');
    expect(repos.asset.update).toHaveBeenCalledExactlyOnceWith({
      id: 'id:/a.jpg',
      checksum,
      checksumAlgorithm: ChecksumAlgorithm.sha1File,
    });
  });

  it('should not match a file with other content', async () => {
    const repos = newRepos({ '/other.jpg': Buffer.from('other') });

    await expect(findLibraryCopy(repos, file)).resolves.toBeUndefined();
    expect(repos.asset.update).not.toHaveBeenCalled();
  });

  it('should skip a file it cannot read', async () => {
    const repos = newRepos({ '/missing.jpg': new Error('ENOENT'), '/a.jpg': checksum });

    await expect(findLibraryCopy(repos, file)).resolves.toBe('id:/a.jpg');
  });

  it('should still match when the library has the same photo twice', async () => {
    const repos = newRepos({ '/a.jpg': checksum });
    repos.asset.update.mockRejectedValue(new Error('duplicate key value violates unique constraint'));

    await expect(findLibraryCopy(repos, file)).resolves.toBe('id:/a.jpg');
  });
});
