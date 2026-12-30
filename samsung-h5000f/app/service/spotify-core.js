'use strict';
// Pure Node.js v16+ Spotify Connect transport core:
// AP (768-bit DH + Shannon + AudioKey), ClientToken, Login5 (+Hashcash), DeviceAuth, Dealer WSS, Spclient

var crypto = require('crypto');
var EventEmitter = require('events').EventEmitter;
var https = require('https');
var net = require('net');
var tls = require('tls');
var urlMod = require('url');
var zlib = require('zlib');
var Shannon = require('./shannon');
var pb = require('./proto');

var CLIENT_ID_HEX = '65b708073fc0480ea92a077233ca87bd';
var SPOTIFY_VERSION_CODE = 127700358;
var USER_AGENT = 'go-librespot/0.10.8 Node/16.17.1';
var AUDIO_BASE_IV = Buffer.from('72e067fbddcbcf77ebe8bc643f630d93', 'hex');

var OAUTH_SCOPES = [
  'app-remote-control',
  'playlist-read-collaborative',
  'playlist-read-private',
  'streaming',
  'user-library-read',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'user-read-email',
  'user-read-playback-position',
  'user-read-playback-state',
  'user-read-private',
  'user-read-recently-played'
].join(' ');

var DH_PRIME = BigInt(
  '0xffffffffffffffffc90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74' +
  '020bbea63b139b22514a08798e3404ddef9519b3cd3a431b302b0a6df25f1437' +
  '4fe1356d6d51c245e485b576625e7ec6f44c42e9a63a3620ffffffffffffffff'
);

var BASE62 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

function modPow(base, exp, mod) {
  var result = 1n;
  base = base % mod;
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % mod;
    exp >>= 1n;
    base = (base * base) % mod;
  }
  return result;
}

function bigIntToBytes(n) {
  var hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  return Buffer.from(hex, 'hex');
}

function bytesToBigInt(buf) {
  if (!buf || !buf.length) return 0n;
  return BigInt('0x' + buf.toString('hex'));
}

function base62ToHex(b62) {
  var n = 0n;
  for (var i = 0; i < b62.length; i++) {
    var idx = BASE62.indexOf(b62[i]);
    if (idx < 0) return '';
    n = n * 62n + BigInt(idx);
  }
  var hex = n.toString(16);
  while (hex.length < 32) hex = '0' + hex;
  return hex;
}

function hexToBase62(hex) {
  var n = BigInt('0x' + hex);
  var out = '';
  while (n > 0n) {
    out = BASE62[Number(n % 62n)] + out;
    n /= 62n;
  }
  while (out.length < 22) out = '0' + out;
  return out;
}

function parseSpotifyUri(uri) {
  var m = /^spotify:(track|episode):([A-Za-z0-9]+)$/.exec(String(uri || '').trim());
  if (!m) return null;
  var hex = base62ToHex(m[2]);
  if (!hex || hex.length !== 32) return null;
  return { type: m[1], base62: m[2], hex: hex, gid: Buffer.from(hex, 'hex'), uri: m[0] };
}

var apiAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 6 });

