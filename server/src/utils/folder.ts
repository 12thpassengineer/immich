const withoutTrailingSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/, '') : path);

const isInside = (folder: string, path: string) =>
  path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`);

export const getFolderChain = (directory: string, importPaths: string[]) => {
  const [root = directory] = importPaths
    .map((path) => withoutTrailingSlash(path))
    .filter((path) => isInside(path, directory))
    .toSorted((a, b) => b.length - a.length);

  const chain = [{ name: root.split('/').findLast(Boolean) ?? root, path: root }];
  const names = directory.slice(root.length).split('/').filter(Boolean);
  for (const name of names) {
    const { path } = chain.at(-1)!;
    chain.push({ name, path: path.endsWith('/') ? `${path}${name}` : `${path}/${name}` });
  }
  return chain;
};
