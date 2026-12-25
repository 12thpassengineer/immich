import { Kysely } from 'kysely';
import { AssetVisibility, Permission } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { FolderRepository } from 'src/repositories/folder.repository.js';
import { LibraryRepository } from 'src/repositories/library.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { ResourceRepository } from 'src/repositories/resource.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { FolderService } from 'src/services/folder.service.js';
import { TimelineService } from 'src/services/timeline.service.js';
import { checkAccess } from 'src/utils/access.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let database: Kysely<DB>;

const real = [
  AccessRepository,
  AssetRepository,
  FolderRepository,
  LibraryRepository,
  PartnerRepository,
  UserRepository,
];
const setup = () => newMediumService(FolderService, { database, real, mock: [LoggingRepository, ResourceRepository] });

const VIEW = { canDownload: false, canAdd: false, canEdit: false, canShare: false };
const EVERYTHING = { canDownload: true, canAdd: true, canEdit: true, canShare: true };

const newPeople = async (ctx: ReturnType<typeof setup>['ctx']) => {
  const { user: admin } = await ctx.newUser({ isAdmin: true });
  const { user: member } = await ctx.newUser();
  const { user: other } = await ctx.newUser();
  return {
    admin: factory.auth({ user: { ...admin, isAdmin: true } }),
    member: factory.auth({ user: member }),
    other: factory.auth({ user: other }),
  };
};

type Auth = ReturnType<typeof factory.auth>;

const newLibraryFolder = async (ctx: ReturnType<typeof setup>['ctx'], owner: Auth) => {
  const library = await ctx.get(LibraryRepository).create({
    ownerId: owner.user.id,
    name: 'Photos',
    importPaths: ['D:/Photos'],
    exclusionPatterns: [],
  });
  const newPhoto = async (originalPath: string) => {
    const { asset } = await ctx.newAsset({
      ownerId: owner.user.id,
      libraryId: library.id,
      originalPath,
      isExternal: true,
    });
    await ctx.newExif({ assetId: asset.id, make: 'Canon' });
    await ctx.get(FolderRepository).syncLibrary(library.id);
    return asset;
  };
  return { newPhoto };
};

const can = async (ctx: ReturnType<typeof setup>['ctx'], auth: Auth, permission: Permission, id: string) => {
  const allowed = await checkAccess(ctx.get(AccessRepository), { auth, permission, ids: new Set([id]) });
  return allowed.has(id);
};

const getBuckets = (auth: Auth, dto: { withPartners?: boolean; folderId?: string }) => {
  const { sut } = newMediumService(TimelineService, { database, real, mock: [LoggingRepository] });
  return sut.getTimeBuckets(auth, dto);
};
const countPhotos = async (auth: Auth, dto: { withPartners?: boolean; folderId?: string }) => {
  const buckets = await getBuckets(auth, dto);
  return buckets.reduce((sum, { count }) => sum + Number(count), 0);
};

const findGoa = async (sut: FolderService, auth: Auth) => {
  const folders = await sut.getAll(auth);
  return folders.find(({ name, owner }) => name === 'Goa' && owner.id === auth.user.id)!;
};

beforeAll(async () => {
  database = await getKyselyDB();
});

