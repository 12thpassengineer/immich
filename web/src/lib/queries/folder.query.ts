import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { asMutation, queryClient } from '#lib/queries/client.ts';
import { QueryKeys } from '#lib/queries/query-keys.ts';
import {
  addAssetsToFolder,
  createFolder,
  createLibrary,
  deleteFolder,
  deleteLibrary,
  getFolderUsers,
  getFolders,
  removeAssetsFromFolder,
  removeFolderUser,
  scanLibrary,
  setFolderTimeline,
  setFolderUser,
  updateFolder,
  updateLibrary,
  validate,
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

const onSettled = () => queryClient.invalidateQueries({ queryKey: QueryKeys.folders() });
const options = { onSettled, meta: { error: { toast: 'errors.unable_to_change_folder' as const } } };

export const createFolderMutation = () => asMutation(createFolder, options);
export const updateFolderMutation = () => asMutation(updateFolder, options);
export const deleteFolderMutation = () => asMutation(deleteFolder, options);
export const addAssetsToFolderMutation = () => asMutation(addAssetsToFolder, options);
export const removeAssetsFromFolderMutation = () => asMutation(removeAssetsFromFolder, options);
export const setFolderUserMutation = () => asMutation(setFolderUser, options);
export const removeFolderUserMutation = () => asMutation(removeFolderUser, options);
export const setFolderTimelineMutation = () => asMutation(setFolderTimeline, options);

export const connectFolder = async (typed: string): Promise<string | undefined> => {
  const trimmed = typed.trim().replaceAll(/^"|"$/g, '');
  const isWindowsPath = /^([a-z]:|\\\\)/i.test(trimmed);
  const slashed = isWindowsPath ? trimmed.replaceAll('\\', '/') : trimmed;
  const path = slashed.length > 3 ? slashed.replace(/\/+$/, '') : slashed;
  const name = path.split('/').findLast(Boolean) ?? path;

  const library = await createLibrary({ createLibraryDto: { ownerId: authManager.user.id, name } });
  try {
    const { importPaths = [] } = await validate({ id: library.id, validateLibraryDto: { importPaths: [path] } });
    const [result] = importPaths;
    if (!result?.isValid) {
      await deleteLibrary({ id: library.id });
      return result?.message ?? path;
    }
    await updateLibrary({ id: library.id, updateLibraryDto: { importPaths: [path] } });
    await scanLibrary({ id: library.id });
  } catch (error) {
    await deleteLibrary({ id: library.id });
    throw error;
  }
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: QueryKeys.libraries() }),
    queryClient.invalidateQueries({ queryKey: QueryKeys.folders() }),
  ]);
};
