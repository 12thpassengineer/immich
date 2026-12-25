// Finds out which graphics cards can really convert videos, by converting a second of video on each of them.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const VENDORS = { 0x10_de: 'nvidia', 0x10_02: 'amd', 0x10_22: 'amd', 0x80_86: 'intel' };

// The same devices and filters as the commands Immich's server builds in server/src/utils/media.ts.
const METHODS = {
  nvidia: (_, position) => ({
    accel: 'nvenc',
    env: { CUDA_DEVICE_ORDER: 'PCI_BUS_ID', CUDA_VISIBLE_DEVICES: String(position) },
    device: ['-init_hw_device', 'cuda=cuda:0', '-filter_hw_device', 'cuda'],
    filters: 'format=nv12,hwupload_cuda,scale_cuda=640:360:format=nv12',
  }),
  intel: (index) => ({
    accel: 'qsv',
    env: { IMMICH_CONFIG_FFMPEG_PREFERRED_HW_DEVICE: String(index) },
    device: ['-init_hw_device', `qsv=hw,child_device=${index}`, '-filter_hw_device', 'hw'],
    filters: 'format=nv12,hwupload=extra_hw_frames=64,scale_qsv=640:360:mode=hq:format=nv12',
  }),
  amd: (index) => ({
    accel: 'amf',
    env: { IMMICH_CONFIG_FFMPEG_PREFERRED_HW_DEVICE: String(index) },
    device: ['-init_hw_device', `d3d11va=amf:${index}`, '-filter_hw_device', 'amf'],
    filters: 'scale=640:360,format=nv12,hwupload',
  }),
};

const getMethod = (adapter, adapters) => {
  const vendor = VENDORS[adapter.vendorId];
  if (!vendor) {
    return;
  }
  const position = adapters.filter(({ vendorId }) => VENDORS[vendorId] === vendor).indexOf(adapter);
  return METHODS[vendor](adapter.index, position);
};

const getTestCommand = ({ accel, device, filters }, codec) => [
  ...['-hide_banner', '-nostdin', '-v', 'error', ...device],
  ...['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=1'],
  ...['-vf', filters, '-c:v', `${codec}_${accel}`, '-f', 'null', '-'],
];

export const explainFailure = (error) => {
  const output = String(error.stderr ?? error.message);
  if (error.killed) {
    return 'It did not answer in time.';
  }
  if (/minimum required.*driver|driver does not support|Cannot load|Failed to load|DLL .* failed to open/i.test(output)) {
    return 'Its driver is missing or too old.';
  }
  if (/No capable devices|not supported|unsupported|No device available|Function not implemented/i.test(output)) {
    return 'It cannot convert videos.';
  }
  return 'The test on it failed.';
};

export const testGraphics = async (app, adapters, runCommand = run) => {
  const ffmpeg = path.join(app, 'ffmpeg', 'ffmpeg.exe');
  const convert = (method, codec) =>
    runCommand(ffmpeg, getTestCommand(method, codec), {
      env: { ...process.env, ...method.env },
      timeout: 30_000,
      windowsHide: true,
    });

  return Promise.all(
    adapters.map(async (adapter) => {
      const method = getMethod(adapter, adapters);
      if (!method) {
        return { ...adapter, works: false, reason: 'Immich cannot use this kind.' };
      }
      try {
        await convert(method, 'h264');
      } catch (error) {
        return { ...adapter, works: false, reason: explainFailure(error) };
      }
      return { ...adapter, works: true };
    }),
  );
};

/** The settings that make Immich use this graphics card, or the processor if there is none. */
export const getGraphicsEnv = (adapter, adapters) => {
  const method = adapter && getMethod(adapter, adapters);
  return method
    ? { ...method.env, IMMICH_CONFIG_FFMPEG_ACCEL: method.accel }
    : { IMMICH_CONFIG_FFMPEG_ACCEL: 'disabled' };
};
