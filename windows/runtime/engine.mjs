// The part of the app without a window. Immich.exe starts it and talks to it through its input and output.
// Usage: node engine.mjs --data <folder for the database, settings and logs>
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { HIDDEN_REASON, createSignInCheck, guard, passesSignInCheck } from './access.mjs';
import { createChannel } from './channel.mjs';
import { analyseFolder, findMediaLocationProblem, findPhotoFolderProblem, getDrive, isInside } from './folders.mjs';
import { getGraphicsEnv, testGraphics } from './graphics.mjs';
import { Home, allowUser, copyChecked, getSystemFolder, hasLibrary, measureFolder } from './home.mjs';
import { ImmichClient, SignInRequired } from './immich.mjs';
import { assess, pickGraphics, planResources, resolveResources, suggestLocation } from './machine.mjs';
import { planDailyWork } from './schedule.mjs';
import { Services, isPortFree } from './services.mjs';
import { RESERVED_BYTES, Settings } from './settings.mjs';
import { Vault } from './vault.mjs';

const { values: options } = parseArgs({ options: { data: { type: 'string' } } });
if (!options.data) {
  throw new Error('--data <folder> is required');
}

const app = path.resolve(import.meta.dirname, '..');
const data = path.resolve(options.data);
const home = new Home(data);
const settings = new Settings(data);
const client = new ImmichClient(() => settings.values.port);
const analyses = new Map();
let graphics = [];
let computer;
let assessment;
let isAssessmentFailed = false;
let nightlyTimer;
let measureTimer;
let findProblem;
let isFolderMissing = false;
let currentFolder;

const isLocked = () => {
  const { setupComplete, hasAdmin, isLocked: isWanted } = settings.values;
  return setupComplete && hasAdmin && isWanted && !client.admin;
};
let wasLocked;
const announceLock = () => {
  if (isLocked() !== wasLocked) {
    wasLocked = isLocked();
    channel.emit('lockChanged', { isLocked: wasLocked });
  }
};

// The reason for a problem can name folders.
const describeState = ({ phase, detail }) => ({ phase, detail: phase === 'failed' && isLocked() ? HIDDEN_REASON : detail });

const services = new Services({ app, data, onState: (state) => channel.emit('state', describeState(state)) });

const vault = new Vault({
  app,
  protect: (text) => channel.ask('protect', { text }),
  unprotect: (text) => channel.ask('unprotect', { text }),
  onLost: () =>
    void services.stop().finally(() => services.fail('The vault closed unexpectedly. Start Immich again to open it.')),
});

/** Where Immich's own files are: in the folder the user chose, or in the vault inside it. */
const getContent = () => (vault.isOpen ? path.join(vault.root, 'Immich') : settings.values.mediaLocation);

// What moves in or out when the vault is turned on or off. Settings stay outside, as they are needed to open it.
const CONTENT = [
  ...['upload', 'library', 'profile', 'thumbs', 'encoded-video', 'backups'],
  path.join('system', 'database'),
  path.join('system', 'queue'),
];
const UNENCRYPTED_LOGS = ['server.log', 'server.log.old', 'queue.log', 'queue.log.old', 'database.log', 'database-start.log'];

const removeContent = async (folder) => {
  for (const name of [...CONTENT, path.join('system', 'temporary'), ...UNENCRYPTED_LOGS.map((log) => path.join('system', 'logs', log))]) {
    await rm(path.join(folder, name), { recursive: true, force: true });
  }
};

const moveContent = async (from, to, message) => {
  await mkdir(getSystemFolder(to), { recursive: true });
  for (const [index, name] of CONTENT.entries()) {
    services.announce(`${message}, part ${index + 1} of ${CONTENT.length}`);
    if (existsSync(path.join(from, name))) {
      await copyChecked(path.join(from, name), path.join(to, name));
    }
  }
  await allowUser(getSystemFolder(to));
};

const requireRoomForCopy = async (from) => {
  services.announce('Checking the free space');
  const bytes = await measureFolder(from, ['vault']);
  const { freeBytes, root } = await getDrive(settings.values.mediaLocation);
  if (freeBytes < bytes + RESERVED_BYTES) {
    const missing = Math.ceil((bytes + RESERVED_BYTES - freeBytes) / 1024 ** 3);
    throw new Error(`Drive ${root} needs ${missing} GB more free space, because everything is copied and checked before the old copy is removed.`);
  }
};

