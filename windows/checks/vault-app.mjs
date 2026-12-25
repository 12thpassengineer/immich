// Uses the assembled app with an encrypted vault: opens it the right and the wrong ways, loses the password, pulls the
// plug, and turns encryption off and on again. The Dokany driver has to be installed.
// Usage: node vault-app.mjs <app folder> <folder for its data> <folder with sample photos>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createApi, startEngine, until } from './engine-client.mjs';

const [app, work, samples] = process.argv.slice(2).map((folder) => path.resolve(folder));
const data = path.join(work, 'Vault profile');
const home = path.join(work, 'Vault library');
const system = path.join(home, 'system');
const admin = { name: 'Admin', email: 'admin@example.com', password: 'admin-password' };
const hash = (content) => createHash('sha1').update(content).digest('hex');
const ok = (what) => console.log(`ok   ${what}`);
const photo = await readFile(path.join(samples, 'plain.jpg'));

let engine;
let api;
let photoId;
let password = 'first vault password';
const open = async (account) => {
  engine = startEngine(app, data, { account });
  await engine.call('launch', {});
  return (await engine.call('load')).state.phase;
};
const checkPhoto = async () => {
  assert.equal((await engine.call('load')).state.phase, 'ready');
  assert.equal(hash(await api.call('GET', `/assets/${photoId}/original`, { raw: true })), hash(photo));
  assert.ok((await api.call('GET', `/assets/${photoId}/thumbnail`, { raw: true })).length > 500);
};
const ping = () => fetch('http://127.0.0.1:2283/api/server/ping').then(() => true, () => false);

// set up with a vault that asks every time
engine = startEngine(app, data);
await engine.call('launch', {});
const location = await engine.call('describeLocation', { path: home });
const setup = {
  mediaLocation: home,
  storageLimitBytes: location.suggestedBytes,
  resources: { cpuPercent: 80, memoryPercent: 50, graphicsPercent: 80, graphics: null },
  folders: [],
};
await assert.rejects(engine.call('completeSetup', { ...setup, encryption: { password: 'short', opensByItself: false } }), /at least 8/);
assert.equal((await engine.call('load')).setupComplete, false);
const { recoveryKey } = await engine.call('completeSetup', { ...setup, encryption: { password, opensByItself: false } });
assert.match(recoveryKey, /^([2-9A-HJ-NP-Z]{4}-){7}[2-9A-HJ-NP-Z]{4}$/);
await engine.call('start');
await engine.call('createAdmin', admin);
api = createApi((await engine.call('load')).url);
await api.signIn(admin);
({ id: photoId } = await api.upload('Holiday photo.jpg', photo));
await until('the preview', () => api.call('GET', `/assets/${photoId}/thumbnail`, { raw: true }));
await checkPhoto();
ok('Immich runs from a vault');

const checkEncrypted = async () => {
  assert.deepEqual((await readdir(home)).toSorted(), ['system', 'vault']);
  assert.ok(!(await readdir(system)).some((name) => ['database', 'queue'].includes(name)), 'the database is in the vault');
  const names = await readdir(path.join(home, 'vault'), { recursive: true });
  assert.ok(names.length > 100);
  assert.ok(!names.some((name) => /upload|thumbs|database|\.jpg|\.webp/i.test(name)), 'names are encrypted');
  const readable = await Promise.all(
    names.map(async (name) => {
      const content = await readFile(path.join(home, 'vault', name)).catch(() => Buffer.alloc(0));
      return content.includes(photo.subarray(64, 192)) || content.includes('Holiday photo');
    }),
  );
  assert.ok(!readable.includes(true), 'content is encrypted');
  const kept = await readFile(path.join(system, 'vault.json'), 'utf8');
  assert.ok(!kept.includes(password) && !kept.includes(recoveryKey));
};
assert.equal(await engine.quit(), 0);
await checkEncrypted();
ok('photos, previews, names and the database are encrypted on the drive');

