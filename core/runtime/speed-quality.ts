import { VIDEO_LEVELS } from '../configuration/video-quality.js';
import { isRecord } from '../validation/media-input.js';

/** Answers whether the engine decodes a type; `MediaSource.isTypeSupported` in the app. */
export type TypeSupport = (type: string) => boolean;

function positive(value: unknown, limit: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= limit ? value : 0;
}

function typeAt(format: Record<string, unknown>, rate: number): string | null {
  const { mimeType, width, height, fps } = format;
  const w = positive(width, 16384);
  const h = positive(height, 16384);
  const frames = positive(fps, 240);
  if (typeof mimeType !== 'string' || mimeType.length > 200 || !w || !h || !frames) return null;
  return `${mimeType}; width=${w}; height=${h}; framerate=${Math.round(frames * rate)}`;
}

/**
 * The highest level, up to `ceiling`, that this TV still decodes when the video plays at `rate`.
 *
 * A decoder that runs out of capacity at 4K60 and double speed freezes the picture while sound,
 * position and frame counters go on, so nothing reports the fault afterwards: it has to be avoided
 * beforehand. A video at double speed needs the decoder of one with twice the frames per second,
 * and the engine answers that question for each format.
 *
 * Undefined when the ceiling already fits, or when no level gives a useful answer.
 */
export function speedCeiling(
  formats: readonly unknown[], rate: number, ceiling: string | undefined, supports: TypeSupport,
): string | undefined {
  if (!(rate > 1)) return undefined;
  const cap = VIDEO_LEVELS.find(([, , level]) => level === ceiling)?.[0] ?? Infinity;
  let exceeded = false;
  for (const [height, , level] of VIDEO_LEVELS) {
    if (height > cap) continue;
    const playable = formats.filter((format): format is Record<string, unknown> => {
      if (!isRecord(format) || format['quality'] !== level) return false;
      const type = typeAt(format, 1);
      return type !== null && type.startsWith('video/') && supports(type);
    });
    if (playable.length === 0) continue;
    // The player takes AVC only where the TV has nothing newer for the level.
    const newer = playable.filter((format) => !/codecs="avc1/.test(String(format['mimeType'])));
    const candidates = newer.length > 0 ? newer : playable;
    if (candidates.every((format) => supports(typeAt(format, rate) ?? ''))) return exceeded ? level : undefined;
    exceeded = true;
  }
  return undefined;
}
