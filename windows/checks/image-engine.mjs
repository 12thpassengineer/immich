import { mkdtemp, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [enginePath, samplesFolder] = process.argv.slice(2);
const engine = await import(pathToFileURL(path.resolve(enginePath)).href);
console.log(`engine ${engine.version()}, libvips ${engine.vipsVersion()}`);

const outputFolder = await mkdtemp(path.join(tmpdir(), 'immich ünïcode '));
const samples = await readdir(samplesFolder);
const failures = [];

for (const sample of samples) {
  try {
    const input = path.resolve(samplesFolder, sample);
    const bitmap = await engine.decodeImage(input, { profile: 'srgb', strict: false, size: 1440 });
    const transform = { steps: [], size: 1440, fit: 'inside' };
    for (const format of ['webp', 'jpeg']) {
      const output = path.join(outputFolder, `${sample}.${format}`);
      const encode = { format, quality: 80, progressive: false, effort: 'medium', decodingTier: 0 };
      await bitmap.save(output, encode, transform);
      const { size } = await stat(output);
      const { width, height } = await engine.imageDimensions(output);
      if (size < 1000 || Math.max(width, height) > 1440) {
        throw new Error(`unexpected ${format} output: ${width}x${height}, ${size} bytes`);
      }
      console.log(`ok   ${sample} -> ${format} ${width}x${height}, ${size} bytes`);
    }
    bitmap.close();
  } catch (error) {
    failures.push(sample);
    console.error(`FAIL ${sample}: ${error.message}`);
  }
}

if (samples.length === 0 || failures.length > 0) {
  console.error(`${failures.length} of ${samples.length} samples failed`);
  process.exit(1);
}
