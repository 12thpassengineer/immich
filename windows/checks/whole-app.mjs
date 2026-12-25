// Uses the assembled app the way a person would: set it up, add a folder of photos, upload more, reach the storage
// limit, close it and open it again.
// Usage: node whole-app.mjs <app folder> <folder for its data> <folder with sample photos>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { totalmem } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApi, startEngine, until } from './engine-client.mjs';

const [app, work, samples] = process.argv.slice(2).map((folder) => path.resolve(folder));
const data = path.join(work, 'App data');
const mediaLocation = path.join(work, 'New photos');
const system = path.join(mediaLocation, 'system');
const mapped = path.join(work, 'Old photos ünïcode');
const admin = { name: 'Admin', email: 'admin@example.com', password: 'admin-password' };
const member = { name: 'Member', email: 'member@example.com', password: 'member-password' };
const GIB = 1024 ** 3;
const hash = (content) => createHash('sha1').update(content).digest('hex');
const ok = (what) => console.log(`ok   ${what}`);

const hardware = {
  windows: { name: 'Windows', build: 26_100, is64Bit: true, isArm: false },
  processor: { name: 'Processor', cores: 4, threads: 4, hasSse42: true },
  memory: { installedMb: 16_384, usableMb: 16_200 },
  drives: [
    { root: 'C:\\', freeBytes: 50 * GIB, isSolidState: true, isSystem: true, isRemovable: false },
    { root: 'D:\\', freeBytes: 90 * GIB, isSolidState: true, isSystem: false, isRemovable: false },
    { root: 'E:\\', freeBytes: 900 * GIB, isSolidState: false, isSystem: false, isRemovable: true },
  ],
  userFolder: 'C:\\Users\\Someone',
  graphics: [{ id: 'nvidia', index: 0, name: 'Not here', vendorId: 0x10de, memoryMb: 8192, isDedicated: true }],
};

/** Everything about a folder that Immich could have changed. */
const describeFolder = async (folder) => {
  const names = (await readdir(folder, { recursive: true })).toSorted();
  return Promise.all(
    names.map(async (name) => {
      const file = path.join(folder, name);
      const info = await stat(file);
      return info.isDirectory() ? { name } : { name, sha1: hash(await readFile(file)), modified: info.mtimeMs };
    }),
  );
};

const describeSizes = async (folder) => {
  const names = await readdir(folder, { recursive: true });
  return Promise.all(names.map((name) => stat(path.join(folder, name)).then((info) => (info.isFile() ? info.size : 0), () => 0)));
};

const leftovers = () =>
  execFileSync('powershell', [
    '-NoProfile',
    '-Command',
    `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '${app}\\*' } | ForEach-Object { $_.Name }`,
  ])
    .toString()
    .trim();

const names = await readdir(samples);
await mkdir(path.join(mapped, 'Trip 2024'), { recursive: true });
await copyFile(path.join(samples, 'plain.jpg'), path.join(mapped, 'plain.jpg'));
await writeFile(path.join(mapped, 'Trip 2024', 'second.jpg'), Buffer.concat([await readFile(path.join(samples, 'plain.jpg')), Buffer.from('2')]));
await writeFile(path.join(mapped, 'notes.txt'), 'not a photo');
const before = await describeFolder(mapped);

// set up
let engine = startEngine(app, data);
await engine.call('launch', { hardware });
assert.equal((await engine.call('load')).setupComplete, false);
const report = await engine.call('assess', { hardware });
assert.equal(report.verdict, 'ready');
assert.equal(report.suggestedGraphics, null, 'a graphics card that fails its test is not used');
ok(`hardware check: ${report.rows.map(({ name, status }) => `${name} ${status}`).join(', ')}`);
console.log(`     graphics card: ${report.graphics[0].reason}`);

const folder = await engine.call('checkFolder', { path: mapped });
const analysis = await engine.call('analyseFolder', folder);
assert.deepEqual([analysis.photos, analysis.videos, analysis.unreadable], [2, 0, 0]);
await assert.rejects(engine.call('checkFolder', { path: 'C:\\' }), /not the whole Windows drive/);
await assert.rejects(engine.call('checkFolder', { path: 'C:\\Windows\\Web' }), /belongs to Windows/);
await assert.rejects(engine.call('checkFolder', { path: path.join(mapped, 'missing') }), /does not exist/);

