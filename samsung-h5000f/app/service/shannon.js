'use strict';
// Exact port of github.com/devgianlu/shannon (Spotify AP stream cipher + MAC)

var N = 16;
var FOLD = 16;
var INIT_KONST = 0x6996c53a;
var KEYP = 13;

function rotl(w, x) {
  return (((w << x) | (w >>> (32 - x))) >>> 0);
}

function sbox1(w) {
  w = (w ^ ((rotl(w, 5) | rotl(w, 7)) >>> 0)) >>> 0;
  w = (w ^ ((rotl(w, 19) | rotl(w, 22)) >>> 0)) >>> 0;
  return w >>> 0;
}

function sbox2(w) {
  w = (w ^ ((rotl(w, 7) | rotl(w, 22)) >>> 0)) >>> 0;
  w = (w ^ ((rotl(w, 5) | rotl(w, 19)) >>> 0)) >>> 0;
  return w >>> 0;
}

function Shannon(key) {
  this.r = new Uint32Array(N);
  this.crc = new Uint32Array(N);
  this.initR = new Uint32Array(N);
  this.konst = INIT_KONST;
  this.sbuf = 0;
  this.mbuf = 0;
  this.nbuf = 0;

  this.r[0] = 1;
  this.r[1] = 1;
  for (var i = 2; i < N; i++) {
    this.r[i] = (this.r[i - 1] + this.r[i - 2]) >>> 0;
  }

  this._loadKey(key);
  this.konst = this.r[0];
  this.initR.set(this.r);
}

Shannon.prototype._cycle = function () {
  var t = (this.r[12] ^ this.r[13] ^ this.konst) >>> 0;
  t = (sbox1(t) ^ rotl(this.r[0], 1)) >>> 0;
  for (var i = 1; i < N; i++) this.r[i - 1] = this.r[i];
  this.r[N - 1] = t;
  t = sbox2((this.r[2] ^ this.r[15]) >>> 0);
  this.r[0] = (this.r[0] ^ t) >>> 0;
  this.sbuf = (t ^ this.r[8] ^ this.r[12]) >>> 0;
};

Shannon.prototype._diffuse = function () {
  for (var i = 0; i < FOLD; i++) this._cycle();
};

Shannon.prototype._loadKey = function (key) {
  var b = Buffer.isBuffer(key) ? key : Buffer.from(key);
  for (var off = 0; off < b.length; off += 4) {
    var word;
    if (off + 4 <= b.length) {
      word = b.readUInt32LE(off);
    } else {
      var xtra = Buffer.alloc(4);
      b.copy(xtra, 0, off);
      word = xtra.readUInt32LE(0);
    }
    this.r[KEYP] = (this.r[KEYP] ^ word) >>> 0;
    this._cycle();
  }
  this.r[KEYP] = (this.r[KEYP] ^ (b.length >>> 0)) >>> 0;
  this._cycle();

  this.crc.set(this.r);
  this._diffuse();
  for (var i = 0; i < N; i++) {
    this.r[i] = (this.r[i] ^ this.crc[i]) >>> 0;
  }
};

Shannon.prototype.nonce = function (nonceBuf) {
  this.r.set(this.initR);
  this.konst = INIT_KONST;
  this._loadKey(nonceBuf);
  this.konst = this.r[0];
  this.nbuf = 0;
};

Shannon.prototype.nonceU32 = function (n) {
  var b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  this.nonce(b);
};

Shannon.prototype._crcFunc = function (word) {
  var t = (this.crc[0] ^ this.crc[2] ^ this.crc[15] ^ word) >>> 0;
  for (var j = 1; j < N; j++) this.crc[j - 1] = this.crc[j];
  this.crc[N - 1] = t;
};

Shannon.prototype._macFunc = function (word) {
  this._crcFunc(word >>> 0);
  this.r[KEYP] = (this.r[KEYP] ^ word) >>> 0;
};

Shannon.prototype.encrypt = function (buf) {
  var off = 0;
  var len = buf.length;
  if (this.nbuf !== 0) {
    while (this.nbuf > 0 && off < len) {
      var shift = 32 - this.nbuf;
      this.mbuf = (this.mbuf ^ ((buf[off] << shift) >>> 0)) >>> 0;
      buf[off] = (buf[off] ^ ((this.sbuf >>> shift) & 0xff)) & 0xff;
      this.nbuf -= 8;
      off++;
    }
    if (this.nbuf !== 0) return;
    this._macFunc(this.mbuf);
  }
  var endWhole = off + ((len - off) & ~3);
  while (off < endWhole) {
    this._cycle();
    var w = buf.readUInt32LE(off);
    this._macFunc(w);
    buf.writeUInt32LE((w ^ this.sbuf) >>> 0, off);
    off += 4;
  }
  if (off < len) {
    this._cycle();
    this.mbuf = 0;
    this.nbuf = 32;
    while (off < len) {
      var sh2 = 32 - this.nbuf;
      this.mbuf = (this.mbuf ^ ((buf[off] << sh2) >>> 0)) >>> 0;
      buf[off] = (buf[off] ^ ((this.sbuf >>> sh2) & 0xff)) & 0xff;
      this.nbuf -= 8;
      off++;
    }
  }
};

Shannon.prototype.decrypt = function (buf) {
  var off = 0;
  var len = buf.length;
  if (this.nbuf !== 0) {
    while (this.nbuf > 0 && off < len) {
      var shift = 32 - this.nbuf;
      buf[off] = (buf[off] ^ ((this.sbuf >>> shift) & 0xff)) & 0xff;
      this.mbuf = (this.mbuf ^ ((buf[off] << shift) >>> 0)) >>> 0;
      this.nbuf -= 8;
      off++;
    }
    if (this.nbuf !== 0) return;
    this._macFunc(this.mbuf);
  }
  var endWhole = off + ((len - off) & ~3);
  while (off < endWhole) {
    this._cycle();
    var w = (buf.readUInt32LE(off) ^ this.sbuf) >>> 0;
    this._macFunc(w);
    buf.writeUInt32LE(w, off);
    off += 4;
  }
  if (off < len) {
    this._cycle();
    this.mbuf = 0;
    this.nbuf = 32;
    while (off < len) {
      var sh2 = 32 - this.nbuf;
      buf[off] = (buf[off] ^ ((this.sbuf >>> sh2) & 0xff)) & 0xff;
      this.mbuf = (this.mbuf ^ ((buf[off] << sh2) >>> 0)) >>> 0;
      this.nbuf -= 8;
      off++;
    }
  }
};

Shannon.prototype.finish = function (macLen) {
  var out = Buffer.alloc(macLen || 4);
  if (this.nbuf !== 0) this._macFunc(this.mbuf);
  this._cycle();
  this.r[KEYP] = (this.r[KEYP] ^ ((INIT_KONST ^ ((this.nbuf << 3) >>> 0)) >>> 0)) >>> 0;
  this.nbuf = 0;
  for (var i = 0; i < N; i++) this.r[i] = (this.r[i] ^ this.crc[i]) >>> 0;
  this._diffuse();
  for (var off = 0; off < out.length; off += 4) {
    this._cycle();
    if (off + 4 <= out.length) {
      out.writeUInt32LE(this.sbuf >>> 0, off);
    } else {
      for (var k = 0; off + k < out.length; k++) {
        out[off + k] = (this.sbuf >>> (8 * k)) & 0xff;
      }
    }
  }
  return out;
};

module.exports = Shannon;
