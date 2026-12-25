// End-to-end verification of the assembled macOS app engine: setup, DB, Valkey, Immich server, upload, thumbnail, external folder, restart.
// Usage: node macos/checks/whole-app.mjs <Immich.app/Contents/Resources/app> <work dir> <samples dir>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createApi, startEngine, until } from './engine-client.mjs';

const [app, work, samples] = process.argv.slice(2).map((folder) => path.resolve(folder));
const data = path.join(work, 'App data');
const library = path.join(work, 'Library');
const external = path.join(work, 'External photos');
const admin = { name: 'Admin', email: 'admin@example.com', password: 'admin-password' };
const hash = (content) => createHash('sha1').update(content).digest('hex');
const ok = (what) => console.log(`ok   ${what}`);

await mkdir(external, { recursive: true });
const photo = await readFile(path.join(samples, 'plain.jpg'));
await writeFile(path.join(external, 'family.jpg'), photo);

const engine = startEngine(app, data);
await engine.call('launch', {});

const analysis = await engine.call('analyseFolder', { path: external });
assert.equal(analysis.photos, 1);
ok('analyses external photo folder');

const location = await engine.call('describeLocation', { path: library });
assert.ok(location.suggestedBytes >= 1024 ** 3);
await engine.call('completeSetup', {
  mediaLocation: library,
  storageLimitBytes: location.suggestedBytes,
  resources: { cpuPercent: 80, memoryPercent: 50, graphicsPercent: 80, graphics: null },
  folders: [{ path: external, readOnly: true }],
});
await engine.call('start');
assert.equal((await engine.call('load')).state.phase, 'ready');
ok('starts Postgres, Valkey, and Immich server on macOS');

const { problems } = await engine.call('createAdmin', admin);
assert.deepEqual(problems, []);
const api = createApi((await engine.call('load')).url);
await api.signIn(admin);

const { id } = await api.upload('Mac photo.jpg', photo);
await until('thumbnail generation', () => api.call('GET', `/assets/${id}/thumbnail`, { raw: true }));
assert.equal(hash(await api.call('GET', `/assets/${id}/original`, { raw: true })), hash(photo));
ok('uploads photo and generates thumbnail');

const folders = await engine.call('getFolders');
assert.equal(folders.length, 1);
assert.equal(folders[0].readOnly, true);
ok('maps external photo folder read-only');

// Verify clean restart keeps data intact
assert.equal(await engine.quit(), 0);
const restarted = startEngine(app, data);
await restarted.call('launch', {});
assert.equal((await restarted.call('load')).state.phase, 'ready');
assert.equal(hash(await api.call('GET', `/assets/${id}/original`, { raw: true })), hash(photo));
assert.equal(await restarted.quit(), 0);
ok('restarts cleanly and preserves library');
