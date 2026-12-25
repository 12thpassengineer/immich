import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { extname, parse } from 'node:path';
import { OnEvent } from 'src/decorators.js';
import { BulkIdsDto } from 'src/dtos/asset-ids.response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import {
  FolderCreateDto,
  FolderPermissionsDto,
  FolderResponseDto,
  FolderTimelineDto,
  FolderUpdateDto,
  FolderUserResponseDto,
} from 'src/dtos/folder.dto.js';
import { mapUser } from 'src/dtos/user.dto.js';
import { AssetStatus, ImmichWorker, JobName, Permission } from 'src/enum.js';
import { FolderPermissions, FolderRepository } from 'src/repositories/folder.repository.js';
import { Resource } from 'src/resource-paths.js';
import { BaseService } from 'src/services/base.service.js';
import { isValidFileName, toFileName } from 'src/utils/file-name.js';
import { canWrite } from 'src/utils/host-policy.js';

type Folder = { id: string; ownerId: string; libraryId: string | null };
type FullFolder = NonNullable<Awaited<ReturnType<FolderRepository['get']>>>;

const EVERYTHING: FolderPermissions = { canDownload: true, canAdd: true, canEdit: true, canShare: true };

@Injectable()
export class FolderService extends BaseService {
  @OnEvent({ name: 'AppBootstrap', workers: [ImmichWorker.Microservices] })
  async onBootstrap() {
    const libraries = await this.libraryRepository.getAll();
    for (const { id } of libraries) {
      await this.folderRepository.syncLibrary(id);
    }
  }

  async getAll(auth: AuthDto): Promise<FolderResponseDto[]> {
    const folders = await this.folderRepository.getAll(auth.user.id, { withLibraries: auth.user.isAdmin });
    const used = new Set<string>();
    const parents = new Map(folders.map(({ id, parentId }) => [id, parentId]));
    for (const { id, assetCount } of folders) {
      for (let current: string | null | undefined = Number(assetCount) > 0 ? id : null; current;) {
        used.add(current);
        current = parents.get(current);
      }
    }
    const shown = folders.filter(({ id, deletedAt }) => !deletedAt || used.has(id));
    const visible = new Set(shown.map(({ id }) => id));

    return shown.map((folder) => {
      const isOwner = folder.ownerId === auth.user.id;
      const isShared = !isOwner && Number(folder.shares) > 0;
      const canManage = this.isManager(auth, folder);
      const isExternal = folder.libraryId !== null;
      const isReadOnly = isExternal && !canWrite(folder.path);
      const { canDownload, canAdd, canEdit, canShare } = folder;
      return {
        id: folder.id,
        parentId: folder.parentId && visible.has(folder.parentId) ? folder.parentId : null,
        name: folder.name,
        path: isOwner || canManage ? folder.path : folder.name,
        owner: mapUser(folder.owner!),
        isExternal,
        isReadOnly,
        isShared,
        canView: isOwner || isShared,
        canManage: canManage || canShare === true,
        inTimeline: folder.inTimeline ?? null,
        assetCount: folder.assetCount ?? 0,
        userCount: folder.userCount ?? 0,
        permissions: isOwner
          ? { ...EVERYTHING, canAdd: !isReadOnly, canShare: canManage || canShare === true }
          : {
              canDownload: canDownload === true,
              canAdd: canAdd === true && !isExternal,
              canEdit: canEdit === true,
              canShare: canManage || canShare === true,
            },
      };
    });
  }

  async create(auth: AuthDto, { name, parentId }: FolderCreateDto): Promise<FolderResponseDto> {
    const parent = parentId ? await this.findOrFail(parentId) : undefined;
    const ownerId = parent?.ownerId ?? auth.user.id;
    let id: string;
    if (parent?.libraryId) {
      const { libraryId } = parent;
      this.requireOwner(auth, parent);
      this.requireChangeable(parent);
      this.requireFileName(name);
      const path = `${parent.path}/${name}`;
      await this.requireFree(path);
      this.storageRepository.mkdirSync(path);
      ({ id } = await this.folderRepository.upsertLibraryFolder({ ownerId, libraryId, name, path, parent }));
    } else {
      if (parent) {
        await this.requirePermission(auth, parent, 'canAdd');
      }
      ({ id } = await this.folderRepository.create({ ownerId, name, parent }));
    }

    await this.notify(auth, { id, ownerId });
    const folders = await this.getAll(auth);
    return folders.find((folder) => folder.id === id)!;
  }

