// Everything Immich stores is in one folder the user chooses: photos, previews, database, logs and settings.
// The user's profile on the Windows drive only keeps a pointer to that folder, so an update or a new installation
// finds it again.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const SYSTEM = 'system';
const POINTER = 'location.json';
// What earlier versions kept in the user's profile.
const OLD_PARTS = ['database', 'queue', 'settings.json', 'secrets.json'];
const OLD_LEFTOVERS = [...OLD_PARTS, 'policy.json', 'database.new', 'password.tmp'];

export const getSystemFolder = (folder) => path.join(folder, SYSTEM);

const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

const readId = async (folder) => {
  const settings = await readJson(path.join(getSystemFolder(folder), 'settings.json')).catch(() => {});
  return settings?.id;
};

/** Whether this folder already holds an Immich library, for example from before Windows was installed again. */
export const hasLibrary = async (folder) => (await readId(folder)) !== undefined;

const hashFile = async (file) => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
};

const listFiles = async (folder) => {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return {
    folders: entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(entry.parentPath, entry.name)),
    files: entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name)),
  };
};

/** The database gives up its administrator rights, so this user needs access of their own, as when it was created. */
export const allowUser = (folder) => {
  const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${userInfo().username}` : userInfo().username;
  return promisify(execFile)('icacls', [folder, '/grant', `${user}:(OI)(CI)F`, '/T', '/C', '/Q'], { windowsHide: true });
};

/** Copies a file or folder and compares every copy with its original. */
export const copyChecked = async (from, to) => {
  const info = await stat(from);
  const { folders, files } = info.isDirectory() ? await listFiles(from) : { folders: [], files: [from] };
  if (info.isDirectory()) {
    await mkdir(to, { recursive: true });
  }
  for (const folder of folders) {
    await mkdir(path.join(to, path.relative(from, folder)), { recursive: true });
  }
  for (const file of files) {
    const copy = info.isDirectory() ? path.join(to, path.relative(from, file)) : to;
    await copyFile(file, copy);
    if ((await hashFile(file)) !== (await hashFile(copy))) {
      throw new Error(`${copy} is not the same as ${file}.`);
    }
  }
};

export class Home {
  #profile;
  #pointer;

  constructor(profile) {
    this.#profile = profile;
    this.#pointer = path.join(profile, POINTER);
  }

  /** The folder the pointer names, also when Windows has given its drive another letter. */
  async find() {
    if (!existsSync(this.#pointer)) {
      return {};
    }
    const { folder, id } = await readJson(this.#pointer);
    if ((await readId(folder)) === id) {
      return { folder };
    }
    const { root } = path.parse(folder);
    for (let letter = 'C'.codePointAt(0); letter <= 'Z'.codePointAt(0); letter++) {
      const candidate = path.join(`${String.fromCodePoint(letter)}:\\`, path.relative(root, folder));
      if ((await readId(candidate)) === id) {
        await this.remember(candidate, id);
        return { folder: candidate };
      }
    }
    return { missing: folder };
  }

  async remember(folder, id) {
    await mkdir(this.#profile, { recursive: true });
    await writeFile(`${this.#pointer}.tmp`, JSON.stringify({ folder, id }, undefined, 2), { flush: true });
    await rename(`${this.#pointer}.tmp`, this.#pointer);
  }

  /** The library of an earlier version, which kept its database in the user's profile. */
  async findOld() {
    const settings = await readJson(path.join(this.#profile, 'settings.json')).catch(() => {});
    return settings?.setupComplete ? settings : undefined;
  }

  /** Moves an earlier version's database beside the photos. The old one is only removed once the new one is complete. */
  async moveOld(settings) {
    const folder = settings.mediaLocation;
    const system = getSystemFolder(folder);
    const unfinished = `${system}.new`;
    const oldFile = path.join(this.#profile, 'settings.json');
    const id = settings.id ?? randomUUID();
    if (!settings.id) {
      // Known before anything moves, so a move that was interrupted can be recognised and finished.
      await writeFile(`${oldFile}.tmp`, JSON.stringify({ ...settings, id }, undefined, 2), { flush: true });
      await rename(`${oldFile}.tmp`, oldFile);
    }
    if ((await readId(folder)) === id) {
      await this.remember(folder, id);
      return folder;
    }
    const parts = OLD_PARTS.filter((name) => existsSync(path.join(this.#profile, name)));

    let bytes = 0;
    for (const name of parts) {
      const from = path.join(this.#profile, name);
      const files = (await stat(from)).isDirectory() ? (await listFiles(from)).files : [from];
      for (const file of files) {
        bytes += (await stat(file)).size;
      }
    }
    await mkdir(folder, { recursive: true });
    const { bavail, bsize } = await statfs(folder);
    if (bavail * bsize < bytes + 1024 ** 3) {
      throw new Error(`Immich now keeps everything in ${folder}, but that drive has too little free space for its database.`);
    }

    if (existsSync(system)) {
      if ((await readId(folder)) !== undefined) {
        throw new Error(`${system} already belongs to another Immich library.`);
      }
      await rename(system, `${system}.old-${Date.now()}`);
    }
    await rm(unfinished, { recursive: true, force: true });
    await mkdir(unfinished);
    for (const name of parts) {
      await copyChecked(path.join(this.#profile, name), path.join(unfinished, name));
    }
    await writeFile(path.join(unfinished, 'settings.json'), JSON.stringify({ ...settings, id }, undefined, 2), { flush: true });
    await allowUser(unfinished);
    await rename(unfinished, system);
    await this.remember(folder, id);
    return folder;
  }

  /** Removes what an earlier version left in the profile. Only called once a pointer names the library's new place. */
  async tidyProfile() {
    for (const name of OLD_LEFTOVERS) {
      await rm(path.join(this.#profile, name), { recursive: true, force: true });
    }
  }
}

/** The space a folder takes, without the parts of it that are counted elsewhere. */
export const measureFolder = async (folder, skipped = []) => {
  let bytes = 0;
  const waiting = [folder];
  const readFolder = async (current) => {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    const files = [];
    for (const entry of entries) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (current !== folder || !skipped.includes(entry.name.toLowerCase())) {
          waiting.push(entryPath);
        }
      } else {
        files.push(entryPath);
      }
    }
    for (let start = 0; start < files.length; start += 64) {
      // Files can go while they are being counted.
      const infos = await Promise.all(files.slice(start, start + 64).map((file) => stat(file).catch(() => ({ size: 0 }))));
      bytes += infos.reduce((sum, { size }) => sum + size, 0);
    }
  };
  while (waiting.length > 0) {
    await Promise.all(waiting.splice(0, 8).map((current) => readFolder(current)));
  }
  return bytes;
};
