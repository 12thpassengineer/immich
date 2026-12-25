// Starts the database, the job queue and Immich, and stops them in the opposite order.
// Usage: node launcher.mjs --data <folder> [--port 2283]
// Stops when it reads "stop" on its input, when its input closes, or on Ctrl+C.
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const run = promisify(execFile);
const { values: options } = parseArgs({
  options: { data: { type: 'string' }, port: { type: 'string', default: '2283' } },
});
if (!options.data) {
  throw new Error('--data <folder> is required');
}

const app = path.resolve(import.meta.dirname, '..');
const data = path.resolve(options.data);
const folders = {
  media: path.join(data, 'library'),
  database: path.join(data, 'database'),
  queue: path.join(data, 'queue'),
  logs: path.join(data, 'logs'),
};
const settingsFile = path.join(data, 'settings.json');
const postgres = (name) => path.join(app, 'postgres', 'bin', `${name}.exe`);
const forwardSlashes = (value) => value.replaceAll('\\', '/');
const say = (state, detail = '') => console.log(JSON.stringify({ state, detail }));

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const isPortFree = (port) =>
  new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, () => server.close(() => resolve(true)));
  });

const writeAtomically = async (file, content) => {
  await writeFile(`${file}.tmp`, content, { flush: true });
  await rename(`${file}.tmp`, file);
};

const loadSettings = async () => {
  if (existsSync(settingsFile)) {
    return JSON.parse(await readFile(settingsFile, 'utf8'));
  }
  if (existsSync(folders.database)) {
    throw new Error(`${settingsFile} is missing. It holds the database password, so restore it from a backup.`);
  }
  const settings = { databasePassword: randomBytes(24).toString('hex'), queuePassword: randomBytes(24).toString('hex') };
  await writeAtomically(settingsFile, JSON.stringify(settings, undefined, 2));
  return settings;
};

const logTo = (name) => createWriteStream(path.join(folders.logs, `${name}.log`), { flags: 'a' });

const createDatabase = async ({ databasePassword }) => {
  if (existsSync(folders.database)) {
    return;
  }
  say('starting', 'Creating the database');
  const unfinished = `${folders.database}.new`;
  const passwordFile = path.join(data, 'password.tmp');
  await rm(unfinished, { recursive: true, force: true });
  await writeFile(passwordFile, databasePassword);
  try {
    await run(postgres('initdb'), [
      ...['--pgdata', unfinished, '--username', 'postgres', '--pwfile', passwordFile, '--auth', 'scram-sha-256'],
      ...['--encoding', 'UTF8', '--locale-provider', 'builtin', '--builtin-locale', 'C.UTF-8', '--locale', 'C', '--data-checksums'],
    ]);
  } finally {
    await rm(passwordFile, { force: true });
  }
  await rename(unfinished, folders.database);
};

const isDatabaseRunning = () =>
  run(postgres('pg_ctl'), ['--pgdata', folders.database, 'status']).then(
    () => true,
    () => false,
  );

const stopDatabase = async () => {
  if (await isDatabaseRunning()) {
    await run(postgres('pg_ctl'), ['--pgdata', folders.database, '--mode', 'fast', '--wait', '--timeout', '120', 'stop']);
  }
};

const startDatabase = async ({ databasePassword }) => {
  await stopDatabase();
  const port = await freePort();
  // The database keeps the handles it inherits, so waiting for them to close would never end.
  await new Promise((resolve, reject) => {
    const serverOptions = `-p ${port} -c listen_addresses=127.0.0.1 -c max_wal_size=5GB -c shared_buffers=512MB`;
    const log = path.join(folders.logs, 'database.log');
    const args = ['--pgdata', folders.database, '--log', log, '--options', serverOptions, '--wait', '--timeout', '120', 'start'];
    spawn(postgres('pg_ctl'), args, { stdio: 'ignore', windowsHide: true })
      .once('error', reject)
      .once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`The database did not start, see ${log}`))));
  });

  const connection = ['--host', '127.0.0.1', '--port', String(port), '--username', 'postgres'];
  const env = { ...process.env, PGPASSWORD: databasePassword };
  const query = "SELECT 1 FROM pg_database WHERE datname = 'immich'";
  const { stdout } = await run(postgres('psql'), [...connection, '--tuples-only', '--no-align', '--command', query], { env });
  if (stdout.trim() !== '1') {
    await run(postgres('createdb'), [...connection, 'immich'], { env });
  }
  return port;
};

