/**
 * Minimal QR Code encoder for FluxShare: version 3 (29x29), error correction level M, byte mode,
 * one Reed-Solomon block. It holds up to 42 bytes, enough for a canonical short video link.
 * Runs locally with no network or third-party code. Returns rows of dark (true) modules.
 */
const SIZE = 29; // version 3
const DATA_CODEWORDS = 44;
const EC_CODEWORDS = 26;
export const QR_MAX_BYTES = 42;
const ALIGNMENT_CENTER = 22;

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255] ?? 0;
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : (GF_EXP[(GF_LOG[a] ?? 0) + (GF_LOG[b] ?? 0)] ?? 0);
}

/** Generator polynomial coefficients (leading 1 omitted) with roots 2^0 .. 2^(degree-1). */
function rsDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < degree; j += 1) {
      result[j] = gfMul(result[j] ?? 0, root) ^ (j + 1 < degree ? (result[j + 1] ?? 0) : 0);
    }
    root = gfMul(root, 2);
  }
  return result;
}

const EC_DIVISOR = rsDivisor(EC_CODEWORDS);

function rsRemainder(data: readonly number[]): number[] {
  const result = new Array<number>(EC_CODEWORDS).fill(0);
  for (const byte of data) {
    const factor = byte ^ (result.shift() ?? 0);
    result.push(0);
    for (let i = 0; i < EC_CODEWORDS; i += 1) {
      result[i] = (result[i] ?? 0) ^ gfMul(EC_DIVISOR[i] ?? 0, factor);
    }
  }
  return result;
}

function dataCodewords(bytes: Uint8Array): number[] {
  const bits: number[] = [];
  const push = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4); // byte mode
  push(bytes.length, 8); // character count, versions 1-9
  for (const byte of bytes) push(byte, 8);
  const capacity = DATA_CODEWORDS * 8;
  push(0, Math.min(4, capacity - bits.length)); // terminator
  push(0, (8 - (bits.length % 8)) % 8);
  const out: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | (bits[i + j] ?? 0);
    out.push(byte);
  }
  for (let pad = 0xec; out.length < DATA_CODEWORDS; pad ^= 0xec ^ 0x11) out.push(pad);
  return out;
}

class Grid {
  public readonly dark = new Uint8Array(SIZE * SIZE);
  public readonly fixed = new Uint8Array(SIZE * SIZE);

  public get(x: number, y: number): boolean {
    return this.dark[y * SIZE + x] === 1;
  }

  public setFixed(x: number, y: number, isDark: boolean): void {
    this.dark[y * SIZE + x] = isDark ? 1 : 0;
    this.fixed[y * SIZE + x] = 1;
  }
}

function drawFinder(grid: Grid, cx: number, cy: number): void {
  for (let dy = -4; dy <= 4; dy += 1) {
    for (let dx = -4; dx <= 4; dx += 1) {
      const x = cx + dx;
      const y = cy + dy;
      if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) continue;
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      grid.setFixed(x, y, dist !== 2 && dist !== 4);
    }
  }
}

function drawFormatBits(grid: Grid, mask: number): void {
  const data = mask; // level M has format bits 00
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;
  const bit = (i: number): boolean => ((bits >>> i) & 1) !== 0;
  for (let i = 0; i <= 5; i += 1) grid.setFixed(8, i, bit(i));
  grid.setFixed(8, 7, bit(6));
  grid.setFixed(8, 8, bit(7));
  grid.setFixed(7, 8, bit(8));
  for (let i = 9; i < 15; i += 1) grid.setFixed(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i += 1) grid.setFixed(SIZE - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i += 1) grid.setFixed(8, SIZE - 15 + i, bit(i));
  grid.setFixed(8, SIZE - 8, true); // dark module
}

function drawFunctionPatterns(grid: Grid): void {
  for (let i = 0; i < SIZE; i += 1) {
    grid.setFixed(6, i, i % 2 === 0);
    grid.setFixed(i, 6, i % 2 === 0);
  }
  drawFinder(grid, 3, 3);
  drawFinder(grid, SIZE - 4, 3);
  drawFinder(grid, 3, SIZE - 4);
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      grid.setFixed(
        ALIGNMENT_CENTER + dx,
        ALIGNMENT_CENTER + dy,
        Math.max(Math.abs(dx), Math.abs(dy)) !== 1,
      );
    }
  }
  drawFormatBits(grid, 0); // reserves the format areas; rewritten once the mask is chosen
}

function placeCodewords(grid: Grid, codewords: readonly number[]): void {
  let i = 0;
  const total = codewords.length * 8;
  for (let right = SIZE - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < SIZE; vert += 1) {
      const y = upward ? SIZE - 1 - vert : vert;
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        if (grid.fixed[y * SIZE + x] === 1) continue;
        // Remainder bits after the last codeword stay light.
        grid.dark[y * SIZE + x] =
          i < total ? ((codewords[i >>> 3] ?? 0) >>> (7 - (i & 7))) & 1 : 0;
        i += 1;
      }
    }
  }
}

function maskBit(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

function applyMask(grid: Grid, mask: number): void {
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const at = y * SIZE + x;
      if (grid.fixed[at] !== 1 && maskBit(mask, x, y)) {
        grid.dark[at] = grid.dark[at] === 1 ? 0 : 1;
      }
    }
  }
}

const FINDER_LIKE = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];

/** Standard penalty score; the encoder keeps the mask with the lowest score. */
function penalty(grid: Grid): number {
  let score = 0;
  const line = (at: (i: number) => boolean): void => {
    let run = 1;
    for (let i = 1; i <= SIZE; i += 1) {
      if (i < SIZE && at(i) === at(i - 1)) {
        run += 1;
        continue;
      }
      if (run >= 5) score += 3 + (run - 5);
      run = 1;
    }
    for (let i = 0; i + FINDER_LIKE.length <= SIZE; i += 1) {
      let forward = true;
      let backward = true;
      for (let k = 0; k < FINDER_LIKE.length; k += 1) {
        const value = at(i + k) ? 1 : 0;
        if (value !== FINDER_LIKE[k]) forward = false;
        if (value !== FINDER_LIKE[FINDER_LIKE.length - 1 - k]) backward = false;
      }
      if (forward) score += 40;
      if (backward) score += 40;
    }
  };
  for (let y = 0; y < SIZE; y += 1) line((x) => grid.get(x, y));
  for (let x = 0; x < SIZE; x += 1) line((y) => grid.get(x, y));
  let dark = 0;
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const value = grid.get(x, y);
      if (value) dark += 1;
      if (
        x + 1 < SIZE && y + 1 < SIZE &&
        value === grid.get(x + 1, y) && value === grid.get(x, y + 1) &&
        value === grid.get(x + 1, y + 1)
      ) {
        score += 3;
      }
    }
  }
  const total = SIZE * SIZE;
  score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
  return score;
}

/** Encodes `text` as UTF-8; returns null when it does not fit in version 3-M. */
export function encodeQr(text: string): boolean[][] | null {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > QR_MAX_BYTES) return null;
  const data = dataCodewords(bytes);
  const codewords = [...data, ...rsRemainder(data)];

  let best: Grid | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask += 1) {
    const grid = new Grid();
    drawFunctionPatterns(grid);
    placeCodewords(grid, codewords);
    applyMask(grid, mask);
    drawFormatBits(grid, mask);
    const score = penalty(grid);
    if (score < bestScore) {
      best = grid;
      bestScore = score;
    }
  }
  const result = best;
  if (!result) return null;
  return Array.from({ length: SIZE }, (_, y) =>
    Array.from({ length: SIZE }, (_unused, x) => result.get(x, y)),
  );
}
