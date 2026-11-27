// png-squeeze-01-run-20261127: lossless PNG re-compressor.
// Reads each /input/<id>/image.png (1280x720 RGBA), writes the smallest lossless PNG it can to
// /output/<id>/image.png. Pipeline: decode to RGBA; reduce colour type (palette / grey / grey+alpha /
// RGB / RGBA, plus a tRNS key when one transparent value exists); screen filter choices per form
// (fixed filters, minimum-sum, fewest-pairs and per-row brute force weighed by zlib); then encode the
// winner with an optimal-parsing DEFLATE encoder written here (hash-chain match finding with
// row-stride structural matches, dynamic-programming parse, length-limited Huffman tables, and
// symbol-stream block splitting), falling back to the best zlib variant when that is smaller.
// Deterministic: no clock, no randomness, no environment input; work is bounded by input size only.
import { inflateSync, deflateSync, constants } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---- CRC-32 (PNG) ----
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(bytes, start, end) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// ---- PNG writing ----
const SIG = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
function chunk(out, at, type, data) {
  const v = new DataView(out.buffer, out.byteOffset, out.byteLength);
  v.setUint32(at, data.length);
  out[at + 4] = type.charCodeAt(0);
  out[at + 5] = type.charCodeAt(1);
  out[at + 6] = type.charCodeAt(2);
  out[at + 7] = type.charCodeAt(3);
  out.set(data, at + 8);
  v.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
  return at + 12 + data.length;
}
function writePng(width, height, colourType, plte, trns, idat) {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = colourType;
  let size = SIG.length + 12 + 13 + 12 + idat.length + 12;
  if (plte) size += 12 + plte.length;
  if (trns) size += 12 + trns.length;
  const out = new Uint8Array(size);
  out.set(SIG, 0);
  let at = SIG.length;
  at = chunk(out, at, 'IHDR', ihdr);
  if (plte) at = chunk(out, at, 'PLTE', plte);
  if (trns) at = chunk(out, at, 'tRNS', trns);
  at = chunk(out, at, 'IDAT', idat);
  at = chunk(out, at, 'IEND', new Uint8Array(0));
  return out;
}

// ---- PNG decoding (to RGBA) ----
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}
function decodePng(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let width = 0;
  let height = 0;
  let colourType = 6;
  let palette = null;
  let trns = null;
  const idat = [];
  while (at < bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (type === 'IHDR') {
      width = new DataView(data.buffer, data.byteOffset, 4).getUint32(0);
      height = new DataView(data.buffer, data.byteOffset + 4, 4).getUint32(0);
      colourType = data[9];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  const bpp = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colourType];
  const stride = width * bpp;
  const raw = inflateSync(idat.length === 1 ? idat[0] : Buffer.concat(idat));
  const samples = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const o = y * stride;
    const p = o - stride;
    if (ft === 0) {
      samples.set(raw.subarray(src, src + stride), o);
    } else if (ft === 1) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (i >= bpp ? samples[o + i - bpp] : 0);
    } else if (ft === 2) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (y > 0 ? samples[p + i] : 0);
    } else if (ft === 3) {
      for (let i = 0; i < stride; i++) {
        samples[o + i] = raw[src + i] + (((i >= bpp ? samples[o + i - bpp] : 0) + (y > 0 ? samples[p + i] : 0)) >> 1);
      }
    } else {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? samples[o + i - bpp] : 0;
        const b = y > 0 ? samples[p + i] : 0;
        const c = y > 0 && i >= bpp ? samples[p + i - bpp] : 0;
        samples[o + i] = raw[src + i] + paeth(a, b, c);
      }
    }
  }
  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  if (colourType === 6) {
    rgba.set(samples);
  } else if (colourType === 2) {
    const key = trns === null ? -1 : (trns[1] << 16) | (trns[3] << 8) | trns[5];
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s];
      rgba[d + 1] = samples[s + 1];
      rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = ((samples[s] << 16) | (samples[s + 1] << 8) | samples[s + 2]) === key ? 0 : 255;
    }
  } else if (colourType === 0) {
    const key = trns === null ? -1 : trns[1];
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i];
      rgba[d] = rgba[d + 1] = rgba[d + 2] = g;
      rgba[d + 3] = g === key ? 0 : 255;
    }
  } else if (colourType === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[s];
      rgba[d + 3] = samples[s + 1];
    }
  } else {
    const entries = palette.length / 3;
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i] * 3;
      rgba[d] = palette[e];
      rgba[d + 1] = palette[e + 1];
      rgba[d + 2] = palette[e + 2];
      rgba[d + 3] = trns !== null && samples[i] < trns.length ? trns[samples[i]] : 255;
    }
  }
  return { width, height, rgba };
}