  async update(auth: AuthDto, id: string, dto: FolderUpdateDto): Promise<void> {
    const folder = await this.findOrFail(id);
    await this.requireEdit(auth, folder);

    const parentId = dto.parentId === undefined ? folder.parentId : dto.parentId;
    const parent = parentId ? await this.findOrFail(parentId) : undefined;
    const name = dto.name ?? folder.name;
    if (name === folder.name && parentId === folder.parentId) {
      return;
    }

    if (parentId !== folder.parentId) {
      await this.requireTarget(auth, folder, parent);
    }

    const path = `${parent?.path ?? ''}/${name}`;
    const { libraryId } = folder;
    if (libraryId) {
      this.requireFileName(name);
      if (path.toLowerCase() !== folder.path.toLowerCase()) {
        await this.requireFree(path);
      }
    } else if (await this.folderRepository.isPathTaken(folder.ownerId, path)) {
      throw new BadRequestException('There is already a folder with that name');
    }

    const audience = await this.folderRepository.getAudience(id);
    await this.changeFiles(() =>
      this.folderRepository.relocate(
        id,
        { name, path, parent },
        {
          getChecksum: (assetPath) => this.getPathChecksum(assetPath),
          moveOnDisk: libraryId ? () => this.storageRepository.rename(folder.path, path) : undefined,
        },
      ),
    );
    await this.notify(auth, folder, audience);
  }

  async delete(auth: AuthDto, id: string): Promise<void> {
    const folder = await this.findOrFail(id);
    await this.requireEdit(auth, folder);
    const audience = await this.folderRepository.getAudience(id);
    if (folder.libraryId) {
      const assets = await this.folderRepository.getAssetIds(id);
      const assetIds = assets.map((asset) => asset.id);
      if (assetIds.length > 0) {
        await this.assetRepository.updateAll(assetIds, { deletedAt: new Date(), status: AssetStatus.Trashed });
        await this.eventRepository.emit('AssetTrashAll', { assetIds, userId: folder.ownerId });
      } else {
        await this.storageRepository.removeEmptyDirs(folder.path, true);
      }
      await this.folderRepository.hide(id);
    } else {
      await this.folderRepository.delete(id);
    }
    await this.notify(auth, folder, audience);
  }

  async addAssets(auth: AuthDto, id: string, { ids }: BulkIdsDto): Promise<void> {
    const folder = await this.findOrFail(id);
    const uniqueIds = [...new Set(ids)];
    if (folder.libraryId) {
      await this.moveToLibrary(auth, folder, folder.libraryId, uniqueIds);
      await this.notify(auth, folder);
      return;
    }

    await this.requirePermission(auth, folder, 'canAdd');
    const owned = await this.accessRepository.asset.checkOwnerAccess(auth.user.id, new Set(ids), false);
    if (owned.size !== uniqueIds.length) {
      throw new BadRequestException('You can only add your own photos');
    }

    const externalAssets = await this.folderRepository.getExternalAssetIds(ids);
    const external = new Set(externalAssets.map(({ id }) => id));
    const movable = uniqueIds.filter((id) => !external.has(id));
    if (movable.length === 0) {
      throw new BadRequestException('Photos of an external library stay in their own folder');
    }

    await this.folderRepository.addAssets(id, movable);
    await this.notify(auth, folder);
  }

  private async moveToLibrary(auth: AuthDto, folder: FullFolder, libraryId: string, ids: string[]) {
    this.requireOwner(auth, folder);
    this.requireChangeable(folder);
    const owned = await this.accessRepository.asset.checkOwnerAccess(auth.user.id, new Set(ids), false);
    if (owned.size !== ids.length) {
      throw new BadRequestException('You can only move your own photos');
    }

    const chosen = await this.folderRepository.getAssetsToMove(ids);
    const motionIds = chosen.flatMap(({ livePhotoVideoId }) => livePhotoVideoId ?? []);
    const motions = motionIds.length > 0 ? await this.folderRepository.getAssetsToMove(motionIds) : [];
    const failed: string[] = [];
    for (const asset of [...chosen, ...motions]) {
      if (asset.folderId === folder.id) {
        continue;
      }
      const name = asset.libraryId ? parse(asset.originalPath).base : toFileName(asset.originalFileName);
      const path = `${folder.path}/${name}`;
      if (asset.libraryId && !canWrite(asset.originalPath)) {
        failed.push(`${name}: its folder is read-only`);
        continue;
      }
      if (await this.storageRepository.checkFileExists(path)) {
        failed.push(`${name}: there is already a file with that name`);
        continue;
      }
      await this.moveAsset(asset, { path, name, libraryId, folderId: folder.id });
    }

    if (failed.length === 0) {
      return;
    }

    const more = failed.length > 5 ? `, and ${failed.length - 5} more` : '';
    throw new BadRequestException(`Not moved: ${failed.slice(0, 5).join(', ')}${more}`);
  }

