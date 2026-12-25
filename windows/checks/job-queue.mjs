import { Queue, QueueEvents, Worker } from 'bullmq';

const connection = { host: '127.0.0.1', port: Number(process.argv[2]) };
const total = 500;

const queue = new Queue('check', { connection, prefix: 'immich_bull' });
const events = new QueueEvents('check', { connection, prefix: 'immich_bull' });
await events.waitUntilReady();

let completed = 0;
const worker = new Worker(
  'check',
  async ({ data }) => {
    if (data.fail) {
      throw new Error('expected failure');
    }
    completed++;
    return data.index * 2;
  },
  { connection, prefix: 'immich_bull', concurrency: 10 },
);
worker.on('error', (error) => console.error(error));

const jobs = await queue.addBulk(
  Array.from({ length: total }, (_, index) => ({ name: 'job', data: { index }, opts: { delay: index % 5 ? 0 : 200 } })),
);
const results = await Promise.all(jobs.map((job) => job.waitUntilFinished(events, 30_000)));
if (completed !== total || results.some((result, index) => result !== index * 2)) {
  throw new Error(`only ${completed} of ${total} jobs completed correctly`);
}

const failing = await queue.add('job', { fail: true });
const failure = await failing.waitUntilFinished(events, 30_000).then(
  () => undefined,
  (error) => error.message,
);
if (failure !== 'expected failure') {
  throw new Error(`a failing job was reported as: ${failure}`);
}

console.log(`ok   ${total} jobs completed, failures are reported`);
await Promise.all([worker.close(), events.close(), queue.close()]);
