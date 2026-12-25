import { isValidFileName, toFileName } from 'src/utils/file-name.js';

describe('file name', () => {
  it.each(['Goa 2024', 'Été ☀', '.hidden', 'a.b.c'])('should accept %s', (name) => {
    expect(isValidFileName(name)).toBe(true);
    expect(toFileName(name)).toBe(name);
  });

  it('should keep the extension', () => {
    expect(toFileName('NUL.jpg')).toBe('_NUL.jpg');
    expect(toFileName('Sunset: 1?.jpg')).toBe('Sunset_ 1_.jpg');
  });

  it.each(['..', '.', 'a/b', String.raw`a\b`, 'a:b', 'what?', 'con', 'NUL.jpg', 'dot.', 'space '])(
    'should refuse %s',
    (name) => {
      expect(isValidFileName(name)).toBe(false);
      expect(isValidFileName(toFileName(name))).toBe(true);
    },
  );
});