  private async moveAsset(
    asset: Awaited<ReturnType<FolderRepository['getAssetsToMove']>>[number],
    target: { path: string; name: string; libraryId: string; folderId: string },
  ) {
    const { size } = await this.storageRepository.stat(asset.originalPath);
    const isNameKept = asset.sidecarPath?.startsWith(asset.originalPath);
    const base = isNameKept ? target.path : target.path.slice(0, -extname(target.path).length);
    const sidecarPath = asset.sidecarPath ? `${base}${extname(asset.sidecarPath)}` : undefined;
    const hasSidecar = !!sidecarPath && !(await this.storageRepository.checkFileExists(sidecarPath));
    await this.changeFiles(() =>
      this.folderRepository.relocateAsset(
        asset.id,
        { ...target, sidecarPath: hasSidecar ? sidecarPath : undefined },
        {
          getChecksum: (path) => this.getPathChecksum(path),
          moveOnDisk: async () => {
            await this.moveFile(asset.originalPath, target.path);
            if (!hasSidecar) {
              return;
            }
            try {
              await this.moveFile(asset.sidecarPath!, sidecarPath);
            } catch (error) {
              await this.moveFile(target.path, asset.originalPath);
              throw error;
            }
          },
        },
      ),
    );

    if (asset.libraryId) {
      return;
    }

    await this.userRepository.updateUsage(asset.ownerId, -size);
    await this.jobRepository.queue({ name: JobName.SidecarCheck, data: { id: asset.id, source: 'upload' } });
  }

  private async moveFile(from: string, to: string) {
    try {
      await this.storageRepository.rename(from, to);
      return;
    } catch (error: any) {
      if (error.code !== 'EXDEV') {
        throw error;
      }
    }

    const { atime, mtime } = await this.storageRepository.stat(from);
    await this.storageRepository.copyFile(from, to);
    const [before, after] = await Promise.all([
      this.cryptoRepository.hashFile(from),
      this.cryptoRepository.hashFile(to),
    ]);
    if (!before.equals(after)) {
      await this.storageRepository.unlink(to);
      throw new Error(`The copy of ${from} is not the same as the original`);
    }
    await this.storageRepository.utimes(to, atime, mtime);
    await this.storageRepository.unlink(from);
  }

  private getPathChecksum(path: string) {
    return this.cryptoRepository.hashSha1(`path:${path}`);
  }

  private async changeFiles(change: () => Promise<void>) {
    try {
      await change();
    } catch (error: any) {
      this.logger.error(`Could not change files: ${error}`);
      const reasons: Record<string, string> = {
        EACCES: 'The computer did not allow the change',
        EPERM: 'The computer did not allow the change',
        EBUSY: 'Another program is using a file in that folder',
        ENOENT: 'That file or folder is no longer on the computer',
        ENOSPC: 'The drive is full',
        EROFS: 'That folder is read-only',
        EXDEV: 'A folder can only be moved on the same drive',
      };
      throw new BadRequestException(reasons[error.code] ?? 'The files could not be changed');
    }
  }

  private requireOwner(auth: AuthDto, folder: Folder) {
    if (folder.ownerId !== auth.user.id) {
      throw new ForbiddenException(`Not found or no ${Permission.FolderUpdate} access`);
    }
  }

  private requireChangeable({ path }: { path: string }) {
    if (!canWrite(path)) {
      throw new BadRequestException('That folder is read-only');
    }
  }

  private requireFileName(name: string) {
    if (!isValidFileName(name)) {
      throw new BadRequestException('That name cannot be used for a folder on a computer');
    }
  }

  private async requireFree(path: string) {
    if (await this.storageRepository.checkFileExists(path)) {
      throw new BadRequestException('There is already a file or folder with that name');
    }
  }

  private async requireEdit(auth: AuthDto, folder: FullFolder) {
    if (!folder.libraryId) {
      this.requireOwner(auth, folder);
      return;
    }

    if (folder.ownerId !== auth.user.id) {
      const permissions = folder.parentId
        ? await this.folderRepository.getPermissions(folder.parentId, auth.user.id)
        : undefined;
      if (!permissions?.canEdit) {
        throw new ForbiddenException(`Not found or no ${Permission.FolderUpdate} access`);
      }
    }
    if (!folder.parentId) {
      throw new BadRequestException('This is the top folder of an external library. Change it on the computer');
    }
    this.requireChangeable(folder);
  }

  private async requireTarget(auth: AuthDto, folder: FullFolder, parent?: FullFolder) {
    if (folder.libraryId && !parent) {
      throw new BadRequestException('Choose a folder of the same external library');
    }
    if (!parent) {
      return;
    }
    if (parent.ancestors.includes(folder.id)) {
      throw new BadRequestException('A folder cannot be moved into itself');
    }
    if (parent.libraryId !== folder.libraryId || parent.ownerId !== folder.ownerId) {
      throw new BadRequestException('A folder can only be moved inside the same library');
    }
    if (!folder.libraryId) {
      return;
    }

    this.requireChangeable(parent);
    await this.requirePermission(auth, parent, 'canEdit');
  }

