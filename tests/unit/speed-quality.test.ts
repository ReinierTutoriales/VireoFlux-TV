import { describe, expect, it } from 'vitest';
import { speedCeiling } from '../../core/runtime/speed-quality.js';

/** Limits of a common TV chip: 2160p to 60 frames, 1440p to 150, 1080p to 240; AVC to 1080p60. */
const supports = (type: string): boolean => {
  const read = (name: string): number => Number(new RegExp(`${name}=(\\d+)`).exec(type)?.[1]);
  const height = read('height');
  const fps = read('framerate');
  if (type.includes('avc1')) return height <= 1080 && fps <= 60;
  return fps <= (height > 1440 ? 60 : height > 1080 ? 150 : 240);
};
const vp9 = (quality: string, height: number, fps = 60) => ({
  quality, height, width: Math.round(height * 16 / 9), fps, mimeType: 'video/webm; codecs="vp9"',
});
const avc = { ...vp9('hd1080', 1080), mimeType: 'video/mp4; codecs="avc1.64002a"' };
const formats = [vp9('hd2160', 2160), vp9('hd1440', 1440), vp9('hd1080', 1080), avc];

describe('speedCeiling', () => {
  it('lowers 4K60 only at the speeds the decoder cannot follow', () => {
    expect(speedCeiling(formats, 1, 'hd2160', supports)).toBeUndefined();
    expect(speedCeiling(formats, 1.5, 'hd2160', supports)).toBe('hd1440');
    expect(speedCeiling(formats, 2, undefined, supports)).toBe('hd1440');
    expect(speedCeiling(formats, 3, 'hd2160', supports)).toBe('hd1080');
  });

  it('leaves levels that fit, slower videos and lower ceilings alone', () => {
    expect(speedCeiling([vp9('hd2160', 2160, 30)], 2, 'hd2160', supports)).toBeUndefined();
    expect(speedCeiling(formats, 2, 'hd1080', supports)).toBeUndefined();
  });

  it('changes nothing without a useful answer', () => {
    expect(speedCeiling(formats, 2, 'hd2160', () => true)).toBeUndefined();
    expect(speedCeiling(formats, 2, 'hd2160', () => false)).toBeUndefined();
    expect(speedCeiling([vp9('hd2160', 2160)], 2, 'hd2160', supports)).toBeUndefined();
    expect(speedCeiling([null, { quality: 'hd2160' }], 2, 'hd2160', supports)).toBeUndefined();
  });
});
