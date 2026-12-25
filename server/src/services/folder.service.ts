import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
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
import { ImmichWorker, Permission } from 'src/enum.js';
import { FolderPermissions } from 'src/repositories/folder.repository.js';
import { Resource } from 'src/resource-paths.js';
import { BaseService } from 'src/services/base.service.js';

type Folder = { id: string; ownerId: string; libraryId: string | null };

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
    const visible = new Set(folders.map(({ id }) => id));

    return folders.map((folder) => {
      const isOwner = folder.ownerId === auth.user.id;
      const isShared = !isOwner && Number(folder.shares) > 0;
      const canManage = this.isManager(auth, folder);
      const isExternal = folder.libraryId !== null;
      const { canDownload, canAdd, canEdit, canShare } = folder;
      return {
        id: folder.id,
        parentId: folder.parentId && visible.has(folder.parentId) ? folder.parentId : null,
        name: folder.name,
        path: isOwner || canManage ? folder.path : folder.name,
        owner: mapUser(folder.owner!),
        isExternal,
        isShared,
        canView: isOwner || isShared,
        canManage: canManage || canShare === true,
        inTimeline: folder.inTimeline ?? null,
        assetCount: (folder.assetCount ?? 0),
        userCount: (folder.userCount ?? 0),
        permissions: isOwner
          ? { ...EVERYTHING, canAdd: !isExternal, canShare: canManage || canShare === true }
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
    let ownerId = auth.user.id;
    if (parentId) {
      const parent = await this.findOrFail(parentId);
      if (parent.libraryId) {
        throw new BadRequestException('Folders of an external library are made on the computer');
      }
      await this.requirePermission(auth, parent, 'canAdd');
      ownerId = parent.ownerId;
    }

    const { id } = await this.folderRepository.create({
      ownerId,
      name,
      parent: parentId ? { id: parentId } : undefined,
    });
    await this.notify(auth, { id, ownerId });
    const folders = await this.getAll(auth);
    return folders.find((folder) => folder.id === id)!;
  }

  async update(auth: AuthDto, id: string, { name }: FolderUpdateDto): Promise<void> {
    const folder = await this.requireOwnUploadFolder(auth, id);
    const folders = await this.folderRepository.getAll(auth.user.id, { withLibraries: false });
    const isTaken = folders.some((other) => {
      const isSibling =
        other.ownerId === auth.user.id && other.libraryId === null && other.parentId === folder.parentId;
      return isSibling && other.id !== id && other.name === name;
    });
    if (isTaken) {
      throw new BadRequestException('There is already a folder with that name');
    }

    await this.folderRepository.rename(id, name);
    await this.notify(auth, folder);
  }

  async delete(auth: AuthDto, id: string): Promise<void> {
    const folder = await this.requireOwnUploadFolder(auth, id);
    const audience = await this.folderRepository.getAudience(id);
    await this.folderRepository.delete(id);
    await this.notify(auth, folder, audience);
  }

  async addAssets(auth: AuthDto, id: string, { ids }: BulkIdsDto): Promise<void> {
    const folder = await this.findOrFail(id);
    if (folder.libraryId) {
      throw new BadRequestException('Photos are added to an external library on the computer');
    }
    await this.requirePermission(auth, folder, 'canAdd');

    const owned = await this.accessRepository.asset.checkOwnerAccess(auth.user.id, new Set(ids), false);
    if (owned.size !== new Set(ids).size) {
      throw new BadRequestException('You can only add your own photos');
    }

    const externalAssets = await this.folderRepository.getExternalAssetIds(ids);
    const external = new Set(externalAssets.map(({ id }) => id));
    const movable = ids.filter((id) => !external.has(id));
    if (movable.length === 0) {
      throw new BadRequestException('Photos of an external library stay in their own folder');
    }

    await this.folderRepository.addAssets(id, movable);
    await this.notify(auth, folder);
  }

  async removeAssets(auth: AuthDto, id: string, { ids }: BulkIdsDto): Promise<void> {
    const folder = await this.findOrFail(id);
    if (folder.libraryId) {
      throw new BadRequestException('Photos are removed from an external library on the computer');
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

  private async requireOwnUploadFolder(auth: AuthDto, id: string) {
    const folder = await this.findOrFail(id);
    if (folder.libraryId) {
      throw new BadRequestException('Folders of an external library are changed on the computer');
    }
    if (folder.ownerId !== auth.user.id) {
      throw new ForbiddenException(`Not found or no ${Permission.FolderUpdate} access`);
    }
    return folder;
  }

  private async notify(auth: AuthDto, folder: { id: string; ownerId: string }, others: string[] = []) {
    const audience = await this.folderRepository.getAudience(folder.id);
    const userIds = [...new Set([auth.user.id, folder.ownerId, ...others, ...audience])];
    this.resourceRepository.send({ userIds, changed: [Resource.folders()] });
  }
}
