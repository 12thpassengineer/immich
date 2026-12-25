// Runs the engine and plays the part of Immich.exe for the checks.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

export const startEngine = (app, data, { account = 'someone' } = {}) => {
  const child = spawn(path.join(app, 'node', 'node.exe'), [path.join(app, 'runtime', 'engine.mjs'), '--data', data], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const waiting = new Map();
  const events = [];
  const limits = [];
  let lastId = 0;
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);

  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    if (message.event) {
      events.push(message);
      if (message.event === 'state') {
        console.log(`     ${message.data.phase} ${message.data.detail}`);
      }
    } else if (message.method === 'protect') {
      send({ id: message.id, result: `${account}:${message.params.text}` });
    } else if (message.method === 'unprotect') {
      const isSame = message.params.text.startsWith(`${account}:`);
      send({ id: message.id, ...(isSame ? { result: message.params.text.slice(account.length + 1) } : { error: 'Another account.' }) });
    } else if (message.method) {
      assert.equal(message.method, 'applyLimits');
      limits.push(message.params);
      send({ id: message.id, result: null });
    } else {
      waiting.get(message.id)(message);
      waiting.delete(message.id);
    }
  });
  const exited = new Promise((resolve) => child.once('exit', resolve));

  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++lastId;
      waiting.set(id, ({ result, error, code }) =>
        error === undefined ? resolve(result) : reject(Object.assign(new Error(error), { code })),
      );
      send({ id, method, params });
    });

  return {
    call,
    events,
    limits,
    quit: async () => {
      send({ id: ++lastId, method: 'quit' });
      return exited;
    },
  };
};

export const until = async (what, check, seconds = 180) => {
  const deadline = Date.now() + seconds * 1000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) {
        return result;
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(400);
  }
  throw new Error(`timed out waiting for ${what}`, { cause: lastError });
};

export const createApi = (base) => {
  const api = {
    token: '',
    call: async (method, route, { body, form, raw } = {}) => {
      const response = await fetch(`${base}/api${route}`, {
        method,
        headers: {
          ...(api.token && { authorization: `Bearer ${api.token}` }),
          ...(body && { 'content-type': 'application/json' }),
        },
        body: form ?? (body && JSON.stringify(body)),
      });
      if (!response.ok) {
        const text = await response.text();
        throw Object.assign(new Error(`${method} ${route}: ${response.status} ${text}`), { status: response.status, text });
      }
      if (raw) {
        return Buffer.from(await response.arrayBuffer());
      }
      const text = await response.text();
      return text ? JSON.parse(text) : undefined;
    },
    signIn: async (account) => {
      ({ accessToken: api.token } = await api.call('POST', '/auth/login', { body: account }));
    },
    /** Starts an upload the way the phone app does, with the checksum first. */
    uploadAsPhone: async (name, content) => {
      const date = new Date(0).toISOString();
      const response = await fetch(`${base}/api/uploads`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${api.token}`,
          'x-immich-asset-data': `original-file-name="${name}", file-created-at="${date}", file-modified-at="${date}"`,
          'repr-digest': `sha=:${createHash('sha1').update(content).digest('base64')}:`,
          'upload-complete': '?1',
          'upload-draft-interop-version': '11',
        },
        body: content,
      });
      const text = await response.text();
      if (!response.ok) {
        throw new Error(`POST /uploads: ${response.status} ${text}`);
      }
      return JSON.parse(text);
    },
    upload: (name, content) => {
      const form = new FormData();
      form.append('fileCreatedAt', new Date(0).toISOString());
      form.append('fileModifiedAt', new Date(0).toISOString());
      form.append('assetData', new File([content], name));
      return api.call('POST', '/assets', { form });
    },
  };
  return api;
};
