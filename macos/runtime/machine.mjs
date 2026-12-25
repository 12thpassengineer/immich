// Decides whether this Mac can run Immich, and how much of it Immich may use.
import { availableParallelism, totalmem } from 'node:os';
import path from 'node:path';

const GIB = 1024 ** 3;

const gigabytes = (bytes) => `${Math.floor(bytes / GIB)} GB`;

const checkMacOS = ({ name, version, major, isArm }) => {
  const value = `${name} ${version}${isArm ? ' (Apple Silicon)' : ' (Intel)'}`;
  const need = 'macOS 14 Sonoma or newer';
  if (major < 14) {
    return { value, need, status: 'bad', note: 'Update macOS, then check again.' };
  }
  return { value, need, status: 'good' };
};

const checkProcessor = ({ name, cores, threads }) => {
  const value = `${name}, ${cores} ${cores === 1 ? 'core' : 'cores'}`;
  const need = '2 cores, 4 recommended';
  if (threads < 2) {
    return { value, need, status: 'bad', note: 'Immich needs a processor with at least 2 cores.' };
  }
  if (cores < 4) {
    return { value, need, status: 'warn', note: 'Importing many photos will take longer.' };
  }
  return { value, need, status: 'good' };
};

const checkMemory = ({ installedMb }) => {
  const value = `${Math.round(installedMb / 1024)} GB`;
  const need = '6 GB, 8 GB recommended';
  if (installedMb < 5.5 * 1024) {
    return { value, need, status: 'bad', note: 'macOS and Immich would run out of memory.' };
  }
  if (installedMb < 7.5 * 1024) {
    return { value, need, status: 'warn', note: 'Close other large apps while importing many photos.' };
  }
  return { value, need, status: 'good' };
};

const checkDrive = (drive) => {
  if (!drive) {
    return { value: 'None found', need: '10 GB free, SSD recommended', status: 'bad', note: 'Immich needs a drive that stays connected.' };
  }
  const { root, label, freeBytes, isSolidState } = drive;
  const displayName = label || (root === '/' ? 'Macintosh HD' : path.basename(root));
  const kind = isSolidState === false ? 'hard disk' : isSolidState ? 'SSD' : 'drive';
  const value = `${displayName} (${kind}), ${gigabytes(freeBytes)} free`;
  const need = '10 GB free, SSD recommended';
  if (freeBytes < 10 * GIB) {
    return { value, need, status: 'bad', note: `Free up some space on ${displayName}, then check again.` };
  }
  if (isSolidState === false) {
    return { value, need, status: 'warn', note: 'Searching and scrolling are faster with an SSD.' };
  }
  return { value, need, status: 'good' };
};

const checkGraphics = (graphics) => {
  const need = 'Optional';
  const best = pickGraphics(graphics);
  if (best) {
    return { value: best.name, need, status: 'good', note: 'Metal graphics detected.' };
  }
  const found = graphics.find(({ isDedicated }) => isDedicated) ?? graphics[0];
  if (found) {
    return { value: found.name, need, status: 'info', note: `${found.reason} The processor converts videos instead.` };
  }
  return { value: 'None found', need, status: 'info', note: 'The processor converts videos instead.' };
};

export const pickGraphics = (graphics) =>
  graphics
    .filter(({ works }) => works)
    .toSorted((a, b) => Number(b.isDedicated) - Number(a.isDedicated) || b.memoryMb - a.memoryMb)[0];

const getLeastMemoryMb = (totalMb) => (totalMb < 7.5 * 1024 ? 3 : 4) * 1024;

export const getLimits = ({ processor, memory }) => {
  const least = Math.min(75, Math.ceil((getLeastMemoryMb(memory.usableMb) / memory.usableMb) * 20) * 5);
  return {
    cpu: { least: 20, most: 100, suggested: 50, threads: processor.threads },
    memory: { least, most: 90, suggested: Math.max(least, 50), totalGb: memory.usableMb / 1024 },
    graphics: { least: 20, most: 100, suggested: 80 },
  };
};

export const resolveResources = ({ cpuPercent, memoryPercent }) => {
  const totalMb = totalmem() / 1024 ** 2;
  return {
    cpus: Math.max(2, Math.round((availableParallelism() * cpuPercent) / 100)),
    memoryMb: Math.round(Math.max(getLeastMemoryMb(totalMb), (totalMb * memoryPercent) / 100)),
  };
};

export const assess = (hardware, graphics) => {
  const [drive] = hardware.drives.filter(({ isRemovable }) => !isRemovable).toSorted((a, b) => b.freeBytes - a.freeBytes);
  const rows = [
    { name: 'macOS', ...checkMacOS(hardware.macos) },
    { name: 'Processor', ...checkProcessor(hardware.processor) },
    { name: 'Memory', ...checkMemory(hardware.memory) },
    { name: 'Storage drive', ...checkDrive(drive) },
    { name: 'Graphics', ...checkGraphics(graphics) },
  ];
  const verdict = rows.some(({ status }) => status === 'bad')
    ? 'blocked'
    : rows.some(({ status }) => status === 'warn')
      ? 'limited'
      : 'ready';
  return { verdict, rows, limits: getLimits(hardware) };
};

/** Beside the photos already on this Mac, or else on the drive with the most free space. */
export const suggestLocation = ({ drives, userFolder }, folders) => {
  const usable = drives.filter(({ isRemovable }) => !isRemovable).toSorted((a, b) => b.freeBytes - a.freeBytes);
  const drive =
    usable.find(({ root }) => root !== '/' && folders.some((folder) => folder.startsWith(`${root}/`))) ??
    usable[0];
  if (!drive || drive.isSystem || drive.root === '/') {
    return path.join(userFolder, 'Immich');
  }
  return path.join(drive.root, 'Immich');
};

/** Shares the memory and processor threads the user allows between the programs Immich is made of. */
export const planResources = ({ cpus, memoryMb }) => {
  const share = (fraction, least, most) => Math.round(Math.min(most, Math.max(least, memoryMb * fraction)));
  const photosAtOnce = Math.max(1, Math.min(cpus - 1, Math.floor((memoryMb - 2048) / 768), 12));
  return {
    database: {
      shared_buffers: `${share(0.125, 128, 2048)}MB`,
      effective_cache_size: `${share(0.5, 512, 16_384)}MB`,
      maintenance_work_mem: `${share(0.05, 64, 1024)}MB`,
      max_worker_processes: String(Math.max(8, cpus)),
      max_parallel_workers: String(cpus),
      max_parallel_workers_per_gather: String(Math.min(4, Math.ceil(cpus / 2))),
    },
    server: {
      NODE_OPTIONS: `--max-old-space-size=${share(0.25, 512, 4096)}`,
      UV_THREADPOOL_SIZE: String(Math.max(4, cpus)),
      IMMICH_CONFIG_JOB_THUMBNAIL_GENERATION_CONCURRENCY: String(photosAtOnce),
      IMMICH_CONFIG_JOB_METADATA_EXTRACTION_CONCURRENCY: String(Math.max(1, Math.min(cpus, 5))),
    },
  };
};