/** Opens the vault if there is one. Returns false if it needs the user's password first. */
const openVault = async () => {
  if (vault.exists && !vault.isComplete) {
    // Turning it on was interrupted. The files outside it were never touched, so it can start over.
    await vault.remove();
  }
  if (vault.exists && !(await vault.unlockWithWindows())) {
    return false;
  }
  if (settings.values.isContentLeft) {
    if (vault.exists) {
      await removeContent(settings.values.mediaLocation);
    }
    await settings.update({ isContentLeft: false });
  }
  services.use(getSystemFolder(getContent()));
  return true;
};

let usage;
let progress = [];
/** What Immich uses now, beside what it may use. */
const describeUsage = () => {
  if (!usage) {
    return;
  }
  const { cpuPercent, memoryPercent, graphicsPercent, graphics: chosen } = settings.values.resources;
  return { ...usage, progress: services.isReady ? progress : [], cpuLimitPercent: cpuPercent, memoryLimitPercent: memoryPercent, graphicsLimitPercent: chosen ? graphicsPercent : null };
};

// Immich's server asks here for the numbers it shows to the admin. Only programs that know the secret get an answer.
const usageSecret = randomBytes(24).toString('hex');
const usageServer = createServer(async (request, response) => {
  if (request.url === `/${usageSecret}` && request.method === 'POST') {
    try {
      progress = JSON.parse(Buffer.concat(await request.toArray()).toString('utf8'));
    } catch {
      // the next one comes in two seconds
    }
    response.writeHead(204).end();
    return;
  }
  const isAllowed = request.url === `/${usageSecret}` && usage;
  response.writeHead(isAllowed ? 200 : 404, { 'content-type': 'application/json' }).end(isAllowed ? JSON.stringify(describeUsage()) : '{}');
});
usageServer.listen(0, '127.0.0.1').unref();

const readMediaTypes = async () => JSON.parse(await readFile(path.join(import.meta.dirname, 'media-types.json'), 'utf8'));

/** How much of a drive Immich's photos take, straight from its database so it needs no sign-in. */
const getUsage = async (root) => {
  if (!services.isReady) {
    return { uploadedBytes: 0, mappedBytes: 0 };
  }
  const { Client } = createRequire(path.join(app, 'server', 'package.json'))('pg');
  const database = new Client(services.database);
  await database.connect();
  try {
    const { rows } = await database.query(
      `SELECT (SELECT COALESCE(SUM("quotaUsageInBytes"), 0) FROM "user") AS uploaded,
        (SELECT COALESCE(SUM("asset_exif"."fileSizeInByte"), 0) FROM "asset"
          INNER JOIN "asset_exif" ON "asset_exif"."assetId" = "asset"."id"
          WHERE "asset"."libraryId" IS NOT NULL AND "asset"."deletedAt" IS NULL
            AND LOWER(LEFT("asset"."originalPath", $1)) = $2) AS mapped`,
      [root.length, root.replaceAll('\\', '/').toLowerCase()],
    );
    return { uploadedBytes: Number(rows[0].uploaded), mappedBytes: Number(rows[0].mapped) };
  } finally {
    await database.end();
  }
};

// Immich counts these itself, per user.
const COUNTED_BY_IMMICH = ['upload', 'library'];
const MEASURE_AT_MOST_EVERY_MS = 60_000;

/** Counts everything else in Immich's folder. A slow drive with many files is measured less often. */
const measure = async () => {
  clearTimeout(measureTimer);
  const startedAt = Date.now();
  const otherBytes = (await measureFolder(getContent(), COUNTED_BY_IMMICH)) + (vault.isOpen ? await measureFolder(getSystemFolder(settings.values.mediaLocation)) : 0);
  if (otherBytes !== settings.values.otherBytes) {
    await settings.update({ otherBytes });
  }
  clearTimeout(measureTimer);
  if (services.isReady) {
    measureTimer = setTimeout(() => void measure().catch((error) => console.error(error)), Math.max(MEASURE_AT_MOST_EVERY_MS, (Date.now() - startedAt) * 20));
    measureTimer.unref();
  }
};

