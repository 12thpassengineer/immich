// Optional encryption of everything Immich stores on macOS, using a native APFS AES-256 encrypted sparsebundle
// mounted privately via hdiutil (no third-party kernel extension or FUSE driver required).
//
// A random key opens the vault. That key is only stored encrypted: once with the user's password, once with the
// recovery key, and, if the user wants the vault to open by itself, once in the macOS Keychain for this account.
import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const derive = promisify(scrypt);
const COST = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 ** 2 };
const RECOVERY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const RECOVERY_LENGTH = 32;
const LEAST_PASSWORD_LENGTH = 8;
const WATCH_INTERVAL_MS = 5000;
const MARKER_NAME = '.immich-vault-mounted';

export const VAULT_FOLDER = 'vault';

export class WrongKey extends Error {
  code = 'WRONG_KEY';
}

const wrap = async (key, secret) => {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', await derive(secret, salt, 32, COST), iv);
  const data = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
  return { salt: salt.toString('hex'), iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), data: data.toString('hex') };
};

const unwrap = async ({ salt, iv, tag, data }, secret) => {
  const hashed = await derive(secret, Buffer.from(salt, 'hex'), 32, COST);
  const decipher = createDecipheriv('aes-256-gcm', hashed, Buffer.from(iv, 'hex'));
  decipher.setAuthTag(Buffer.from(tag, 'hex'));
  try {
    return Buffer.concat([decipher.update(Buffer.from(data, 'hex')), decipher.final()]).toString('utf8');
  } catch {
    return;
  }
};

const newRecoveryKey = () => {
  const characters = Array.from(randomBytes(RECOVERY_LENGTH), (byte) => RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length]);
  return characters.join('').replaceAll(/.{4}(?=.)/g, '$&-');
};

const readRecoveryKey = (typed) => typed.toUpperCase().replaceAll(/[^\dA-Z]/g, '');

const checkPassword = (password) => {
  if (typeof password !== 'string' || password.length < LEAST_PASSWORD_LENGTH) {
    throw new Error(`Use at least ${LEAST_PASSWORD_LENGTH} characters for the vault password.`);
  }
};

const runHdiutil = (args, stdinText) =>
  new Promise((resolve, reject) => {
    const child = execFile('hdiutil', args, { timeout: 60_000 }, (error, stdout, stderr) => {
      if (error) {
        const message = String(stderr || stdout || error.message).trim();
        reject(new Error(message || 'hdiutil failed'));
      } else {
        resolve({ stdout, stderr });
      }
    });
    if (stdinText !== undefined) {
      child.stdin.end(Buffer.from(stdinText, 'utf8'));
    }
  });

export class Vault {
  #mountBase;
  #protect;
  #unprotect;
  #onLost;
  #file;
  #cipherFolder;
  #bundlePath;
  #details;
  #mountPoint;
  #watchTimer;

  /** macOS Keychain encryption for this account is asked for through the host app via protect and unprotect. */
  constructor({ data, protect, unprotect, onLost }) {
    this.#mountBase = path.join(data, 'vault-mounts');
    this.#protect = protect;
    this.#unprotect = unprotect;
    this.#onLost = onLost;
  }

  /** Native macOS hdiutil APFS encryption needs no third-party driver. */
  static get hasDriver() {
    return true;
  }

  /** Reads whether the library in this folder has a vault. */
  async use(folder) {
    this.#cipherFolder = path.join(folder, VAULT_FOLDER);
    this.#bundlePath = path.join(this.#cipherFolder, 'Immich.sparsebundle');
    this.#file = path.join(folder, 'system', 'vault.json');
    this.#details = existsSync(this.#file) ? JSON.parse(await readFile(this.#file, 'utf8')) : undefined;
  }

  get exists() {
    return !!this.#details;
  }

  get isComplete() {
    return this.#details?.isComplete === true;
  }

