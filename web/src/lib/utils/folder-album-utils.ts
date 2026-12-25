const uploadFolder = /\/upload\/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}(\/|$)/i;

export type FolderAlbum = { albumName: string; folders: string[] };

export const withoutUploadFolders = (paths: string[]) => paths.filter((path) => !uploadFolder.test(path));

export const getFolderName = (path: string) => path.split('/').findLast(Boolean) ?? path;

export const isInFolder = (folder: string, path: string) =>
  path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`);

export const getFolderAlbums = (
  paths: string[],
  selected: string[],
  { albumName, isSeparate }: { albumName: string; isSeparate: boolean },
): FolderAlbum[] => {
  if (isSeparate) {
    return selected.map((folder) => ({
      albumName: getFolderName(folder),
      folders: paths.filter((path) => isInFolder(folder, path)),
    }));
  }

  return [{ albumName, folders: paths.filter((path) => selected.some((folder) => isInFolder(folder, path))) }];
};