const useFolder = async (folder) => {
  settings.use(getSystemFolder(folder));
  services.use(getSystemFolder(folder));
  currentFolder = folder;
  await settings.load();
  await vault.use(folder);
  if (settings.values.mediaLocation !== folder) {
    await settings.update({ mediaLocation: folder }); // its drive has another letter now
  }
};

const describeLocation = async (folder) => {
  const isOwn = settings.values.setupComplete && path.resolve(folder) === path.resolve(settings.values.mediaLocation);
  const otherBytes = isOwn ? settings.values.otherBytes : 0;
  const drive = await getDrive(folder);
  const { uploadedBytes, mappedBytes } = await getUsage(drive.root);
  const usedBytes = uploadedBytes + otherBytes;
  const leastBytes = Math.max(usedBytes, 1024 ** 3);
  const mostBytes = usedBytes + drive.freeBytes - RESERVED_BYTES;
  return {
    path: path.resolve(folder),
    drive,
    uploadedBytes,
    mappedBytes,
    otherBytes,
    usedBytes,
    leastBytes,
    mostBytes,
    hasLibrary: !isOwn && (await hasLibrary(folder)),
    isHardDisk: computer?.drives.find(({ root }) => root.toLowerCase() === drive.root.toLowerCase())?.isSolidState === false,
    suggestedBytes: Math.min(mostBytes, Math.max(leastBytes, Math.round(usedBytes + drive.freeBytes * 0.8))),
  };
};

const requireRoom = ({ leastBytes, mostBytes, drive }, limitBytes) => {
  if (mostBytes < leastBytes) {
    throw new Error(`Drive ${drive.root} has too little free space. Choose another drive.`);
  }
  if (!Number.isSafeInteger(limitBytes) || limitBytes < leastBytes || limitBytes > mostBytes) {
    throw new Error('That limit is more than the drive has free, or less than Immich already uses.');
  }
};

const requireWritableFolder = async (folder) => {
  const probe = path.join(folder, `.immich-check-${process.pid}`);
  try {
    await mkdir(folder, { recursive: true });
    await writeFile(probe, '');
    await rm(probe);
  } catch (error) {
    throw new Error(`Windows would not let Immich save files in ${folder}. Choose another folder.`, { cause: error });
  }
};

const isReadOnly = (folder) => !settings.values.writableFolders.some((writable) => isInside(writable, folder));

const setReadOnly = (folders, readOnly) => {
  const others = settings.values.writableFolders.filter((writable) => folders.every((folder) => !isInside(folder, writable)));
  return settings.update({ writableFolders: readOnly ? others : [...others, ...folders] });
};

const addFolder = async ({ path: folder, readOnly }) => {
  const absolute = path.resolve(folder);
  const added = (await client.getFolders()).flatMap(({ paths }) => paths);
  const { mediaLocation } = settings.values;
  const problem = vault.isOpen && isInside(vault.root, absolute) ? 'That folder is in the vault, so its photos are already in Immich.' : await findPhotoFolderProblem(absolute, { mediaLocation, added });
  if (problem) {
    throw new Error(problem);
  }
  // The rule comes first, so there is no moment when Immich knows the folder and could still change it.
  await setReadOnly([absolute], readOnly);
  await client.addFolder(absolute, { mediaLocation });
};

const getFolders = async () => {
  const folders = await client.getFolders();
  return folders.map((folder) => ({ ...folder, readOnly: folder.paths.every((item) => isReadOnly(item)) }));
};

const isPercent = (value) => Number.isInteger(value) && value >= 10 && value <= 100;

const checkResources = ({ cpuPercent, memoryPercent, graphicsPercent, graphics: chosen }) => {
  if (![cpuPercent, memoryPercent, graphicsPercent].every((value) => isPercent(value))) {
    throw new Error('Choose between 10% and 100%.');
  }
  return { cpuPercent, memoryPercent, graphicsPercent, graphics: chosen };
};