// ---- Image analysis ----
function analyse(rgba) {
  const n = rgba.length >>> 2;
  let opaque = true;
  let grey = true;
  const counts = new Map();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = (rgba[d] << 24) | (rgba[d + 1] << 16) | (rgba[d + 2] << 8) | rgba[d + 3];
      const k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(c, 1);
      } else counts.set(c, k + 1);
    }
  }
  const colours = many
    ? null
    : [...counts.entries()].map(([word, count]) => ({
        r: (word >>> 24) & 0xff,
        g: (word >>> 16) & 0xff,
        b: (word >>> 8) & 0xff,
        a: word & 0xff,
        word,
        count,
      }));
  return { opaque, grey, colours };
}

// One fully transparent value usable as a tRNS key: every non-opaque pixel is that value at alpha 0,
// and no opaque pixel has that value. Returns the value (grey byte or 24-bit RGB) or null.
function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

// ---- Forms ----
function paletteForm(rgba, colours, order) {
  const lum = (c) => 299 * c.r + 587 * c.g + 114 * c.b;
  const entries = [...colours].sort((x, y) => {
    const ta = x.a === 255 ? 1 : 0;
    const tb = y.a === 255 ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (ta === 0 && x.a !== y.a) return x.a - y.a;
    if (order === 'luminance') return lum(x) - lum(y) || x.word - y.word;
    return y.count - x.count || x.word - y.word;
  });
  const index = new Map(entries.map((c, i) => [c.word, i]));
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.r;
    plte[i * 3 + 1] = c.g;
    plte[i * 3 + 2] = c.b;
    if (c.a !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.a);
  const n = rgba.length >>> 2;
  const indices = new Uint8Array(n);
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    const w = (rgba[d] << 24) | (rgba[d + 1] << 16) | (rgba[d + 2] << 8) | rgba[d + 3];
    indices[i] = index.get(w);
  }
  return { colourType: 3, bpp: 1, samples: indices, plte, trns };
}

function channelSamples(rgba, ct) {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 3];
    } else {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 1];
      out[s + 2] = rgba[d + 2];
    }
  }
  return out;
}

function formsOf(rgba) {
  const { opaque, grey, colours } = analyse(rgba);
  const forms = [];
  if (colours !== null) {
    forms.push({ ...paletteForm(rgba, colours, 'count'), filters: [0] });
    forms.push({ ...paletteForm(rgba, colours, 'luminance'), filters: [0, 'minsum', 'brute'] });
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct;
  let trns = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct];
  forms.push({ colourType: ct, bpp, samples: channelSamples(rgba, ct), plte: null, trns, filters: [0, 1, 2, 4, 'minsum', 'pairs', 'brute'] });
  return forms;
}

// ---- Filtering ----
function filterRow(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) {
    out.set(cur);
  } else if (type === 1) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
  } else if (type === 2) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (prev === null ? 0 : prev[i]);
  } else if (type === 3) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (((i >= bpp ? cur[i - bpp] : 0) + (prev === null ? 0 : prev[i])) >> 1);
  } else {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev === null ? 0 : prev[i];
      const c = prev !== null && i >= bpp ? prev[i - bpp] : 0;
      out[i] = cur[i] - paeth(a, b, c);
    }
  }
}

function signedSum(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
}

const BRUTE_CONTEXT = 32768;
function pairsOf(row, seen, stamp) {
  let n = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (seen[pair] !== stamp) {
      seen[pair] = stamp;
      n++;
    }
  }
  return n;
}

