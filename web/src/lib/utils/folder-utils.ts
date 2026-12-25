import type { FolderResponseDto } from '@immich/sdk';

export const getChildFolders = (folders: FolderResponseDto[], parentId: string | null) =>
  folders
    .filter((folder) => folder.parentId === parentId)
    .toSorted((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

export const getFolderParents = (folders: FolderResponseDto[], folder: FolderResponseDto) => {
  const parents: FolderResponseDto[] = [];
  let current = folders.find(({ id }) => id === folder.parentId);
  while (current) {
    const { parentId } = current;
    parents.unshift(current);
    current = folders.find(({ id }) => id === parentId);
  }
  return parents;
};

export const countFolderAssets = (folders: FolderResponseDto[], folder: FolderResponseDto): number =>
  getChildFolders(folders, folder.id).reduce(
    (sum, child) => sum + countFolderAssets(folders, child),
    folder.assetCount,
  );

export const groupByDirectory = (files: File[]) => {
  const groups = new Map<string, File[]>();
  for (const file of files) {
    const directory = file.webkitRelativePath.split('/').slice(0, -1).join('/');
    groups.set(directory, [...(groups.get(directory) ?? []), file]);
  }
  return groups;
};
