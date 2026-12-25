import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { uploadManager } from '#lib/managers/upload-manager.svelte.ts';
import FolderConnectModal from '#lib/modals/FolderConnectModal.svelte';
import FolderNameModal from '#lib/modals/FolderNameModal.svelte';
import FolderPickerModal from '#lib/modals/FolderPickerModal.svelte';
import FolderShareModal from '#lib/modals/FolderShareModal.svelte';
import { executeMutation, queryClient } from '#lib/queries/client.ts';
import {
  addAssetsToFolderMutation,
  createFolderMutation,
  deleteFolderMutation,
  getFoldersQuery,
  removeFolderUserMutation,
  setFolderTimelineMutation,
  updateFolderMutation,
} from '#lib/queries/folder.query.ts';
import { Route } from '#lib/route.ts';
import { fileUploadHandler, openFilePicker } from '#lib/utils/file-uploader.ts';
import { getFolderParents, groupByDirectory } from '#lib/utils/folder-utils.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import type { FolderResponseDto } from '@immich/sdk';
import { modalManager, type ActionItem } from '@immich/ui';
import {
  mdiExitToApp,
  mdiFolderMoveOutline,
  mdiFolderPlusOutline,
  mdiFolderSyncOutline,
  mdiFolderUploadOutline,
  mdiImageMultipleOutline,
  mdiImageOffOutline,
  mdiRenameOutline,
  mdiShareVariantOutline,
  mdiTrashCanOutline,
  mdiUploadOutline,
} from '@mdi/js';
import type { MessageFormatter } from 'svelte-i18n';
import { goto } from '$app/navigation';

export const getFolderActions = ($t: MessageFormatter, folder?: FolderResponseDto) => {
  const isOwner = !!folder && folder.owner.id === authManager.user.id;
  const canChange =
    !!folder &&
    !folder.isReadOnly &&
    (folder.isExternal ? !!folder.parentId && (isOwner || folder.permissions.canEdit) : isOwner);
  const canAdd = !!folder && folder.permissions.canAdd;

  const Create: ActionItem = {
    title: $t('folder_new'),
    icon: mdiFolderPlusOutline,
    $if: () => !folder || canAdd,
    onAction: () => handleCreate(folder),
  };

  const Upload: ActionItem = {
    title: $t('folder_upload'),
    icon: mdiFolderUploadOutline,
    $if: () => !folder || canAdd,
    onAction: () => pickFolder(folder),
  };

  const UploadPhotos: ActionItem = {
    title: $t('folder_upload_photos'),
    icon: mdiUploadOutline,
    $if: () => canAdd,
    onAction: () => uploadPhotos(folder!),
  };

  const Connect: ActionItem = {
    title: $t('folder_connect'),
    icon: mdiFolderSyncOutline,
    $if: () => !folder && authManager.user.isAdmin,
    onAction: () => modalManager.show(FolderConnectModal, {}),
  };

  const Move: ActionItem = {
    title: $t('folder_move'),
    icon: mdiFolderMoveOutline,
    $if: () => canChange,
    onAction: () => handleMove(folder!),
  };

  const Share: ActionItem = {
    title: $t('share'),
    icon: mdiShareVariantOutline,
    $if: () => !!folder?.canManage,
    onAction: () => modalManager.show(FolderShareModal, { folder: folder! }),
  };

  const Timeline: ActionItem = {
    title: folder?.inTimeline ? $t('folder_hide_from_timeline') : $t('folder_show_in_timeline'),
    icon: folder?.inTimeline ? mdiImageOffOutline : mdiImageMultipleOutline,
    $if: () => !!folder?.isShared && folder.inTimeline !== null,
    onAction: () =>
      executeMutation(setFolderTimelineMutation, [
        { id: folder!.id, folderTimelineDto: { inTimeline: !folder!.inTimeline } },
      ]),
  };

  const Rename: ActionItem = {
    title: $t('folder_rename'),
    icon: mdiRenameOutline,
    $if: () => canChange,
    onAction: () => handleRename(folder!),
  };

  const Delete: ActionItem = {
    title: $t('folder_delete'),
    icon: mdiTrashCanOutline,
    $if: () => canChange,
    onAction: () => handleDelete(folder!),
  };

  const Leave: ActionItem = {
    title: $t('folder_leave'),
    icon: mdiExitToApp,
    $if: () => !!folder?.isShared && folder.inTimeline !== null,
    onAction: () =>
      executeMutation(removeFolderUserMutation, [{ id: folder!.id, userId: authManager.user.id }], {
        onSuccess: () => void goto(Route.folders()),
      }),
  };

  return { Create, Upload, UploadPhotos, Connect, Share, Timeline, Rename, Move, Delete, Leave };
};

