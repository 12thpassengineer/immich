import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { Matcher, walk, walkOrdered } = await import(pathToFileURL(path.resolve(process.argv[2])).href);

const root = await mkdtemp(path.join(tmpdir(), 'photos ünïcode '));
const slashed = root.replaceAll('\\', '/');
const files = ['a.jpg', 'Trip 2024/b.jpg', 'Trip 2024/Day 1/c.HEIC', 'Trip 2024/Raw/d.jpg', 'Trip 2024/notes.txt', '.hidden/e.jpg'];
for (const file of files) {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), file);
}
const extensions = ['.jpg', '.heic'];
const exclusionPatterns = ['**/Raw/**'];
const expected = ['Trip 2024/Day 1/c.HEIC', 'Trip 2024/b.jpg', 'a.jpg'].map((file) => `${slashed}/${file}`);

const ordered = async (paths, options = {}) => {
  const found = [];
  for await (const batch of walkOrdered({ paths, extensions, exclusionPatterns, ...options })) {
    assert.deepEqual(batch.errors, []);
    found.push(...batch.files);
  }
  return found;
};

for (const spelling of [root, slashed, `${root}\\`, `${slashed}/Trip 2024/..`, root[0].toLowerCase() + root.slice(1)]) {
  assert.deepEqual(await ordered([spelling]), expected, spelling);
}
assert.deepEqual(await ordered([root, path.join(root, 'Trip 2024')]), expected, 'nested folders are read once');
assert.equal((await ordered([root], { includeHidden: true })).length, 4);

const network = `//localhost/${slashed[0]}$${slashed.slice(2)}`;
assert.deepEqual(await ordered([network]), expected.map((file) => file.replace(slashed, network)), 'network folder');

const unordered = [];
for await (const batch of walk({ paths: [root], extensions, exclusionPatterns })) {
  unordered.push(...(batch.files ?? batch));
}
assert.deepEqual(unordered.map(String).sort(), [...expected].sort(), 'unordered walk');

const matcher = new Matcher({ paths: [root], extensions, exclusionPatterns });
assert.equal(matcher.includes(path.join(root, 'Trip 2024', 'b.jpg')), true);
assert.equal(matcher.includes(`${slashed}/Trip 2024/b.jpg`), true);
assert.equal(matcher.includes(path.join(root, 'Trip 2024', 'Raw', 'd.jpg')), false);
assert.equal(matcher.includes(String.raw`C:\elsewhere\b.jpg`), false);
const drive = new Matcher({ paths: [String.raw`C:\ `.trim()], extensions });
assert.equal(drive.includes(String.raw`C:\Photos\b.jpg`), true);
assert.equal(drive.includes(String.raw`D:\Photos\b.jpg`), false);

for (const relative of ['', '.', 'lib', 'C:lib', String.raw`\lib`]) {
  assert.throws(() => walkOrdered({ paths: [relative], extensions }), /must be absolute/, `"${relative}"`);
}
console.log('ok   folder scanner');