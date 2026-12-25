import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Kept free on the drive whatever the limit is, so the database and other programs always have room to work.
export const RESERVED_BYTES = 2 * 1024 ** 3;

const defaults = {
  // Recognises this library when its drive gets another letter.
  id: null,
  setupComplete: false,
  port: 2283,
  mediaLocation: '',
  storageLimitBytes: null,
  // What Immich keeps besides uploaded photos: previews, converted videos, the database, logs and cache.
  otherBytes: 0,
  // Photo folders Immich may change. Every other folder is read-only.
  writableFolders: [],
  // Chosen during setup, and added once there is an admin to add them.
  pendingFolders: [],
  // Shares of this PC, in percent.
  resources: { cpuPercent: 50, memoryPercent: 50, graphicsPercent: 80, graphics: null },
  lastNightlyAt: 0,
  // Whether a finished or interrupted change to the vault left files outside it that this app put there.
  isContentLeft: false,
  // Whether seeing and changing the settings needs the admin's sign-in.
  isLocked: true,
  hasAdmin: false,
  signInCheck: null,
};

export const toForwardSlashes = (value) => value.replaceAll('\\', '/');

const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

// Written beside the old file and then swapped, so a power cut can never leave half a file.
const writeJson = async (file, content) => {
  await writeFile(`${file}.tmp`, JSON.stringify(content, undefined, 2), { flush: true });
  await rename(`${file}.tmp`, file);
};

export class Settings {
  #folder;
  #file;
  #saving = Promise.resolve();

  constructor(folder) {
    this.use(folder);
    this.values = structuredClone(defaults);
  }

  use(folder) {
    this.#folder = folder;
    this.#file = path.join(folder, 'settings.json');
    this.policyFile = path.join(folder, 'policy.json');
  }

  async load() {
    if (existsSync(this.#file)) {
      this.values = { ...structuredClone(defaults), ...(await readJson(this.#file)) };
      if (!this.values.resources.cpuPercent) {
        // An earlier version counted processor threads and gigabytes.
        this.values.resources = { ...defaults.resources, graphics: this.values.resources.graphics };
      }
    }
  }

  async update(patch) {
    Object.assign(this.values, patch);
    this.#saving = this.#saving.catch(() => {}).then(() => this.#save());
    await this.#saving;
  }

  async #save() {
    await mkdir(this.#folder, { recursive: true });
    await writeJson(this.#file, this.values);
    // Immich's server reads this file whenever it changes, so new rules apply at once.
    await writeJson(this.policyFile, {
      storageLimitInBytes: this.values.storageLimitBytes,
      reservedInBytes: RESERVED_BYTES,
      otherUsageInBytes: this.values.otherBytes,
      writableFolders: this.values.writableFolders.map((folder) => toForwardSlashes(folder)),
    });
  }

  async loadSecrets(databaseFolder) {
    const file = path.join(this.#folder, 'secrets.json');
    if (existsSync(file)) {
      return readJson(file);
    }
    if (existsSync(databaseFolder)) {
      throw new Error(`${file} is missing. It holds the database password, so restore it from a backup.`);
    }
    const newPassword = () => randomBytes(24).toString('hex');
    const secrets = { databasePassword: newPassword(), queuePassword: newPassword() };
    await writeJson(file, secrets);
    return secrets;
  }
}
