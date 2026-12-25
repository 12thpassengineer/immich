// Loaded before Immich starts. Immich stores file paths in its database and compares them as text
// with "/" between folders. Windows accepts "C:/Photos" everywhere "C:\Photos" works, so every
// path Immich builds uses that one spelling.
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

if (process.platform === 'win32') {
  for (const name of ['join', 'resolve', 'normalize', 'dirname', 'relative', 'format']) {
    const original = path[name];
    path[name] = (...args) => {
      const result = original(...args);
      return result.startsWith('\\\\?\\') || result.startsWith('\\\\.\\') ? result : result.replaceAll('\\', '/');
    };
  }
  path.sep = '/';
  syncBuiltinESMExports();

  // Some of Immich's libraries load code by its path, which Node.js only accepts as a URL on Windows.
  registerHooks({
    resolve: (specifier, context, next) =>
      next(/^[a-z]:[\\/]/i.test(specifier) ? pathToFileURL(specifier).href : specifier, context),
  });
}