assert.equal((await engine.call('suggestLocation', { folders: [] })).path, 'D:\\Immich', 'the drive with the most space');
assert.equal((await engine.call('suggestLocation', { folders: ['C:\\Users\\Someone\\Pictures'] })).path, 'C:\\Users\\Someone\\Immich');
const location = await engine.call('describeLocation', { path: mediaLocation });
assert.equal(location.suggestedBytes, Math.round(location.drive.freeBytes * 0.8), '80% of the free space');
const setup = {
  mediaLocation,
  storageLimitBytes: location.suggestedBytes,
  resources: { cpuPercent: 50, memoryPercent: 40, graphicsPercent: 80, graphics: null },
  folders: [{ path: mapped, readOnly: true }],
};
await assert.rejects(engine.call('completeSetup', { ...setup, storageLimitBytes: location.mostBytes + 1 }), /limit/);
await engine.call('completeSetup', setup);
await engine.call('start');
const { memoryMb, ...shares } = engine.limits.at(-1);
assert.deepEqual(shares, { cpuPercent: 50, graphicsPercent: 100 }, 'without a graphics card there is nothing to limit');
assert.ok(Math.abs(memoryMb - (totalmem() / 1024 ** 2) * 0.4) < 2);
const { url, hasAdmin } = await engine.call('load');
assert.equal(hasAdmin, false);
ok(`set up and running at ${url}`);

// the admin, and the folder chosen during setup
assert.deepEqual((await engine.call('createAdmin', admin)).problems, []);
const api = createApi(url);
await api.signIn(admin);
const getLibraryPhotos = async () => {
  const { assets } = await api.call('POST', '/search/metadata', { body: { size: 1000 } });
  return assets.items.filter(({ libraryId }) => libraryId);
};
const photos = await until('the folder to appear in Immich', async () => {
  const found = await getLibraryPhotos();
  return found.length === 2 && found.every(({ thumbhash }) => thumbhash) && found;
});
for (const { originalPath } of photos) {
  assert.match(originalPath, /^[A-Z]:\/[^\\]+$/, 'stored paths use forward slashes');
}
const [mappedFolder] = await engine.call('getFolders');
assert.deepEqual([mappedFolder.paths, mappedFolder.photos, mappedFolder.readOnly], [[mapped], 2, true]);
const copies = await Promise.all(['upload', 'library', 'thumbs'].map((name) => readdir(path.join(mediaLocation, name), { recursive: true }).catch(() => [])));
assert.ok(!copies.flat().some((name) => /plain|second/.test(name)), 'photos in the folder are not copied');
ok('the photo folder appears in Immich without being copied');

// read-only
const plain = photos.find(({ originalFileName }) => originalFileName === 'plain.jpg');
const second = photos.find(({ originalFileName }) => originalFileName === 'second.jpg');
await api.call('PUT', `/assets/${plain.id}`, { body: { description: 'Changed in Immich', rating: 5 } });
await api.call('DELETE', '/assets', { body: { ids: [second.id], force: true } });
await until('the delete to finish', async () => (await getLibraryPhotos()).length === 1);
await sleep(5000);
assert.deepEqual(await describeFolder(mapped), before, 'a read-only folder is never changed');
const { exifInfo } = await api.call('GET', `/assets/${plain.id}`);
assert.equal(exifInfo.description, 'Changed in Immich', 'the change is kept in Immich');
ok('editing and deleting in Immich leaves a read-only folder untouched');

// only the admin
const { id: memberId } = await api.call('POST', '/admin/users', { body: { ...member, shouldChangePassword: false } });
await engine.call('signOut');
await assert.rejects(engine.call('getFolders'), { code: 'SIGN_IN_REQUIRED' });
await assert.rejects(engine.call('addFolder', { path: samples, readOnly: false }), { code: 'SIGN_IN_REQUIRED' });
await assert.rejects(engine.call('signIn', member), /not an admin/);
await assert.rejects(engine.call('getFolders'), { code: 'SIGN_IN_REQUIRED' });

