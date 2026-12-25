// Plays the part of Immich.exe with made-up answers, so the pages can be looked at in any browser.
// Add ?at=home to skip setup, ?pc=limited or ?pc=blocked for other hardware checks.
const GIB = 1024 ** 3;
const query = new URLSearchParams(location.search);
const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const row = (name, value, need, status = 'good', note = undefined) => ({ name, value, need, status, note });
const rows = {
  ready: [
    row('Windows', 'Windows 11 Pro, build 26300', 'Windows 10 or 11, 64-bit'),
    row('Processor', '13th Gen Intel Core i7-13620H, 10 cores', '2 cores, 4 recommended'),
    row('Memory', '32 GB', '6 GB, 8 GB recommended'),
    row('Storage drive', 'E: SSD, 706 GB free', '10 GB free, SSD recommended'),
    row('Graphics card', 'NVIDIA GeForce RTX 4060 Laptop GPU', 'Optional', 'good', 'Used to convert videos faster.'),
  ],
};
rows.limited = rows.ready.with(2, row('Memory', '6 GB', '6 GB, 8 GB recommended', 'warn', 'Close other large programs while importing many photos.'));
rows.blocked = rows.ready.with(3, row('Storage drive', 'E: SSD, 3 GB free', '10 GB free, SSD recommended', 'bad', 'Free up some space on E:, then check again.'));

const verdict = query.get('pc') ?? 'ready';
const assessment = {
  verdict,
  rows: rows[verdict],
  limits: { cpu: { least: 20, most: 100, suggested: 50, threads: 16 }, memory: { least: 15, most: 90, suggested: 50, totalGb: 31.7 }, graphics: { least: 20, most: 100, suggested: 80 } },
  graphics: [
    { id: 'nvidia', name: 'NVIDIA GeForce RTX 4060 Laptop GPU', works: true, isDedicated: true },
    { id: 'intel', name: 'Intel UHD Graphics', works: false, reason: 'Its driver is missing or too old.', isDedicated: false },
  ],
  suggestedGraphics: 'nvidia',
};

const isSetUp = query.get('at') === 'home';
const place = {
  path: 'E:\\Immich',
  drive: { root: 'E:\\', totalBytes: 931 * GIB, freeBytes: 706 * GIB },
  uploadedBytes: isSetUp ? 12.4 * GIB : 0,
  otherBytes: isSetUp ? 17.1 * GIB : 0,
  usedBytes: isSetUp ? 29.5 * GIB : 0,
  hasLibrary: query.get('library') === 'found',
  isHardDisk: query.get('drive') === 'hard',
  mappedBytes: isSetUp ? 148 * GIB : 0,
  leastBytes: isSetUp ? 29.5 * GIB : GIB,
  mostBytes: 704 * GIB,
  suggestedBytes: 565 * GIB,
};
const background = { keepInTray: false, startWithWindows: false };
let state = { phase: query.get('vault') === 'locked' ? 'vaultLocked' : isSetUp ? 'ready' : 'stopped', detail: '' };
let admin;
let isLockWanted = isSetUp;
const isLocked = () => isLockWanted && !admin;
let hasVault = false;
let limitBytes = 565 * GIB;
let folders = [
  { id: '1', paths: ['E:\\Photos\\Family'], photos: 12_481, videos: 312, bytes: 148 * GIB, readOnly: true, refreshedAt: 'x' },
  { id: '2', paths: ['D:\\Camera uploads'], photos: 0, videos: 0, bytes: 0, readOnly: false, refreshedAt: null },
];

const RECOVERY_KEY = 'ABCD-EFGH-2345-6789-JKLM-NPQR-STUV-WXYZ';
const listeners = new Set();
const send = (data) => listeners.forEach((listener) => listener({ data: structuredClone(data) }));
const emit = (event, data) => send({ event, data });
const setState = (phase, detail = '') => {
  state = { phase, detail };
  emit('state', state);
};
const start = async () => {
  for (const detail of ['Creating the database', 'Starting the database', 'Starting the job queue', 'Starting Immich']) {
    setState('starting', detail);
    await wait(900);
  }
  setState('ready');
};
const requireAdmin = () => {
  if (!admin) {
    throw Object.assign(new Error('Sign in as the admin first.'), { code: 'SIGN_IN_REQUIRED' });
  }
};