// Filter `samples` (height rows of width*bpp) by `choice` into a fresh buffer.
function filtered(samples, width, height, bpp, choice) {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trial = Array.from({ length: 5 }, () => new Uint8Array(stride + 1));
  for (let t = 0; t < 5; t++) trial[t][0] = t;
  const seen = new Uint32Array(65536);
  let stamp = 0;
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      raw[at] = choice;
      filterRow(choice, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      continue;
    }
    const before = raw.subarray(Math.max(0, at - BRUTE_CONTEXT), at);
    let type = 0;
    let best = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trial[t].subarray(1));
      let cost;
      if (choice === 'minsum') cost = signedSum(trial[t].subarray(1));
      else if (choice === 'pairs') cost = pairsOf(trial[t].subarray(1), seen, ++stamp);
      else {
        cost = deflateSync(trial[t], before.length === 0 ? { level: 4, memLevel: 9 } : { level: 4, memLevel: 9, dictionary: before }).length;
      }
      if (cost < best) {
        best = cost;
        type = t;
      }
    }
    raw.set(trial[type], at);
  }
  return raw;
}

// ---- Optimal-parsing DEFLATE encoder ----
// DEFLATE tables.
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const LEN_CODE = new Int16Array(259);
const LEN_CODE_MAX = new Int16Array(29);
const LEN_CODE_MIN = new Int16Array(29);
for (let c = 0; c < 29; c++) {
  const lo = LEN_BASE[c];
  const hi = c === 28 ? 258 : LEN_BASE[c + 1] - 1;
  LEN_CODE_MIN[c] = lo;
  LEN_CODE_MAX[c] = hi;
  for (let l = lo; l <= hi; l++) LEN_CODE[l] = c;
}
function distCode(d) {
  let c = 0;
  while (c < 29 && DIST_BASE[c + 1] <= d) c++;
  return c;
}

// Huffman code lengths: heap Huffman; if the tree is deeper than maxBits, halve all frequencies
// (keeping >= 1) and rebuild until it fits. Valid and near-optimal: the depth limit only ever
// binds on the rarest symbols.
function huffmanLengths(freqs, maxBits) {
  const n = freqs.length;
  const build = (f) => {
    const lengths = new Int16Array(n);
    const syms = [];
    for (let i = 0; i < n; i++) if (f[i] > 0) syms.push(i);
    if (syms.length === 0) return lengths;
    if (syms.length === 1) {
      lengths[syms[0]] = 1;
      return lengths;
    }
    const heap = [];
    const cmp = (a, b) => (a[0] - b[0]) || (a[1] - b[1]);
    const push = (x) => {
      heap.push(x);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (cmp(heap[p], heap[i]) <= 0) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length > 0) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = i * 2 + 1;
          const r = l + 1;
          let m = i;
          if (l < heap.length && cmp(heap[l], heap[m]) < 0) m = l;
          if (r < heap.length && cmp(heap[r], heap[m]) < 0) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top;
    };
    const children = new Map();
    let nextId = n;
    for (const s of syms) push([f[s], s, s]);
    while (heap.length > 1) {
      const a = pop();
      const b = pop();
      const id = nextId++;
      children.set(id, [a[2], b[2]]);
      push([a[0] + b[0], Math.min(a[1], b[1]), id]);
    }
    const root = heap[0][2];
    const stack = [[root, 0]];
    while (stack.length) {
      const [node, d] = stack.pop();
      if (node < n) lengths[node] = d;
      else {
        const [a, b] = children.get(node);
        stack.push([a, d + 1], [b, d + 1]);
      }
    }
    return lengths;
  };
  let f = freqs;
  for (let iter = 0; iter < 64; iter++) {
    const lengths = build(f);
    let mx = 0;
    for (const l of lengths) if (l > mx) mx = l;
    if (mx <= maxBits) return lengths;
    const g = Uint32Array.from(f);
    let changed = false;
    for (let i = 0; i < g.length; i++) {
      if (g[i] > 1) {
        g[i] = (g[i] + 1) >> 1;
        changed = true;
      }
    }
    if (!changed) return lengths;
    f = g;
  }
  return build(f);
}