// locked settings
const lockedMethods = {
  getStorage: {},
  setStorageLimit: { bytes: 5 * GIB },
  setResources: { cpuPercent: 90, memoryPercent: 90, graphicsPercent: 90, graphics: null },
  restart: {},
  completeSetup: { ...setup, mediaLocation: path.join(work, 'Elsewhere') },
  describeLocation: { path: work },
  analyseFolder: { path: mapped },
  suggestLocation: { folders: [] },
  setLock: { isLocked: false },
  openLibrary: { path: mediaLocation },
  requireAccess: {},
};
const settingsFile = path.join(system, 'settings.json');
const settingsBefore = await readFile(settingsFile, 'utf8');
for (const [method, params] of Object.entries(lockedMethods)) {
  await assert.rejects(engine.call(method, params), { code: 'SIGN_IN_REQUIRED' }, method);
}
assert.equal(await readFile(settingsFile, 'utf8'), settingsBefore, 'nothing was changed');
const locked = await engine.call('load');
assert.equal(locked.isLocked, true);
assert.ok(!/photos|resources|mediaLocation|storageLimit/i.test(JSON.stringify({ ...locked, assessment: undefined })), 'no folders or limits are shown');
await engine.call('stop');
await assert.rejects(engine.call('signIn', { ...admin, password: 'wrong-password' }), /Incorrect/);
await assert.rejects(engine.call('getStorage'), { code: 'SIGN_IN_REQUIRED' });
await engine.call('signIn', admin);
assert.equal((await engine.call('getStorage')).path, mediaLocation, 'the admin can open the settings while Immich is stopped');
await assert.rejects(engine.call('getFolders'), { code: 'SIGN_IN_REQUIRED' });
await engine.call('start');
await engine.call('signIn', admin);
await engine.call('setLock', { isLocked: false });
await engine.call('signOut');
assert.equal((await engine.call('getStorage')).path, mediaLocation, 'the lock is a choice');
await assert.rejects(engine.call('setLock', { isLocked: true }), { code: 'SIGN_IN_REQUIRED' });
await engine.call('signIn', admin);
await engine.call('setLock', { isLocked: true });
ok('locked settings can only be seen and changed by the admin');
await assert.rejects(engine.call('addFolder', { path: path.join(mapped, 'Trip 2024'), readOnly: true }), /already included/);
ok('only the admin can manage photo folders');

// sharing a folder without an album
const memberApi = createApi(url);
await memberApi.signIn(member);
const isRefused = (call) => assert.rejects(call, ({ status }) => [400, 403, 404].includes(status));
const folders = await api.call('GET', '/folders');
const shareable = folders.find(({ name }) => name === path.basename(mapped));
assert.deepEqual([shareable.isExternal, shareable.canManage], [true, true]);
assert.deepEqual(await memberApi.call('GET', '/folders'), []);
await isRefused(memberApi.call('GET', `/assets/${plain.id}/thumbnail`, { raw: true }));
await isRefused(memberApi.call('PUT', `/folders/${shareable.id}/users/${memberId}`, { body: { canDownload: true, canAdd: false, canEdit: false, canShare: false } }));
await api.call('PUT', `/folders/${shareable.id}/users/${memberId}`, { body: { canDownload: false, canAdd: false, canEdit: false, canShare: false } });
const [sharedFolder] = await memberApi.call('GET', '/folders');
assert.deepEqual([sharedFolder.name, sharedFolder.path, sharedFolder.isShared], [path.basename(mapped), path.basename(mapped), true], 'the place on this PC stays private');
assert.ok((await memberApi.call('GET', `/assets/${plain.id}/thumbnail`, { raw: true })).length > 500);
const getOriginal = () => memberApi.call('GET', `/assets/${plain.id}/original`, { raw: true });
await isRefused(getOriginal());
await api.call('PUT', `/folders/${shareable.id}/users/${memberId}`, { body: { canDownload: true, canAdd: false, canEdit: false, canShare: false } });
assert.equal(hash(await getOriginal()), hash(await readFile(path.join(mapped, 'plain.jpg'))), 'with the permission it can be downloaded');
await isRefused(memberApi.call('DELETE', '/assets', { body: { ids: [plain.id] } }));
const countTimeline = async () => (await memberApi.call('GET', '/timeline/buckets?withPartners=true')).reduce((sum, { count }) => sum + count, 0);
assert.equal(await countTimeline(), 0);
await memberApi.call('PUT', `/folders/${shareable.id}/timeline`, { body: { inTimeline: true } });
assert.equal(await countTimeline(), 1);
await api.call('DELETE', `/folders/${shareable.id}/users/${memberId}`);
await isRefused(memberApi.call('GET', `/assets/${plain.id}/thumbnail`, { raw: true }));
assert.equal(await countTimeline(), 0);
await isRefused(memberApi.call('GET', '/server/host-usage'));
ok('a folder can be shared without an album, with only the chosen permissions');
const findFolder = async (name) => (await api.call('GET', '/folders')).find((folder) => folder.name === name);
const trip = await findFolder('Trip 2024');
assert.equal(trip.isReadOnly, true);
await isRefused(api.call('PUT', `/folders/${trip.id}`, { body: { name: 'Trip 2025' } }));
await isRefused(api.call('POST', '/folders', { body: { name: 'New', parentId: trip.id } }));
await isRefused(api.call('DELETE', `/folders/${trip.id}`));
assert.deepEqual(await describeFolder(mapped), before, 'a read-only folder is never changed from the website');