function httpsReq(method, fullUrl, headers, bodyBuf, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var u = urlMod.parse(fullUrl);
    var opts = {
      method: method,
      hostname: u.hostname,
      port: u.port || 443,
      path: u.path,
      family: 4, // Critical on Tizen Node 16 to avoid IPv6 AAAA DNS hang
      agent: apiAgent,
      headers: Object.assign({ 'User-Agent': USER_AGENT }, headers || {})
    };
    if (bodyBuf) opts.headers['Content-Length'] = bodyBuf.length;
    var req = https.request(opts, function (res) {
      var chunks = [];
      var total = 0;
      var maxBytes = 16 * 1024 * 1024;
      res.on('data', function (c) {
        total += c.length;
        if (total > maxBytes) {
          req.destroy(new Error('HTTPS response too large'));
          return;
        }
        chunks.push(c);
      });
      res.on('end', function () {
        resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) });
      });
    });
    req.setTimeout(timeoutMs || 15000, function () {
      req.destroy(new Error('HTTPS timeout ' + fullUrl));
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function filterSpotifyHosts(list, fallback) {
  var safe = Array.isArray(list) ? list.filter(function (h) {
    return typeof h === 'string' && /^[a-z0-9.-]+\.spotify\.com:\d{2,5}$/i.test(h.trim());
  }) : [];
  return safe.length ? safe : fallback;
}

function resolveEndpoints() {
  return httpsReq('GET', 'https://apresolve.spotify.com/?type=accesspoint&type=dealer&type=spclient', null, null, 10000)
    .then(function (r) {
      if (r.status !== 200) throw new Error('apresolve HTTP ' + r.status);
      var j = JSON.parse(r.body.toString('utf8'));
      return {
        ap: filterSpotifyHosts(j.accesspoint, ['ap-gue1.spotify.com:4070', 'ap-gew4.spotify.com:443']),
        dealer: filterSpotifyHosts(j.dealer, ['dealer.spotify.com:443']),
        spclient: filterSpotifyHosts(j.spclient, ['spclient.wg.spotify.com:443'])
      };
    });
}

// MARK: - Buffered TCP reader helper
function BufReader(sock) {
  this.sock = sock;
  this.buf = Buffer.alloc(0);
  this.closed = false;
  this.err = null;
  this.waiter = null;
  var self = this;
  sock.on('data', function (chunk) {
    self.buf = self.buf.length ? Buffer.concat([self.buf, chunk]) : chunk;
    self._check();
  });
  sock.on('error', function (e) {
    self.err = e;
    self.closed = true;
    self._check();
  });
  sock.on('close', function () {
    self.closed = true;
    self._check();
  });
}

BufReader.prototype.unshift = function (b) {
  if (b && b.length) this.buf = this.buf.length ? Buffer.concat([b, this.buf]) : b;
};

BufReader.prototype._check = function () {
  var w = this.waiter;
  if (!w) return;
  if (this.buf.length >= w.n) {
    this.waiter = null;
    clearTimeout(w.t);
    var out = this.buf.slice(0, w.n);
    this.buf = this.buf.slice(w.n);
    w.resolve(out);
  } else if (this.closed) {
    this.waiter = null;
    clearTimeout(w.t);
    w.reject(this.err || new Error('TCP EOF'));
  }
};

BufReader.prototype.readExact = function (n, timeoutMs) {
  var self = this;
  if (this.buf.length >= n) {
    var out = this.buf.slice(0, n);
    this.buf = this.buf.slice(n);
    return Promise.resolve(out);
  }
  if (this.closed) return Promise.reject(this.err || new Error('TCP EOF'));
  return new Promise(function (resolve, reject) {
    var t = timeoutMs ? setTimeout(function () {
      if (self.waiter && self.waiter.reject === reject) self.waiter = null;
      reject(new Error('TCP read timeout'));
    }, timeoutMs) : 0;
    self.waiter = { n: n, resolve: resolve, reject: reject, t: t };
  });
};

// MARK: - Accesspoint (DH + Shannon + AudioKey)
function Accesspoint(deviceId, endpoints) {
  EventEmitter.call(this);
  this.deviceId = deviceId;
  this.endpoints = endpoints || ['ap-gue1.spotify.com:4070', 'ap-gew4.spotify.com:443'];
  this.sock = null;
  this.reader = null;
  this.sendCipher = null;
  this.recvCipher = null;
  this.sendNonce = 0;
  this.recvNonce = 0;
  this.closed = false;
  this.username = '';
  this.storedCred = null;
  this._keySeq = 0;
  this._pendingKeys = {};
}
Accesspoint.prototype = Object.create(EventEmitter.prototype);

Accesspoint.prototype._connectTcp = function (addr) {
  return new Promise(function (resolve, reject) {
    var parts = addr.split(':');
    var host = parts[0];
    var port = parseInt(parts[1] || '4070', 10);
    var s = net.createConnection({ host: host, port: port, family: 4 });
    var t = setTimeout(function () { s.destroy(new Error('AP dial timeout')); }, 10000);
    s.once('connect', function () { clearTimeout(t); s.setNoDelay(true); resolve(s); });
    s.once('error', function (e) { clearTimeout(t); reject(e); });
  });
};

Accesspoint.prototype._sendEncrypted = function (pktType, payload) {
  if (!this.sock || this.closed) throw new Error('AP closed');
  var p = payload ? (Buffer.isBuffer(payload) ? payload : Buffer.from(payload)) : Buffer.alloc(0);
  var pkt = Buffer.alloc(3 + p.length);
  pkt[0] = pktType & 0xff;
  pkt.writeUInt16BE(p.length, 1);
  p.copy(pkt, 3);
  this.sendCipher.nonceU32(this.sendNonce++);
  this.sendCipher.encrypt(pkt);
  var mac = this.sendCipher.finish(4);
  this.sock.write(Buffer.concat([pkt, mac]));
};

Accesspoint.prototype._recvEncrypted = function (timeoutMs) {
  var self = this;
  return self.reader.readExact(3, timeoutMs).then(function (hdr) {
    self.recvCipher.nonceU32(self.recvNonce++);
    var hdrCopy = Buffer.from(hdr);
    self.recvCipher.decrypt(hdrCopy);
    var pktType = hdrCopy[0];
    var payloadLen = hdrCopy.readUInt16BE(1);
    return self.reader.readExact(payloadLen + 4, timeoutMs).then(function (rest) {
      var payload = Buffer.from(rest.slice(0, payloadLen));
      var expectedMac = rest.slice(payloadLen, payloadLen + 4);
      self.recvCipher.decrypt(payload);
      var actualMac = self.recvCipher.finish(4);
      if (!actualMac.equals(expectedMac)) throw new Error('AP invalid Shannon MAC');
      return { type: pktType, payload: payload };
    });
  });
};

Accesspoint.prototype.connect = function (creds) {
  // creds: { typ: 1|3, username?: string, authData: Buffer }
  var self = this;
  var idx = 0;
  function tryNext(lastErr) {
    if (idx >= self.endpoints.length) return Promise.reject(lastErr || new Error('No AP endpoints'));
    var addr = self.endpoints[idx++];
    return self._connectOnce(addr, creds).catch(function (err) {
      try { if (self.sock) self.sock.destroy(); } catch (e) {}
      if (err && err.fatalAuth) return Promise.reject(err);
      return tryNext(err);
    });
  }
  return tryNext(null);
};

Accesspoint.prototype._connectOnce = function (addr, creds) {
  var self = this;
  return this._connectTcp(addr).then(function (sock) {
    self.sock = sock;
    self.reader = new BufReader(sock);
    self.sendNonce = 0;
    self.recvNonce = 0;

    // 768-bit DH
    var privKey = bytesToBigInt(crypto.randomBytes(95));
    var pubKey = bigIntToBytes(modPow(2n, privKey, DH_PRIME));
    var clientNonce = crypto.randomBytes(16);

    // ClientHello
    var buildInfo = Buffer.concat([
      pb.fVarint(10, 0),                    // PRODUCT_CLIENT
      pb.fVarint(20, 0),                    // PRODUCT_FLAG_NONE
      pb.fVarint(30, 17),                   // PLATFORM_LINUX_ARM
      pb.fVarint(40, SPOTIFY_VERSION_CODE)
    ]);
    var dhHello = Buffer.concat([
      pb.fBytesAlways(10, pubKey),
      pb.fVarint(20, 1)
    ]);
    var helloMsg = Buffer.concat([
      pb.fBytesAlways(10, buildInfo),
      pb.fVarint(30, 0),                    // CRYPTO_SUITE_SHANNON
      pb.fBytesAlways(50, pb.fBytesAlways(10, dhHello)),
      pb.fBytesAlways(60, clientNonce),
      pb.fBytesAlways(70, Buffer.from([0x1e]))
    ]);
    var helloFrame = Buffer.alloc(6 + helloMsg.length);
    helloFrame[0] = 0;
    helloFrame[1] = 4;
    helloFrame.writeUInt32BE(6 + helloMsg.length, 2);
    helloMsg.copy(helloFrame, 6);
    sock.write(helloFrame);

    // Read APResponseMessage
    return self.reader.readExact(4, 15000).then(function (lenBuf) {
      var totalLen = lenBuf.readUInt32BE(0);
      if (totalLen < 4 || totalLen > 65536) throw new Error('AP bad response len ' + totalLen);
      return self.reader.readExact(totalLen - 4, 15000).then(function (respBody) {
        var exchangeData = Buffer.concat([helloFrame, lenBuf, respBody]);
        var rf = pb.decodeFields(respBody);
        var chBytes = pb.getBytes(rf, 10);
        if (!chBytes) throw new Error('AP missing challenge');
        var chFields = pb.decodeFields(chBytes);
        var lccBytes = pb.getBytes(chFields, 10);
        var dhChBytes = pb.getBytes(pb.decodeFields(lccBytes), 10);
        var gs = pb.getBytes(pb.decodeFields(dhChBytes), 10);
        if (!gs) throw new Error('AP missing gs');

        // Shared secret & HMAC challenge
        var sharedSecret = bigIntToBytes(modPow(bytesToBigInt(gs), privKey, DH_PRIME));
        var macParts = [];
        for (var i = 1; i <= 5; i++) {
          var h = crypto.createHmac('sha1', sharedSecret);
          h.update(exchangeData);
          h.update(Buffer.from([i]));
          macParts.push(h.digest());
        }
        var macData = Buffer.concat(macParts);
        var chHmac = crypto.createHmac('sha1', macData.slice(0, 20)).update(exchangeData).digest();

        // ClientResponsePlaintext
        var crp = Buffer.concat([
          pb.fBytesAlways(10, pb.fBytesAlways(10, pb.fBytesAlways(10, chHmac))),
          pb.fBytesAlways(20, Buffer.alloc(0)),
          pb.fBytesAlways(30, Buffer.alloc(0))
        ]);
        var crpFrame = Buffer.alloc(4 + crp.length);
        crpFrame.writeUInt32BE(4 + crp.length, 0);
        crp.copy(crpFrame, 4);
        sock.write(crpFrame);

        self.sendCipher = new Shannon(macData.slice(20, 52));
        self.recvCipher = new Shannon(macData.slice(52, 84));

        // ClientResponseEncrypted (Login packet 0xab)
        var loginCreds = Buffer.concat([
          creds.username ? pb.fString(10, creds.username) : Buffer.alloc(0),
          pb.fVarint(20, creds.typ),
          pb.fBytesAlways(30, creds.authData)
        ]);
        var sysInfo = Buffer.concat([
          pb.fVarint(10, 5), // CPU_ARM
          pb.fVarint(60, 5), // OS_LINUX
          pb.fString(90, 'FreeMyTV; Node 16 (linux arm)'),
          pb.fString(100, self.deviceId)
        ]);
        var cre = Buffer.concat([
          pb.fBytesAlways(10, loginCreds),
          pb.fBytesAlways(50, sysInfo),
          pb.fString(70, 'go-librespot 0.10.8')
        ]);
        self._sendEncrypted(0xab, cre);

        // Read APWelcome (0xac) or AuthFailure (0xad)
        return self._recvEncrypted(15000).then(function (pkt) {
          if (pkt.type === 0xac) {
            var wf = pb.decodeFields(pkt.payload);
            self.username = pb.getStr(wf, 10, creds.username || '');
            self.storedCred = pb.getBytes(wf, 40) || creds.authData;
            self._startRecvLoop();
            return { username: self.username, storedCred: self.storedCred };
          }
          if (pkt.type === 0xad) {
            var ff = pb.decodeFields(pkt.payload);
            var e = new Error('AP AuthFailure code=' + pb.getNum(ff, 10, -1) + ' ' + pb.getStr(ff, 40, ''));
            e.fatalAuth = true;
            throw e;
          }
          throw new Error('AP unexpected login reply 0x' + pkt.type.toString(16));
        });
      });
    });
  });
};

Accesspoint.prototype._startRecvLoop = function () {
  var self = this;
  function pump() {
    if (self.closed) return;
    self._recvEncrypted(160000).then(function (pkt) {
      if (self.closed) return;
      if (pkt.type === 0x04) {
        // Ping -> Pong (0x49)
        try { self._sendEncrypted(0x49, pkt.payload); } catch (e) {}
      } else if (pkt.type === 0x0d || pkt.type === 0x0e) {
        if (pkt.payload.length >= 4) {
          var seq = pkt.payload.readUInt32BE(0);
          var pending = self._pendingKeys[seq];
          if (pending) {
            delete self._pendingKeys[seq];
            clearTimeout(pending.t);
            if (pkt.type === 0x0d && pkt.payload.length >= 20) {
              pending.resolve(pkt.payload.slice(4, 20));
            } else {
              var code = pkt.payload.length >= 6 ? pkt.payload.readUInt16BE(4) : 0;
              pending.reject(new Error('AudioKey error code ' + code));
            }
          }
        }
      }
      setImmediate(pump);
    }).catch(function (err) {
      if (!self.closed) {
        self.close();
        self.emit('disconnect', err);
      }
    });
  }
  setImmediate(pump);
};

Accesspoint.prototype.requestAudioKey = function (gidBuf, fileIdBuf) {
  var self = this;
  if (this.closed || !this.sock) return Promise.reject(new Error('AP closed'));
  var seq = (this._keySeq++) >>> 0;
  var reqBuf = Buffer.alloc(fileIdBuf.length + gidBuf.length + 6);
  fileIdBuf.copy(reqBuf, 0);
  gidBuf.copy(reqBuf, fileIdBuf.length);
  reqBuf.writeUInt32BE(seq, fileIdBuf.length + gidBuf.length);
  reqBuf.writeUInt16BE(0, fileIdBuf.length + gidBuf.length + 4);
  return new Promise(function (resolve, reject) {
    var t = setTimeout(function () {
      delete self._pendingKeys[seq];
      reject(new Error('AudioKey timeout'));
    }, 8000);
    self._pendingKeys[seq] = { resolve: resolve, reject: reject, t: t };
    try {
      self._sendEncrypted(0x0c, reqBuf);
    } catch (e) {
      delete self._pendingKeys[seq];
      clearTimeout(t);
      reject(e);
    }
  });
};

Accesspoint.prototype.close = function () {
  this.closed = true;
  var keys = Object.keys(this._pendingKeys);
  for (var i = 0; i < keys.length; i++) {
    clearTimeout(this._pendingKeys[keys[i]].t);
    this._pendingKeys[keys[i]].reject(new Error('AP closed'));
  }
  this._pendingKeys = {};
  try { if (this.sock) this.sock.destroy(); } catch (e) {}
  this.sock = null;
};

// MARK: - ClientToken + Login5 + Hashcash + DeviceAuth
function retrieveClientToken(deviceId) {
  var platData = pb.fBytesAlways(5, Buffer.alloc(0)); // NativeDesktopLinuxData
  var connSdk = Buffer.concat([pb.fBytesAlways(1, platData), pb.fString(2, deviceId)]);
  var clientData = Buffer.concat([
    pb.fString(1, '0.10.8'),
    pb.fString(2, CLIENT_ID_HEX),
    pb.fBytesAlways(3, connSdk)
  ]);
  var body = Buffer.concat([pb.fVarint(1, 1), pb.fBytesAlways(2, clientData)]);
  return httpsReq('POST', 'https://clienttoken.spotify.com/v1/clienttoken', {
    'Accept': 'application/x-protobuf',
    'Content-Type': 'application/x-protobuf'
  }, body, 12000).then(function (r) {
    if (r.status !== 200) throw new Error('clienttoken HTTP ' + r.status);
    var rf = pb.decodeFields(r.body);
    var rt = pb.getNum(rf, 1, 0);
    if (rt !== 1) throw new Error('clienttoken unexpected type ' + rt);
    var gt = pb.getBytes(rf, 2);
    var token = pb.getStr(pb.decodeFields(gt), 1, '');
    if (!token) throw new Error('clienttoken empty');
    return token;
  });
}

function trailingZeros8(b) {
  if (b === 0) return 8;
  var c = 0;
  while ((b & 1) === 0) { c++; b >>>= 1; }
  return c;
}

function checkHashcash(hash, length) {
  var idx = hash.length - 1;
  var rem = length;
  while (idx >= 0) {
    var z = trailingZeros8(hash[idx]);
    if (z >= rem) return true;
    if (z < 8) return false;
    rem -= 8;
    idx--;
  }
  return false;
}

function inc8(buf, start) {
  for (var i = start + 7; i >= start; i--) {
    buf[i] = (buf[i] + 1) & 0xff;
    if (buf[i] !== 0) break;
  }
}

function solveHashcash(loginContext, prefix, length) {
  var ctxSum = crypto.createHash('sha1').update(loginContext).digest();
  var suffix = Buffer.alloc(16);
  ctxSum.copy(suffix, 0, 12, 20);
  var t0 = Date.now();
  for (var iter = 0; iter < 5000000; iter++) {
    var sum = crypto.createHash('sha1').update(prefix).update(suffix).digest();
    if (checkHashcash(sum, length)) {
      var ms = Math.max(1, Date.now() - t0);
      return { suffix: suffix, sec: Math.floor(ms / 1000), nanos: (ms % 1000) * 1000000 };
    }
    inc8(suffix, 0);
    inc8(suffix, 8);
  }
  throw new Error('hashcash iterations exceeded');
}

function login5Auth(deviceId, clientToken, username, storedCred) {
  function sendReq(loginCtx, solutions) {
    var clientInfo = Buffer.concat([pb.fString(1, CLIENT_ID_HEX), pb.fString(2, deviceId)]);
    var credMsg = Buffer.concat([pb.fString(1, username), pb.fBytesAlways(2, storedCred)]);
    var body = Buffer.concat([
      pb.fBytesAlways(1, clientInfo),
      loginCtx ? pb.fBytesAlways(2, loginCtx) : Buffer.alloc(0),
      solutions ? pb.fBytesAlways(3, solutions) : Buffer.alloc(0),
      pb.fBytesAlways(100, credMsg)
    ]);
    return httpsReq('POST', 'https://login5.spotify.com/v3/login', {
      'Accept': 'application/x-protobuf',
      'Content-Type': 'application/x-protobuf',
      'Client-Token': clientToken
    }, body, 15000).then(function (r) {
      if (r.status !== 200) throw new Error('login5 HTTP ' + r.status + ': ' + r.body.toString('utf8').slice(0, 120));
      return pb.decodeFields(r.body);
    });
  }

  return sendReq(null, null).then(function (rf) {
    var chBytes = pb.getBytes(rf, 3);
    if (chBytes) {
      var loginCtx = pb.getBytes(rf, 5) || Buffer.alloc(0);
      var chList = pb.all(pb.decodeFields(chBytes), 1);
      var solEntries = [];
      for (var i = 0; i < chList.length; i++) {
        var oneCh = pb.decodeFields(chList[i].v);
        var hcBytes = pb.getBytes(oneCh, 1);
        if (hcBytes) {
          var hcf = pb.decodeFields(hcBytes);
          var sol = solveHashcash(loginCtx, pb.getBytes(hcf, 1) || Buffer.alloc(0), pb.getNum(hcf, 2, 10));
          var dur = Buffer.concat([
            sol.sec ? pb.fVarint(1, sol.sec) : Buffer.alloc(0),
            sol.nanos ? pb.fVarint(2, sol.nanos) : Buffer.alloc(0)
          ]);
          var hcSol = Buffer.concat([pb.fBytesAlways(1, sol.suffix), pb.fBytesAlways(2, dur)]);
          solEntries.push(pb.fBytesAlways(1, pb.fBytesAlways(1, hcSol)));
        }
      }
      return sendReq(loginCtx, Buffer.concat(solEntries));
    }
    return rf;
  }).then(function (rf) {
    var okBytes = pb.getBytes(rf, 1);
    if (!okBytes) {
      throw new Error('login5 error code=' + pb.getNum(rf, 2, -1));
    }
    var okf = pb.decodeFields(okBytes);
    return {
      username: pb.getStr(okf, 1, username),
      accessToken: pb.getStr(okf, 2, ''),
      storedCred: pb.getBytes(okf, 3) || storedCred,
      expiresIn: pb.getNum(okf, 4, 3600)
    };
  });
}

function startDeviceAuth() {
  var form = 'client_id=' + encodeURIComponent(CLIENT_ID_HEX) + '&scope=' + encodeURIComponent(OAUTH_SCOPES);
  return httpsReq('POST', 'https://accounts.spotify.com/oauth2/device/authorize', {
    'Content-Type': 'application/x-www-form-urlencoded'
  }, Buffer.from(form, 'utf8'), 12000).then(function (r) {
    if (r.status !== 200) throw new Error('device_auth HTTP ' + r.status);
    return JSON.parse(r.body.toString('utf8'));
  });
}

function pollDeviceToken(deviceCode) {
  var form = 'client_id=' + encodeURIComponent(CLIENT_ID_HEX) +
    '&device_code=' + encodeURIComponent(deviceCode) +
    '&grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:device_code');
  return httpsReq('POST', 'https://accounts.spotify.com/api/token', {
    'Content-Type': 'application/x-www-form-urlencoded'
  }, Buffer.from(form, 'utf8'), 12000).then(function (r) {
    var j = {};
    try { j = JSON.parse(r.body.toString('utf8')); } catch (e) {}
    if (r.status === 200 && j.access_token) return { ok: true, accessToken: j.access_token };
    return { ok: false, error: j.error || ('http_' + r.status) };
  });
}

// MARK: - Dealer RFC 6455 WSS Client (Zero external deps)
function DealerClient(addr, getAccessToken) {
  EventEmitter.call(this);
  this.addr = addr;
  this.getAccessToken = getAccessToken;
  this.sock = null;
  this.buf = Buffer.alloc(0);
  this.pingTimer = 0;
  this.closed = false;
  this.connectionId = '';
}
DealerClient.prototype = Object.create(EventEmitter.prototype);

DealerClient.prototype._sendFrame = function (opcode, payload) {
  if (!this.sock || this.closed) return;
  var p = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload || ''), 'utf8');
  var mask = crypto.randomBytes(4);
  var hdr;
  if (p.length < 126) {
    hdr = Buffer.alloc(2);
    hdr[0] = 0x80 | (opcode & 0x0f);
    hdr[1] = 0x80 | p.length;
  } else if (p.length < 65536) {
    hdr = Buffer.alloc(4);
    hdr[0] = 0x80 | (opcode & 0x0f);
    hdr[1] = 0x80 | 126;
    hdr.writeUInt16BE(p.length, 2);
  } else {
    hdr = Buffer.alloc(10);
    hdr[0] = 0x80 | (opcode & 0x0f);
    hdr[1] = 0x80 | 127;
    hdr.writeUInt32BE(0, 2);
    hdr.writeUInt32BE(p.length, 6);
  }
  var masked = Buffer.alloc(p.length);
  for (var i = 0; i < p.length; i++) masked[i] = p[i] ^ mask[i & 3];
  this.sock.write(Buffer.concat([hdr, mask, masked]));
};

