// Uses the assembled app the way a person would: first start, sign up, upload, close, reopen.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [app, data, samplesFolder] = process.argv.slice(2).map((folder) => path.resolve(folder));
const port = 22_830;
const api = `http://127.0.0.1:${port}/api`;
const account = { email: 'check@example.com', password: 'check-password' };
let token = '';

const start = async () => {
  const child = spawn(
    path.join(app, 'node', 'node.exe'),
    [path.join(app, 'runtime', 'launcher.mjs'), '--data', data, '--port', String(port)],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
    process.stdout.write(chunk);
  });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  while (!output.includes('"ready"')) {
    assert.equal(child.exitCode, null, 'the launcher stopped during start');
    await sleep(200);
  }
  return async () => {
    child.stdin.write('stop\n');
    assert.equal(await exited, 0, 'exit code after closing');
  };
};

const call = async (method, route, { body, form, raw } = {}) => {
  const response = await fetch(`${api}${route}`, {
    method,
    headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body && { 'content-type': 'application/json' }) },
    body: form ?? (body && JSON.stringify(body)),
  });
  if (!response.ok) {
    throw new Error(`${method} ${route}: ${response.status} ${await response.text()}`);
  }
  return raw ? Buffer.from(await response.arrayBuffer()) : response.status === 204 ? undefined : response.json();
};

const until = async (what, check) => {
  for (let attempt = 0; attempt < 240; attempt++) {
    const result = await check().catch(() => undefined);
    if (result) {
      return result;
    }
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${what}`);
};

const leftovers = () =>
  execFileSync('powershell', [
    '-NoProfile',
    '-Command',
    `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '${app}\\*' } | ForEach-Object { $_.Name }`,
  ])
    .toString()
    .trim();

const hash = (buffer) => createHash('sha1').update(buffer).digest('hex');

let close = await start();
await call('POST', '/auth/admin-sign-up', { body: { ...account, name: 'Check' } });
({ accessToken: token } = await call('POST', '/auth/login', { body: account }));

const uploads = [];
for (const name of await readdir(samplesFolder)) {
  const content = await readFile(path.join(samplesFolder, name));
  const form = new FormData();
  form.append('fileCreatedAt', new Date(0).toISOString());
  form.append('fileModifiedAt', new Date(0).toISOString());
  form.append('assetData', new File([content], name));
  const { id, status } = await call('POST', '/assets', { form });
  assert.equal(status, 'created', name);
  uploads.push({ id, name, sha1: hash(content) });
}
assert.ok(uploads.length > 0, 'no samples');

for (const { id, name } of uploads) {
  const thumbnail = await until(`the thumbnail of ${name}`, () => call('GET', `/assets/${id}/thumbnail`, { raw: true }));
  const { originalPath } = await call('GET', `/assets/${id}`);
  assert.match(originalPath, /^[A-Z]:\/[^\\]+$/, 'stored paths use forward slashes');
  console.log(`ok   ${name}: thumbnail ${thumbnail.length} bytes, stored at ${originalPath}`);
}

const folders = await call('GET', '/view/folder/unique-paths');
const listed = await Promise.all(folders.map((folder) => call('GET', `/view/folder?path=${encodeURIComponent(folder)}`)));
assert.equal(listed.flat().length, uploads.length, 'the folder view lists every photo');
const page = await fetch(`http://127.0.0.1:${port}/`).then((response) => response.text());
assert.match(page, /<html/i, 'the website is served');
console.log('ok   folder view and website');

await close();
await sleep(1000);
assert.equal(leftovers(), '', 'programs still running after closing');
await assert.rejects(fetch(`${api}/server/ping`), 'the server still answers after closing');
console.log('ok   closing stops everything');

close = await start();
for (const { id, name, sha1 } of uploads) {
  assert.equal(hash(await call('GET', `/assets/${id}/original`, { raw: true })), sha1, name);
}
console.log('ok   every original is unchanged after reopening');
await close();