// allowed to change the folder
await engine.call('setFolderAccess', { id: mappedFolder.id, readOnly: false });
await api.call('PUT', `/assets/${plain.id}`, { body: { description: 'Written to the folder' } });
await until('the description beside the photo', async () => (await readdir(mapped)).includes('plain.jpg.xmp'));
ok('a folder Immich may change gets the changes');

// managing the real folders from the website
await api.call('PUT', `/folders/${trip.id}`, { body: { name: 'Trip ünï 2025' } });
assert.ok((await readdir(mapped)).includes('Trip ünï 2025') && !(await readdir(mapped)).includes('Trip 2024'));
const made = await api.call('POST', '/folders', { body: { name: 'Best of', parentId: shareable.id } });
await api.call('PUT', `/folders/${made.id}/assets`, { body: { ids: [plain.id] } });
assert.deepEqual((await readdir(path.join(mapped, 'Best of'))).toSorted(), ['plain.jpg', 'plain.jpg.xmp']);
await api.call('PUT', `/folders/${made.id}`, { body: { parentId: trip.id } });
const movedPhoto = path.join(mapped, 'Trip ünï 2025', 'Best of', 'plain.jpg');
assert.equal(hash(await readFile(movedPhoto)), before.find(({ name }) => name === 'plain.jpg').sha1);
assert.equal(hash(await api.call('GET', `/assets/${plain.id}/original`, { raw: true })), hash(await readFile(movedPhoto)));
await engine.call('scanFolder', { id: mappedFolder.id });
await sleep(8000);
const afterScan = await getLibraryPhotos();
assert.deepEqual(afterScan.filter(({ originalFileName }) => originalFileName === 'plain.jpg').map(({ id }) => id), [plain.id], 'a scan still knows it as the same photo');
assert.equal((await api.call('GET', `/assets/${plain.id}`)).exifInfo.description, 'Written to the folder');
await isRefused(api.call('PUT', `/folders/${made.id}`, { body: { name: 'a:b' } }));
await api.call('PUT', `/folders/${shareable.id}/assets`, { body: { ids: [plain.id] } });
await api.call('DELETE', `/folders/${made.id}`);
await api.call('PUT', `/folders/${trip.id}`, { body: { name: 'Trip 2024' } });
const afterManaging = (await describeFolder(mapped)).filter(({ name }) => !name.endsWith('.xmp'));
assert.deepEqual(afterManaging, before, 'every file is back where it was, unchanged');
ok('real folders can be made, renamed, moved and deleted from the website');