// Canonical Huffman codes from lengths, bit-reversed for LSB-first output.
function canonicalCodes(lengths) {
  let maxLen = 0;
  for (const l of lengths) if (l > maxLen) maxLen = l;
  const blCount = new Int32Array(maxLen + 1);
  for (const l of lengths) if (l > 0) blCount[l]++;
  const nextCode = new Int32Array(maxLen + 1);
  let code = 0;
  for (let l = 1; l <= maxLen; l++) {
    code = (code + blCount[l - 1]) << 1;
    nextCode[l] = code;
  }
  const codes = new Int32Array(lengths.length);
  for (let s = 0; s < lengths.length; s++) {
    const l = lengths[s];
    if (l === 0) continue;
    codes[s] = nextCode[l]++;
  }
  const rev = new Int32Array(lengths.length);
  for (let s = 0; s < lengths.length; s++) {
    const l = lengths[s];
    let c = codes[s];
    let r = 0;
    for (let i = 0; i < l; i++) {
      r = (r << 1) | (c & 1);
      c >>>= 1;
    }
    rev[s] = r;
  }
  return rev;
}

class BitWriter {
  constructor() {
    this.bytes = [];
    this.acc = 0;
    this.nbits = 0;
  }
  write(value, len) {
    this.acc |= (value & (len === 32 ? 0xffffffff : (1 << len) - 1)) << this.nbits;
    this.nbits += len;
    while (this.nbits >= 8) {
      this.bytes.push(this.acc & 0xff);
      this.acc >>>= 8;
      this.nbits -= 8;
    }
  }
  align() {
    if (this.nbits > 0) {
      this.bytes.push(this.acc & 0xff);
      this.acc = 0;
      this.nbits = 0;
    }
  }
  result() {
    return Uint8Array.from(this.bytes);
  }
}

const MAXCHAIN = 128;
const RUN_CHAIN_BELOW = 258;
const HASH_BITS = 15;
const HASH_SIZE = 1 << HASH_BITS;
const HASH_MASK = HASH_SIZE - 1;

function hash3(d, i) {
  return ((d[i] << 10) ^ (d[i + 1] << 5) ^ d[i + 2]) & HASH_MASK;
}

// Match finding over data[start..end): fills lens/dists (longest match) and slens/sdists
// (longest match at distance <= 512). Besides the hash chain it checks the structural distances
// of row-structured data directly: the same column in earlier rows (row-stride multiples), which
// a hash chain buries under nearer occurrences of the same bytes.
function findMatches(d, start, end, lens, dists, slens, sdists, stride) {
  const head = new Int32Array(HASH_SIZE).fill(-1);
  const prev = new Int32Array(end - start);
  for (let i = start; i < end; i++) {
    const li = i - start;
    let bestLen = 0;
    let bestDist = 0;
    let shortLen = 0;
    let shortDist = 0;
    if (i + 2 < end) {
      let runLen = 0;
      if (i > start && d[i] === d[i - 1] && d[i] === d[i - 2]) {
        let run = 0;
        while (i + run < end && run < 258 && d[i + run] === d[i]) run++;
        runLen = run;
        bestLen = run;
        bestDist = 1;
        shortLen = run;
        shortDist = 1;
      }
      if (runLen === 0 || runLen < RUN_CHAIN_BELOW) {
        const h = hash3(d, i);
        let p = head[h];
        let chain = 0;
        const maxLen = Math.min(258, end - i);
        while (p !== -1 && chain < MAXCHAIN) {
          const dist = i - p;
          if (dist > 32768) break;
          if (bestLen < maxLen && d[p + bestLen] === d[i + bestLen]) {
            let l = 0;
            while (l < maxLen && d[i + l] === d[p + l]) l++;
            if (l > bestLen) {
              bestLen = l;
              bestDist = dist;
              if (l >= maxLen) break;
            }
            if (dist <= 512 && l > shortLen) {
              shortLen = l;
              shortDist = dist;
            }
          }
          p = prev[p - start];
          chain++;
        }
      }
      if (stride > 0) {
        const maxLen = Math.min(258, end - i);
        for (let k = 1; k <= 12; k++) {
          const p = i - k * stride;
          if (p < start || k * stride > 32768) break; // DEFLATE distances stop at 32768
          if (bestLen >= maxLen) break;
          if (d[p] !== d[i] || d[p + 1] !== d[i + 1] || d[p + 2] !== d[i + 2]) continue;
          let l = 3;
          while (l < maxLen && d[i + l] === d[p + l]) l++;
          if (l > bestLen) {
            bestLen = l;
            bestDist = k * stride;
          }
        }
      }
      const h = hash3(d, i);
      prev[li] = head[h];
      head[h] = i;
      if (bestLen >= 3) {
        lens[li] = bestLen;
        dists[li] = bestDist;
      }
      if (shortLen >= 3) {
        slens[li] = shortLen;
        sdists[li] = shortDist;
      }
    }
  }
}