  get opensByItself() {
    return !!(this.#details?.macos ?? this.#details?.windows);
  }

  get isOpen() {
    return !!this.#mountPoint;
  }

  get root() {
    return this.#mountPoint;
  }

  async #save(patch) {
    const details = { ...this.#details, ...patch };
    await mkdir(path.dirname(this.#file), { recursive: true });
    await writeFile(`${this.#file}.tmp`, JSON.stringify(details, undefined, 2), { flush: true });
    await rename(`${this.#file}.tmp`, this.#file);
    this.#details = details;
  }

  /** Makes an empty encrypted APFS sparsebundle and mounts it. The recovery key is only ever shown here. */
  async create({ password, opensByItself }) {
    checkPassword(password);
    if (this.exists) {
      throw new Error('This library already has a vault.');
    }
    if (existsSync(this.#cipherFolder)) {
      throw new Error(`${this.#cipherFolder} already exists. Move it away first.`);
    }
    const key = randomBytes(32).toString('hex');
    const recoveryKey = newRecoveryKey();
    await mkdir(this.#cipherFolder, { recursive: true });

    await runHdiutil(
      [
        'create',
        '-type',
        'SPARSEBUNDLE',
        '-fs',
        'APFS',
        '-encryption',
        'AES-256',
        '-stdinpass',
        '-volname',
        'ImmichVault',
        '-size',
        '10t',
        this.#bundlePath,
      ],
      key,
    );

    await this.#save({
      isComplete: false,
      password: await wrap(key, password),
      recovery: await wrap(key, readRecoveryKey(recoveryKey)),
      macos: opensByItself ? await this.#protect(key) : null,
    });
    await this.#open(key);
    return recoveryKey;
  }

  markComplete() {
    return this.#save({ isComplete: true });
  }

  async #getKey({ password, recoveryKey }) {
    const key = recoveryKey
      ? await unwrap(this.#details.recovery, readRecoveryKey(recoveryKey))
      : await unwrap(this.#details.password, String(password ?? ''));
    if (!key) {
      throw new WrongKey(recoveryKey ? 'That is not the recovery key of this vault.' : 'That is not the vault password.');
    }
    return key;
  }

  async unlock(secret) {
    const key = await this.#getKey(secret);
    if (!this.isOpen) {
      await this.#open(key);
    }
  }

  /** Opens with this macOS account's Keychain. Returns false if unavailable. */
  async unlockWithAccount() {
    if (this.isOpen) {
      return true;
    }
    const stored = this.#details?.macos ?? this.#details?.windows;
    const key = stored && (await this.#unprotect(stored).catch(() => {}));
    if (!key) {
      return false;
    }
    await this.#open(key);
    return true;
  }

  async check(secret) {
    await this.#getKey(secret);
  }

  async setOpensByItself(opensByItself, secret) {
    const key = await this.#getKey(secret);
    await this.#save({ macos: opensByItself ? await this.#protect(key) : null });
  }

  async setPassword(password, secret) {
    checkPassword(password);
    const key = await this.#getKey(secret);
    await this.#save({ password: await wrap(key, password) });
  }

  async replaceRecoveryKey(secret) {
    const key = await this.#getKey(secret);
    const recoveryKey = newRecoveryKey();
    await this.#save({ recovery: await wrap(key, readRecoveryKey(recoveryKey)) });
    return recoveryKey;
  }

  #computeMountPoint() {
    const slug = createHash('sha256').update(this.#bundlePath).digest('hex').slice(0, 12);
    return path.join(this.#mountBase, slug);
  }

  async #open(key) {
    if (!existsSync(this.#bundlePath)) {
      throw new Error(`The vault in ${this.#cipherFolder} is missing or damaged.`);
    }
    const mountPoint = this.#computeMountPoint();
    await mkdir(mountPoint, { recursive: true });
    // Ensure nothing stale is mounted at this mountPoint.
    await exec('hdiutil', ['detach', mountPoint, '-force']).catch(() => {});
    await mkdir(mountPoint, { recursive: true });

    await runHdiutil(
      ['attach', '-stdinpass', '-nobrowse', '-noautoopen', '-mountpoint', mountPoint, this.#bundlePath],
      key,
    );
    await writeFile(path.join(mountPoint, MARKER_NAME), 'open', 'utf8');
    this.#mountPoint = mountPoint;
    this.#startWatching(mountPoint);
  }

  #startWatching(mountPoint) {
    clearInterval(this.#watchTimer);
    this.#watchTimer = setInterval(() => {
      if (this.#mountPoint === mountPoint && !existsSync(path.join(mountPoint, MARKER_NAME))) {
        clearInterval(this.#watchTimer);
        this.#watchTimer = undefined;
        this.#mountPoint = undefined;
        this.#onLost();
      }
    }, WATCH_INTERVAL_MS);
    this.#watchTimer.unref();
  }

  async close() {
    clearInterval(this.#watchTimer);
    this.#watchTimer = undefined;
    const mountPoint = this.#mountPoint;
    this.#mountPoint = undefined;
    if (!mountPoint) {
      return;
    }
    try {
      await exec('hdiutil', ['detach', mountPoint]);
    } catch {
      await exec('hdiutil', ['detach', mountPoint, '-force']).catch(() => {});
    }
    for (let attempt = 0; attempt < 30 && existsSync(path.join(mountPoint, MARKER_NAME)); attempt++) {
      await sleep(100);
    }
  }

  /** Forgets the vault and removes its encrypted sparsebundle. Only called when its content is safe outside it. */
  async remove() {
    await this.close();
    await rm(this.#file, { force: true });
    this.#details = undefined;
    await rm(this.#cipherFolder, { recursive: true, force: true });
  }
}