// photos that are already in the folder
const plainContent = await readFile(path.join(mapped, 'plain.jpg'));
assert.deepEqual(await api.uploadAsPhone('IMG_0001.jpg', plainContent), { id: plain.id, status: 'duplicate' });
assert.deepEqual(await api.upload('plain.jpg', plainContent), { id: plain.id, status: 'duplicate' });
const { results } = await api.call('POST', '/assets/bulk-upload-check', { body: { assets: [{ id: '1', checksum: hash(plainContent) }] } });
assert.deepEqual([results[0].action, results[0].assetId], ['reject', plain.id], 'phones now know it is backed up');
assert.equal((await api.call('GET', '/users/me')).quotaUsageInBytes, 0, 'nothing was stored');
await until('the uploaded copy to be removed', async () => {
  const stored = await readdir(path.join(mediaLocation, 'upload'), { recursive: true });
  return !stored.some((name) => name.endsWith('.jpg'));
});
ok('a phone backing up a photo from the folder does not store it again');

// uploads and the storage limit
const uploads = [];
for (const name of names.filter((other) => other !== 'plain.jpg')) {
  const content = await readFile(path.join(samples, name));
  const { id, status } = await api.upload(name, content);
  assert.equal(status, 'created', name);
  uploads.push({ id, name, sha1: hash(content) });
}
for (const { id, name } of uploads) {
  const thumbnail = await until(`the thumbnail of ${name}`, () => api.call('GET', `/assets/${id}/thumbnail`, { raw: true }));
  assert.ok(thumbnail.length > 500);
}
ok(`${uploads.length} uploads with thumbnails: ${uploads.map(({ name }) => name).join(', ')}`);

const { uploadedBytes, otherBytes, mappedBytes, limitBytes } = await until('the space used', async () => {
  const storage = await engine.call('getStorage');
  return storage.uploadedBytes > 0 && storage.mappedBytes > 0 && storage;
});
assert.equal(limitBytes, setup.storageLimitBytes);
const countFiles = async (name) => {
  const files = await describeSizes(path.join(mediaLocation, name));
  return files.reduce((sum, size) => sum + size, 0);
};
assert.ok(otherBytes >= (await countFiles('thumbs')) + (await countFiles(path.join('system', 'database', 'base'))) * 0.9, 'previews and the database count');
const policyFile = path.join(system, 'policy.json');
const shown = await api.call('GET', '/server/storage');
const { otherUsageInBytes } = JSON.parse(await readFile(policyFile, 'utf8'));
assert.deepEqual([shown.diskSizeRaw, shown.diskUseRaw], [limitBytes, uploadedBytes + otherUsageInBytes], 'Immich shows the limit');
ok(`storage: ${uploadedBytes} bytes uploaded, ${otherBytes} bytes of previews, database and cache, ${mappedBytes} bytes in the photo folder, limit shown in Immich`);

const policy = JSON.parse(await readFile(policyFile, 'utf8'));
await writeFile(policyFile, JSON.stringify({ ...policy, storageLimitInBytes: uploadedBytes + 100 }));
await assert.rejects(api.upload('over.jpg', Buffer.concat([await readFile(path.join(samples, 'plain.jpg')), Buffer.from('3')])), (error) => {
  assert.equal(error.status, 400);
  assert.equal(JSON.parse(error.text).message, 'Quota has been exceeded!', 'the message phones understand');
  return true;
});
await engine.call('setStorageLimit', { bytes: 3 * GIB });
await api.upload('within.jpg', Buffer.concat([await readFile(path.join(samples, 'plain.jpg')), Buffer.from('3')]));
ok('uploads stop at the limit and continue once it is raised, without a restart');

// close and reopen
assert.equal(await engine.quit(), 0);
await sleep(1000);
assert.equal(leftovers(), '', 'programs still running after closing');
await assert.rejects(fetch(`${url}/api/server/ping`), 'the server still answers after closing');
ok('closing stops everything');
assert.deepEqual(await readdir(data), ['location.json'], 'the profile only has the pointer');
ok('everything is in the chosen folder, and the profile only points to it');

engine = startEngine(app, data);
await engine.call('launch', { hardware });
const reopened = await engine.call('load');
assert.deepEqual([reopened.state.phase, reopened.hasAdmin, reopened.isLocked], ['ready', true, true]);
await engine.call('signIn', admin);
assert.equal((await engine.call('load')).storageLimitBytes, 3 * GIB);
for (const { id, name, sha1 } of uploads) {
  assert.equal(hash(await api.call('GET', `/assets/${id}/original`, { raw: true })), sha1, name);
}
await engine.call('restart');
await api.call('GET', `/assets/${uploads[0].id}`);
ok('every original is unchanged after reopening');

