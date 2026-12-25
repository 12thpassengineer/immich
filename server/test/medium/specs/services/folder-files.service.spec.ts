import { Kysely } from 'kysely';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AssetFileType, AssetStatus, ChecksumAlgorithm } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { clearEnvCache } from 'src/repositories/config.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { FolderRepository } from 'src/repositories/folder.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LibraryRepository } from 'src/repositories/library.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { ResourceRepository } from 'src/repositories/resource.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { FolderService } from 'src/services/folder.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let database: Kysely<DB>;
let root: string;

beforeAll(async () => {
  database = await getKyselyDB();
});

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'folder-files-')));
});

afterEach(() => {
  vi.unstubAllEnvs();
  clearEnvCache();
  rmSync(root, { recursive: true, force: true });
});

const setup = async () => {
  const { sut, ctx } = newMediumService(FolderService, {
    database,
    real: [
      AccessRepository,
      AssetRepository,
      CryptoRepository,
      FolderRepository,
      LibraryRepository,
      StorageRepository,
      UserRepository,
    ],
    mock: [EventRepository, JobRepository, LoggingRepository, ResourceRepository],
  });
  ctx.getMock(EventRepository).emit.mockResolvedValue();
  ctx.getMock(JobRepository).queue.mockResolvedValue();

  const { user } = await ctx.newUser({ isAdmin: true });
  const auth = factory.auth({ user: { ...user, isAdmin: true } });
  const library = join(root, 'Photos');
  mkdirSync(library);
  const { id: libraryId } = await ctx.get(LibraryRepository).create({
    ownerId: user.id,
    name: 'Photos',
    importPaths: [library],
    exclusionPatterns: [],
  });

  const newPhoto = async (path: string, { sidecar = false } = {}) => {
    const originalPath = join(library, path);
    mkdirSync(join(originalPath, '..'), { recursive: true });
    writeFileSync(originalPath, `photo ${path}`);
    const { asset } = await ctx.newAsset({
      ownerId: user.id,
      libraryId,
      originalPath,
      isExternal: true,
      checksum: ctx.get(CryptoRepository).hashSha1(`path:${originalPath}`),
      checksumAlgorithm: ChecksumAlgorithm.sha1Path,
    });
    if (sidecar) {
      writeFileSync(`${originalPath}.xmp`, 'details');
      const file = { assetId: asset.id, type: AssetFileType.Sidecar, path: `${originalPath}.xmp` };
      await ctx.get(AssetRepository).upsertFile(file);
    }
    await ctx.get(FolderRepository).syncLibrary(libraryId);
    return asset;
  };
  const getOwn = async () => {
    const folders = await sut.getAll(auth);
    return folders.filter(({ owner }) => owner.id === user.id);
  };
  const find = async (name: string) => {
    const folders = await getOwn();
    return folders.find((folder) => folder.name === name)!;
  };
  const read = (id: string) => database.selectFrom('asset').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  const expectPhoto = async (id: string, path: string) => {
    const asset = await read(id);
    const expected = join(library, path);
    expect(asset.originalPath).toBe(expected);
    expect(asset.checksum).toEqual(ctx.get(CryptoRepository).hashSha1(`path:${expected}`));
    expect(existsSync(expected)).toBe(true);
  };
  return { sut, ctx, auth, user, library, libraryId, newPhoto, getOwn, find, read, expectPhoto };
};

const refuse = () => Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }));

const makeReadOnly = () => {
  const file = join(root, 'policy.json');
  writeFileSync(file, JSON.stringify({ storageLimitInBytes: null, reservedInBytes: 0, writableFolders: [] }));
  vi.stubEnv('IMMICH_HOST_POLICY_FILE', file);
  vi.stubEnv('IMMICH_MEDIA_LOCATION', join(root, 'media'));
  clearEnvCache();
};

