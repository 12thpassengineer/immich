import { Injectable } from '@nestjs/common';
import { Kysely, Transaction, sql } from 'kysely';
import { jsonObjectFrom } from 'kysely/helpers/postgres';
import { InjectKysely } from 'nestjs-kysely';
import { columns } from 'src/database.js';
import { Chunked, DummyValue, GenerateSql } from 'src/decorators.js';
import { AssetFileType, AssetVisibility, ChecksumAlgorithm } from 'src/enum.js';
import { DB } from 'src/schema/index.js';
import { anyUuid, asUuid } from 'src/utils/database.js';
import { getFolderChain } from 'src/utils/folder.js';

export type FolderPermissions = {
  canDownload: boolean;
  canAdd: boolean;
  canEdit: boolean;
  canShare: boolean;
};

const directoryOf = sql<string>`coalesce(nullif(substring(asset."originalPath" from '^(.*)/[^/]*$'), ''), '/')`;

@Injectable()
export class FolderRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  @GenerateSql({ params: [DummyValue.UUID, { withLibraries: true }] })
  getAll(userId: string, { withLibraries }: { withLibraries: boolean }) {
    return this.db
      .selectFrom('folder')
      .leftJoinLateral(
        (eb) =>
          eb
            .selectFrom('folder_user')
            .select((eb) => [
              eb.fn.countAll<number>().as('shares'),
              eb.fn<boolean>('bool_or', ['folder_user.canDownload']).as('canDownload'),
              eb.fn<boolean>('bool_or', ['folder_user.canAdd']).as('canAdd'),
              eb.fn<boolean>('bool_or', ['folder_user.canEdit']).as('canEdit'),
              eb.fn<boolean>('bool_or', ['folder_user.canShare']).as('canShare'),
            ])
            .where('folder_user.userId', '=', asUuid(userId))
            .where('folder_user.folderId', '=', sql<string>`any(folder.ancestors)`)
            .as('access'),
        (join) => join.onTrue(),
      )
      .leftJoin('folder_user as share', (join) =>
        join.onRef('share.folderId', '=', 'folder.id').on('share.userId', '=', asUuid(userId)),
      )
      .select([
        'folder.id',
        'folder.ownerId',
        'folder.libraryId',
        'folder.parentId',
        'folder.name',
        'folder.path',
        'folder.deletedAt',
        'access.shares',
        'access.canDownload',
        'access.canAdd',
        'access.canEdit',
        'access.canShare',
        'share.inTimeline',
      ])
      .select((eb) =>
        jsonObjectFrom(eb.selectFrom('user').select(columns.user).whereRef('user.id', '=', 'folder.ownerId')).as(
          'owner',
        ),
      )
      .select((eb) =>
        eb
          .selectFrom('folder_asset')
          .innerJoin('asset', 'asset.id', 'folder_asset.assetId')
          .select((eb) => eb.fn.countAll<number>().as('count'))
          .whereRef('folder_asset.folderId', '=', 'folder.id')
          .where('asset.deletedAt', 'is', null)
          .where('asset.visibility', '=', sql.lit(AssetVisibility.Timeline))
          .as('assetCount'),
      )
      .select((eb) =>
        eb
          .selectFrom('folder_user')
          .select((eb) => eb.fn.countAll<number>().as('count'))
          .whereRef('folder_user.folderId', '=', 'folder.id')
          .as('userCount'),
      )
      .where((eb) =>
        eb.or([
          eb('folder.ownerId', '=', asUuid(userId)),
          eb('access.shares', '>', 0),
          ...(withLibraries ? [eb('folder.libraryId', 'is not', null)] : []),
        ]),
      )
      .orderBy('folder.path')
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  get(id: string) {
    return this.db.selectFrom('folder').selectAll().where('id', '=', asUuid(id)).executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  getPermissions(id: string, userId: string) {
    return this.db
      .selectFrom('folder')
      .innerJoin('folder_user', (join) => join.on('folder_user.folderId', '=', sql<string>`any(folder.ancestors)`))
      .select((eb) => [
        eb.fn.coalesce(eb.fn<boolean>('bool_or', ['folder_user.canDownload']), sql.lit(false)).as('canDownload'),
        eb.fn.coalesce(eb.fn<boolean>('bool_or', ['folder_user.canAdd']), sql.lit(false)).as('canAdd'),
        eb.fn.coalesce(eb.fn<boolean>('bool_or', ['folder_user.canEdit']), sql.lit(false)).as('canEdit'),
        eb.fn.coalesce(eb.fn<boolean>('bool_or', ['folder_user.canShare']), sql.lit(false)).as('canShare'),
      ])
      .where('folder.id', '=', asUuid(id))
      .where('folder_user.userId', '=', asUuid(userId))
      .executeTakeFirstOrThrow();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getDescendantIds(id: string) {
    const folders = await this.db
      .selectFrom('folder')
      .select('id')
      .where('ancestors', '@>', sql<string[]>`array[${id}]::uuid[]`)
      .execute();
    return folders.map(({ id }) => id);
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getTimelineFolderIds(userId: string) {
    const folders = await this.db
      .selectFrom('folder_user')
      .innerJoin('folder', (join) => join.on('folder_user.folderId', '=', sql<string>`any(folder.ancestors)`))
      .select('folder.id')
      .distinct()
      .where('folder_user.userId', '=', asUuid(userId))
      .where('folder_user.inTimeline', '=', true)
      .execute();
    return folders.map(({ id }) => id);
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getAudience(id: string) {
    const users = await this.db
      .selectFrom('folder')
      .innerJoin('folder as related', (join) =>
        join.on((eb) =>
          eb.or([
            eb('related.id', '=', sql<string>`any(folder.ancestors)`),
            eb('folder.id', '=', sql<string>`any(related.ancestors)`),
          ]),
        ),
      )
      .innerJoin('folder_user', 'folder_user.folderId', 'related.id')
      .select('folder_user.userId')
      .distinct()
      .where('folder.id', '=', asUuid(id))
      .execute();
    return users.map(({ userId }) => userId);
  }

  async create({ ownerId, name, parent }: { ownerId: string; name: string; parent?: { id: string } }) {
    const id = crypto.randomUUID();
    const parentFolder = parent && (await this.get(parent.id));
    return this.db
      .insertInto('folder')
      .values({
        id,
        ownerId,
        name,
        parentId: parentFolder?.id ?? null,
        path: `${parentFolder?.path ?? ''}/${name}`,
        ancestors: [...(parentFolder?.ancestors ?? []), id],
      })
      .onConflict((oc) =>
        oc
          .columns(['ownerId', 'path'])
          .where('libraryId', 'is', null)
          .doUpdateSet((eb) => ({ name: eb.ref('excluded.name'), deletedAt: null })),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  async relocate(
    id: string,
    target: { name: string; path: string; parent?: { id: string; ancestors: string[] } },
    { getChecksum, moveOnDisk }: { getChecksum: (path: string) => Buffer; moveOnDisk?: () => Promise<void> },
  ) {
    await this.db.transaction().execute(async (tx) => {
      const folder = await tx
        .selectFrom('folder')
        .selectAll()
        .where('id', '=', asUuid(id))
        .forUpdate()
        .executeTakeFirstOrThrow();
      const inFolder = sql<string[]>`array[${id}]::uuid[]`;
      const start = folder.path.length + 1;

      if (folder.libraryId) {
        const assets = await tx
          .selectFrom('asset')
          .innerJoin('folder_asset', 'folder_asset.assetId', 'asset.id')
          .innerJoin('folder', 'folder.id', 'folder_asset.folderId')
          .select(['asset.id', 'asset.originalPath'])
          .where('folder.ancestors', '@>', inFolder)
          .execute();
        const moved = assets.map((asset) => ({
          id: asset.id,
          path: target.path + asset.originalPath.slice(folder.path.length),
        }));
        await this.setPaths(tx, moved, getChecksum);
        await tx
          .updateTable('asset_file')
          .from('folder_asset')
          .innerJoin('folder', 'folder.id', 'folder_asset.folderId')
          .set({ path: sql<string>`${target.path}::text || substr(asset_file.path, ${start}::integer)` })
          .whereRef('folder_asset.assetId', '=', 'asset_file.assetId')
          .where('folder.ancestors', '@>', inFolder)
          .where('asset_file.type', '=', AssetFileType.Sidecar)
          .where((eb) => eb(eb.fn('starts_with', ['asset_file.path', eb.val(`${folder.path}/`)]), '=', sql.lit(true)))
          .execute();
      }

      await tx
        .updateTable('folder')
        .set({
          path: sql<string>`${target.path}::text || substr(path, ${start}::integer)`,
          ancestors: sql<
            string[]
          >`${target.parent?.ancestors ?? []}::uuid[] || ancestors[array_position(ancestors, ${id}::uuid):]`,
        })
        .where('ancestors', '@>', inFolder)
        .execute();
      await tx
        .updateTable('folder')
        .set({ name: target.name, parentId: target.parent?.id ?? null })
        .where('id', '=', asUuid(id))
        .execute();
      await moveOnDisk?.();
    });
  }

  private async setPaths(
    tx: Transaction<DB>,
    assets: { id: string; path: string }[],
    getChecksum: (path: string) => Buffer,
  ) {
    for (let start = 0; start < assets.length; start += 1000) {
      const batch = assets.slice(start, start + 1000);
      const checksums = batch.map(({ path }) => getChecksum(path).toString('hex'));
      await sql`
        UPDATE "asset"
        SET "originalPath" = moved.path,
          "checksum" = decode(moved.checksum, 'hex'),
          "checksumAlgorithm" = ${sql.lit(ChecksumAlgorithm.sha1Path)}
        FROM unnest(
          ${batch.map(({ id }) => id)}::uuid[],
          ${batch.map(({ path }) => path)}::text[],
          ${checksums}::text[]
        ) AS moved(id, path, checksum)
        WHERE "asset"."id" = moved.id
      `.execute(tx);
    }
  }

  @GenerateSql({ params: [[DummyValue.UUID]] })
  getAssetsToMove(ids: string[]) {
    return this.db
      .selectFrom('asset')
      .leftJoin('folder_asset', 'folder_asset.assetId', 'asset.id')
      .leftJoin('asset_file as sidecar', (join) =>
        join
          .onRef('sidecar.assetId', '=', 'asset.id')
          .on('sidecar.type', '=', sql.lit(AssetFileType.Sidecar))
          .on('sidecar.isEdited', '=', false),
      )
      .select([
        'asset.id',
        'asset.ownerId',
        'asset.libraryId',
        'asset.originalPath',
        'asset.originalFileName',
        'asset.livePhotoVideoId',
        'folder_asset.folderId',
        'sidecar.path as sidecarPath',
      ])
      .where('asset.id', '=', anyUuid(ids))
      .execute();
  }

  async relocateAsset(
    id: string,
    target: { libraryId: string; folderId: string; path: string; name: string; sidecarPath?: string },
    { getChecksum, moveOnDisk }: { getChecksum: (path: string) => Buffer; moveOnDisk: () => Promise<void> },
  ) {
    const { libraryId, folderId, path, name, sidecarPath } = target;
    await this.db.transaction().execute(async (tx) => {
      await this.setPaths(tx, [{ id, path }], getChecksum);
      await tx
        .updateTable('asset')
        .set({ libraryId, isExternal: true, originalFileName: name })
        .where('id', '=', asUuid(id))
        .execute();
      await tx
        .insertInto('folder_asset')
        .values({ assetId: id, folderId })
        .onConflict((oc) => oc.column('assetId').doUpdateSet({ folderId }))
        .execute();
      if (sidecarPath) {
        await tx
          .updateTable('asset_file')
          .set({ path: sidecarPath })
          .where('assetId', '=', asUuid(id))
          .where('type', '=', AssetFileType.Sidecar)
          .where('isEdited', '=', false)
          .execute();
      }
      await moveOnDisk();
    });
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getAssetIds(folderId: string) {
    return this.db
      .selectFrom('asset')
      .innerJoin('folder_asset', 'folder_asset.assetId', 'asset.id')
      .innerJoin('folder', 'folder.id', 'folder_asset.folderId')
      .select('asset.id')
      .where('folder.ancestors', '@>', sql<string[]>`array[${folderId}]::uuid[]`)
      .where('asset.deletedAt', 'is', null)
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async hide(id: string) {
    await this.db
      .updateTable('folder')
      .set({ deletedAt: new Date() })
      .where('ancestors', '@>', sql<string[]>`array[${id}]::uuid[]`)
      .execute();
  }
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.STRING] })
  async isPathTaken(ownerId: string, path: string) {
    const folder = await this.db
      .selectFrom('folder')
      .select('id')
      .where('ownerId', '=', asUuid(ownerId))
      .where('libraryId', 'is', null)
      .where('path', '=', path)
      .executeTakeFirst();
    return !!folder;
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async delete(id: string) {
    await this.db.deleteFrom('folder').where('id', '=', asUuid(id)).execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.UUID]] })
  @Chunked({ paramIndex: 1 })
  async addAssets(folderId: string, assetIds: string[]) {
    if (assetIds.length === 0) {
      return;
    }

    await this.db
      .insertInto('folder_asset')
      .values(assetIds.map((assetId) => ({ assetId, folderId })))
      .onConflict((oc) => oc.column('assetId').doUpdateSet((eb) => ({ folderId: eb.ref('excluded.folderId') })))
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.UUID]] })
  @Chunked({ paramIndex: 1 })
  async removeAssets(folderId: string, assetIds: string[]) {
    await this.db
      .deleteFrom('folder_asset')
      .where('folderId', '=', asUuid(folderId))
      .where('assetId', '=', anyUuid(assetIds))
      .execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID]] })
  getExternalAssetIds(assetIds: string[]) {
    return this.db
      .selectFrom('asset')
      .select('id')
      .where('id', '=', anyUuid(assetIds))
      .where('libraryId', 'is not', null)
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getUsers(folderId: string) {
    return this.db
      .selectFrom('folder_user')
      .innerJoin('user', (join) => join.onRef('user.id', '=', 'folder_user.userId').on('user.deletedAt', 'is', null))
      .select(columns.userPrefix)
      .select([
        'folder_user.sharedById',
        'folder_user.canDownload',
        'folder_user.canAdd',
        'folder_user.canEdit',
        'folder_user.canShare',
      ])
      .where('folder_user.folderId', '=', asUuid(folderId))
      .orderBy('user.name')
      .execute();
  }

  async upsertUser(values: { folderId: string; userId: string; sharedById: string } & FolderPermissions) {
    await this.db
      .insertInto('folder_user')
      .values(values)
      .onConflict((oc) =>
        oc.columns(['folderId', 'userId']).doUpdateSet((eb) => ({
          canDownload: eb.ref('excluded.canDownload'),
          canAdd: eb.ref('excluded.canAdd'),
          canEdit: eb.ref('excluded.canEdit'),
          canShare: eb.ref('excluded.canShare'),
        })),
      )
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID, true] })
  async setInTimeline(folderId: string, userId: string, inTimeline: boolean) {
    const { numUpdatedRows } = await this.db
      .updateTable('folder_user')
      .set({ inTimeline })
      .where('folderId', '=', asUuid(folderId))
      .where('userId', '=', asUuid(userId))
      .executeTakeFirstOrThrow();
    return numUpdatedRows > 0n;
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  async removeUser(folderId: string, userId: string) {
    await this.db
      .deleteFrom('folder_user')
      .where('folderId', '=', asUuid(folderId))
      .where('userId', '=', asUuid(userId))
      .execute();
  }

  async syncLibrary(libraryId: string) {
    const library = await this.db
      .selectFrom('library')
      .select(['ownerId', 'importPaths'])
      .where('id', '=', asUuid(libraryId))
      .where('deletedAt', 'is', null)
      .executeTakeFirst();
    if (!library) {
      return;
    }

    const directories = await this.db
      .selectFrom('asset')
      .leftJoin('folder_asset', 'folder_asset.assetId', 'asset.id')
      .select(directoryOf.as('path'))
      .distinct()
      .where('asset.libraryId', '=', asUuid(libraryId))
      .where('folder_asset.assetId', 'is', null)
      .execute();

    const known = new Map<string, { id: string; ancestors: string[] }>();
    for (const { path } of directories) {
      let parent: { id: string; ancestors: string[] } | undefined;
      for (const { name, path: folderPath } of getFolderChain(path, library.importPaths)) {
        parent =
          known.get(folderPath) ??
          (await this.upsertLibraryFolder({ ownerId: library.ownerId, libraryId, name, path: folderPath, parent }));
        known.set(folderPath, parent);
      }
    }

    await this.db
      .insertInto('folder_asset')
      .columns(['assetId', 'folderId'])
      .expression((eb) =>
        eb
          .selectFrom('asset')
          .innerJoin('folder', (join) =>
            join.onRef('folder.libraryId', '=', 'asset.libraryId').on('folder.path', '=', directoryOf),
          )
          .select(['asset.id', 'folder.id as folderId'])
          .where('asset.libraryId', '=', asUuid(libraryId)),
      )
      .onConflict((oc) => oc.doNothing())
      .execute();
  }

  upsertLibraryFolder(folder: {
    ownerId: string;
    libraryId: string;
    name: string;
    path: string;
    parent?: { id: string; ancestors: string[] };
  }) {
    const { parent, ...values } = folder;
    const id = crypto.randomUUID();
    return this.db
      .insertInto('folder')
      .values({ ...values, id, parentId: parent?.id ?? null, ancestors: [...(parent?.ancestors ?? []), id] })
      .onConflict((oc) =>
        oc
          .columns(['libraryId', 'path'])
          .where('libraryId', 'is not', null)
          .doUpdateSet((eb) => ({ name: eb.ref('excluded.name'), deletedAt: null })),
      )
      .returning(['id', 'ancestors'])
      .executeTakeFirstOrThrow();
  }
}
