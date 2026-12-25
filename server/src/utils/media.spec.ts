import { defaults } from 'src/dtos/config.dto.js';
import { TranscodeHardwareAcceleration, TranscodeTarget, VideoCodec } from 'src/enum.js';
import { BaseConfig } from 'src/utils/media.js';
import { videoInfoStub } from 'test/fixtures/media.stub.js';

vi.mock('src/utils/platform.js', () => ({ isWindows: true }));

const getCommand = (accel: TranscodeHardwareAcceleration, config: Partial<typeof defaults.ffmpeg> = {}) => {
  const [videoStream] = videoInfoStub.noAudioStreams.videoStreams;
  return BaseConfig.create({ ...defaults.ffmpeg, accel, ...config }, { dri: [], mali: false }).getCommand(
    TranscodeTarget.All,
    videoStream,
  );
};

describe('hardware acceleration on Windows', () => {
  it('should encode on the chosen AMD adapter', () => {
    const { inputOptions, outputOptions } = getCommand(TranscodeHardwareAcceleration.Amf, { preferredHwDevice: '1' });

    expect(inputOptions).toEqual(['-init_hw_device', 'd3d11va=amf:1', '-filter_hw_device', 'amf']);
    expect(outputOptions).toEqual(
      expect.arrayContaining(['h264_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '23', '-qp_p', '23']),
    );
    expect(outputOptions.at(-1)).toBe('scale=-2:720,format=nv12,hwupload');
  });

  it('should limit the bitrate on AMD adapters', () => {
    const { outputOptions } = getCommand(TranscodeHardwareAcceleration.Amf, { maxBitrate: '4500k' });

    expect(outputOptions).toEqual(expect.arrayContaining(['vbr_peak', '-maxrate', '4500k', '-bufsize', '9000k']));
    expect(outputOptions).not.toContain('-qp_i');
  });

  it('should use the wider AV1 quality scale on AMD adapters', () => {
    const { outputOptions } = getCommand(TranscodeHardwareAcceleration.Amf, { targetVideoCodec: VideoCodec.Av1 });

    expect(outputOptions).toEqual(expect.arrayContaining(['av1_amf', '-qp_i', '92']));
  });

  it('should name Intel adapters by number', () => {
    expect(getCommand(TranscodeHardwareAcceleration.Qsv, { preferredHwDevice: '1' }).inputOptions).toEqual(
      expect.arrayContaining(['-qsv_device', '1']),
    );
    expect(getCommand(TranscodeHardwareAcceleration.Qsv, { accelDecode: false }).inputOptions).toEqual([
      '-init_hw_device',
      'qsv=hw,child_device=0',
      '-filter_hw_device',
      'hw',
    ]);
  });
});
