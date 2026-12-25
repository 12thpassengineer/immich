export const isWindows = process.platform === 'win32';

export const nullDevice = isWindows ? 'NUL' : '/dev/null';

export const getPostgresBinary = (bin: string, majorVersion: number) =>
  isWindows ? bin : `/usr/lib/postgresql/${majorVersion}/bin/${bin}`;

export const toFolderPrefix = (folder: string) => {
  if (!folder) {
    return '/';
  }
  return isWindows && /^[A-Za-z]:/.test(folder) ? `${folder}/` : `/${folder}/`;
};