// Optimal parse (dynamic programming) with predecessor reconstruction.
function optimalParse(d, start, end, lens, dists, slens, sdists, litCost, lenCost, distCost) {
  const n = end - start;
  const dp = new Float64Array(n + 1).fill(Infinity);
  const prevPos = new Int32Array(n + 1).fill(-1);
  const prevLen = new Int16Array(n + 1);
  const prevDist = new Int32Array(n + 1);
  dp[0] = 0;
  for (let i = 0; i < n; i++) {
    const base = dp[i];
    if (!Number.isFinite(base)) continue;
    const lc = base + litCost[d[start + i]];
    if (lc < dp[i + 1]) {
      dp[i + 1] = lc;
      prevPos[i + 1] = i;
      prevLen[i + 1] = 0;
      prevDist[i + 1] = 0;
    }
    for (let cand = 0; cand < 2; cand++) {
      const L = cand === 0 ? lens[i] : slens[i];
      const D = cand === 0 ? dists[i] : sdists[i];
      if (L < 3) continue;
      if (cand === 1 && D === dists[i] && L <= lens[i]) continue;
      const dc = distCost[distCode(D)];
      const dextra = DIST_EXTRA[distCode(D)];
      if (D === 1) {
        const len = Math.min(L, 258);
        const c = LEN_CODE[len];
        const cost = base + lenCost[c] + LEN_EXTRA[c] + dc + dextra;
        if (cost < dp[i + len]) {
          dp[i + len] = cost;
          prevPos[i + len] = i;
          prevLen[i + len] = len;
          prevDist[i + len] = D;
        }
      } else {
        for (let c = 0; c < 29; c++) {
          if (LEN_CODE_MIN[c] > L) break;
          const len = Math.min(LEN_CODE_MAX[c], L);
          const cost = base + lenCost[c] + LEN_EXTRA[c] + dc + dextra;
          if (cost < dp[i + len]) {
            dp[i + len] = cost;
            prevPos[i + len] = i;
            prevLen[i + len] = len;
            prevDist[i + len] = D;
          }
        }
      }
    }
  }
  const chLen = new Int16Array(n);
  const chDist = new Int32Array(n);
  let k = n;
  while (k > 0) {
    const i = prevPos[k];
    chLen[i] = prevLen[k];
    chDist[i] = prevDist[k];
    k = i;
  }
  return { chLen, chDist };
}

function fixedCosts() {
  const litCost = new Float64Array(288);
  for (let s = 0; s < 288; s++) litCost[s] = s < 144 ? 8 : s < 256 ? 9 : s < 280 ? 7 : 8;
  const lenCost = new Float64Array(29);
  for (let c = 0; c < 29; c++) {
    const sym = 257 + c;
    lenCost[c] = sym < 280 ? 7 : 8;
  }
  const distCost = new Float64Array(30).fill(5);
  return { litCost, lenCost, distCost };
}

function costsFromLengths(litLen, distLen) {
  // A symbol absent from the previous parse is not free: give it the maximum code length.
  const litCost = new Float64Array(288);
  for (let s = 0; s < 288; s++) litCost[s] = litLen[s] || 15;
  const lenCost = new Float64Array(29);
  for (let c = 0; c < 29; c++) lenCost[c] = litLen[257 + c] || 15;
  const distCost = new Float64Array(30);
  for (let c = 0; c < 30; c++) distCost[c] = distLen[c] || 15;
  return { litCost, lenCost, distCost };
}

function parseFreqs(d, start, end, chLen, chDist) {
  const litFreq = new Uint32Array(288);
  const distFreq = new Uint32Array(32);
  let i = start;
  while (i < end) {
    const l = chLen[i];
    if (l === 0) {
      litFreq[d[i]]++;
      i++;
    } else {
      litFreq[257 + LEN_CODE[l]]++;
      distFreq[distCode(chDist[i])]++;
      i += l;
    }
  }
  litFreq[256]++;
  return { litFreq, distFreq };
}

