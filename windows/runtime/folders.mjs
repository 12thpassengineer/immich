import { opendir, stat, statfs } from 'node:fs/promises';
import path from 'node:path';

// Folders Immich leaves out of an external library, plus the ones Windows keeps on every drive.
const SKIPPED = new Set(['@eadir', '#recycle', '#snapshot', '.stversions', '.stfolder', '$recycle.bin', 'system volume information']);
export const WINDOWS_EXCLUSIONS = ['**/$RECYCLE.BIN/**', '**/System Volume Information/**'];

const asPrefix = (folder) => {
  const absolute = path.resolve(folder).toLowerCase();
  return absolute.endsWith(path.sep) ? absolute : absolute + path.sep;
};

export const isInside = (folder, target) => asPrefix(target).startsWith(asPrefix(folder));

export const getDrive = async (folder) => {
  const { root } = path.parse(path.resolve(folder));
  const { bsize, blocks, bavail } = await statfs(root);
  return { root, totalBytes: blocks * bsize, freeBytes: bavail * bsize };
};

const getSystemFolders = () =>
  [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData].filter(Boolean);

const isSystemDrive = (folder) => {
  const absolute = path.resolve(folder).toLowerCase();
  return absolute === path.parse(process.env.SystemRoot ?? 'C:\\Windows').root.toLowerCase();
};

const findFolderProblem = (folder) => {
  if (!path.isAbsolute(folder) || path.parse(folder).root.length < 3) {
    return 'Choose a folder, or type its full path, such as D:\\Photos.';
  }
  if (isSystemDrive(folder)) {
    return 'Choose a folder on this drive, not the whole Windows drive.';
  }
  if (getSystemFolders().some((system) => isInside(system, folder))) {
    return 'That folder belongs to Windows or a program. Choose another one.';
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
  if (path.resolve(folder) === path.parse(path.resolve(folder)).root) {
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
        throw new Error(`Windows would not open that folder: ${error.message}`, { cause: error });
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
