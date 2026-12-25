import { execFile } from 'node:child_process';
import { opendir, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

// Folders Immich leaves out of an external library, plus macOS system metadata folders.
const SKIPPED = new Set([
  '@eadir',
  '#recycle',
  '#snapshot',
  '.stversions',
  '.stfolder',
  '.spotlight-v100',
  '.trashes',
  '.fseventsd',
  '.temporaryitems',
  '.documentrevisions-v100',
]);
export const MACOS_EXCLUSIONS = [
  '**/.DS_Store',
  '**/.Spotlight-V100/**',
  '**/.Trashes/**',
  '**/.fseventsd/**',
  '**/.TemporaryItems/**',
  '**/.DocumentRevisions-V100/**',
  '**/._*',
];

const asPrefix = (folder) => {
  const absolute = path.resolve(folder);
  return absolute.endsWith(path.sep) ? absolute : absolute + path.sep;
};

export const isInside = (folder, target) => asPrefix(target).startsWith(asPrefix(folder));

/** Resolves the mount point and free/total space for the volume holding this folder. */
export const getDrive = async (folder) => {
  let probe = path.resolve(folder);
  while (probe !== path.dirname(probe)) {
    const info = await stat(probe).catch(() => {});
    if (info) {
      break;
    }
    probe = path.dirname(probe);
  }
  const { bsize, blocks, bavail } = await statfs(probe);
  let root = '/';
  try {
    const { stdout } = await run('df', ['-P', probe]);
    const lines = stdout.trim().split('\n');
    if (lines.length >= 2) {
      const parts = lines.at(-1).trim().split(/\s+/);
      if (parts.length >= 6) {
        root = parts.slice(5).join(' ');
      }
    }
  } catch {
    // Fall back to /Volumes/<name> or / if df is unavailable.
    const match = /^(\/Volumes\/[^/]+)/.exec(probe);
    root = match ? match[1] : '/';
  }
  return { root, totalBytes: blocks * bsize, freeBytes: bavail * bsize };
};

const SYSTEM_FOLDERS = ['/System', '/Library', '/Applications', '/private', '/usr', '/bin', '/sbin', '/var', '/etc', '/dev'];

const findFolderProblem = (folder) => {
  if (!path.isAbsolute(folder)) {
    return 'Choose a folder, or type its full path, such as /Users/you/Photos.';
  }
  const absolute = path.resolve(folder);
  if (absolute === '/' || absolute === '/Volumes') {
    return 'Choose a folder on this drive, not the whole macOS drive.';
  }
  if (SYSTEM_FOLDERS.some((system) => isInside(system, absolute))) {
    return 'That folder belongs to macOS or an app. Choose another one.';
  }
};

/** Why this folder can't be added to Immich, or nothing if it can. */
export const findPhotoFolderProblem = async (folder, { mediaLocation, added }) => {
  const problem = findFolderProblem(folder);
  if (problem) {
    return problem;
  }
  const info = await stat(folder).catch(() => {});
  if (!info?.isDirectory()) {
    return 'That folder does not exist.';
  }
  if (mediaLocation && isInside(mediaLocation, folder)) {
    return 'Immich keeps its own files in that folder, so its photos are already in Immich.';
  }
  const existing = added.find((other) => isInside(other, folder) || isInside(folder, other));
  if (existing) {
    return isInside(existing, folder)
      ? `That folder is already included in ${existing}.`
      : `${existing} is inside that folder and already added. Remove it first.`;
  }
};

/** Why new photos can't be saved here, or nothing if they can. */
export const findMediaLocationProblem = async (folder) => {
  const problem = findFolderProblem(folder);
  if (problem) {
    return problem;
  }
  const absolute = path.resolve(folder);
  if (/^\/Volumes\/[^/]+$/.test(absolute)) {
    return 'Choose a folder on this drive, not the whole drive.';
  }
  const info = await stat(folder).catch(() => {});
  if (info && !info.isDirectory()) {
    return 'That is a file, not a folder.';
  }
};

/** Counts the photos and videos in a folder and the space they take. */
export const analyseFolder = async (folder, { mediaTypes, onProgress, signal }) => {
  const images = new Set(mediaTypes.image);
  const videos = new Set(mediaTypes.video);
  const total = { photos: 0, videos: 0, bytes: 0, videoBytes: 0, unreadable: 0 };
  const waiting = [folder];
  let running = 0;
  let reportedAt = 0;

  const count = async (file, isVideo) => {
    const info = await stat(file).catch(() => {});
    if (!info) {
      total.unreadable++;
      return;
    }
    total[isVideo ? 'videos' : 'photos']++;
    total.bytes += info.size;
    total.videoBytes += isVideo ? info.size : 0;
  };

  const readFolder = async (current) => {
    let files = [];
    try {
      for await (const entry of await opendir(current, { bufferSize: 256 })) {
        signal?.throwIfAborted();
        const name = entry.name.toLowerCase();
        const entryPath = path.join(current, entry.name);
        if (entry.isDirectory() && !name.startsWith('.') && !SKIPPED.has(name)) {
          waiting.push(entryPath);
          continue;
        }
        const extension = path.extname(name);
        const isVideo = videos.has(extension);
        if (!entry.isFile() || name.startsWith('.') || (!isVideo && !images.has(extension))) {
          continue;
        }
        files.push(count(entryPath, isVideo));
        if (files.length === 64) {
          await Promise.all(files);
          files = [];
        }
      }
    } catch (error) {
      signal?.throwIfAborted();
      total.unreadable++;
      if (current === folder) {
        throw new Error(`macOS would not open that folder: ${error.message}`, { cause: error });
      }
    }
    await Promise.all(files);
    if (Date.now() - reportedAt > 200) {
      reportedAt = Date.now();
      onProgress?.({ ...total });
    }
  };

  await new Promise((resolve, reject) => {
    const next = () => {
      if (waiting.length === 0 && running === 0) {
        resolve();
        return;
      }
      while (waiting.length > 0 && running < 8) {
        running++;
        readFolder(waiting.pop()).then(() => {
          running--;
          next();
        }, reject);
      }
    };
    next();
  });

  // About 0.4 MB of previews for each photo, and smaller copies of the videos that need converting.
  return { ...total, previewBytes: Math.round(total.photos * 400_000 + total.videoBytes * 0.1) };
};
