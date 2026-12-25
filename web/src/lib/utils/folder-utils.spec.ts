import { countFolderAssets, getChildFolders, getFolderParents, groupByDirectory } from '#lib/utils/folder-utils.ts';
import type { FolderResponseDto } from '@immich/sdk';
import { describe, expect, it } from 'vitest';

const newFolder = (id: string, parentId: string | null, assetCount = 0) =>
  ({ id, parentId, name: id, assetCount }) as FolderResponseDto;
const folders = [newFolder('Trip', null, 1), newFolder('Day 10', 'Trip', 3), newFolder('Day 2', 'Trip', 2)];

describe('folder utils', () => {
  it('should list subfolders in natural order', () => {
    expect(getChildFolders(folders, 'Trip').map(({ name }) => name)).toEqual(['Day 2', 'Day 10']);
  });

  it('should find the folders above', () => {
    expect(getFolderParents(folders, folders[1]).map(({ name }) => name)).toEqual(['Trip']);
  });

  it('should count photos in subfolders too', () => {
    expect(countFolderAssets(folders, folders[0])).toBe(6);
  });

  it('should keep the folders of an uploaded folder', () => {
    const newFile = (path: string) =>
      Object.defineProperty(new File([], path.split('/').at(-1)!), 'webkitRelativePath', { value: path });
    const groups = groupByDirectory([newFile('Trip/a.jpg'), newFile('Trip/Day 1/b.jpg'), newFile('Trip/c.jpg')]);

    expect([...groups].map(([path, files]) => [path, files.length])).toEqual([
      ['Trip', 2],
      ['Trip/Day 1', 1],
    ]);
  });
});