describe(FolderService.name, () => {
  it('should make a folder on the computer', async () => {
    const { sut, auth, library, newPhoto, find } = await setup();
    await newPhoto('one.jpg');
    const top = await find('Photos');

    await expect(sut.create(auth, { name: 'Goa', parentId: top.id })).resolves.toMatchObject({ name: 'Goa' });
    expect(readdirSync(library).toSorted()).toEqual(['Goa', 'one.jpg']);
    await expect(sut.create(auth, { name: 'Goa', parentId: top.id })).rejects.toThrow('already');
    await expect(sut.create(auth, { name: 'a:b', parentId: top.id })).rejects.toThrow('cannot be used');
    await expect(sut.create(auth, { name: '..', parentId: top.id })).rejects.toThrow('cannot be used');
  });

  it('should rename a folder with everything in it, and keep every photo the same photo', async () => {
    const { sut, ctx, auth, library, libraryId, newPhoto, getOwn, find, expectPhoto } = await setup();
    const one = await newPhoto('Goa/one.jpg', { sidecar: true });
    const two = await newPhoto('Goa/Beach/two.jpg');
    const similar = await newPhoto('Goa 2/three.jpg');
    const { id } = await find('Goa');

    await sut.update(auth, id, { name: 'Goa 2024' });

    await expectPhoto(one.id, 'Goa 2024/one.jpg');
    await expectPhoto(two.id, 'Goa 2024/Beach/two.jpg');
    await expectPhoto(similar.id, 'Goa 2/three.jpg');
    expect(existsSync(join(library, 'Goa'))).toBe(false);
    expect(readFileSync(join(library, 'Goa 2024/one.jpg.xmp'), 'utf8')).toBe('details');
    const sidecar = await database
      .selectFrom('asset_file')
      .select('path')
      .where('assetId', '=', one.id)
      .executeTakeFirstOrThrow();
    expect(sidecar.path).toBe(join(library, 'Goa 2024/one.jpg.xmp'));

    await ctx.get(FolderRepository).syncLibrary(libraryId);
    const folders = await getOwn();
    expect(folders.map(({ name }) => name).toSorted()).toEqual(['Beach', 'Goa 2', 'Goa 2024', 'Photos']);
  });

  it('should move a folder into another one, but never into itself', async () => {
    const { sut, auth, newPhoto, find, expectPhoto } = await setup();
    const one = await newPhoto('Goa/Beach/one.jpg');
    await newPhoto('Trips/two.jpg');
    const [goa, beach, trips] = [await find('Goa'), await find('Beach'), await find('Trips')];

    await expect(sut.update(auth, goa.id, { parentId: beach.id })).rejects.toThrow('into itself');
    await expect(sut.update(auth, goa.id, { parentId: null })).rejects.toThrow('same external library');
    await sut.update(auth, goa.id, { parentId: trips.id });

    await expectPhoto(one.id, 'Trips/Goa/Beach/one.jpg');
    expect(await find('Beach')).toMatchObject({ parentId: goa.id });
    expect(await find('Goa')).toMatchObject({ parentId: trips.id });
  });

  it('should never replace a file or folder', async () => {
    const { sut, auth, library, newPhoto, find, expectPhoto } = await setup();
    const one = await newPhoto('Goa/photo.jpg');
    const two = await newPhoto('Paris/photo.jpg');
    const [goa, paris] = [await find('Goa'), await find('Paris')];

    await expect(sut.update(auth, goa.id, { name: 'Paris' })).rejects.toThrow('already');
    await expect(sut.addAssets(auth, paris.id, { ids: [one.id] })).rejects.toThrow('already a file');
    await expectPhoto(one.id, 'Goa/photo.jpg');
    await expectPhoto(two.id, 'Paris/photo.jpg');
    expect(readFileSync(join(library, 'Paris/photo.jpg'), 'utf8')).toBe('photo Paris/photo.jpg');
  });

  it('should change nothing when the computer refuses', async () => {
    const { sut, ctx, auth, newPhoto, find, expectPhoto } = await setup();
    const one = await newPhoto('Goa/one.jpg', { sidecar: true });
    await newPhoto('Paris/two.jpg');
    const [goa, paris] = [await find('Goa'), await find('Paris')];
    const storage = ctx.get(StorageRepository);

    const spy = vi.spyOn(storage, 'rename').mockImplementationOnce(refuse);
    await expect(sut.update(auth, goa.id, { name: 'New' })).rejects.toThrow('Another program');
    await expectPhoto(one.id, 'Goa/one.jpg');
    expect(await find('Goa')).toMatchObject({ id: goa.id });

    spy.mockRestore();
    const rename = storage.rename.bind(storage);
    vi.spyOn(storage, 'rename').mockImplementation((from, to) => (from.endsWith('.xmp') ? refuse() : rename(from, to)));
    await expect(sut.addAssets(auth, paris.id, { ids: [one.id] })).rejects.toThrow('Another program');
    await expectPhoto(one.id, 'Goa/one.jpg');
  });

  it('should move an uploaded photo into a folder on the computer', async () => {
    const { sut, ctx, auth, user, library, libraryId, newPhoto, find, read, expectPhoto } = await setup();
    await newPhoto('Goa/one.jpg');
    const goa = await find('Goa');
    const uploaded = join(root, 'media-upload.jpg');
    writeFileSync(uploaded, 'uploaded');
    const { asset } = await ctx.newAsset({
      ownerId: user.id,
      originalPath: uploaded,
      originalFileName: 'Sunset: day 1?.jpg',
    });

    await sut.addAssets(auth, goa.id, { ids: [asset.id] });

    await expectPhoto(asset.id, 'Goa/Sunset_ day 1_.jpg');
    expect(readFileSync(join(library, 'Goa/Sunset_ day 1_.jpg'), 'utf8')).toBe('uploaded');
    expect(existsSync(uploaded)).toBe(false);
    await expect(read(asset.id)).resolves.toMatchObject({ libraryId, isExternal: true });
    expect(await find('Goa')).toMatchObject({ assetCount: 2 });
  });

  it('should put the photos of a deleted folder in the trash, and bring the folder back with them', async () => {
    const { sut, ctx, auth, library, newPhoto, find, read } = await setup();
    const one = await newPhoto('Goa/one.jpg');
    const { id } = await find('Goa');

    await sut.delete(auth, id);
    await expect(read(one.id)).resolves.toMatchObject({ status: AssetStatus.Trashed });
    expect(existsSync(join(library, 'Goa/one.jpg'))).toBe(true);
    await expect(find('Goa')).resolves.toBeUndefined();

    await ctx.get(AssetRepository).updateAll([one.id], { deletedAt: null, status: AssetStatus.Active });
    await expect(find('Goa')).resolves.toMatchObject({ id });
  });

  it('should not touch a read-only folder', async () => {
    const { sut, auth, library, newPhoto, find, expectPhoto } = await setup();
    const one = await newPhoto('Goa/one.jpg');
    await newPhoto('Paris/two.jpg');
    makeReadOnly();
    const [goa, paris] = [await find('Goa'), await find('Paris')];

    expect(goa).toMatchObject({ isReadOnly: true, permissions: { canAdd: false } });
    await expect(sut.create(auth, { name: 'New', parentId: goa.id })).rejects.toThrow('read-only');
    await expect(sut.update(auth, goa.id, { name: 'New' })).rejects.toThrow('read-only');
    await expect(sut.update(auth, goa.id, { parentId: paris.id })).rejects.toThrow('read-only');
    await expect(sut.delete(auth, goa.id)).rejects.toThrow('read-only');
    await expect(sut.addAssets(auth, paris.id, { ids: [one.id] })).rejects.toThrow('read-only');
    await expectPhoto(one.id, 'Goa/one.jpg');
    expect(readdirSync(library).toSorted()).toEqual(['Goa', 'Paris']);
  });

  it('should only let people change what they were allowed to', async () => {
    const { sut, ctx, auth, newPhoto, find, expectPhoto } = await setup();
    const one = await newPhoto('Goa/Beach/one.jpg');
    const [top, goa, beach] = [await find('Photos'), await find('Goa'), await find('Beach')];
    const { user } = await ctx.newUser();
    const other = factory.auth({ user });
    const view = { canDownload: true, canAdd: true, canEdit: false, canShare: false };

    await sut.setUser(auth, goa.id, user.id, view);
    await expect(sut.update(other, beach.id, { name: 'New' })).rejects.toThrow('folder.update');
    await expect(sut.delete(other, beach.id)).rejects.toThrow('folder.update');
    await sut.setUser(auth, goa.id, user.id, { ...view, canEdit: true });
    await expect(sut.update(other, goa.id, { name: 'New' })).rejects.toThrow('folder.update');
    await sut.update(other, beach.id, { name: 'Sea' });
    await expectPhoto(one.id, 'Goa/Sea/one.jpg');
    await expect(sut.update(auth, top.id, { name: 'New' })).rejects.toThrow('top folder');
  });
});
