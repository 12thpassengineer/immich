const WINDOWS_CHARACTERS = new Set('<>:"|?*/\\');
const WINDOWS_NAMES = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

const isAllowed = (character: string) => !WINDOWS_CHARACTERS.has(character) && character.codePointAt(0)! >= 32;

export const isValidFileName = (name: string) =>
  name !== '' &&
  [...name].every((character) => isAllowed(character)) &&
  !WINDOWS_NAMES.test(name) &&
  !/[. ]$/.test(name);

export const toFileName = (name: string) => {
  const cleaned = [...name].map((character) => (isAllowed(character) ? character : '_')).join('');
  const trimmed = cleaned.replace(/[. ]+$/, '');
  return isValidFileName(trimmed) ? trimmed : `_${trimmed}`;
};
