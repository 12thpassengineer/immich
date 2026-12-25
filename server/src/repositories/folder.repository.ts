import { Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { jsonObjectFrom } from 'kysely/helpers/postgres';
import { InjectKysely } from 'nestjs-kysely';
import { columns } from 'src/database.js';
import { Chunked, DummyValue, GenerateSql } from 'src/decorators.js';
import { AssetVisibility } from 'src/enum.js';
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
          .doUpdateSet((eb) => ({ name: eb.ref('excluded.name') })),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  async rename(id: string, name: string) {
    await this.db.transaction().execute(async (tx) => {
      const folder = await tx.selectFrom('folder').selectAll().where('id', '=', asUuid(id)).executeTakeFirstOrThrow();
      const path = `${folder.path.slice(0, folder.path.lastIndexOf('/'))}/${name}`;
      await tx.updateTable('folder').set({ name }).where('id', '=', asUuid(id)).execute();
      await tx
        .updateTable('folder')
        .set({ path: sql<string>`${path}::text || substr(path, ${folder.path.length + 1}::integer)` })
        .where('ancestors', '@>', sql<string[]>`array[${id}]::uuid[]`)
        .execute();
    });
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

  private upsertLibraryFolder(folder: {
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
          .doUpdateSet((eb) => ({ name: eb.ref('excluded.name') })),
      )
      .returning(['id', 'ancestors'])
      .executeTakeFirstOrThrow();
  }
}