DealerClient.prototype.sendReply = function (key, success) {
  this._sendFrame(0x1, JSON.stringify({ type: 'reply', key: key, payload: { success: !!success } }));
};

DealerClient.prototype.connect = function () {
  var self = this;
  return this.getAccessToken(false).then(function (token) {
    return new Promise(function (resolve, reject) {
      var parts = self.addr.split(':');
      var host = parts[0];
      var port = parseInt(parts[1] || '443', 10);
      var sock = tls.connect({ host: host, port: port, servername: host, family: 4 });
      self.sock = sock;
      var handshakeDone = false;
      var rawHdr = Buffer.alloc(0);
      var wsKey = crypto.randomBytes(16).toString('base64');
      var t = setTimeout(function () { sock.destroy(new Error('Dealer WS timeout')); }, 15000);

      sock.once('secureConnect', function () {
        var req = 'GET /?access_token=' + encodeURIComponent(token) + ' HTTP/1.1\r\n' +
          'Host: ' + host + '\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          'Sec-WebSocket-Key: ' + wsKey + '\r\n' +
          'Sec-WebSocket-Version: 13\r\n' +
          'User-Agent: ' + USER_AGENT + '\r\n\r\n';
        sock.write(req);
      });

      sock.on('data', function (chunk) {
        if (!handshakeDone) {
          rawHdr = Buffer.concat([rawHdr, chunk]);
          var sep = rawHdr.indexOf('\r\n\r\n');
          if (sep < 0) return;
          var headStr = rawHdr.slice(0, sep).toString('ascii');
          if (headStr.indexOf('101 ') < 0) {
            clearTimeout(t);
            sock.destroy();
            return reject(new Error('Dealer WS rejected: ' + headStr.split('\r\n')[0]));
          }
          handshakeDone = true;
          clearTimeout(t);
          self.buf = rawHdr.slice(sep + 4);
          rawHdr = null;
          self.pingTimer = setInterval(function () {
            try { self._sendFrame(0x1, '{"type":"ping"}'); } catch (e) {}
          }, 15000);
          self._parseFrames();
          resolve();
          return;
        }
        self.buf = self.buf.length ? Buffer.concat([self.buf, chunk]) : chunk;
        if (self.buf.length > 4 * 1024 * 1024) {
          sock.destroy(new Error('Dealer WS buffer overflow'));
          return;
        }
        self._parseFrames();
      });

      sock.on('error', function (err) {
        clearTimeout(t);
        if (!handshakeDone) reject(err);
        else if (!self.closed) { self.close(); self.emit('disconnect', err); }
      });
      sock.on('close', function () {
        clearTimeout(t);
        if (!handshakeDone) reject(new Error('Dealer WS closed before handshake'));
        else if (!self.closed) { self.close(); self.emit('disconnect', new Error('Dealer WS closed')); }
      });
    });
  });
};