// Emit one dynamic-Huffman block for the parse over positions [start, end).
function emitBlock(bw, d, start, end, chLen, chDist, bfinal) {
  const { litFreq, distFreq } = parseFreqs(d, start, end, chLen, chDist);
  let usedDist = 0;
  for (let s = 0; s < 30; s++) if (distFreq[s] > 0) usedDist++;
  if (usedDist === 0) distFreq[0] = 1;
  else if (usedDist === 1) {
    for (let s = 0; s < 30; s++) if (distFreq[s] === 0) { distFreq[s] = 1; break; }
  }
  const litLen = huffmanLengths(litFreq, 15);
  const distLen = huffmanLengths(distFreq, 15);
  let hlit = 286;
  while (hlit > 257 && litLen[hlit - 1] === 0) hlit--;
  let hdist = 30;
  while (hdist > 1 && distLen[hdist - 1] === 0) hdist--;
  const all = new Int16Array(hlit + hdist);
  all.set(litLen.subarray(0, hlit), 0);
  all.set(distLen.subarray(0, hdist), hlit);
  const clSyms = [];
  const clFreq = new Uint32Array(19);
  const push = (sym, extra, bits) => {
    clSyms.push([sym, extra, bits]);
    clFreq[sym]++;
  };
  let i = 0;
  while (i < all.length) {
    const v = all[i];
    if (v === 0) {
      let run = 0;
      while (i + run < all.length && all[i + run] === 0 && run < 138) run++;
      if (run >= 11) {
        const use = Math.min(run, 138);
        push(18, use - 11, 7);
        i += use;
      } else if (run >= 3) {
        const use = Math.min(run, 10);
        push(17, use - 3, 3);
        i += use;
      } else {
        for (let k = 0; k < run; k++) push(0, 0, 0);
        i += run;
      }
    } else {
      push(v, 0, 0);
      i++;
      let run = 0;
      while (i + run < all.length && all[i + run] === v && run < 6) run++;
      while (run >= 3) {
        const use = Math.min(run, 6);
        push(16, use - 3, 2);
        i += use;
        run -= use;
      }
    }
  }
  const clLen = huffmanLengths(clFreq, 7);
  const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  let hclen = 19;
  while (hclen > 4 && clLen[order[hclen - 1]] === 0) hclen--;
  const clCode = canonicalCodes(clLen);
  const litCode = canonicalCodes(litLen);
  const distCodeArr = canonicalCodes(distLen);
  bw.write(bfinal ? 1 : 0, 1);
  bw.write(2, 2);
  bw.write(hlit - 257, 5);
  bw.write(hdist - 1, 5);
  bw.write(hclen - 4, 4);
  for (let k = 0; k < hclen; k++) bw.write(clLen[order[k]], 3);
  for (const [sym, extra, bits] of clSyms) {
    bw.write(clCode[sym], clLen[sym]);
    if (bits > 0) bw.write(extra, bits);
  }
  let p = start;
  while (p < end) {
    const l = chLen[p];
    if (l === 0) {
      const s = d[p];
      bw.write(litCode[s], litLen[s]);
      p++;
    } else {
      const c = LEN_CODE[l];
      const sym = 257 + c;
      bw.write(litCode[sym], litLen[sym]);
      if (LEN_EXTRA[c] > 0) bw.write(l - LEN_BASE[c], LEN_EXTRA[c]);
      const dc = distCode(chDist[p]);
      bw.write(distCodeArr[dc], distLen[dc]);
      if (DIST_EXTRA[dc] > 0) bw.write(chDist[p] - DIST_BASE[dc], DIST_EXTRA[dc]);
      p += l;
    }
  }
  bw.write(litCode[256], litLen[256]);
}