  async removeAssets(auth: AuthDto, id: string, { ids }: BulkIdsDto): Promise<void> {
    const folder = await this.findOrFail(id);
    if (folder.libraryId) {
      throw new BadRequestException('Move or delete photos of an external library instead');
    }
    if (folder.ownerId !== auth.user.id) {
      const owned = await this.accessRepository.asset.checkOwnerAccess(auth.user.id, new Set(ids), false);
      if (owned.size !== new Set(ids).size) {
        throw new ForbiddenException('You can only remove your own photos');
      }
    }

    await this.folderRepository.removeAssets(id, ids);
    await this.notify(auth, folder);
  }
  async getUsers(auth: AuthDto, id: string): Promise<FolderUserResponseDto[]> {
    await this.requireShare(auth, id);
    const users = await this.folderRepository.getUsers(id);
    return users.map(({ sharedById: _, canDownload, canAdd, canEdit, canShare, ...user }) => ({
      user: mapUser(user),
      permissions: { canDownload, canAdd, canEdit, canShare },
    }));
  }

  async setUser(auth: AuthDto, id: string, userId: string, dto: FolderPermissionsDto): Promise<void> {
    const { folder, granted } = await this.requireShare(auth, id);
    if (userId === folder.ownerId) {
      throw new BadRequestException('The folder already belongs to that user');
    }
    if (userId === auth.user.id) {
      throw new BadRequestException('You cannot change your own permissions');
    }
    if (!(await this.userRepository.get(userId, {}))) {
      throw new BadRequestException('User not found');
    }

    const users = await this.folderRepository.getUsers(id);
    const existing = users.find((user) => user.id === userId);
    if (existing && existing.sharedById !== auth.user.id && !this.isManager(auth, folder)) {
      throw new ForbiddenException('You can only change people you shared the folder with');
    }
    const names = Object.keys(EVERYTHING) as (keyof FolderPermissions)[];
    const isBeyondOwn = names.some((name) => !granted[name] && dto[name] !== (existing?.[name] ?? false));
    if (isBeyondOwn) {
      throw new ForbiddenException('You can only give permissions that you have');
    }

    await this.folderRepository.upsertUser({ folderId: id, userId, sharedById: auth.user.id, ...dto });
    await this.notify(auth, folder, [userId]);
  }

  async removeUser(auth: AuthDto, id: string, userId: string): Promise<void> {
    const isLeaving = userId === auth.user.id;
    if (!isLeaving) {
      await this.requireShare(auth, id);
    }
    const folder = await this.findOrFail(id);
    if (!isLeaving && !this.isManager(auth, folder)) {
      const users = await this.folderRepository.getUsers(id);
      if (users.find((user) => user.id === userId)?.sharedById !== auth.user.id) {
        throw new ForbiddenException('You can only remove people you shared the folder with');
      }
    }

    await this.folderRepository.removeUser(id, userId);
    await this.notify(auth, folder, [userId]);
  }

  async setTimeline(auth: AuthDto, id: string, { inTimeline }: FolderTimelineDto): Promise<void> {
    if (!(await this.folderRepository.setInTimeline(id, auth.user.id, inTimeline))) {
      throw new BadRequestException('That folder is not shared with you');
    }
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.folders()] });
  }

  private isManager(auth: AuthDto, { ownerId, libraryId }: Omit<Folder, 'id'>) {
    return libraryId ? auth.user.isAdmin : ownerId === auth.user.id;
  }

  private async findOrFail(id: string) {
    const folder = await this.folderRepository.get(id);
    if (!folder) {
      throw new BadRequestException('Folder not found');
    }
    return folder;
  }

  private async requirePermission(auth: AuthDto, folder: Folder, permission: keyof FolderPermissions) {
    if (folder.ownerId === auth.user.id) {
      return;
    }
    const permissions = await this.folderRepository.getPermissions(folder.id, auth.user.id);
    if (!permissions[permission]) {
      throw new ForbiddenException(`Not found or no ${Permission.FolderUpdate} access`);
    }
  }

  private async requireShare(auth: AuthDto, id: string) {
    const folder = await this.findOrFail(id);
    if (this.isManager(auth, folder)) {
      return { folder, granted: EVERYTHING };
    }

    const granted = await this.folderRepository.getPermissions(id, auth.user.id);
    if (!granted.canShare) {
      throw new ForbiddenException(`Not found or no ${Permission.FolderShare} access`);
    }
    return { folder, granted };
  }

  private async notify(auth: AuthDto, folder: { id: string; ownerId: string }, others: string[] = []) {
    const audience = await this.folderRepository.getAudience(folder.id);
    const userIds = [...new Set([auth.user.id, folder.ownerId, ...others, ...audience])];
    this.resourceRepository.send({ userIds, changed: [Resource.folders()] });
  }
}
