import { describe, expect, it } from 'vitest';
import { sharperThumbnail } from '../../modules/interface/sharp-thumbnails.js';

describe('sharperThumbnail', () => {
  it('asks for the next size of a regular thumbnail in the same format', () => {
    expect(sharperThumbnail('url("https://i.ytimg.com/vi/abc-_f12345/hqdefault.jpg?sqp=x&rs=y")'))
      .toBe('https://i.ytimg.com/vi/abc-_f12345/sddefault.jpg');
    expect(sharperThumbnail('url(https://i.ytimg.com/vi_webp/abcdef12345/mqdefault.webp)'))
      .toBe('https://i.ytimg.com/vi_webp/abcdef12345/sddefault.webp');
  });

  it('leaves other images alone', () => {
    for (const image of [
      '', 'none', 'url("data:image/png;base64,AA")',
      'url("https://i.ytimg.com/vi/abcdef12345/sddefault.jpg")', 'url("https://i.ytimg.com/vi/abcdef12345/maxresdefault.jpg")',
      'url("https://i.ytimg.com/vi/abcdef12345/oar2.jpg")', 'url("https://i.ytimg.com/vi/abcdef12345/hq720.jpg?sqp=x")',
      'url("https://i1.ytimg.com/vi/abcdef12345/hqdefault.jpg")', 'url("https://example.com/vi/abcdef12345/hqdefault.jpg")',
    ]) expect(sharperThumbnail(image), image).toBeNull();
  });
});
