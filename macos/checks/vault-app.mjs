// End-to-end verification of the macOS APFS AES-256 encrypted vault via hdiutil.
// Usage: node macos/checks/vault-app.mjs <Immich.app/Contents/Resources/app> <work dir> <samples dir>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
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

// Set up with an APFS encrypted vault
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
const { recoveryKey } = await engine.call('completeSetup', { ...setup, encryption: { password, opensByItself: false } });
assert.match(recoveryKey, /^([2-9A-HJ-NP-Z]{4}-){7}[2-9A-HJ-NP-Z]{4}$/);
await engine.call('start');
await engine.call('createAdmin', admin);
api = createApi((await engine.call('load')).url);
await api.signIn(admin);
({ id: photoId } = await api.upload('Vault photo.jpg', photo));
await until('vault thumbnail', () => api.call('GET', `/assets/${photoId}/thumbnail`, { raw: true }));
await checkPhoto();
ok('Immich runs inside macOS APFS encrypted vault');

assert.equal(await engine.quit(), 0);
assert.deepEqual((await readdir(home)).toSorted(), ['system', 'vault']);
assert.ok(!(await readdir(system)).some((name) => ['database', 'queue'].includes(name)), 'database is inside vault');
const kept = await readFile(path.join(system, 'vault.json'), 'utf8');
assert.ok(!kept.includes(password) && !kept.includes(recoveryKey));
ok('database and photos stay encrypted in sparsebundle');

// Wrong password rejected, right password unlocks
assert.equal(await open(), 'vaultLocked');
await assert.rejects(engine.call('unlockVault', { password: 'wrong password' }), { code: 'WRONG_KEY' });
await engine.call('unlockVault', { password });
await checkPhoto();
ok('only the right password unlocks the vault');

// Recovery key + Keychain auto-open
await engine.call('signIn', admin);
await engine.call('changeVault', { secret: { recoveryKey }, newPassword: 'second vault password', opensByItself: true });
password = 'second vault password';
assert.equal(await engine.quit(), 0);
assert.equal(await open(), 'ready');
await checkPhoto();
assert.equal(await engine.quit(), 0);
assert.equal(await open('another account'), 'vaultLocked');
await engine.call('unlockVault', { password });
await checkPhoto();
assert.equal(await engine.quit(), 0);
ok('recovery key and account Keychain auto-unlock work');