describe(FolderService.name, () => {
  describe('external libraries', () => {
    it('should show the folders of a library to the admin only', async () => {
      const { sut, ctx } = setup();
      const { admin, member } = await newPeople(ctx);
      const { newPhoto } = await newLibraryFolder(ctx, admin);
      await newPhoto('D:/Photos/Goa/Beach/one.jpg');
      await newPhoto('D:/Photos/Goa/two.jpg');

      const folders = await sut.getAll(admin);
      const own = folders.filter(({ owner }) => owner.id === admin.user.id);
      expect(own.map(({ name, assetCount }) => [name, assetCount])).toEqual([
        ['Photos', 0],
        ['Goa', 1],
        ['Beach', 1],
      ]);
      await expect(sut.getAll(member)).resolves.toEqual([]);
    });

    it('should share a folder with everything in it, also what is added later, and nothing else', async () => {
      const { sut, ctx } = setup();
      const { admin, member, other } = await newPeople(ctx);
      const { newPhoto } = await newLibraryFolder(ctx, admin);
      const inside = await newPhoto('D:/Photos/Goa/Beach/one.jpg');
      const similar = await newPhoto('D:/Photos/Goa 2/two.jpg');
      const goa = await findGoa(sut, admin);

      await expect(can(ctx, member, Permission.AssetView, inside.id)).resolves.toBe(false);
      await sut.setUser(admin, goa.id, member.user.id, VIEW);
      const later = await newPhoto('D:/Photos/Goa/New/three.jpg');

      await expect(can(ctx, member, Permission.AssetView, inside.id)).resolves.toBe(true);
      await expect(can(ctx, member, Permission.AssetView, later.id)).resolves.toBe(true);
      await expect(can(ctx, member, Permission.AssetView, similar.id)).resolves.toBe(false);
      await expect(can(ctx, other, Permission.AssetView, inside.id)).resolves.toBe(false);
      const seen = await sut.getAll(member);
      expect(seen.map(({ name, parentId }) => [name, parentId === null])).toEqual([
        ['Goa', true],
        ['Beach', false],
        ['New', false],
      ]);
      expect(seen[0].path).toBe('Goa');

      await sut.removeUser(admin, goa.id, member.user.id);
      await expect(can(ctx, member, Permission.AssetView, inside.id)).resolves.toBe(false);
      await expect(sut.getAll(member)).resolves.toEqual([]);
    });

    it('should not show locked or archived photos of a shared folder', async () => {
      const { sut, ctx } = setup();
      const { admin, member } = await newPeople(ctx);
      const { newPhoto } = await newLibraryFolder(ctx, admin);
      const asset = await newPhoto('D:/Photos/Goa/one.jpg');
      const goa = await findGoa(sut, admin);
      await sut.setUser(admin, goa.id, member.user.id, EVERYTHING);

      for (const visibility of [AssetVisibility.Locked, AssetVisibility.Archive]) {
        await ctx.get(AssetRepository).update({ id: asset.id, visibility });
        await expect(can(ctx, member, Permission.AssetView, asset.id)).resolves.toBe(false);
      }
    });

    it('should let only the admin share, or someone the admin allowed to', async () => {
      const { sut, ctx } = setup();
      const { admin, member, other } = await newPeople(ctx);
      const { newPhoto } = await newLibraryFolder(ctx, member);
      await newPhoto('D:/Photos/Goa/one.jpg');
      const goa = await findGoa(sut, member);

      expect(goa.canManage).toBe(false);
      await expect(sut.setUser(member, goa.id, other.user.id, VIEW)).rejects.toThrow('folder.share');
      await sut.setUser(admin, goa.id, other.user.id, { ...VIEW, canShare: true });

      const { user: fourth } = await ctx.newUser();
      await expect(sut.setUser(other, goa.id, fourth.id, { ...VIEW, canDownload: true })).rejects.toThrow(
        'permissions that you have',
      );
      await sut.setUser(other, goa.id, fourth.id, VIEW);
      await expect(sut.getUsers(factory.auth({ user: fourth }), goa.id)).rejects.toThrow('folder.share');
    });
  });

  describe('permissions', () => {
    it.each([
      { permissions: VIEW, download: false, edit: false },
      { permissions: { ...VIEW, canDownload: true }, download: true, edit: false },
      { permissions: { ...VIEW, canEdit: true }, download: false, edit: true },
    ])('should apply $permissions', async ({ permissions, download, edit }) => {
      const { sut, ctx } = setup();
      const { member, other } = await newPeople(ctx);
      const { asset } = await ctx.newAsset({ ownerId: member.user.id });
      const folder = await sut.create(member, { name: 'Trip' });
      await sut.addAssets(member, folder.id, { ids: [asset.id] });
      await sut.setUser(member, folder.id, other.user.id, permissions);

      await expect(can(ctx, other, Permission.AssetView, asset.id)).resolves.toBe(true);
      await expect(can(ctx, other, Permission.AssetDownload, asset.id)).resolves.toBe(download);
      await expect(can(ctx, other, Permission.AssetUpdate, asset.id)).resolves.toBe(edit);
      await expect(can(ctx, other, Permission.AssetDelete, asset.id)).resolves.toBe(edit);
      await expect(can(ctx, other, Permission.AssetShare, asset.id)).resolves.toBe(false);
    });

    it('should let someone add only their own photos, which the owner can then see', async () => {
      const { sut, ctx } = setup();
      const { member, other } = await newPeople(ctx);
      const folder = await sut.create(member, { name: 'Wedding' });
      const { asset: mine } = await ctx.newAsset({ ownerId: member.user.id });
      const { asset: theirs } = await ctx.newAsset({ ownerId: other.user.id });

      await sut.setUser(member, folder.id, other.user.id, VIEW);
      await expect(sut.addAssets(other, folder.id, { ids: [theirs.id] })).rejects.toThrow('access');
      await sut.setUser(member, folder.id, other.user.id, { ...VIEW, canAdd: true });
      await expect(sut.addAssets(other, folder.id, { ids: [mine.id] })).rejects.toThrow('your own photos');
      await sut.addAssets(other, folder.id, { ids: [theirs.id] });

      await expect(can(ctx, member, Permission.AssetView, theirs.id)).resolves.toBe(true);
      await expect(can(ctx, member, Permission.AssetDelete, theirs.id)).resolves.toBe(false);
      await sut.removeAssets(member, folder.id, { ids: [theirs.id] });
      await expect(can(ctx, member, Permission.AssetView, theirs.id)).resolves.toBe(false);
    });

    it('should keep upload folders private from the admin', async () => {
      const { sut, ctx } = setup();
      const { admin, member } = await newPeople(ctx);
      const folder = await sut.create(member, { name: 'Private' });

      const seen = await sut.getAll(admin);
      expect(seen.some(({ id }) => id === folder.id)).toBe(false);
      await expect(sut.getUsers(admin, folder.id)).rejects.toThrow('folder.share');
      await expect(sut.delete(admin, folder.id)).rejects.toThrow('folder.update');
    });
  });

  describe('upload folders', () => {
    it('should rename a folder with its subfolders, and keep the photos when it is deleted', async () => {
      const { sut, ctx } = setup();
      const { member } = await newPeople(ctx);
      const trip = await sut.create(member, { name: 'Trip' });
      const day = await sut.create(member, { name: 'Day 1', parentId: trip.id });
      const { asset } = await ctx.newAsset({ ownerId: member.user.id });
      await sut.addAssets(member, day.id, { ids: [asset.id] });
      await expect(sut.create(member, { name: 'Trip' })).resolves.toMatchObject({ id: trip.id });

      await sut.update(member, trip.id, { name: 'Goa' });
      const folders = await sut.getAll(member);
      expect(folders.map(({ path }) => path)).toEqual(['/Goa', '/Goa/Day 1']);

      await sut.delete(member, trip.id);
      await expect(sut.getAll(member)).resolves.toEqual([]);
      await expect(can(ctx, member, Permission.AssetView, asset.id)).resolves.toBe(true);
    });
  });

  describe('timeline', () => {
    it('should show a shared folder in the timeline only after the user chooses it', async () => {
      const { sut, ctx } = setup();
      const { member, other } = await newPeople(ctx);
      const trip = await sut.create(member, { name: 'Trip' });
      const day = await sut.create(member, { name: 'Day 1', parentId: trip.id });
      const { asset } = await ctx.newAsset({ ownerId: member.user.id });
      await ctx.newExif({ assetId: asset.id, make: 'Canon' });
      await sut.addAssets(member, day.id, { ids: [asset.id] });
      await expect(getBuckets(other, { folderId: trip.id })).rejects.toThrow('folder.read');

      await sut.setUser(member, trip.id, other.user.id, VIEW);
      await expect(countPhotos(other, { folderId: trip.id })).resolves.toBe(1);
      await expect(countPhotos(other, { withPartners: true })).resolves.toBe(0);
      await sut.setTimeline(other, trip.id, { inTimeline: true });
      await expect(countPhotos(other, { withPartners: true })).resolves.toBe(1);
      await expect(countPhotos(other, {})).resolves.toBe(0);

      await sut.removeUser(other, trip.id, other.user.id);
      await expect(countPhotos(other, { withPartners: true })).resolves.toBe(0);
      await expect(sut.setTimeline(other, trip.id, { inTimeline: true })).rejects.toThrow('not shared with you');
    });
  });
});