const handleCreate = async (parent?: FolderResponseDto) => {
  const $t = await getFormatter();
  const name = (await modalManager.show(FolderNameModal, { title: $t('folder_new') })) as string | undefined;
  if (name) {
    await executeMutation(createFolderMutation, [{ folderCreateDto: { name, parentId: parent?.id } }]);
  }
};

const handleRename = async (folder: FolderResponseDto) => {
  const $t = await getFormatter();
  const props = { title: $t('folder_rename'), name: folder.name };
  const name = (await modalManager.show(FolderNameModal, props)) as string | undefined;
  if (name && name !== folder.name) {
    await executeMutation(updateFolderMutation, [{ id: folder.id, folderUpdateDto: { name } }]);
  }
};

const handleDelete = async (folder: FolderResponseDto) => {
  const $t = await getFormatter();
  await executeMutation(deleteFolderMutation, [{ id: folder.id }], {
    confirm: {
      prompt: folder.isExternal
        ? $t('folder_delete_external_confirmation', { values: { name: folder.name } })
        : $t('folder_delete_confirmation', { values: { name: folder.name } }),
    },
    onSuccess: () => void goto(Route.folders(folder.parentId ? { id: folder.parentId } : undefined)),
  });
};

const handleMove = async (folder: FolderResponseDto) => {
  const $t = await getFormatter();
  const folders = await queryClient.query(getFoldersQuery());
  const isAllowed = (target: FolderResponseDto) =>
    target.id !== folder.parentId &&
    target.owner.id === folder.owner.id &&
    target.isExternal === folder.isExternal &&
    !target.isReadOnly &&
    [target, ...getFolderParents(folders, target)].every(({ id }) => id !== folder.id);
  const target = (await modalManager.show(FolderPickerModal, {
    title: $t('folder_move_title', { values: { name: folder.name } }),
    isAllowed,
  })) as FolderResponseDto | undefined;
  if (target) {
    await executeMutation(updateFolderMutation, [{ id: folder.id, folderUpdateDto: { parentId: target.id } }]);
  }
};

export const moveAssetsToFolder = async (assetIds: string[]) => {
  const $t = await getFormatter();
  const target = (await modalManager.show(FolderPickerModal, {
    title: $t('folder_move_photos_title', { values: { count: assetIds.length } }),
    isAllowed: (folder: FolderResponseDto) => folder.owner.id === authManager.user.id && !folder.isReadOnly,
  })) as FolderResponseDto | undefined;
  if (!target) {
    return false;
  }
  const variables = [{ id: target.id, bulkIdsDto: { ids: assetIds } }] as const;
  let isMoved = false;
  await executeMutation(addAssetsToFolderMutation, [...variables], { onSuccess: () => void (isMoved = true) });
  return isMoved;
};

const uploadPhotos = async (folder: FolderResponseDto) => {
  const files = await openFilePicker({ extensions: uploadManager.getExtensions() });
  const ids = [...new Set(await fileUploadHandler({ files }))];
  if (ids.length > 0) {
    await executeMutation(addAssetsToFolderMutation, [{ id: folder.id, bulkIdsDto: { ids } }]);
  }
};

const pickFolder = (parent?: FolderResponseDto) => {
  const input = document.createElement('input');
  input.type = 'file';
  input.setAttribute('webkitdirectory', '');
  input.hidden = true;
  input.addEventListener('change', () => {
    input.remove();
    void uploadFolder([...(input.files ?? [])], parent?.id);
  });
  input.addEventListener('cancel', () => input.remove());
  document.body.append(input);
  input.click();
};

export const uploadFolder = async (files: File[], parentId?: string) => {
  const ids = new Map<string, string>();
  const getFolderId = async (path: string): Promise<string | undefined> => {
    if (!path) {
      return parentId;
    }
    const known = ids.get(path);
    if (known) {
      return known;
    }
    const names = path.split('/');
    const parent = await getFolderId(names.slice(0, -1).join('/'));
    const variables = [{ folderCreateDto: { name: names.at(-1)!, parentId: parent } }] as const;
    const folder = await executeMutation(createFolderMutation, [...variables]);
    if (!folder) {
      throw new Error('Could not create the folder');
    }
    ids.set(path, folder.id);
    return folder.id;
  };

  for (const [path, group] of groupByDirectory(files)) {
    const id = await getFolderId(path);
    const assetIds = await fileUploadHandler({ files: group });
    if (id && assetIds.length > 0) {
      await executeMutation(addAssetsToFolderMutation, [{ id, bulkIdsDto: { ids: [...new Set(assetIds)] } }]);
    }
  }
  await queryClient.invalidateQueries({ queryKey: getFoldersQuery().queryKey });
};
