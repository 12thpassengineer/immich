import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { clearEnvCache } from 'src/repositories/config.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { HostPolicy, canWrite, getHostStorage, hasHostRoom, requireHostStorage } from 'src/utils/host-policy.js';
import { automock } from 'test/utils.js';

type Change = (sut: StorageRepository, photo: string, other: string) => unknown;

const changes: [string, Change][] = [
  ['overwrite a photo', (sut, photo) => sut.overwriteFile(photo, Buffer.from('changed'))],
  ['replace a photo', (sut, photo) => sut.createOrOverwriteFile(photo, Buffer.from('changed'))],
  ['add a file', (sut, photo) => sut.createFile(`${photo}.xmp`, Buffer.from('new'))],
  ['write to a new file', (sut, photo) => sut.createWriteStream(`${photo}.xmp`)],
  ['copy onto a photo', (sut, photo, other) => sut.copyFile(other, photo)],
  ['move a photo away', (sut, photo, other) => sut.rename(photo, `${other}.moved`)],
  ['move onto a photo', (sut, photo, other) => sut.rename(other, photo)],
  ['change the date of a photo', (sut, photo) => sut.utimes(photo, new Date(0), new Date(0))],
  ['delete a photo', (sut, photo) => sut.unlink(photo)],
  ['delete the folder', (sut, photo) => sut.unlinkDir(dirname(photo), { recursive: true })],
  ['tidy the folder', (sut, photo) => sut.removeEmptyDirs(dirname(photo))],
  ['add a folder', (sut, photo) => sut.mkdirSync(join(dirname(photo), 'new'))],
];

const used = 100;

const newRepos = (available: number) => ({
  user: { getTotalUsage: () => Promise.resolve(used) },
  storage: { checkDiskUsage: () => Promise.resolve({ available, free: available, total: 10_000 }) },
});

describe('host policy', () => {
  let root: string;
  let media: string;
  let outside: string;
  let policies = 0;

  const usePolicy = (policy: Partial<HostPolicy> = {}) => {
    const file = join(root, `policy-${policies++}.json`);
    writeFileSync(
      file,
      JSON.stringify({ storageLimitInBytes: null, reservedInBytes: 0, writableFolders: [], ...policy }),
    );
    vi.stubEnv('IMMICH_HOST_POLICY_FILE', file);
    vi.stubEnv('IMMICH_MEDIA_LOCATION', media);
    clearEnvCache();
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'host-policy-'));
    media = join(root, 'media');
    outside = join(root, 'photos');
    mkdirSync(media);
    mkdirSync(outside);
    clearEnvCache();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    clearEnvCache();
    rmSync(root, { recursive: true });
  });

  describe('canWrite', () => {
    it('should allow everything without a policy', () => {
      expect(canWrite(join(outside, 'a.jpg'))).toBe(true);
    });

    it('should only allow the media location by default', () => {
      usePolicy();

      expect(canWrite(join(media, 'upload', 'a.jpg'))).toBe(true);
      expect(canWrite(media)).toBe(true);
      expect(canWrite(join(outside, 'a.jpg'))).toBe(false);
      expect(canWrite(`${media}-other/a.jpg`)).toBe(false);
      expect(canWrite(join(media, '..', 'photos', 'a.jpg'))).toBe(false);
    });

    it('should allow a folder once the policy names it', () => {
      usePolicy({ writableFolders: [outside] });

      expect(canWrite(join(outside, 'trip', 'a.jpg'))).toBe(true);
      expect(canWrite(join(root, 'elsewhere', 'a.jpg'))).toBe(false);
    });
  });

  describe(StorageRepository.name, () => {
    let sut: StorageRepository;
    let photo: string;
    let other: string;

    beforeEach(() => {
      // eslint-disable-next-line no-sparse-arrays
      sut = new StorageRepository(automock(LoggingRepository, { args: [, { getEnv: () => ({}) }], strict: false }));
      photo = join(outside, 'photo.jpg');
      other = join(media, 'other.jpg');
      writeFileSync(photo, 'original');
      writeFileSync(other, 'other');
    });

    it.each(changes)('should not %s in a read-only folder', async (_, change) => {
      usePolicy();
      const { mtimeMs } = statSync(photo);

      await expect(async () => {
        await change(sut, photo, other);
      }).rejects.toThrow('EROFS');

      expect(readdirSync(outside)).toEqual(['photo.jpg']);
      expect(readFileSync(photo, 'utf8')).toBe('original');
      expect(statSync(photo).mtimeMs).toBe(mtimeMs);
      expect(readFileSync(other, 'utf8')).toBe('other');
    });

    it('should delete a photo in a writable folder', async () => {
      usePolicy({ writableFolders: [outside] });

      await sut.unlink(photo);

      expect(readdirSync(outside)).toEqual([]);
    });
  });

  describe('getHostStorage', () => {
    it('should report nothing without a policy', async () => {
      await expect(getHostStorage(newRepos(1000))).resolves.toBeUndefined();
    });

    it('should report the limit', async () => {
      usePolicy({ storageLimitInBytes: 500 });

      await expect(getHostStorage(newRepos(1000))).resolves.toEqual({
        used,
        total: 500,
        spare: 1000,
        available: 400,
      });
    });

    it('should count previews and other files toward the limit', async () => {
      usePolicy({ storageLimitInBytes: 500, otherUsageInBytes: 250 });

      await expect(getHostStorage(newRepos(1000))).resolves.toMatchObject({ used: 350, total: 500, available: 150 });
      await expect(requireHostStorage(newRepos(1000), 151, { isStored: false })).rejects.toThrow();
    });

    it('should not offer more than the disk has', async () => {
      usePolicy({ storageLimitInBytes: 500, reservedInBytes: 50 });

      await expect(getHostStorage(newRepos(200))).resolves.toMatchObject({ total: 500, available: 150 });
    });
  });

  describe('hasHostRoom', () => {
    it('should allow previews without a policy', async () => {
      await expect(hasHostRoom(newRepos(0))).resolves.toBe(true);
    });

    it.each([
      { otherUsageInBytes: 399, expected: true },
      { otherUsageInBytes: 400, expected: false },
    ])('should be $expected with $otherUsageInBytes bytes of previews', async ({ otherUsageInBytes, expected }) => {
      usePolicy({ storageLimitInBytes: 500, otherUsageInBytes });

      await expect(hasHostRoom(newRepos(1000))).resolves.toBe(expected);
    });
  });

  describe('requireHostStorage', () => {
    it.each([
      { name: 'an upload up to the limit', limit: 500, size: 400, available: 1000 },
      { name: 'an upload without a limit', limit: null, size: 900, available: 1000 },
    ])('should allow $name', async ({ limit, size, available }) => {
      usePolicy({ storageLimitInBytes: limit });

      await expect(requireHostStorage(newRepos(available), size, { isStored: false })).resolves.toBeUndefined();
    });

    it.each([
      { name: 'an upload past the limit', limit: 500, size: 401, available: 1000, isStored: false },
      { name: 'a stored upload past the limit', limit: 500, size: 401, available: 1000, isStored: true },
      { name: 'an upload the disk has no room for', limit: 5000, size: 951, available: 1000, isStored: false },
      { name: 'a stored upload that filled the disk', limit: 5000, size: 10, available: 50, isStored: true },
    ])('should refuse $name', async ({ limit, size, available, isStored }) => {
      usePolicy({ storageLimitInBytes: limit, reservedInBytes: 50 });

      await expect(requireHostStorage(newRepos(available), size, { isStored })).rejects.toThrow(
        'Quota has been exceeded!',
      );
    });
  });
});