const start = async () => {
  await findFolder();
  if (findProblem) {
    services.fail(findProblem);
    throw new Error(findProblem);
  }
  if (!(await openVault())) {
    services.waitForVault();
    return;
  }
  const { port, resources, lastNightlyAt } = settings.values;
  const mediaLocation = getContent();
  await settings.update({}); // Immich needs the rules beside the settings before it starts
  const chosen = graphics.find(({ id, works }) => works && id === resources.graphics);
  const { cpus, memoryMb } = resolveResources(resources);
  await channel.ask('applyLimits', { cpuPercent: resources.cpuPercent, memoryMb, graphicsPercent: chosen ? resources.graphicsPercent : 100 });
  const { env, nightlyAt } = await planDailyWork({ mediaLocation, lastNightlyAt });
  await services.start({
    port,
    mediaLocation,
    policyFile: settings.policyFile,
    secrets: await settings.loadSecrets(services.databaseFolder),
    plan: planResources({ cpus, memoryMb }),
    env: {
      ...env,
      ...getGraphicsEnv(chosen, graphics),
      IMMICH_CONFIG_MACHINE_LEARNING_ENABLED: 'false',
      IMMICH_HOST_USAGE_URL: `http://127.0.0.1:${usageServer.address().port}/${usageSecret}`,
    },
  });
  clearTimeout(nightlyTimer);
  nightlyTimer = setTimeout(() => void settings.update({ lastNightlyAt: Date.now() }), nightlyAt - Date.now());
  nightlyTimer.unref();
  if (!settings.values.hasAdmin && (await client.hasAdmin())) {
    await settings.update({ hasAdmin: true });
  }
  void measure().catch((error) => console.error(error));
};

const getAddresses = () =>
  Object.entries(networkInterfaces())
    .filter(([name]) => !/loopback|vethernet|virtualbox|vmware|wsl|bluetooth/i.test(name))
    .flatMap(([name, addresses]) => addresses.map((address) => ({ name, ...address })))
    .filter(({ family, internal, address }) => family === 'IPv4' && !internal && !address.startsWith('169.254.'))
    .map(({ name, address }) => ({ name, url: `http://${address}:${settings.values.port}` }));

const assessHardware = async ({ hardware }) => {
  computer = hardware;
  graphics = await testGraphics(app, hardware.graphics);
  assessment = { ...assess(hardware, graphics), graphics, suggestedGraphics: pickGraphics(graphics)?.id ?? null };
  channel.emit('assessed', assessment);
  return assessment;
};

