// Player levels in descending order, shared by the menu and adaptive range.
export const VIDEO_LEVELS = [
  [4320, '4320p', 'highres'],
  [2880, '2880p', 'hd2880'],
  [2160, '2160p', 'hd2160'],
  [1440, '1440p', 'hd1440'],
  [1080, '1080p', 'hd1080'],
  [720, '720p', 'hd720'],
  [480, '480p', 'large'],
  [360, '360p', 'medium'],
  [240, '240p', 'small'],
  [144, '144p', 'tiny'],
] as const;

export function outputLevel(lines: number | undefined): typeof VIDEO_LEVELS[number] | undefined {
  if (lines === undefined) return undefined;
  return VIDEO_LEVELS.find(([height]) => height <= lines) ?? VIDEO_LEVELS.at(-1);
}
