'use strict';

// QR code generator for the admin console. ISO/IEC 18004 model 2, byte mode
// (text as UTF-8), error correction L/M/Q/H, smallest fitting version 1-40.
//   BdayQR.matrix(text, { ecc })   -> { size, modules } with modules[row][col], true = dark
//                                     (also version, ecc and mask, for information)
//   BdayQR.svg(text, opts)         -> <svg> element (needs a DOM); only a viewBox, size it with CSS
//   BdayQR.svgString(text, opts)   -> the same SVG as markup, e.g. for a download
// No dependencies, no eval, no innerHTML, no inline styles: fine under a strict CSP.
(() => {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const LEVELS = ['L', 'M', 'Q', 'H'];
  const FORMAT_ECC = [1, 0, 3, 2]; // 2-bit level indicator in the format info, by LEVELS index

  // ------------------------------------------------------------- version tables

  // From the block table (ISO 18004 Table 9), per level (rows L, M, Q, H) and
  // version (index 1-40): EC codewords per block, and the number of blocks.
  // When the codewords don't split evenly, the later blocks (group 2) carry one
  // more data codeword than the first ones (group 1).
  const EC_PER_BLOCK = [
    [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28,
      28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26,
      26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
    [0, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30,
      28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    [0, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28,
      30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30]
  ];
  const NUM_BLOCKS = [
    [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8,
      8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
    [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16,
      17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
    [0, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20,
      23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
    [0, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25,
      25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81]
  ];

  // Modules left for data + EC: size^2 minus finders, separators, timing, format
  // info and dark module, minus alignment patterns (v2+) and version info (v7+).
  function totalCodewords(ver) {
    let bits = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      const n = Math.floor(ver / 7) + 2; // alignment pattern positions per axis
      bits -= (25 * n - 10) * n - 55; // n*n - 3 patterns, minus overlap with timing
      if (ver >= 7) bits -= 36;
    }
    return bits >> 3; // 0-7 leftover remainder bits are not part of any codeword
  }

  const dataCodewords = (ver, lvl) => totalCodewords(ver) - EC_PER_BLOCK[lvl][ver] * NUM_BLOCKS[lvl][ver];
  const countBits = (ver) => (ver < 10 ? 8 : 16); // byte-mode character count indicator

  // Alignment pattern centres along each axis (Annex E): 6, then evenly spaced up to size - 7.
  function alignPositions(ver) {
    if (ver === 1) return [];
    const n = Math.floor(ver / 7) + 2;
    const step = Math.floor((ver * 8 + n * 3 + 5) / (n * 4 - 4)) * 2;
    const pos = [6];
    for (let p = ver * 4 + 10; pos.length < n; p -= step) pos.splice(1, 0, p);
    return pos;
  }

  // ------------------------------------------------------------- Reed-Solomon over GF(256)

  // Exp/log tables for GF(256) with the QR polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) {
    EXP[i] = EXP[i + 255] = x;
    LOG[x] = i;
    x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
  }
  const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

  // Generator polynomial (x - a^0)(x - a^1)...(x - a^(n-1)), highest power first,
  // without its leading 1. Cached per degree.
  const GENERATORS = {};
  function generator(n) {
    if (GENERATORS[n]) return GENERATORS[n];
    let g = [1];
    for (let i = 0; i < n; i++) {
      const next = new Array(g.length + 1).fill(0);
      g.forEach((coef, j) => {
        next[j] ^= coef; // coef * x
        next[j + 1] ^= mul(coef, EXP[i]); // coef * a^i
      });
      g = next;
    }
    return (GENERATORS[n] = g.slice(1));
  }

  // EC codewords of one block: remainder of data(x) * x^n divided by the generator.
  function rsRemainder(data, n) {
    const gen = generator(n);
    const rem = new Array(n).fill(0);
    for (const byte of data) {
      const factor = byte ^ rem.shift();
      rem.push(0);
      if (factor) gen.forEach((coef, i) => { rem[i] ^= mul(coef, factor); });
    }
    return rem;
  }

  // ------------------------------------------------------------- codewords

  // Data codewords: mode 0100 (byte), length, the bytes, a terminator of up to
  // four 0 bits, 0 bits to a byte boundary, then pad bytes 0xEC, 0x11, 0xEC, ...
  function encodeData(bytes, ver, capacity) {
    const bits = [];
    const put = (value, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1);
    };
    put(0b0100, 4);
    put(bytes.length, countBits(ver));
    bytes.forEach((b) => put(b, 8));
    put(0, Math.min(4, capacity * 8 - bits.length));
    put(0, (8 - (bits.length % 8)) % 8);
    const out = [];
    for (let i = 0; i < bits.length; i += 8) out.push(bits.slice(i, i + 8).reduce((acc, b) => (acc << 1) | b, 0));
    for (let pad = 0xec; out.length < capacity; pad ^= 0xec ^ 0x11) out.push(pad);
    return out;
  }

  // Split the data into blocks, compute each block's EC codewords, then interleave:
  // data codeword i of every block in turn, then EC codeword i of every block.
  function interleave(data, ver, lvl) {
    const nBlocks = NUM_BLOCKS[lvl][ver];
    const ecLen = EC_PER_BLOCK[lvl][ver];
    const total = totalCodewords(ver);
    const nShort = nBlocks - (total % nBlocks); // group 1 block count
    const shortLen = Math.floor(total / nBlocks) - ecLen; // data codewords per group 1 block
    const blocks = [];
    for (let i = 0, start = 0; i < nBlocks; i++) {
      const len = shortLen + (i < nShort ? 0 : 1);
      const block = data.slice(start, start + len);
      start += len;
      blocks.push({ data: block, ec: rsRemainder(block, ecLen) });
    }
    const out = [];
    for (let i = 0; i <= shortLen; i++) blocks.forEach((b) => { if (i < b.data.length) out.push(b.data[i]); });
    for (let i = 0; i < ecLen; i++) blocks.forEach((b) => out.push(b.ec[i]));
    return out;
  }

  // ------------------------------------------------------------- masks and penalty

  // The eight data masks: invert module (row r, column c) where the condition holds.
  const MASKS = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  ];

  const FINDER_LIKE = [true, false, true, true, true, false, true]; // 1:1:3:1:1

  // Penalty rules 1 and 3 for one row or column.
  function linePenalty(line) {
    const n = line.length;
    let score = 0;
    // Rule 1: a run of 5 + k modules of one colour scores 3 + k.
    for (let i = 1, run = 1; i <= n; i++) {
      if (i < n && line[i] === line[i - 1]) {
        run++;
      } else {
        if (run >= 5) score += run - 2;
        run = 1;
      }
    }
    // Rule 3: a finder-like pattern with 4 light modules before or after it
    // scores 40. Outside the symbol counts as light (the quiet zone).
    const allLight = (from, to) => {
      for (let i = Math.max(from, 0); i < Math.min(to, n); i++) if (line[i]) return false;
      return true;
    };
    for (let i = 0; i + 7 <= n; i++) {
      if (FINDER_LIKE.every((v, k) => line[i + k] === v) && (allLight(i - 4, i) || allLight(i + 7, i + 11))) score += 40;
    }
    return score;
  }

  // Total penalty of a masked symbol: rules 1 and 3 on every row and column,
  // rule 2 (3 per 2x2 block of one colour), rule 4 (10 per full 5% that the
  // share of dark modules differs from 50%).
  function penalty(m) {
    const n = m.length;
    let score = 0;
    let dark = 0;
    for (let r = 0; r < n; r++) {
      score += linePenalty(m[r]) + linePenalty(m.map((row) => row[r]));
      for (let c = 0; c < n; c++) {
        const v = m[r][c];
        if (v) dark++;
        if (r + 1 < n && c + 1 < n && v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) score += 3;
      }
    }
    return score + 10 * Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n));
  }

  // ------------------------------------------------------------- symbol

  // 15-bit format info: level + mask, BCH(15,5) remainder (generator 0x537), XOR 0x5412.
  function formatBits(lvl, mask) {
    const data = (FORMAT_ECC[lvl] << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    return ((data << 10) | rem) ^ 0x5412;
  }

  // 18-bit version info: version + BCH(18,6) remainder (generator 0x1f25).
  function versionBits(ver) {
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
    return (ver << 12) | rem;
  }

  // Build the symbol: function patterns, data in the zigzag, best mask.
  function build(ver, lvl, codewords) {
    const size = ver * 4 + 17;
    const grid = () => Array.from({ length: size }, () => new Array(size).fill(false));
    const m = grid(); // module colours, true = dark
    const isFn = grid(); // function pattern modules: no data, never masked
    const set = (r, c, dark) => {
      m[r][c] = dark;
      isFn[r][c] = true;
    };

    // Timing patterns along row 6 and column 6 (the finders overwrite both ends).
    for (let i = 0; i < size; i++) {
      set(6, i, i % 2 === 0);
      set(i, 6, i % 2 === 0);
    }
    // Finder patterns with their light separators: 9x9 around each centre.
    for (const [r0, c0] of [[3, 3], [3, size - 4], [size - 4, 3]]) {
      for (let dr = -4; dr <= 4; dr++) {
        for (let dc = -4; dc <= 4; dc++) {
          const r = r0 + dr;
          const c = c0 + dc;
          const ring = Math.max(Math.abs(dr), Math.abs(dc));
          if (r >= 0 && r < size && c >= 0 && c < size) set(r, c, ring !== 2 && ring !== 4);
        }
      }
    }
    // Alignment patterns at all centre combinations except the three finder corners.
    const pos = alignPositions(ver);
    const last = pos.length - 1;
    pos.forEach((r0, i) => pos.forEach((c0, j) => {
      if ((i === 0 && (j === 0 || j === last)) || (i === last && j === 0)) return;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) set(r0 + dr, c0 + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
      }
    }));
    // Version info (v7+): bit i at row i/3, column size - 11 + i%3 (left of the
    // top-right finder) and at the transposed spot (above the bottom-left finder).
    if (ver >= 7) {
      const bits = versionBits(ver);
      for (let i = 0; i < 18; i++) {
        const bit = ((bits >> i) & 1) === 1;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        set(b, a, bit);
        set(a, b, bit);
      }
    }
    // Format info: one copy around the top-left finder, one split between the
    // other two. Redrawn for each mask; the dark module next to it is fixed.
    const drawFormat = (mask) => {
      const bits = formatBits(lvl, mask);
      for (let i = 0; i < 15; i++) {
        const bit = ((bits >> i) & 1) === 1;
        if (i < 6) set(i, 8, bit); // column 8, rows 0-5
        else if (i < 8) set(i + 1, 8, bit); // rows 7-8 (skips timing row 6)
        else if (i === 8) set(8, 7, bit); // row 8, column 7
        else set(8, 14 - i, bit); // row 8, columns 5-0
        if (i < 8) set(8, size - 1 - i, bit); // row 8, right edge leftwards
        else set(size - 15 + i, 8, bit); // column 8, bottom 7 rows
      }
    };
    drawFormat(0);
    set(size - 8, 8, true);

    // Data bits, most significant first, in two-column strips from the right edge,
    // alternately upwards and downwards, skipping function modules and column 6.
    // Leftover modules are remainder bits and stay light (before masking).
    const nBits = codewords.length * 8;
    let bit = 0;
    let up = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let i = 0; i < size; i++) {
        const r = up ? size - 1 - i : i;
        for (const c of [right, right - 1]) {
          if (isFn[r][c] || bit >= nBits) continue;
          m[r][c] = ((codewords[bit >> 3] >> (7 - (bit & 7))) & 1) === 1;
          bit++;
        }
      }
      up = !up;
    }

    // Try all eight masks (with their format info), keep the lowest penalty.
    const applyMask = (k) => {
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) if (!isFn[r][c] && MASKS[k](r, c)) m[r][c] = !m[r][c];
      }
    };
    let best = 0;
    let bestScore = Infinity;
    for (let k = 0; k < 8; k++) {
      applyMask(k);
      drawFormat(k);
      const score = penalty(m);
      if (score < bestScore) {
        best = k;
        bestScore = score;
      }
      applyMask(k); // XOR again to undo
    }
    applyMask(best);
    drawFormat(best);
    return { size, modules: m, mask: best };
  }

  // ------------------------------------------------------------- public API

  function matrix(text, { ecc = 'M' } = {}) {
    if (text == null) throw new TypeError('BdayQR: no text given');
    const level = String(ecc).toUpperCase();
    const lvl = LEVELS.indexOf(level);
    if (lvl < 0) throw new Error(`BdayQR: unknown error correction level "${ecc}" (use L, M, Q or H)`);
    const bytes = new TextEncoder().encode(String(text));
    const fits = (ver) => 4 + countBits(ver) + 8 * bytes.length <= 8 * dataCodewords(ver, lvl);
    let ver = 1;
    while (ver <= 40 && !fits(ver)) ver++;
    if (ver > 40) {
      const max = Math.floor((8 * dataCodewords(40, lvl) - 20) / 8);
      throw new Error(`BdayQR: text too long for a QR code (${bytes.length} bytes as UTF-8; ` +
        `at most ${max} bytes at error correction level ${level})`);
    }
    const data = encodeData(bytes, ver, dataCodewords(ver, lvl));
    const { size, modules, mask } = build(ver, lvl, interleave(data, ver, lvl));
    return { size, modules, version: ver, ecc: level, mask };
  }

  // SVG as [tag, attributes] for the root, a background <rect> and one <path>
  // with all dark modules (each horizontal run is one rectangle), in module units.
  function svgModel(text, { ecc = 'M', border = 4, dark = '#000', light = '#fff' } = {}) {
    const { size, modules } = matrix(text, { ecc });
    const pad = Math.max(0, Math.floor(Number(border))) || 0;
    const width = size + 2 * pad;
    let d = '';
    modules.forEach((row, r) => {
      for (let c = 0; c < size; c++) {
        if (!row[c]) continue;
        const start = c;
        while (c + 1 < size && row[c + 1]) c++;
        const len = c - start + 1;
        d += `M${start + pad} ${r + pad}h${len}v1h-${len}z`;
      }
    });
    return [
      ['svg', { viewBox: `0 0 ${width} ${width}`, 'shape-rendering': 'crispEdges' }],
      ['rect', { width, height: width, fill: String(light) }],
      ['path', { d, fill: String(dark) }]
    ];
  }

  function svg(text, opts) {
    if (typeof document === 'undefined') throw new Error('BdayQR.svg() needs a DOM; use svgString() instead');
    const [root, ...children] = svgModel(text, opts).map(([tag, attrs]) => {
      const el = document.createElementNS(SVG_NS, tag);
      Object.keys(attrs).forEach((name) => el.setAttribute(name, attrs[name]));
      return el;
    });
    children.forEach((el) => root.appendChild(el));
    return root;
  }

  const xmlEscape = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

  function svgString(text, opts) {
    const attrs = (a) => Object.keys(a).map((name) => ` ${name}="${xmlEscape(a[name])}"`).join('');
    const [[, rootAttrs], ...children] = svgModel(text, opts);
    return `<svg xmlns="${SVG_NS}"${attrs(rootAttrs)}>` +
      children.map(([tag, a]) => `<${tag}${attrs(a)}/>`).join('') + '</svg>';
  }

  const api = Object.freeze({ matrix, svg, svgString });
  if (typeof window !== 'undefined') window.BdayQR = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
