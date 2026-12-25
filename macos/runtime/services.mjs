// Starts the database, the job queue and Immich's server on macOS, and stops them in the opposite order.
import { execFile, spawn } from 'node:child_process';
import { closeSync, createWriteStream, existsSync, openSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { toForwardSlashes } from './settings.mjs';

const run = promisify(execFile);

const MAX_LOG_BYTES = 10 * 1024 ** 2;
const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 10 * 60_000;

const listenOnce = (port, host) =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(port, host, () => {
      const { port: taken } = server.address();
      server.close(() => resolve(taken));
    });
  });

const findFreePort = () => listenOnce(0, '127.0.0.1');

export const isPortFree = (port) =>
  listenOnce(port).then(
    () => true,
    () => false,
  );

const whenExited = (child) => new Promise((resolve) => child.once('exit', resolve).once('error', resolve));

export class Services {
  state = { phase: 'stopped', detail: '' };
  database;
  #app;
  #folders;
  #onState;
  #databaseProcess;
  #queue;
  #server;
  #secrets;
  #config;
  #turn = Promise.resolve();
  #starting;
  #crashes = [];
  #isWanted = false;

  constructor({ app, data, onState }) {
    this.#app = app;
    this.#onState = onState;
    this.use(data);
  }

  use(data) {
    this.#folders = {
      database: path.join(data, 'database'),
      queue: path.join(data, 'queue'),
      logs: path.join(data, 'logs'),
      temporary: path.join(data, 'temporary'),
      data,
    };
  }

  /** Closes a database that kept running after this Mac lost power or the app was force-quit. */
  async stopLeftovers() {
    if (existsSync(this.#folders.database)) {
      await this.#stopDatabase();
    }
  }

  get databaseFolder() {
    return this.#folders.database;
  }

  get isReady() {
    return this.state.phase === 'ready';
  }

  get dataFolder() {
    return this.#folders.data;
  }

  announce(detail) {
    this.#setState('starting', detail);
  }

  waitForVault() {
    this.#setState('vaultLocked');
  }

  fail(reason) {
    this.#setState('failed', reason);
  }

  #inTurn(action) {
    const result = this.#turn.then(action);
    this.#turn = result.catch(() => {});
    return result;
  }

  start(config) {
    this.#isWanted = true;
    return this.#launch(config);
  }

  #launch(config) {
    return this.#inTurn(async () => {
      if (this.isReady || !this.#isWanted) {
        return;
      }
      this.#config = config;
      this.#starting = new AbortController();
      try {
        await this.#startAll(config, this.#starting.signal);
      } catch (error) {
        await this.#stopAll();
        const isCancelled = this.#starting.signal.aborted;
        this.#setState(isCancelled ? 'stopped' : 'failed', isCancelled ? '' : error.message);
        if (!isCancelled) {
          throw error;
        }
      }
    });
  }

  stop() {
    this.#isWanted = false;
    this.#starting?.abort();
    return this.#inTurn(async () => {
      if (this.state.phase === 'stopped') {
        return;
      }
      this.#setState('stopping', 'Saving everything');
      await this.#stopAll();
      this.#setState('stopped');
    });
  }

  #setState(phase, detail = '') {
    this.state = { phase, detail };
    this.#onState(this.state);
  }

  #libraryEnv(extra = {}) {
    const libDirs = ['postgres/lib', 'vips/lib', 'ffmpeg/lib']
      .map((folder) => path.join(this.#app, folder))
      .filter((folder) => existsSync(folder));
    const existingDyld = process.env.DYLD_FALLBACK_LIBRARY_PATH;
    return {
      ...process.env,
      ...(libDirs.length > 0 && {
        DYLD_FALLBACK_LIBRARY_PATH: [...libDirs, ...(existingDyld ? [existingDyld] : [])].join(':'),
      }),
      ...extra,
    };
  }

  async #startAll({ port, mediaLocation, policyFile, secrets, plan, env }, signal) {
    this.#secrets = secrets;
    if (!(await isPortFree(port))) {
      throw new Error(`Another app is using port ${port}. Close it, or restart this Mac, then try again.`);
    }
    await rm(this.#folders.temporary, { recursive: true, force: true });
    for (const folder of [mediaLocation, this.#folders.queue, this.#folders.logs, this.#folders.temporary]) {
      await mkdir(folder, { recursive: true });
    }

    if (!existsSync(this.#folders.database)) {
      this.#setState('starting', 'Creating the database');
      await this.#createDatabase(secrets.databasePassword);
    }
    signal.throwIfAborted();

    this.#setState('starting', 'Starting the database');
    this.database = await this.#startDatabase(secrets.databasePassword, plan.database);
    signal.throwIfAborted();

    this.#setState('starting', 'Starting the job queue');
    this.#queue = await this.#startQueue(secrets.queuePassword, signal);

    this.#setState('starting', 'Starting Immich');
    this.#server = await this.#startServer({ port, mediaLocation, policyFile, env: { ...plan.server, ...env } });
    await this.#waitForServer(port, signal);
    this.#watchForCrash(this.#server);
    this.#setState('ready');
  }

  async #stopAll() {
    const server = this.#server;
    if (server && server.child.exitCode === null) {
      server.child.kill('SIGTERM');
      await Promise.race([server.exited, sleep(15_000, undefined, { ref: false })]);
      if (server.child.exitCode === null) {
        server.child.kill('SIGKILL');
        await server.exited;
      }
    }
    this.#server = undefined;

    const queue = this.#queue;
    if (queue && queue.child.exitCode === null) {
      await this.#askQueue(queue.port, 'SHUTDOWN SAVE');
      await Promise.race([queue.exited, sleep(30_000, undefined, { ref: false })]);
      if (queue.child.exitCode === null) {
        queue.child.kill('SIGKILL');
      }
    }
    this.#queue = undefined;

    this.database = undefined;
    if (existsSync(this.#folders.database)) {
      await this.#stopDatabase();
    } else if (this.#databaseProcess) {
      try {
        process.kill(this.#databaseProcess, 'SIGKILL');
      } catch {
        // already exited
      }
    }
    this.#databaseProcess = undefined;
  }

  #watchForCrash(server) {
    void server.exited.then(async () => {
      if (this.#server !== server || !this.isReady) {
        return;
      }
      const now = Date.now();
      this.#crashes = [...this.#crashes.filter((at) => now - at < RESTART_WINDOW_MS), now];
      this.#setState('starting', 'Immich stopped unexpectedly. Starting it again');
      await this.#inTurn(() => this.#stopAll());
      if (this.#crashes.length > MAX_RESTARTS) {
        this.#setState('failed', `Immich keeps stopping. The reason is in ${path.join(this.#folders.logs, 'server.log')}`);
        return;
      }
      await this.#launch(this.#config).catch(() => {});
    });
  }

  async #openLog(name) {
    const file = path.join(this.#folders.logs, `${name}.log`);
    const { size } = await stat(file).catch(() => ({ size: 0 }));
    if (size > MAX_LOG_BYTES) {
      await rename(file, `${file}.old`);
    }
    const log = createWriteStream(file, { flags: 'a' });
    log.on('error', () => {});
    return log;
  }

  #postgres(name) {
    return path.join(this.#app, 'postgres', 'bin', name);
  }

  async #createDatabase(password) {
    const unfinished = `${this.#folders.database}.new`;
    const passwordFile = path.join(this.#folders.data, 'password.tmp');
    await rm(unfinished, { recursive: true, force: true });
    await writeFile(passwordFile, password, { mode: 0o600 });
    try {
      await run(
        this.#postgres('initdb'),
        [
          '--pgdata',
          unfinished,
          '--username',
          'postgres',
          '--pwfile',
          passwordFile,
          '--auth',
          'scram-sha-256',
          '--encoding',
          'UTF8',
          '--locale-provider',
          'builtin',
          '--builtin-locale',
          'C.UTF-8',
          '--locale',
          'C',
          '--data-checksums',
        ],
        { env: this.#libraryEnv() },
      );
    } finally {
      await rm(passwordFile, { force: true });
    }
    await chmod(unfinished, 0o700).catch(() => {});
    await rename(unfinished, this.#folders.database);
  }

  async #stopDatabase() {
    const control = (...args) =>
      run(this.#postgres('pg_ctl'), ['--pgdata', this.#folders.database, ...args], { env: this.#libraryEnv() });
    const isRunning = await control('status').then(
      () => true,
      () => false,
    );
    if (isRunning) {
      await control('--mode', 'fast', '--wait', '--timeout', '120', 'stop').catch(() => {});
    }
  }

  async #startDatabase(password, settings) {
    await this.#stopDatabase();
    await chmod(this.#folders.database, 0o700).catch(() => {});
    const port = await findFreePort();
    const all = {
      listen_addresses: '127.0.0.1',
      unix_socket_directories: this.#folders.temporary,
      max_wal_size: '2GB',
      wal_compression: 'on',
      ...settings,
    };
    const options = [`-p ${port}`, ...Object.entries(all).map(([key, value]) => `-c ${key}=${value}`)].join(' ');
    const log = path.join(this.#folders.logs, 'database.log');
    const args = ['--pgdata', this.#folders.database, '--log', log, '--options', options, '--wait', '--timeout', '300', 'start'];
    const messages = openSync(path.join(this.#folders.logs, 'database-start.log'), 'w');
    const starter = spawn(this.#postgres('pg_ctl'), args, {
      stdio: ['ignore', messages, messages],
      env: this.#libraryEnv(),
    });
    const code = await whenExited(starter);
    closeSync(messages);
    if (code !== 0) {
      throw new Error(`The database did not start. The reason is in ${log}`);
    }
    const [processId] = (await readFile(path.join(this.#folders.database, 'postmaster.pid'), 'utf8')).split('\n');
    this.#databaseProcess = Number(processId);

    const connection = ['--host', '127.0.0.1', '--port', String(port), '--username', 'postgres'];
    const env = this.#libraryEnv({ PGPASSWORD: password });
    const query = "SELECT 1 FROM pg_database WHERE datname = 'immich'";
    const { stdout } = await run(
      this.#postgres('psql'),
      [...connection, '--tuples-only', '--no-align', '--command', query],
      { env },
    );
    if (stdout.trim() !== '1') {
      await run(this.#postgres('createdb'), [...connection, 'immich'], { env });
    }
    return { host: '127.0.0.1', port, user: 'postgres', password, database: 'immich' };
  }

  #askQueue(port, command, expected) {
    return new Promise((resolve) => {
      let reply = '';
      const socket = connect(port, '127.0.0.1', () =>
        socket.write(`AUTH ${this.#secrets.queuePassword}\r\n${command}\r\n`),
      );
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
  }

  async #startQueue(password, signal) {
    const port = await findFreePort();
    const file = path.join(this.#app, 'valkey', 'valkey-server');
    const child = spawn(file, ['-'], { cwd: this.#folders.queue, env: this.#libraryEnv() });
    const exited = whenExited(child);
    const log = await this.#openLog('queue');
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    const config = [`port ${port}`, 'bind 127.0.0.1', `requirepass ${password}`, 'appendonly yes', 'maxclients 1000'];
    child.stdin.end([...config, 'maxmemory-policy noeviction', ''].join('\n'));

    for (let attempt = 0; attempt < 240 && child.exitCode === null; attempt++) {
      signal.throwIfAborted();
      if ((await this.#askQueue(port, 'PING', '+PONG')).includes('+PONG')) {
        return { port, child, exited };
      }
      await sleep(250);
    }
    child.kill();
    throw new Error(`The job queue did not start. The reason is in ${path.join(this.#folders.logs, 'queue.log')}`);
  }

  async #startServer({ port, mediaLocation, policyFile, env }) {
    const bundled = ['ffmpeg', 'postgres/bin', 'valkey']
      .map((folder) => path.join(this.#app, folder))
      .filter((folder) => existsSync(folder));
    const main = path.join(this.#app, 'server', 'dist', 'main.js');
    const child = spawn(process.execPath, [main], {
      cwd: path.join(this.#app, 'server'),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: this.#libraryEnv({
        PATH: [...bundled, process.env.PATH].join(path.delimiter),
        TMPDIR: this.#folders.temporary,
        NODE_ENV: 'production',
        NO_COLOR: 'true',
        IMMICH_PORT: String(port),
        IMMICH_BUILD_DATA: toForwardSlashes(path.join(this.#app, 'build')),
        IMMICH_MEDIA_LOCATION: toForwardSlashes(mediaLocation),
        IMMICH_HOST_POLICY_FILE: toForwardSlashes(policyFile),
        DB_HOSTNAME: this.database.host,
        DB_PORT: String(this.database.port),
        DB_USERNAME: this.database.user,
        DB_PASSWORD: this.database.password,
        DB_DATABASE_NAME: this.database.database,
        DB_VECTOR_EXTENSION: 'pgvector',
        REDIS_HOSTNAME: '127.0.0.1',
        REDIS_PORT: String(this.#queue.port),
        REDIS_PASSWORD: this.#secrets.queuePassword,
        ...env,
      }),
    });
    const exited = whenExited(child);
    const log = await this.#openLog('server');
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    return { child, exited };
  }

  async #waitForServer(port, signal) {
    const deadline = Date.now() + 30 * 60_000;
    while (Date.now() < deadline && this.#server.child.exitCode === null) {
      signal.throwIfAborted();
      const reply = await fetch(`http://127.0.0.1:${port}/api/server/ping`).then(
        (response) => response.text(),
        () => '',
      );
      if (reply.includes('pong')) {
        return;
      }
      await sleep(300);
    }
    throw new Error(`Immich did not start. The reason is in ${path.join(this.#folders.logs, 'server.log')}`);
  }
}