await engine.call('signIn', admin);
await engine.call('removeFolder', { id: mappedFolder.id });
const remaining = (await describeFolder(mapped)).filter(({ name }) => !name.endsWith('.xmp'));
assert.deepEqual(remaining, before, 'removing a folder from Immich keeps its files');
assert.deepEqual(await engine.call('getFolders'), []);
assert.deepEqual(JSON.parse(await readFile(policyFile, 'utf8')).writableFolders, []);
ok('removing the folder from Immich keeps every file');
assert.equal(await engine.quit(), 0);

// the folder moves, disappears, and is found again
const checkOriginals = async () => {
  for (const { id, name, sha1 } of uploads) {
    assert.equal(hash(await api.call('GET', `/assets/${id}/original`, { raw: true })), sha1, name);
  }
};
const reopen = async () => {
  engine = startEngine(app, data);
  await engine.call('launch', { hardware });
  assert.equal((await engine.call('load')).state.phase, 'ready');
  await checkOriginals();
};
const pointer = path.join(data, 'location.json');
const { id: libraryId } = JSON.parse(await readFile(pointer, 'utf8'));
const connectAs = (letter) => execFileSync('subst', [letter, work]);
const disconnect = (letter) => execFileSync('subst', [letter, '/d']);
const lettered = (letter) => path.join(`${letter}\\`, path.basename(mediaLocation));

connectAs('W:');
await writeFile(pointer, JSON.stringify({ folder: lettered('W:'), id: libraryId }));
await reopen();
assert.equal(await engine.quit(), 0);
disconnect('W:');
connectAs('Y:');
await reopen();
assert.equal(JSON.parse(await readFile(pointer, 'utf8')).folder, lettered('Y:'));
assert.equal(await engine.quit(), 0);
ok('the folder is found again when its drive gets another letter');

disconnect('Y:');
engine = startEngine(app, data);
await assert.rejects(engine.call('launch', { hardware }), /can't be found. Connect its drive/);
const missing = await engine.call('load');
assert.deepEqual([missing.state.phase, missing.setupComplete, missing.isFolderMissing], ['failed', true, true]);
await assert.rejects(engine.call('setStorageLimit', { bytes: 5 * GIB }), /can't be found/);
assert.deepEqual(await readdir(data), ['location.json'], 'no new library is started');
await engine.call('openLibrary', { path: mediaLocation });
await engine.call('start');
await checkOriginals();
assert.equal(await engine.quit(), 0);
ok('a disconnected drive never starts an empty library, and the folder can be chosen by hand');

// a new installation, without the profile
await rm(data, { recursive: true });
engine = startEngine(app, data);
await engine.call('launch', { hardware });
assert.equal((await engine.call('load')).setupComplete, false);
assert.equal((await engine.call('describeLocation', { path: mediaLocation })).hasLibrary, true);
await assert.rejects(engine.call('completeSetup', setup), /already has an Immich library/);
await engine.call('openLibrary', { path: mediaLocation });
await engine.call('start');
assert.equal((await engine.call('load')).isLocked, true);
await checkOriginals();
assert.equal(await engine.quit(), 0);
ok('a new installation opens the existing library, still locked');

// an earlier version of the app, which kept the database in the profile
await rm(pointer);
for (const name of ['database', 'queue', 'secrets.json']) {
  await rename(path.join(system, name), path.join(data, name));
}
const { id: _, ...oldSettings } = JSON.parse(await readFile(path.join(system, 'settings.json'), 'utf8'));
await writeFile(path.join(data, 'settings.json'), JSON.stringify(oldSettings));
await rm(system, { recursive: true });
await reopen();
assert.equal(await engine.quit(), 0);
assert.deepEqual(await readdir(data), ['location.json']);
await reopen();
assert.equal(await engine.quit(), 0);
ok('the library of an earlier version is moved into the folder, with nothing lost');