const askQueue = (port, password, command, expected) =>
  new Promise((resolve) => {
    let reply = '';
    const socket = connect(port, '127.0.0.1', () => socket.write(`AUTH ${password}\r\n${command}\r\n`));
    socket.setTimeout(30_000, () => socket.destroy());
    socket.on('data', (chunk) => {
      reply += chunk;
      if (expected && reply.includes(expected)) {
        socket.destroy();
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => resolve(reply));
  });

const startQueue = async ({ queuePassword }) => {
  const port = await freePort();
  const child = spawn(path.join(app, 'valkey', 'valkey-server.exe'), ['-'], { cwd: folders.queue, windowsHide: true });
  const log = logTo('queue');
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  // Given through its input, as other programs can read a command line.
  child.stdin.end(
    [`port ${port}`, 'bind 127.0.0.1', `requirepass ${queuePassword}`, 'appendonly yes', 'maxmemory-policy noeviction', ''].join('\n'),
  );
  const exited = new Promise((resolve) => child.once('exit', resolve).once('error', resolve));
  for (let attempt = 0; attempt < 120 && child.exitCode === null; attempt++) {
    if ((await askQueue(port, queuePassword, 'PING', '+PONG')).includes('+PONG')) {
      return { port, child, exited };
    }
    await sleep(250);
  }
  child.kill();
  throw new Error(`The job queue did not start, see ${path.join(folders.logs, 'queue.log')}`);
};

const startServer = ({ databasePassword, queuePassword }, databasePort, queuePort) => {
  const bundled = ['vips/bin', 'ffmpeg', 'postgres/bin', 'valkey'].map((folder) => path.join(app, folder));
  const child = spawn(
    process.execPath,
    ['--import', pathToFileURL(path.join(app, 'runtime', 'paths.mjs')).href, path.join(app, 'server', 'dist', 'main.js')],
    {
      cwd: path.join(app, 'server'),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PATH: [...bundled, process.env.PATH].join(path.delimiter),
        NODE_ENV: 'production',
        NO_COLOR: 'true',
        IMMICH_PORT: options.port,
        IMMICH_BUILD_DATA: forwardSlashes(path.join(app, 'build')),
        IMMICH_MEDIA_LOCATION: forwardSlashes(folders.media),
        DB_HOSTNAME: '127.0.0.1',
        DB_PORT: String(databasePort),
        DB_USERNAME: 'postgres',
        DB_PASSWORD: databasePassword,
        DB_DATABASE_NAME: 'immich',
        DB_VECTOR_EXTENSION: 'pgvector',
        REDIS_HOSTNAME: '127.0.0.1',
        REDIS_PORT: String(queuePort),
        REDIS_PASSWORD: queuePassword,
      },
    },
  );
  const log = logTo('server');
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  const exited = new Promise((resolve) => child.once('exit', resolve).once('error', resolve));
  return { child, exited };
};

const waitForServer = async (server) => {
  const deadline = Date.now() + 15 * 60_000;
  while (Date.now() < deadline) {
    if (server.child.exitCode !== null) {
      break;
    }
    const reply = await fetch(`http://127.0.0.1:${options.port}/api/server/ping`).then(
      (response) => response.text(),
      () => '',
    );
    if (reply.includes('pong')) {
      return;
    }
    await sleep(500);
  }
  throw new Error(`Immich did not start, see ${path.join(folders.logs, 'server.log')}`);
};

let queue;
let server;
let stopping;
const stop = (code = 0) => {
  stopping ??= (async () => {
    say('stopping');
    if (server && server.child.exitCode === null) {
      await run('taskkill', ['/PID', String(server.child.pid), '/T', '/F']).catch(() => {});
      await server.exited;
    }
    if (queue && queue.child.exitCode === null) {
      await askQueue(queue.port, settings.queuePassword, 'SHUTDOWN SAVE');
      await Promise.race([queue.exited, sleep(30_000, undefined, { ref: false })]);
      queue.child.kill();
    }
    if (existsSync(folders.database)) {
      await stopDatabase();
    }
    say('stopped');
    process.exit(code);
  })().catch((error) => {
    say('failed', error.message);
    process.exit(1);
  });
  return stopping;
};

createInterface({ input: process.stdin })
  .on('line', (line) => line.trim() === 'stop' && void stop())
  .on('close', () => void stop());
process.on('SIGINT', () => void stop());

let settings;
try {
  if (!(await isPortFree(Number(options.port)))) {
    throw new Error(`Port ${options.port} is in use. Immich may already be running.`);
  }
  for (const folder of [data, folders.media, folders.queue, folders.logs]) {
    await mkdir(folder, { recursive: true });
  }
  settings = await loadSettings();
  await createDatabase(settings);
  say('starting', 'Starting the database');
  const databasePort = await startDatabase(settings);
  say('starting', 'Starting the job queue');
  queue = await startQueue(settings);
  say('starting', 'Starting Immich');
  server = startServer(settings, databasePort, queue.port);
  await waitForServer(server);
  say('ready', `http://localhost:${options.port}`);
  void server.exited.then(() => {
    if (!stopping) {
      say('failed', `Immich stopped unexpectedly, see ${path.join(folders.logs, 'server.log')}`);
      void stop(1);
    }
  });
} catch (error) {
  if (!stopping) {
    say('failed', error.message);
    await stop(1);
  }
}
