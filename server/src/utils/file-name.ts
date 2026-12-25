const WINDOWS_CHARACTERS = /[<>:"|?*\u0000-\u001F]/g;
const WINDOWS_NAMES = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

export const isValidFileName = (name: string) =>
  name !== '.' &&
  name !== '..' &&
  !/[\\/]/.test(name) &&
  name.search(WINDOWS_CHARACTERS) === -1 &&
  !WINDOWS_NAMES.test(name) &&
  !/[. ]$/.test(name);

export const toFileName = (name: string) => {
  const cleaned = name
    .replaceAll(/[\\/]/g, '_')
    .replaceAll(WINDOWS_CHARACTERS, '_')
    .replace(/[. ]+$/, '');
  return isValidFileName(cleaned) ? cleaned : `_${cleaned}`;
};