DealerClient.prototype._parseFrames = function () {
  var b = this.buf;
  while (b.length >= 2) {
    var fin = (b[0] & 0x80) !== 0;
    var op = b[0] & 0x0f;
    var masked = (b[1] & 0x80) !== 0;
    var ln = b[1] & 0x7f;
    var off = 2;
    if (ln === 126) {
      if (b.length < 4) break;
      ln = b.readUInt16BE(2);
      off = 4;
    } else if (ln === 127) {
      if (b.length < 10) break;
      ln = b.readUInt32BE(2) * 0x100000000 + b.readUInt32BE(6);
      off = 10;
    }
    var maskLen = masked ? 4 : 0;
    if (b.length < off + maskLen + ln) break;
    var payload = b.slice(off + maskLen, off + maskLen + ln);
    if (masked) {
      var mask = b.slice(off, off + 4);
      payload = Buffer.from(payload);
      for (var i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    }
    b = b.slice(off + maskLen + ln);
    if (op === 0x9) {
      this._sendFrame(0xa, payload);
    } else if (op === 0x8) {
      this.close();
      this.emit('disconnect', new Error('Dealer server closed WS'));
      break;
    } else if (op === 0x1 || op === 0x0) {
      if (!this._frag) this._frag = [];
      this._frag.push(payload);
      if (fin) {
        var full = Buffer.concat(this._frag).toString('utf8');
        this._frag = null;
        this._handleJson(full);
      }
    }
  }
  this.buf = b;
};

DealerClient.prototype._handleJson = function (txt) {
  var msg;
  try { msg = JSON.parse(txt); } catch (e) { return; }
  if (msg.type === 'pong') return;
  if (msg.type === 'message') {
    var uri = msg.uri || '';
    var headers = msg.headers || {};
    if (uri.indexOf('hm://pusher/v1/connections/') === 0) {
      var cid = headers['Spotify-Connection-Id'] || headers['spotify-connection-id'] || '';
      if (cid) {
        this.connectionId = cid;
        this.emit('connection_id', cid);
      }
      return;
    }
    var payload = Buffer.alloc(0);
    if (Array.isArray(msg.payloads) && msg.payloads.length > 0 && typeof msg.payloads[0] === 'string') {
      payload = Buffer.from(msg.payloads[0], 'base64');
      if (headers['Transfer-Encoding'] === 'gzip') {
        try { payload = zlib.gunzipSync(payload); } catch (e) {}
      }
    }
    this.emit('message', { uri: uri, headers: headers, payload: payload });
  } else if (msg.type === 'request') {
    var rHeaders = msg.headers || {};
    var comp = msg.payload && msg.payload.compressed ? Buffer.from(msg.payload.compressed, 'base64') : Buffer.alloc(0);
    if (rHeaders['Transfer-Encoding'] === 'gzip' && comp.length) {
      try { comp = zlib.gunzipSync(comp); } catch (e) {}
    }
    var parsed = null;
    try { parsed = JSON.parse(comp.toString('utf8')); } catch (e) {}
    if (parsed) {
      this.emit('request', {
        key: msg.key,
        messageIdent: msg.message_ident || '',
        payload: parsed
      });
    }
  }
};

DealerClient.prototype.close = function () {
  this.closed = true;
  clearInterval(this.pingTimer);
  this.pingTimer = 0;
  try { if (this.sock) this.sock.destroy(); } catch (e) {}
  this.sock = null;
};

// MARK: - Spclient REST/Protobuf Helper
function Spclient(addr, deviceId, clientToken, getAccessToken) {
  this.baseUrl = 'https://' + addr;
  this.deviceId = deviceId;
  this.clientToken = clientToken;
  this.getAccessToken = getAccessToken;
}

Spclient.prototype.req = function (method, path, extraHeaders, bodyBuf) {
  var self = this;
  function attempt(forceToken) {
    return self.getAccessToken(forceToken).then(function (tok) {
      var hdrs = Object.assign({
        'Authorization': 'Bearer ' + tok,
        'Client-Token': self.clientToken
      }, extraHeaders || {});
      if (bodyBuf && !hdrs['Content-Type']) hdrs['Content-Type'] = 'application/x-protobuf';
      return httpsReq(method, self.baseUrl + path, hdrs, bodyBuf, 15000).then(function (r) {
        if (r.status === 401 && !forceToken) return attempt(true);
        return r;
      });
    });
  }
  return attempt(false);
};

Spclient.prototype.putConnectState = function (spotConnId, bodyBuf) {
  return this.req('PUT', '/connect-state/v1/devices/' + encodeURIComponent(this.deviceId), {
    'X-Spotify-Connection-Id': spotConnId,
    'Content-Type': 'application/x-protobuf'
  }, bodyBuf);
};

Spclient.prototype.putInactive = function (spotConnId) {
  return this.req('PUT', '/connect-state/v1/devices/' + encodeURIComponent(this.deviceId) + '/inactive?notify=false', {
    'X-Spotify-Connection-Id': spotConnId
  }, null);
};

Spclient.prototype.getTrackOrEpisodeMetadata = function (parsedUri) {
  var extKind = parsedUri.type === 'episode' ? 12 : 10; // EPISODE_V4=12, TRACK_V4=10
  var q = pb.fVarint(1, extKind);
  var er = Buffer.concat([pb.fString(1, parsedUri.uri), pb.fBytesAlways(2, q)]);
  var reqBody = pb.fBytesAlways(2, er);
  return this.req('POST', '/extended-metadata/v0/extended-metadata', {
    'Accept': 'application/x-protobuf',
    'Content-Type': 'application/x-protobuf'
  }, reqBody).then(function (r) {
    if (r.status !== 200) throw new Error('extended-metadata HTTP ' + r.status);
    var respF = pb.decodeFields(r.body);
    var arrs = pb.all(respF, 2);
    for (var i = 0; i < arrs.length; i++) {
      var af = pb.decodeFields(arrs[i].v);
      if (pb.getNum(af, 2, 0) !== extKind) continue;
      var datas = pb.all(af, 3);
      for (var j = 0; j < datas.length; j++) {
        var df = pb.decodeFields(datas[j].v);
        var hdr = pb.getBytes(df, 1);
        var sc = hdr ? pb.getNum(pb.decodeFields(hdr), 1, 200) : 200;
        if (sc !== 200) throw new Error('metadata item HTTP ' + sc);
        var anyBuf = pb.getBytes(df, 3);
        if (!anyBuf) continue;
        var anyF = pb.decodeFields(anyBuf);
        var valBuf = pb.getBytes(anyF, 2); // google.protobuf.Any.value
        if (valBuf) return parseMediaMetadata(parsedUri.type, valBuf);
      }
    }
    throw new Error('metadata not found for ' + parsedUri.uri);
  });
};

function parseMediaMetadata(type, buf) {
  var f = pb.decodeFields(buf);
  var gid = pb.getBytes(f, 1);
  var name = pb.getStr(f, 2, '');
  var durationMs = pb.getSInt32(f, 7, 0);
  var files = [];
  var fileFields = pb.all(f, 12);
  for (var i = 0; i < fileFields.length; i++) {
    var ff = pb.decodeFields(fileFields[i].v);
    var fid = pb.getBytes(ff, 1);
    var fmt = pb.getNum(ff, 2, 0);
    if (fid && fid.length) files.push({ fileId: fid, format: fmt });
  }
  var artists = [];
  var artistUri = '';
  var albumName = '';
  var albumUri = '';
  var coverHex = '';

  if (type === 'track') {
    var albBuf = pb.getBytes(f, 3);
    if (albBuf) {
      var af = pb.decodeFields(albBuf);
      albumName = pb.getStr(af, 2, '');
      var agid = pb.getBytes(af, 1);
      if (agid && agid.length === 16) albumUri = 'spotify:album:' + hexToBase62(agid.toString('hex'));
      var cg = pb.getBytes(af, 17);
      var imgs = cg ? pb.all(pb.decodeFields(cg), 1) : pb.all(af, 9);
      for (var k = 0; k < imgs.length; k++) {
        var imf = pb.decodeFields(imgs[k].v);
        var imId = pb.getBytes(imf, 1);
        var sz = pb.getNum(imf, 2, 0);
        if (imId && (!coverHex || sz === 2)) coverHex = imId.toString('hex');
      }
    }
    var artList = pb.all(f, 4);
    for (var a = 0; a < artList.length; a++) {
      var artf = pb.decodeFields(artList[a].v);
      var an = pb.getStr(artf, 2, '');
      if (an) artists.push(an);
      if (!artistUri) {
        var artGid = pb.getBytes(artf, 1);
        if (artGid && artGid.length === 16) artistUri = 'spotify:artist:' + hexToBase62(artGid.toString('hex'));
      }
    }
    // Check alternative tracks if no files directly
    if (!files.length) {
      var alts = pb.all(f, 13);
      for (var t = 0; t < alts.length && !files.length; t++) {
        var altf = pb.decodeFields(alts[t].v);
        var altFiles = pb.all(altf, 12);
        if (altFiles.length) {
          gid = pb.getBytes(altf, 1) || gid;
          for (var afi = 0; afi < altFiles.length; afi++) {
            var aff = pb.decodeFields(altFiles[afi].v);
            var afid = pb.getBytes(aff, 1);
            if (afid && afid.length) files.push({ fileId: afid, format: pb.getNum(aff, 2, 0) });
          }
        }
      }
    }
  } else {
    var shBuf = pb.getBytes(f, 71);
    if (shBuf) {
      var sf = pb.decodeFields(shBuf);
      albumName = pb.getStr(sf, 2, '');
      var sgid = pb.getBytes(sf, 1);
      if (sgid && sgid.length === 16) albumUri = 'spotify:show:' + hexToBase62(sgid.toString('hex'));
    }
    var ecg = pb.getBytes(f, 68);
    if (ecg) {
      var eimgs = pb.all(pb.decodeFields(ecg), 1);
      for (var ek = 0; ek < eimgs.length; ek++) {
        var eimf = pb.decodeFields(eimgs[ek].v);
        var eimId = pb.getBytes(eimf, 1);
        if (eimId) { coverHex = eimId.toString('hex'); break; }
      }
    }
  }
  return {
    type: type,
    gid: gid,
    name: name,
    durationMs: durationMs,
    artists: artists,
    artistUri: artistUri,
    albumName: albumName,
    albumUri: albumUri,
    coverHex: coverHex,
    coverUrl: coverHex ? ('https://i.scdn.co/image/' + coverHex) : '',
    files: files
  };
}

Spclient.prototype.resolveStorage = function (fileIdBuf, formatNum) {
  var path = '/storage-resolve/v2/files/audio/interactive/' + formatNum + '/' + fileIdBuf.toString('hex');
  return this.req('GET', path, { 'Accept': 'application/x-protobuf' }, null).then(function (r) {
    if (r.status !== 200) throw new Error('storage-resolve HTTP ' + r.status);
    var rf = pb.decodeFields(r.body);
    var urls = pb.all(rf, 2).map(function (x) { return x.v.toString('utf8'); });
    if (!urls.length) throw new Error('storage-resolve no CDN URLs (result=' + pb.getNum(rf, 1, -1) + ')');
    return urls[0];
  });
};

Spclient.prototype.resolveContext = function (uriOrHm) {
  var path;
  if (String(uriOrHm).indexOf('hm://') === 0) {
    path = '/' + String(uriOrHm).slice(5);
  } else {
    path = '/context-resolve/v1/' + uriOrHm;
  }
  return this.req('GET', path, { 'Accept': 'application/json' }, null).then(function (r) {
    if (r.status !== 200) throw new Error('context-resolve HTTP ' + r.status);
    return JSON.parse(r.body.toString('utf8'));
  });
};

// MARK: - AES-128-CTR Decryptor at arbitrary byte offset
function makeAudioDecipherAt(aesKey, bytePos) {
  var block = BigInt(Math.floor(bytePos / 16));
  var off = bytePos % 16;
  var iv = Buffer.from(AUDIO_BASE_IV);
  var ctr = iv.readBigUInt64BE(8) + block;
  iv.writeBigUInt64BE(BigInt.asUintN(64, ctr), 8);
  var dec = crypto.createDecipheriv('aes-128-ctr', aesKey, iv);
  if (off > 0) dec.update(Buffer.alloc(off));
  return dec;
}

module.exports = {
  CLIENT_ID_HEX: CLIENT_ID_HEX,
  USER_AGENT: USER_AGENT,
  base62ToHex: base62ToHex,
  hexToBase62: hexToBase62,
  parseSpotifyUri: parseSpotifyUri,
  httpsReq: httpsReq,
  resolveEndpoints: resolveEndpoints,
  Accesspoint: Accesspoint,
  retrieveClientToken: retrieveClientToken,
  login5Auth: login5Auth,
  startDeviceAuth: startDeviceAuth,
  pollDeviceToken: pollDeviceToken,
  DealerClient: DealerClient,
  Spclient: Spclient,
  makeAudioDecipherAt: makeAudioDecipherAt
};
