import { asMutation, queryClient } from '#lib/queries/client.ts';
import { QueryKeys } from '#lib/queries/query-keys.ts';
import {
  addAssetsToFolder,
  createFolder,
  deleteFolder,
  getFolderUsers,
  getFolders,
  removeAssetsFromFolder,
  removeFolderUser,
  setFolderTimeline,
  setFolderUser,
  updateFolder,
} from '@immich/sdk';
import { queryOptions } from '@tanstack/svelte-query';

export const getFoldersQuery = () =>
  queryOptions({
    queryKey: QueryKeys.folders(),
    queryFn: ({ signal }) => getFolders({ signal }),
  });

export const getFolderUsersQuery = (id: string) =>
  queryOptions({
    queryKey: QueryKeys.folderUsers({ id }),
    queryFn: ({ signal }) => getFolderUsers({ id }, { signal }),
  });

const onSuccess = () => queryClient.invalidateQueries({ queryKey: QueryKeys.folders() });
const options = { onSuccess, meta: { error: { toast: 'errors.unable_to_change_folder' as const } } };

export const createFolderMutation = () => asMutation(createFolder, options);
export const updateFolderMutation = () => asMutation(updateFolder, options);
export const deleteFolderMutation = () => asMutation(deleteFolder, options);
export const addAssetsToFolderMutation = () => asMutation(addAssetsToFolder, options);
export const removeAssetsFromFolderMutation = () => asMutation(removeAssetsFromFolder, options);
export const setFolderUserMutation = () => asMutation(setFolderUser, options);
export const removeFolderUserMutation = () => asMutation(removeFolderUser, options);
export const setFolderTimelineMutation = () => asMutation(setFolderTimeline, options);