// opening it
assert.equal(await open(), 'vaultLocked');
assert.equal(await ping(), false, 'nothing runs before the vault is open');
await assert.rejects(engine.call('unlockVault', { password: 'wrong password' }), { code: 'WRONG_KEY' });
await assert.rejects(engine.call('unlockVault', { recoveryKey: recoveryKey.replaceAll(/[2-9]/g, 'A') }), { code: 'WRONG_KEY' });
await engine.call('start');
assert.equal((await engine.call('load')).state.phase, 'vaultLocked', 'starting does not go around the vault');
await assert.rejects(engine.call('turnOffVault', { password }), { code: 'SIGN_IN_REQUIRED' });
await engine.call('unlockVault', { password });
await checkPhoto();
await engine.call('stop');
await engine.call('start');
assert.equal((await engine.call('load')).state.phase, 'vaultLocked', 'stopping Immich closes the vault');
ok('only the right password opens the vault, at every start');

// a forgotten password
await engine.call('unlockVault', { recoveryKey: recoveryKey.toLowerCase().replaceAll('-', ' ') });
await checkPhoto();
await engine.call('signIn', admin);
await assert.rejects(engine.call('changeVault', { secret: { password: 'wrong password' }, newPassword: 'second vault password' }), { code: 'WRONG_KEY' });
await engine.call('changeVault', { secret: { recoveryKey }, newPassword: 'second vault password' });
assert.equal(await engine.quit(), 0);
assert.equal(await open(), 'vaultLocked');
await assert.rejects(engine.call('unlockVault', { password }), { code: 'WRONG_KEY' });
password = 'second vault password';
await engine.call('unlockVault', { password });
await checkPhoto();
ok('the recovery key opens the vault and sets a new password');

// opening by itself
await engine.call('signIn', admin);
await engine.call('changeVault', { secret: { password }, opensByItself: true });
assert.equal(await engine.quit(), 0);
assert.equal(await open(), 'ready');
await checkPhoto();
assert.equal(await engine.quit(), 0);
assert.equal(await open('another account'), 'vaultLocked');
await engine.call('unlockVault', { password });
await checkPhoto();
assert.equal(await engine.quit(), 0);
ok('it can open by itself, but only for the same Windows account');

// the vault program ends while Immich runs
assert.equal(await open(), 'ready');
execFileSync('taskkill', ['/IM', 'cppcryptfs.exe', '/F']);
await until('Immich to notice', async () => (await engine.call('load')).state.phase === 'failed');
await engine.call('start');
await checkPhoto();
ok('nothing is lost when the vault closes unexpectedly');

// off and on again
await engine.call('signIn', admin);
await assert.rejects(engine.call('turnOffVault', { password: 'wrong password' }), { code: 'WRONG_KEY' });
await engine.call('turnOffVault', { password });
await until('Immich to start again', async () => (await engine.call('load')).state.phase === 'ready');
await checkPhoto();
assert.ok(!existsSync(path.join(home, 'vault')) && existsSync(path.join(system, 'database')));
ok('encryption can be turned off');

assert.equal(await engine.quit(), 0);
await mkdir(path.join(home, 'vault'));
await writeFile(path.join(home, 'vault', 'half.copy'), 'x');
await writeFile(path.join(system, 'vault.json'), JSON.stringify({ isComplete: false }));
assert.equal(await open(), 'ready');
await checkPhoto();
assert.ok(!existsSync(path.join(home, 'vault')));
ok('an interrupted change leaves the library as it was');

await engine.call('signIn', admin);
password = 'third vault password';
await engine.call('turnOnVault', { password, opensByItself: false });
await checkPhoto();
assert.equal(await engine.quit(), 0);
await checkEncrypted();
assert.equal(await open(), 'vaultLocked');
await engine.call('unlockVault', { password });
await checkPhoto();
assert.equal(await engine.quit(), 0);
ok('an existing library can be encrypted, and no unencrypted copy stays');
