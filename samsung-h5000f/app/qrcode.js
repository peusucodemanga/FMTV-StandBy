/*
 * Pure ES5 ISO/IEC 18004 QR Code generator (Byte mode, ECC Level M, Versions 1..8).
 * Zero dependencies; compatible with Samsung Tizen WebKit/Chromium.
 */
window.QRCodeCanvas = (function () {
  'use strict';

  // Version 1..8, ECC Level M: [totalDataCodewords, ecPerBlock, numBlocksGroup1, dataPerBlockG1, numBlocksG2, dataPerBlockG2, alignCenters]
  var VER = [
    null,
    [16,  10, 1, 16, 0, 0, []],
    [28,  16, 1, 28, 0, 0, [6, 18]],
    [44,  26, 1, 44, 0, 0, [6, 22]],
    [64,  18, 2, 32, 0, 0, [6, 26]],
    [86,  24, 2, 43, 0, 0, [6, 30]],
    [108, 16, 4, 27, 0, 0, [6, 34]],
    [124, 18, 4, 31, 0, 0, [6, 22, 38]],
    [154, 22, 2, 38, 2, 39, [6, 24, 42]]
  ];

  // GF(256) with primitive polynomial 0x11D
  var EXP = new Array(512), LOG = new Array(256);
  (function () {
    var x = 1, i;
    for (i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();

  function gfMul(a, b) { return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]; }

  function rsGenerator(degree) {
    var poly = [1], i, j, next;
    for (i = 0; i < degree; i++) {
      next = new Array(poly.length + 1);
      for (j = 0; j < next.length; j++) next[j] = 0;
      for (j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], EXP[i]);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, degree) {
    var gen = rsGenerator(degree), res = new Array(degree), i, j, factor;
    for (i = 0; i < degree; i++) res[i] = 0;
    for (i = 0; i < data.length; i++) {
      factor = data[i] ^ res[0];
      res.shift();
      res.push(0);
      if (factor !== 0) {
        for (j = 0; j < degree; j++) res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
    return res;
  }

  function toUtf8Bytes(str) {
    var out = [], i, c;
    for (i = 0; i < str.length; i++) {
      c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) { out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f)); }
      else { out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)); }
    }
    return out;
  }

  function pushBits(buf, val, len) {
    for (var i = len - 1; i >= 0; i--) buf.push((val >> i) & 1);
  }

  function encodeMatrix(text) {
    var bytes = toUtf8Bytes(String(text || ''));
    var v = 1;
    while (v < VER.length && (bytes.length + 2) > VER[v][0]) v++;
    if (v >= VER.length) v = VER.length - 1;
    var spec = VER[v];
    var totalData = spec[0], ecLen = spec[1], g1N = spec[2], g1D = spec[3], g2N = spec[4], g2D = spec[5], align = spec[6];

    // Bit stream: Byte mode (0100), 8-bit length (versions 1..9), payload, terminator, pad
    var bits = [];
    pushBits(bits, 4, 4);
    pushBits(bits, Math.min(bytes.length, totalData - 2), 8);
    var i, j;
    for (i = 0; i < Math.min(bytes.length, totalData - 2); i++) pushBits(bits, bytes[i], 8);
    var capBits = totalData * 8;
    for (i = 0; i < 4 && bits.length < capBits; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    var data = [];
    for (i = 0; i < bits.length; i += 8) {
      var b = 0;
      for (j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      data.push(b);
    }
    var pad = [0xec, 0x11], pi = 0;
    while (data.length < totalData) { data.push(pad[pi]); pi ^= 1; }

    // Split into RS blocks & interleave
    var blocks = [], ecs = [], pos = 0;
    for (i = 0; i < g1N; i++) {
      var blk = data.slice(pos, pos + g1D); pos += g1D;
      blocks.push(blk); ecs.push(rsRemainder(blk, ecLen));
    }
    for (i = 0; i < g2N; i++) {
      var blk2 = data.slice(pos, pos + g2D); pos += g2D;
      blocks.push(blk2); ecs.push(rsRemainder(blk2, ecLen));
    }
    var codewords = [], maxD = Math.max(g1D, g2D);
    for (i = 0; i < maxD; i++) {
      for (j = 0; j < blocks.length; j++) if (i < blocks[j].length) codewords.push(blocks[j][i]);
    }
    for (i = 0; i < ecLen; i++) {
      for (j = 0; j < ecs.length; j++) codewords.push(ecs[j][i]);
    }

    var n = v * 4 + 17;
    var mat = [], isFn = [];
    for (i = 0; i < n; i++) {
      mat.push(new Array(n));
      isFn.push(new Array(n));
      for (j = 0; j < n; j++) { mat[i][j] = 0; isFn[i][j] = false; }
    }

    function setFn(r, c, dark) {
      if (r < 0 || c < 0 || r >= n || c >= n) return;
      mat[r][c] = dark ? 1 : 0;
      isFn[r][c] = true;
    }

    function finder(r0, c0) {
      for (var dr = -1; dr <= 7; dr++) {
        for (var dc = -1; dc <= 7; dc++) {
          var r = r0 + dr, c = c0 + dc;
          if (r < 0 || c < 0 || r >= n || c >= n) continue;
          var dark = (dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6) &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setFn(r, c, dark);
        }
      }
    }
    finder(0, 0);
    finder(0, n - 7);
    finder(n - 7, 0);

    // Alignment patterns
    for (i = 0; i < align.length; i++) {
      for (j = 0; j < align.length; j++) {
        var ar = align[i], ac = align[j];
        if (isFn[ar][ac]) continue;
        for (var dr = -2; dr <= 2; dr++) {
          for (var dc = -2; dc <= 2; dc++) {
            setFn(ar + dr, ac + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
          }
        }
      }
    }

    // Timing patterns
    for (i = 8; i < n - 8; i++) {
      setFn(6, i, i % 2 === 0);
      setFn(i, 6, i % 2 === 0);
    }

    // Dark module + reserve format info
    setFn(4 * v + 9, 8, true);
    for (i = 0; i <= 8; i++) {
      if (!isFn[8][i]) setFn(8, i, false);
      if (!isFn[i][8]) setFn(i, 8, false);
    }
    for (i = 0; i < 8; i++) {
      setFn(8, n - 1 - i, false);
      if (i < 7) setFn(n - 1 - i, 8, false);
    }

    // Version info for versions >= 7
    if (v >= 7) {
      var rem = v;
      for (i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      var vbits = (v << 12) | rem;
      for (i = 0; i < 18; i++) {
        var bit = ((vbits >>> i) & 1) === 1;
        var a = n - 11 + (i % 3), b2 = (i / 3) | 0;
        setFn(a, b2, bit);
        setFn(b2, a, bit);
      }
    }

    // Place data bits in upward/downward 2-column zig-zag
    var bitIdx = 0, totalBits = codewords.length * 8;
    for (var col = n - 1; col >= 1; col -= 2) {
      if (col === 6) col = 5;
      var upward = (((col + 1) & 2) === 0);
      for (var step = 0; step < n; step++) {
        var row = upward ? (n - 1 - step) : step;
        for (var dx = 0; dx < 2; dx++) {
          var cc = col - dx;
          if (!isFn[row][cc]) {
            var darkBit = 0;
            if (bitIdx < totalBits) darkBit = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
            mat[row][cc] = darkBit;
            bitIdx++;
          }
        }
      }
    }

    // Format bits for ECC M (00) + mask (0..7)
    function formatBits(mask) {
      var d = (0 << 3) | mask; // ECC Level M = 00
      var r = d;
      for (var k = 0; k < 10; k++) r = (r << 1) ^ ((r >>> 9) * 0x537);
      return ((d << 10) | r) ^ 0x5412;
    }

    function applyFormat(m, mask) {
      var fb = formatBits(mask), k, bit;
      for (k = 0; k <= 5; k++) m[8][k] = (fb >>> (14 - k)) & 1;
      m[8][7] = (fb >>> 8) & 1;
      m[8][8] = (fb >>> 7) & 1;
      m[7][8] = (fb >>> 6) & 1;
      for (k = 9; k < 15; k++) m[14 - k][8] = (fb >>> (14 - k)) & 1;
      for (k = 0; k < 8; k++) m[8][n - 1 - k] = (fb >>> k) & 1;
      for (k = 0; k < 7; k++) m[n - 1 - k][8] = (fb >>> (14 - k)) & 1;
    }

    function maskFn(mask, r, c) {
      switch (mask) {
        case 0: return (r + c) % 2 === 0;
        case 1: return r % 2 === 0;
        case 2: return c % 3 === 0;
        case 3: return (r + c) % 3 === 0;
        case 4: return (((r / 2) | 0) + ((c / 3) | 0)) % 2 === 0;
        case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
        case 6: return ((((r * c) % 2) + ((r * c) % 3)) % 2) === 0;
        default: return ((((r + c) % 2) + ((r * c) % 3)) % 2) === 0;
      }
    }

    function penalty(m) {
      var score = 0, r, c, run, dark = 0;
      for (r = 0; r < n; r++) {
        run = 1;
        for (c = 0; c < n; c++) {
          if (m[r][c]) dark++;
          if (c > 0 && m[r][c] === m[r][c - 1]) {
            run++;
            if (run === 5) score += 3;
            else if (run > 5) score += 1;
          } else run = 1;
        }
      }
      for (c = 0; c < n; c++) {
        run = 1;
        for (r = 1; r < n; r++) {
          if (m[r][c] === m[r - 1][c]) {
            run++;
            if (run === 5) score += 3;
            else if (run > 5) score += 1;
          } else run = 1;
        }
      }
      for (r = 0; r < n - 1; r++) {
        for (c = 0; c < n - 1; c++) {
          var s = m[r][c] + m[r][c + 1] + m[r + 1][c] + m[r + 1][c + 1];
          if (s === 0 || s === 4) score += 3;
        }
      }
      var pct = Math.abs(Math.round(dark * 100 / (n * n)) - 50);
      score += Math.floor(pct / 5) * 10;
      return score;
    }

    var bestMat = null, bestScore = 1e9;
    for (var mask = 0; mask < 8; mask++) {
      var cand = [];
      for (i = 0; i < n; i++) {
        cand.push(new Array(n));
        for (j = 0; j < n; j++) {
          cand[i][j] = isFn[i][j] ? mat[i][j] : (mat[i][j] ^ (maskFn(mask, i, j) ? 1 : 0));
        }
      }
      applyFormat(cand, mask);
      var sc = penalty(cand);
      if (sc < bestScore) { bestScore = sc; bestMat = cand; }
    }
    return bestMat;
  }

  function draw(canvas, text, size) {
    var mat = encodeMatrix(text);
    var n = mat.length, quiet = 4, total = n + quiet * 2;
    var px = size || 280;
    var cell = Math.max(2, Math.floor(px / total));
    var real = cell * total;
    canvas.width = real;
    canvas.height = real;
    var ctx = canvas.getContext('2d');
    if (!ctx) return mat;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, real, real);
    ctx.fillStyle = '#0A0F1A';
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        if (mat[r][c]) ctx.fillRect((c + quiet) * cell, (r + quiet) * cell, cell, cell);
      }
    }
    return mat;
  }

  return { encode: encodeMatrix, draw: draw };
})();
