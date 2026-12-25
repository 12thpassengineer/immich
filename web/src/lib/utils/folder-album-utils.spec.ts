import { getFolderAlbums, getFolderName, isInFolder, withoutUploadFolders } from '#lib/utils/folder-album-utils.ts';
import { describe, expect, it } from 'vitest';

const paths = ['D:/Photos', 'D:/Photos/2024/Goa', 'D:/Photos/2024/Goa/Beach', 'D:/Photos/2024/Goa 2', '/mnt/old'];

describe('folder album utils', () => {
  it('should leave out the folders Immich makes for uploads', () => {
    const upload = 'D:/Immich/upload/3f2504e0-4f89-41d3-9a0c-0305e82c3301/ab/cd';

    expect(withoutUploadFolders([...paths, upload])).toEqual(paths);
  });

  it('should keep a folder of the user that is called upload', () => {
    expect(withoutUploadFolders(['D:/upload/Trip'])).toEqual(['D:/upload/Trip']);
  });

  it('should name an album after the last folder', () => {
    expect(getFolderName('D:/Photos/2024/Goa')).toBe('Goa');
    expect(getFolderName('/')).toBe('/');
  });

  it('should not confuse folders that start the same', () => {
    expect(isInFolder('D:/Photos/2024/Goa', 'D:/Photos/2024/Goa/Beach')).toBe(true);
    expect(isInFolder('D:/Photos/2024/Goa', 'D:/Photos/2024/Goa 2')).toBe(false);
    expect(isInFolder('/', '/mnt/old')).toBe(true);
  });

  it('should put every chosen folder and its subfolders in one album', () => {
    const options = { albumName: 'Trips', isSeparate: false };

    expect(getFolderAlbums(paths, ['D:/Photos/2024/Goa', '/mnt/old'], options)).toEqual([
      { albumName: 'Trips', folders: ['D:/Photos/2024/Goa', 'D:/Photos/2024/Goa/Beach', '/mnt/old'] },
    ]);
  });

  it('should make an album for each folder', () => {
    const options = { albumName: '', isSeparate: true };

    expect(getFolderAlbums(paths, ['D:/Photos/2024/Goa', '/mnt/old'], options)).toEqual([
      { albumName: 'Goa', folders: ['D:/Photos/2024/Goa', 'D:/Photos/2024/Goa/Beach'] },
      { albumName: 'old', folders: ['/mnt/old'] },
    ]);
  });
});