const answers = {
  load: () => ({ vault: { exists: query.has('vault') || hasVault, opensByItself: false, hasDriver: true }, isLocked: isLocked(), isLockWanted, admin, setupComplete: isSetUp, state, hasAdmin: isSetUp || undefined, resources: { cpuPercent: 50, memoryPercent: 50, graphicsPercent: 80, graphics: 'nvidia' }, assessment: undefined }),
  getHardware: () => ({}),
  assess: async () => {
    await wait(700);
    emit('assessed', assessment);
    return assessment;
  },
  getBackground: () => background,
  setBackground: (changed) => void Object.assign(background, changed),
  pickFolder: () => 'E:\\Photos\\Family',
  checkFolder: ({ path, added }) => {
    if (added.includes(path)) {
      throw new Error(`That folder is already included in ${path}.`);
    }
    return { path };
  },
  analyseFolder: async ({ path }) => {
    for (let part = 1; part <= 10; part++) {
      emit('folderProgress', { path, photos: 1248 * part, videos: 31 * part, bytes: 14.8 * GIB * part });
      await wait(200);
    }
    return { photos: 12_481, videos: 312, bytes: 148 * GIB, previewBytes: 16 * GIB };
  },
  cancelAnalysis: () => {},
  suggestLocation: () => ({ path: place.path }),
  describeLocation: () => place,
  completeSetup: async ({ encryption }) => {
    await wait(500);
    return encryption ? { recoveryKey: RECOVERY_KEY } : {};
  },
  unlockVault: async ({ password, recoveryKey }) => {
    await wait(400);
    if (password !== 'x' && !recoveryKey) {
      throw new Error('That is not the vault password.');
    }
    await start();
  },
  turnOnVault: async () => {
    await wait(500);
    hasVault = true;
    return { recoveryKey: RECOVERY_KEY };
  },
  changeVault: ({ isNewRecoveryKey }) => ({ recoveryKey: isNewRecoveryKey ? RECOVERY_KEY : undefined }),
  saveText: () => true,
  start,
  stop: async () => {
    setState('stopping', 'Saving everything');
    await wait(900);
    setState('stopped');
  },
  restart: async () => {
    await answers.stop();
    await start();
  },
  createAdmin: async () => {
    await wait(700);
    admin = {};
    return { problems: [] };
  },
  signIn: async ({ email }) => {
    await wait(400);
    if (email.startsWith('member')) {
      throw new Error('That account is not an admin. Only the admin can manage photo folders.');
    }
    admin = {};
    emit('lockChanged', { isLocked: false });
  },
  signOut: () => {
    admin = undefined;
    emit('lockChanged', { isLocked: isLocked() });
  },
  setLock: ({ isLocked: isWanted }) => {
    requireAdmin();
    isLockWanted = isWanted;
  },
  getFolders: () => {
    requireAdmin();
    return folders;
  },
  addFolder: ({ path, readOnly }) => {
    folders.push({ id: String(folders.length + 1), paths: [path], photos: 0, videos: 0, bytes: 0, readOnly, refreshedAt: null });
  },
  setFolderAccess: ({ id, readOnly }) => void Object.assign(folders.find((folder) => folder.id === id), { readOnly }),
  scanFolder: () => wait(500),
  removeFolder: ({ id }) => {
    folders = folders.filter((folder) => folder.id !== id);
  },
  getStorage: () => ({ ...place, limitBytes }),
  setStorageLimit: ({ bytes }) => {
    limitBytes = bytes;
  },
  setResources: () => {},
  getAddresses: () => [{ name: 'Wi-Fi', url: 'http://192.168.1.20:2283' }],
  getPhoneAccess: () => ({ isAllowed: query.get('phones') !== 'blocked', isPublicNetwork: query.get('phones') === 'public' }),
  allowPhones: () => wait(500),
  openImmich: () => {},
  openFolder: () => {},
  openNetworkSettings: () => {},
  closeWindow: () => {},
  quit: () => emit('quitting', {}),
};

window.previewHost = {
  addEventListener: (_, listener) => listeners.add(listener),
  postMessage: async ({ id, method, params }) => {
    try {
      send({ id, result: (await answers[method](params)) ?? null });
    } catch (error) {
      send({ id, error: error.message, code: error.code });
    }
  },
};
window.emitFromHost = emit;
setTimeout(() => emit('assessed', assessment), 900);
setInterval(() => emit('usage', { progress: [{ name: 'thumbnails', total: 5000, completed: 1240, remaining: 3760 }, { name: 'videos', total: 312, completed: 40, remaining: 272 }], cpuPercent: 31, memoryPercent: 18.4, memoryBytes: 5.8 * GIB, graphicsPercent: 62, cpuLimitPercent: 50, memoryLimitPercent: 50, graphicsLimitPercent: 80 }), 1000);
