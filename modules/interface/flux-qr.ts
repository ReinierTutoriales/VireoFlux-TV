/**
 * Minimal QR Code encoder for FluxUI: byte mode, one Reed-Solomon block, in the smallest of three
 * symbols that fits. Version 3-M (29x29) holds 42 bytes, enough for a short video link; version
 * 4-L (33x33) holds 78 bytes and version 5-L (37x37) 106, for longer links on a lit screen. Runs locally with no
 * network or third-party code. Returns rows of dark (true) modules.
 */
interface QrSpec {
  readonly size: number;
  readonly dataCodewords: number;
  readonly ecCodewords: number;
  readonly alignmentCenter: number;
  /** Error correction level indicator of the format information: M = 00, L = 01. */
  readonly levelBits: number;
  readonly maxBytes: number;
}

const V3_M: QrSpec = { size: 29, dataCodewords: 44, ecCodewords: 26, alignmentCenter: 22, levelBits: 0b00, maxBytes: 42 };
const V4_L: QrSpec = { size: 33, dataCodewords: 80, ecCodewords: 20, alignmentCenter: 26, levelBits: 0b01, maxBytes: 78 };
const V5_L: QrSpec = { size: 37, dataCodewords: 108, ecCodewords: 26, alignmentCenter: 30, levelBits: 0b01, maxBytes: 106 };
export const QR_MAX_BYTES = V5_L.maxBytes;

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

function rsRemainder(data: readonly number[], degree: number): number[] {
  const divisor = rsDivisor(degree);
  const result = new Array<number>(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ (result.shift() ?? 0);
    result.push(0);
    for (let i = 0; i < degree; i += 1) {
      result[i] = (result[i] ?? 0) ^ gfMul(divisor[i] ?? 0, factor);
    }
  }
  return result;
}

function dataCodewords(bytes: Uint8Array, dataCount: number): number[] {
  const bits: number[] = [];
  const push = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4); // byte mode
  push(bytes.length, 8); // character count, versions 1-9
  for (const byte of bytes) push(byte, 8);
  const capacity = dataCount * 8;
  push(0, Math.min(4, capacity - bits.length)); // terminator
  push(0, (8 - (bits.length % 8)) % 8);
  const out: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | (bits[i + j] ?? 0);
    out.push(byte);
  }
  for (let pad = 0xec; out.length < dataCount; pad ^= 0xec ^ 0x11) out.push(pad);
  return out;
}

class Grid {
  public readonly dark: Uint8Array;
  public readonly fixed: Uint8Array;

  public constructor(public readonly spec: QrSpec) {
    this.dark = new Uint8Array(spec.size * spec.size);
    this.fixed = new Uint8Array(spec.size * spec.size);
  }

  public get(x: number, y: number): boolean {
    return this.dark[y * this.spec.size + x] === 1;
  }

  public setFixed(x: number, y: number, isDark: boolean): void {
    this.dark[y * this.spec.size + x] = isDark ? 1 : 0;
    this.fixed[y * this.spec.size + x] = 1;
  }
}

function drawFinder(grid: Grid, cx: number, cy: number): void {
  const SIZE = grid.spec.size;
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
  const SIZE = grid.spec.size;
  const data = (grid.spec.levelBits << 3) | mask;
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
  const SIZE = grid.spec.size;
  const ALIGNMENT_CENTER = grid.spec.alignmentCenter;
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
  const SIZE = grid.spec.size;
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
  const SIZE = grid.spec.size;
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
  const SIZE = grid.spec.size;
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

/** Encodes `text` as UTF-8 in version 3-M, or 4-L when longer; null when it fits neither. */
export function encodeQr(text: string): boolean[][] | null {
  const bytes = new TextEncoder().encode(text);
  const spec = [V3_M, V4_L, V5_L].find(({ maxBytes }) => bytes.length <= maxBytes);
  if (!spec) return null;
  const SIZE = spec.size;
  const data = dataCodewords(bytes, spec.dataCodewords);
  const codewords = [...data, ...rsRemainder(data, spec.ecCodewords)];

  let best: Grid | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask += 1) {
    const grid = new Grid(spec);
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
