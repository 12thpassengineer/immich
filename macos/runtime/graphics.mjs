// Checks macOS Metal / VideoToolbox hardware video conversion support via bundled ffmpeg.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const getTestCommand = () => [
  '-hide_banner',
  '-nostdin',
  '-v',
  'error',
  '-f',
  'lavfi',
  '-i',
  'testsrc2=size=1280x720:rate=30:duration=1',
  '-vf',
  'scale=640:360,format=nv12',
  '-c:v',
  'h264_videotoolbox',
  '-f',
  'null',
  '-',
];

export const explainFailure = (error) => {
  const output = String(error.stderr ?? error.message);
  if (error.killed) {
    return 'It did not answer in time.';
  }
  if (/not supported|Unknown encoder|No capable devices|Error creating compression session/i.test(output)) {
    return 'Hardware video encoding is unavailable on this Mac.';
  }
  return 'The hardware video test failed.';
};

export const testGraphics = async (app, adapters = [], runCommand = run) => {
  const ffmpeg = path.join(app, 'ffmpeg', 'ffmpeg');
  if (!existsSync(ffmpeg)) {
    return adapters.map((adapter) => ({ ...adapter, works: false, reason: 'Bundled FFmpeg is not present.' }));
  }
  return Promise.all(
    adapters.map(async (adapter) => {
      try {
        await runCommand(ffmpeg, getTestCommand(), { timeout: 30_000 });
        return { ...adapter, works: true };
      } catch (error) {
        return { ...adapter, works: false, reason: explainFailure(error) };
      }
    }),
  );
};

/**
 * Upstream Immich's TranscodeHardwareAcceleration enum currently supports nvenc/qsv/vaapi/rkmpp/amf/disabled.
 * To stay 100% compatible without altering shared server enums, macOS uses CPU transcoding (fast on Apple Silicon).
 */
export const getGraphicsEnv = () => ({ IMMICH_CONFIG_FFMPEG_ACCEL: 'disabled' });