function adler32(bytes) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; ) {
    const end = Math.min(bytes.length, i + 5552);
    for (; i < end; i++) {
      a += bytes[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

const MAXSYMS = 100000;

// Optimal-parsing zlib stream of `data` (row stride `stride` for structural matches).
function encodeOptimal(data, stride) {
  const bw = new BitWriter();
  const n = data.length;
  const lens = new Int16Array(n);
  const dists = new Int32Array(n);
  const slens = new Int16Array(n);
  const sdists = new Int32Array(n);
  findMatches(data, 0, n, lens, dists, slens, sdists, stride);
  let costs = fixedCosts();
  let parse = null;
  for (let iter = 0; iter < 2; iter++) {
    parse = optimalParse(data, 0, n, lens, dists, slens, sdists, costs.litCost, costs.lenCost, costs.distCost);
    const { litFreq, distFreq } = parseFreqs(data, 0, n, parse.chLen, parse.chDist);
    let usedDist = 0;
    for (let s = 0; s < 30; s++) if (distFreq[s] > 0) usedDist++;
    if (usedDist === 0) distFreq[0] = 1;
    else if (usedDist === 1) {
      for (let s = 0; s < 30; s++) if (distFreq[s] === 0) { distFreq[s] = 1; break; }
    }
    const litLen = huffmanLengths(litFreq, 15);
    const distLen = huffmanLengths(distFreq, 15);
    costs = costsFromLengths(litLen, distLen);
  }
  const bounds = [0];
  let count = 0;
  let p = 0;
  while (p < n) {
    const l = parse.chLen[p];
    count++;
    p += l === 0 ? 1 : l;
    if (count >= MAXSYMS && p < n) {
      bounds.push(p);
      count = 0;
    }
  }
  bounds.push(n);
  for (let bi = 0; bi + 1 < bounds.length; bi++) {
    emitBlock(bw, data, bounds[bi], bounds[bi + 1], parse.chLen, parse.chDist, bi === bounds.length - 2 ? 1 : 0);
  }
  bw.align();
  const body = bw.result();
  const out = new Uint8Array(2 + body.length + 4);
  out[0] = 0x78;
  out[1] = 0x9c;
  out.set(body, 2);
  new DataView(out.buffer).setUint32(2 + body.length, adler32(data));
  return out;
}

// ---- Per-image compression ----
const SCREEN = { level: 6, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY };
const ZLIB_VARIANTS = [
  { level: 9, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY },
  { level: 9, memLevel: 9, strategy: constants.Z_DEFAULT_STRATEGY },
  { level: 9, memLevel: 9, strategy: constants.Z_FILTERED },
  { level: 6, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY },
];

function compressOne(rgba, width, height) {
  // Screen every (form, filter) candidate cheaply with zlib level 6.
  const cands = [];
  for (const form of formsOf(rgba)) {
    const chunkOverhead = (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);
    for (const choice of form.filters) {
      const data = filtered(form.samples, width, height, form.bpp, choice);
      const zlib = deflateSync(data, SCREEN);
      cands.push({ form, data, bytes: zlib.length + chunkOverhead });
    }
  }
  cands.sort((a, b) => a.bytes - b.bytes);
  // Encode the best candidate (and the runner-up when it is close) with the optimal parser,
  // and compare against the best zlib variant on the same data; keep the smallest stream.
  let bestIdat = null;
  let bestForm = null;
  // Encode only the best screened candidate with the optimal parser: the runner-up is
  // almost never better after optimal parsing, and a second full match-find doubles the
  // run time. (Screening already ranked them by zlib level 6.)
  const tried = cands.slice(0, 1);
  for (const cand of tried) {
    const str = width * cand.form.bpp + 1;
    const opt = encodeOptimal(cand.data, str);
    if (bestIdat === null || opt.length < bestIdat.length) {
      bestIdat = opt;
      bestForm = cand.form;
    }
    for (const opts of ZLIB_VARIANTS) {
      const z = deflateSync(cand.data, opts);
      if (z.length < bestIdat.length) {
        bestIdat = z;
        bestForm = cand.form;
      }
    }
  }
  return writePng(width, height, bestForm.colourType, bestForm.plte, bestForm.trns, bestIdat);
}

for (const id of readdirSync(INPUT).sort()) {
  const image = decodePng(new Uint8Array(readFileSync(join(INPUT, id, 'image.png'))));
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'image.png'), compressOne(image.rgba, image.width, image.height));
}
