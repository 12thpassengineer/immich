// Immich does its daily work at night, when a server is always on. A home PC is often off then, so the daily work is
// planned around the time the app is open instead.
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const twoDigits = (value) => String(value).padStart(2, '0');

/** A day after the last time, or shortly from now if that has passed. */
export const getNextTime = (lastAt, now, delayMinutes) => new Date(Math.max(lastAt + DAY, now + delayMinutes * MINUTE));

const findLastBackup = async (mediaLocation) => {
  const folder = path.join(mediaLocation, 'backups');
  const names = await readdir(folder).catch(() => []);
  const times = await Promise.all(
    names
      .filter((name) => name.startsWith('immich-db-backup-') && name.endsWith('.sql.gz'))
      .map(async (name) => (await stat(path.join(folder, name))).mtimeMs),
  );
  return Math.max(0, ...times);
};

export const planDailyWork = async ({ mediaLocation, lastNightlyAt, now = Date.now() }) => {
  const backupAt = getNextTime(await findLastBackup(mediaLocation), now, 10);
  const nightlyAt = getNextTime(lastNightlyAt, now, 20);
  const scanAt = new Date(now + 3 * MINUTE);
  const scanHours = [0, 6, 12, 18].map((offset) => (scanAt.getHours() + offset) % 24).toSorted((a, b) => a - b);
  return {
    nightlyAt: nightlyAt.getTime(),
    env: {
      IMMICH_CONFIG_BACKUP_DATABASE_CRON_EXPRESSION: `${backupAt.getMinutes()} ${backupAt.getHours()} * * *`,
      IMMICH_CONFIG_NIGHTLY_TASKS_START_TIME: `${twoDigits(nightlyAt.getHours())}:${twoDigits(nightlyAt.getMinutes())}`,
      IMMICH_CONFIG_LIBRARY_SCAN_CRON_EXPRESSION: `${scanAt.getMinutes()} ${scanHours.join(',')} * * *`,
    },
  };
};