const methods = {
  /** What the app does when it opens, with or without its window. */
  launch: async ({ hardware }) => {
    if (hardware) {
      await assessHardware({ hardware }).catch((error) => console.error(error));
    } else {
      isAssessmentFailed = true;
      channel.emit('assessmentFailed', {});
    }
    if (settings.values.setupComplete) {
      await start();
    }
  },

  load: async () => {
    const { setupComplete, mediaLocation, storageLimitBytes, resources, port, pendingFolders } = settings.values;
    return {
      setupComplete,
      ...(!isLocked() && { mediaLocation, storageLimitBytes, resources, pendingFolders }),
      isFolderMissing,
      vault: { exists: vault.exists, opensByItself: vault.opensByItself, hasDriver: Vault.hasDriver },
      isLocked: isLocked(),
      isLockWanted: settings.values.isLocked,
      url: `http://localhost:${port}`,
      state: describeState(services.state),
      hasAdmin: services.isReady ? await client.hasAdmin().catch(() => {}) : undefined,
      admin: client.admin,
      assessment,
      isAssessmentFailed,
    };
  },

  assess: assessHardware,

  checkFolder: async ({ path: folder, added = [] }) => {
    const problem = await findPhotoFolderProblem(folder, { mediaLocation: settings.values.mediaLocation, added });
    if (problem) {
      throw new Error(problem);
    }
    return { path: path.resolve(folder) };
  },

  analyseFolder: async ({ path: folder }) => {
    const controller = new AbortController();
    analyses.get(folder)?.abort();
    analyses.set(folder, controller);
    try {
      return await analyseFolder(folder, {
        mediaTypes: await readMediaTypes(),
        signal: controller.signal,
        onProgress: (total) => channel.emit('folderProgress', { path: folder, ...total }),
      });
    } finally {
      if (analyses.get(folder) === controller) {
        analyses.delete(folder);
      }
    }
  },

  cancelAnalysis: ({ path: folder }) => analyses.get(folder)?.abort(),

  suggestLocation: ({ folders }) => ({ path: suggestLocation(computer, folders) }),

  describeLocation: async ({ path: folder }) => {
    const problem = await findMediaLocationProblem(folder);
    if (problem) {
      throw new Error(problem);
    }
    return describeLocation(folder);
  },

  completeSetup: async ({ mediaLocation, storageLimitBytes, resources, folders, encryption }) => {
    const location = path.resolve(mediaLocation);
    const problem = await findMediaLocationProblem(location);
    if (problem) {
      throw new Error(problem);
    }
    if (await hasLibrary(location)) {
      throw new Error('That folder already has an Immich library. Open it, or choose another folder.');
    }
    requireRoom(await describeLocation(location), storageLimitBytes);
    await requireWritableFolder(location);
    const checked = checkResources(resources);
    settings.use(getSystemFolder(location));
    services.use(getSystemFolder(location));
    currentFolder = location;
    const id = randomUUID();
    await vault.use(location);
    let recoveryKey;
    if (encryption) {
      try {
        recoveryKey = await vault.create(encryption);
        await vault.markComplete();
      } catch (error) {
        await vault.remove();
        throw error;
      }
    }
    let { port } = settings.values;
    while (!(await isPortFree(port))) {
      port++;
    }
    await settings.update({
      id,
      setupComplete: true,
      mediaLocation: location,
      storageLimitBytes,
      resources: checked,
      pendingFolders: folders,
      port,
    });
    await home.remember(location, id);
    return { recoveryKey };
  },

  /** Uses a library made earlier, for example before Windows was installed again. */
  openLibrary: async ({ path: folder }) => {
    const location = path.resolve(folder);
    if (services.state.phase !== 'stopped' && services.state.phase !== 'failed') {
      throw new Error('Stop Immich first.');
    }
    if (!(await hasLibrary(location))) {
      throw new Error('That folder has no Immich library.');
    }
    await useFolder(location);
    await home.remember(location, settings.values.id);
    findProblem = undefined;
    isFolderMissing = false;
    channel.emit('state', describeState(services.state));
  },

  start,
  stop: async () => {
    await services.stop();
    await vault.close();
  },
  restart: async () => {
    await services.stop();
    await start();
  },

  createAdmin: async ({ isLocked: isWanted = true, ...account }) => {
    await client.createAdmin(account);
    await settings.update({ hasAdmin: true, isLocked: isWanted, signInCheck: await createSignInCheck(account) });
    const problems = [];
    for (const folder of settings.values.pendingFolders) {
      await addFolder(folder).catch((error) => problems.push(`${folder.path}: ${error.message}`));
    }
    await settings.update({ pendingFolders: [] });
    return { problems };
  },

  /** Anyone may try, as the vault itself decides. */
  unlockVault: async ({ password, recoveryKey }) => {
    if (!vault.exists) {
      throw new Error('This library has no vault.');
    }
    await vault.unlock({ password, recoveryKey });
    await start();
  },

  turnOnVault: async ({ password, opensByItself }) => {
    if (vault.exists) {
      throw new Error('The vault is already on.');
    }
    const folder = settings.values.mediaLocation;
    await services.stop();
    try {
      await requireRoomForCopy(folder);
      const recoveryKey = await vault.create({ password, opensByItself });
      await moveContent(folder, getContent(), 'Encrypting your library');
      await settings.update({ isContentLeft: true });
      await vault.markComplete();
      await start();
      return { recoveryKey };
    } catch (error) {
      if (vault.exists && !vault.isComplete) {
        await vault.remove();
        await settings.update({ isContentLeft: false });
      }
      void start().catch(() => {});
      throw error;
    }
  },

  turnOffVault: async (secret) => {
    await vault.check(secret);
    const folder = settings.values.mediaLocation;
    const taken = CONTENT.find((name) => !settings.values.isContentLeft && existsSync(path.join(folder, name)));
    if (taken) {
      throw new Error(`${path.join(folder, taken)} already exists. Move it away first.`);
    }
    await services.stop();
    try {
      await vault.unlock(secret);
      await requireRoomForCopy(getContent());
      await settings.update({ isContentLeft: true });
      await moveContent(getContent(), folder, 'Decrypting your library');
      await vault.remove();
      await settings.update({ isContentLeft: false });
    } finally {
      void start().catch(() => {});
    }
  },

  /** Changes to how the vault opens need the password or the recovery key again. */
  changeVault: async ({ secret, opensByItself, newPassword, isNewRecoveryKey }) => {
    if (newPassword !== undefined) {
      await vault.setPassword(newPassword, secret);
    }
    if (opensByItself !== undefined) {
      await vault.setOpensByItself(opensByItself, newPassword === undefined ? secret : { password: newPassword });
    }
    return { recoveryKey: isNewRecoveryKey ? await vault.replaceRecoveryKey(secret) : undefined };
  },

  signIn: async (account) => {
    if (services.isReady) {
      const user = await client.signIn(account);
      await settings.update({ hasAdmin: true, signInCheck: await createSignInCheck(account) });
      return user;
    }
    if (services.state.phase === 'starting' || services.state.phase === 'stopping') {
      throw new Error('Immich is busy. Try again in a moment.');
    }
    const { signInCheck } = settings.values;
    if (!signInCheck) {
      throw new Error('Start Immich first, then sign in.');
    }
    if (!(await passesSignInCheck(signInCheck, account))) {
      throw new Error('Incorrect email or password');
    }
    return client.signInToSettings();
  },
  signOut: () => client.signOut(),

  reportUsage: (measured) => {
    usage = measured;
    channel.emit('usage', describeUsage());
  },

  /** Asked by Immich.exe before it does something itself that the lock covers. */
  requireAccess: () => {},

  setLock: async ({ isLocked: isWanted }) => {
    if (!client.admin) {
      throw new SignInRequired();
    }
    await settings.update({ isLocked: isWanted === true });
  },

  getFolders,
  addFolder,
  scanFolder: ({ id }) => client.scanFolder(id),
  setFolderAccess: async ({ id, readOnly }) => setReadOnly(await client.getFolder(id), readOnly),
  removeFolder: async ({ id }) => {
    const folders = await client.getFolder(id);
    await client.removeFolder(id);
    await setReadOnly(folders, true);
  },

  getStorage: async () => {
    const { mediaLocation, storageLimitBytes } = settings.values;
    await measure();
    return { ...(await describeLocation(mediaLocation)), limitBytes: storageLimitBytes };
  },

  setStorageLimit: async ({ bytes }) => {
    requireRoom(await describeLocation(settings.values.mediaLocation), bytes);
    await settings.update({ storageLimitBytes: bytes });
  },

  setResources: async (resources) => {
    await settings.update({ resources: checkResources(resources) });
  },

  getAddresses,
};

