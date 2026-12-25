import { getFolderChain } from 'src/utils/folder.js';

describe(getFolderChain.name, () => {
  it('should start at the import path', () => {
    expect(getFolderChain('D:/Photos/2024/Goa', ['D:/Photos/'])).toEqual([
      { name: 'Photos', path: 'D:/Photos' },
      { name: '2024', path: 'D:/Photos/2024' },
      { name: 'Goa', path: 'D:/Photos/2024/Goa' },
    ]);
  });

  it('should use the closest import path', () => {
    expect(getFolderChain('/a/b/c', ['/a', '/a/b'])).toEqual([
      { name: 'b', path: '/a/b' },
      { name: 'c', path: '/a/b/c' },
    ]);
  });

  it('should not confuse folders that start the same', () => {
    expect(getFolderChain('/photos 2', ['/photos'])).toEqual([{ name: 'photos 2', path: '/photos 2' }]);
  });

  it('should work with a whole drive', () => {
    expect(getFolderChain('/trip', ['/'])).toEqual([
      { name: '/', path: '/' },
      { name: 'trip', path: '/trip' },
    ]);
  });
});