const quit = async () => {
  for (const analysis of analyses.values()) {
    analysis.abort();
  }
  await services.stop();
  await vault.close();
  process.exit(0);
};

/** Finds the library: where the pointer says, or where an earlier version of the app left it. */
const findFolder = async () => {
  findProblem = undefined;
  isFolderMissing = false;
  try {
    const { folder, missing } = await home.find();
    if (missing) {
      isFolderMissing = true;
      settings.values.setupComplete = true;
      findProblem = `Immich's folder ${missing} can't be found. Connect its drive, then try again.`;
      return;
    }
    if (folder) {
      if (currentFolder !== folder) {
        await useFolder(folder);
      }
      await home.tidyProfile();
      return;
    }
    const old = await home.findOld();
    if (old) {
      services.announce('Moving the database to the folder with your photos');
      await services.stopLeftovers();
      await useFolder(await home.moveOld(old));
      await home.tidyProfile();
    }
  } catch (error) {
    console.error(error); // kept in engine.log, as the window may only say that the admin has to sign in
    settings.values.setupComplete = true;
    findProblem = error.message;
  }
};

// What still works while Immich's folder can't be found.
const NEEDS_NO_LIBRARY = new Set(['assess', 'openLibrary', 'requireAccess']);

const known = await home.find().catch(() => ({}));
if (known.folder) {
  await useFolder(known.folder);
} else if (known.missing) {
  isFolderMissing = true;
  settings.values.setupComplete = true;
} else {
  await settings.load();
}
wasLocked = isLocked();
if (settings.values.setupComplete) {
  services.state = { phase: 'starting', detail: 'Checking this PC' };
}

// A sign-in also ends by itself, after a while without use.
setInterval(announceLock, 10_000).unref();

const channel = createChannel({
  input: process.stdin,
  output: process.stdout,
  methods: guard({ ...methods, quit }, { isLocked, onUse: (name) => {
    if (findProblem && !NEEDS_NO_LIBRARY.has(name)) {
      throw new Error(findProblem);
    }
    client.extend();
  }, onDone: announceLock }),
  onClose: () => void quit(),
});

