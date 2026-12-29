'use strict';
// Free My TV v4.0 — Unified 100% On-TV Tizen Web Service (Node.js v16.17.1)
// - Loopback-only HTTP server on 127.0.0.1:8765 (ZERO LAN/Internet ports open!)
// - Strict Host + Origin + X-FMTV-Client CSRF guards
// - Streaming media storage in /opt/usr/home/owner/apps_rw/FreeMyTVio/data/standby-photos/
// - Pure Node.js Spotify Connect Speaker (TV audio only, zero PC, zero native Spotify app)
// - On-TV Samsung Remote Control (127.0.0.1:8001 / tls://127.0.0.1:8002)
// - Ephemeral AES-256-GCM Encrypted Customization Bridge (closed by default; open only on QR)

var crypto = require('crypto');
var fs = require('fs');
var http = require('http');
var os = require('os');
var path = require('path');
var tls = require('tls');
var urlMod = require('url');
var SpotifySpeaker = require('./spotify-speaker');
var RemoteBridge = require('./bridge');

var PORT = parseInt(process.env.FMTV_PORT || '8765', 10);
var MAX_JSON_BODY = 256 * 1024;
var MAX_TVPREFS_BYTES = 64 * 1024;
var MAX_RAW_UPLOAD = 85 * 1024 * 1024;
var SAFE_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

var ALLOWED_EXT = {
  '.jpg': ['image/jpeg', 'image'],
  '.jpeg': ['image/jpeg', 'image'],
  '.png': ['image/png', 'image'],
  '.webp': ['image/webp', 'image'],
  '.gif': ['image/gif', 'gif'],
  '.mp4': ['video/mp4', 'video'],
  '.webm': ['video/webm', 'video'],
  '.m4v': ['video/mp4', 'video']
};
var MIME_TO_EXT = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/webm': '.webm'
};

var DEFAULT_SETTINGS = {
  homeMode: 'standby',
  wallpaperPin: '',
  wallpaperFit: 'cover',
  wallpaperVeil: 40,
  wallpaperBlur: 0,
  wallpaperIntervalSec: 30,
  mode: 'custom',
  intervalSec: 15,
  mediaDurationSec: 180,
  idleMin: 3,
  ecoMin: 10,
  powerOffMin: 20,
  saverBrightness: 100,
  spotifyTvAudio: true,
  spotifyDeviceName: 'Minha TV',
  fitMode: 'contain',
  showClock: true,
  clockStyle: 'glass',
  clockFont: 'modern',
  clockBold: false,
  clockSize: 'medium',
  clockPos: 'bl',
  clockColor: '#FFFFFF',
  clockStroke: 0,
  clockStrokeColor: '#000000',
  clockShadow: 'soft',
  clockOpacity: 100,
  clockSeconds: false,
  clockDate: true,
  clockDateSize: 'medium',
  clockDateWeight: 700,
  hcFollowStandby: false,
  hcShow: true,
  hcStyle: 'none',
  hcFont: 'modern',
  hcBold: false,
  hcSize: 'medium',
  hcPos: 'ml',
  hcColor: 'auto',
  hcStroke: 0,
  hcStrokeColor: '#000000',
  hcShadow: 'soft',
  hcOpacity: 100,
  hcSeconds: false,
  hcDate: true,
  hcDateSize: 'medium',
  hcDateWeight: 700
};

var LEGACY_COLORS = {
  white: '#FFFFFF',
  warm: '#FFE08A',
  ice: '#9FD8FF',
  mint: '#7CF5C8'
};

function normHex(val, fallback) {
  if (typeof val !== 'string') return fallback;
  var v = val.trim();
  if (LEGACY_COLORS[v.toLowerCase()]) return LEGACY_COLORS[v.toLowerCase()];
  return /^#[0-9a-fA-F]{6}$/.test(v) ? v.toUpperCase() : fallback;
}

function resolveDataDir() {
  if (process.env.FMTV_DATA_DIR) return process.env.FMTV_DATA_DIR;
  var candidates = [
    '/opt/usr/home/owner/apps_rw/FreeMyTVio/data',
    '/home/owner/share/FreeMyTVio',
    path.join(os.tmpdir(), 'fmtv-data')
  ];
  for (var i = 0; i < candidates.length; i++) {
    try {
      fs.mkdirSync(candidates[i], { recursive: true });
      var probe = path.join(candidates[i], '.wtest');
      fs.writeFileSync(probe, '1');
      fs.unlinkSync(probe);
      return candidates[i];
    } catch (e) {}
  }
  return candidates[2];
}

function detectSelfLanIp() {
  try {
    var ifs = os.networkInterfaces();
    var keys = Object.keys(ifs);
    for (var i = 0; i < keys.length; i++) {
      var list = ifs[keys[i]] || [];
      for (var j = 0; j < list.length; j++) {
        var a = list[j];
        if (a && a.family === 'IPv4' && !a.internal && a.address) return a.address;
      }
    }
  } catch (e) {}
  return '127.0.0.1';
}

// Read ONLY first 64 KB to get image dimensions — safe for 832 MB RAM TV!
function probeImageDims(filePath) {
  var fd = -1;
  try {
    fd = fs.openSync(filePath, 'r');
    var b = Buffer.alloc(65536);
    var n = fs.readSync(fd, b, 0, b.length, 0);
    fs.closeSync(fd);
    fd = -1;
    if (n < 24) return [0, 0];
    b = b.slice(0, n);
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
      return [b.readUInt32BE(16), b.readUInt32BE(20)];
    }
    var g = b.slice(0, 6).toString('ascii');
    if (g === 'GIF87a' || g === 'GIF89a') {
      return [b.readUInt16LE(6), b.readUInt16LE(8)];
    }
    if (b[0] === 0xff && b[1] === 0xd8) {
      var i = 2;
      while (i < n - 9) {
        if (b[i] !== 0xff) break;
        while (i < n && b[i] === 0xff) i++;
        if (i >= n) break;
        var m = b[i++];
        if (m === 0xd8 || m === 0xd9 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) continue;
        if (i + 2 > n) break;
        var ln = b.readUInt16BE(i);
        if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
          if (i + 7 <= n) return [b.readUInt16BE(i + 5), b.readUInt16BE(i + 3)];
        }
        i += ln;
      }
    }
    if (b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP') {
      var ck = b.slice(12, 16).toString('ascii');
      if (ck === 'VP8X' && n >= 30) {
        return [1 + (b[24] | (b[25] << 8) | (b[26] << 16)), 1 + (b[27] | (b[28] << 8) | (b[29] << 16))];
      }
      if (ck === 'VP8 ' && n >= 30) {
        return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
      }
      if (ck === 'VP8L' && n >= 25) {
        var bits = b.readUInt32LE(21);
        return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
      }
    }
  } catch (e) {
    if (fd >= 0) try { fs.closeSync(fd); } catch (e2) {}
  }
  return [0, 0];
}

// Validate media magic bytes so non-media files (HTML/JS/EXE) can NEVER be uploaded
function validateMagicBytes(headBuf, ext) {
  if (!headBuf || headBuf.length < 12) return false;
  if (ext === '.jpg' || ext === '.jpeg') return headBuf[0] === 0xff && headBuf[1] === 0xd8;
  if (ext === '.png') return headBuf[0] === 0x89 && headBuf[1] === 0x50 && headBuf[2] === 0x4e && headBuf[3] === 0x47;
  if (ext === '.gif') {
    var s = headBuf.slice(0, 6).toString('ascii');
    return s === 'GIF87a' || s === 'GIF89a';
  }
  if (ext === '.webp') {
    return headBuf.slice(0, 4).toString('ascii') === 'RIFF' && headBuf.slice(8, 12).toString('ascii') === 'WEBP';
  }
  if (ext === '.mp4' || ext === '.m4v') {
    return headBuf.slice(4, 8).toString('ascii') === 'ftyp';
  }
  if (ext === '.webm') {
    return headBuf[0] === 0x1a && headBuf[1] === 0x45 && headBuf[2] === 0xdf && headBuf[3] === 0xa3;
  }
  return false;
}

function sanitizeSettings(cur, patch) {
  var st = Object.assign({}, DEFAULT_SETTINGS, cur || {});
  if (!patch || typeof patch !== 'object') return st;
  if (/^(standby|picks|both)$/.test(patch.homeMode)) st.homeMode = patch.homeMode;
  if (typeof patch.wallpaperPin === 'string' && patch.wallpaperPin.length <= 40) st.wallpaperPin = patch.wallpaperPin.trim();
  if (/^(cover|contain)$/.test(patch.wallpaperFit)) st.wallpaperFit = patch.wallpaperFit;
  if (typeof patch.wallpaperVeil === 'number' && patch.wallpaperVeil >= 0 && patch.wallpaperVeil <= 90) st.wallpaperVeil = Math.round(patch.wallpaperVeil);
  if (typeof patch.wallpaperBlur === 'number' && patch.wallpaperBlur >= 0 && patch.wallpaperBlur <= 40) st.wallpaperBlur = Math.round(patch.wallpaperBlur);
  if (typeof patch.wallpaperIntervalSec === 'number' && patch.wallpaperIntervalSec >= 5 && patch.wallpaperIntervalSec <= 3600) st.wallpaperIntervalSec = Math.round(patch.wallpaperIntervalSec);
  if (/^(custom|picks|clock)$/.test(patch.mode)) st.mode = patch.mode;
  if (/^(contain|cover)$/.test(patch.fitMode)) st.fitMode = patch.fitMode;
  if (typeof patch.idleMin === 'number' && patch.idleMin >= 0 && patch.idleMin <= 120) st.idleMin = Math.round(patch.idleMin);
  if (typeof patch.intervalSec === 'number' && patch.intervalSec >= 4 && patch.intervalSec <= 600) st.intervalSec = Math.round(patch.intervalSec);
  if (typeof patch.mediaDurationSec === 'number' && patch.mediaDurationSec >= 0 && patch.mediaDurationSec <= 3600) st.mediaDurationSec = Math.round(patch.mediaDurationSec);
  if (typeof patch.ecoMin === 'number' && patch.ecoMin >= 0 && patch.ecoMin <= 180) st.ecoMin = Math.round(patch.ecoMin);
  if (typeof patch.powerOffMin === 'number' && patch.powerOffMin >= 0 && patch.powerOffMin <= 360) st.powerOffMin = Math.round(patch.powerOffMin);
  if (typeof patch.saverBrightness === 'number' && patch.saverBrightness >= -80 && patch.saverBrightness <= 100) st.saverBrightness = Math.round(patch.saverBrightness);
  if (typeof patch.showClock === 'boolean') st.showClock = patch.showClock;
  if (/^(glass|dark|none|outline|pill|neon)$/.test(patch.clockStyle)) st.clockStyle = patch.clockStyle;
  if (/^(modern|serif|mono|bold|thin|round)$/.test(patch.clockFont)) st.clockFont = patch.clockFont;
  if (typeof patch.clockBold === 'boolean') st.clockBold = patch.clockBold;
  if (/^(xxs|xs|small|medium|ml|large|xlarge|xxl)$/.test(patch.clockSize)) st.clockSize = patch.clockSize;
  if (/^(bl|br|cl|cr|tl|tr|center)$/.test(patch.clockPos)) st.clockPos = patch.clockPos;
  if (patch.clockColor !== undefined) st.clockColor = normHex(patch.clockColor, st.clockColor);
  if (typeof patch.clockStroke === 'number' && patch.clockStroke >= 0 && patch.clockStroke <= 10) st.clockStroke = Math.round(patch.clockStroke);
  if (patch.clockStrokeColor !== undefined) st.clockStrokeColor = normHex(patch.clockStrokeColor, st.clockStrokeColor);
  if (/^(none|soft|strong|glow)$/.test(patch.clockShadow)) st.clockShadow = patch.clockShadow;
  if (typeof patch.clockOpacity === 'number' && patch.clockOpacity >= 20 && patch.clockOpacity <= 100) st.clockOpacity = Math.round(patch.clockOpacity);
  if (typeof patch.clockSeconds === 'boolean') st.clockSeconds = patch.clockSeconds;
  if (typeof patch.clockDate === 'boolean') st.clockDate = patch.clockDate;
  if (/^(xxs|xs|small|medium|ml|large|xlarge|xxl)$/.test(patch.clockDateSize)) st.clockDateSize = patch.clockDateSize;
  if (typeof patch.clockDateWeight === 'number' && [300, 500, 600, 700, 800].indexOf(patch.clockDateWeight) >= 0) st.clockDateWeight = patch.clockDateWeight;
  if (typeof patch.hcFollowStandby === 'boolean') st.hcFollowStandby = patch.hcFollowStandby;
  if (typeof patch.hcShow === 'boolean') st.hcShow = patch.hcShow;
  if (/^(none|glass|dark|outline|pill|neon)$/.test(patch.hcStyle)) st.hcStyle = patch.hcStyle;
  if (/^(modern|serif|mono|bold|thin|round)$/.test(patch.hcFont)) st.hcFont = patch.hcFont;
  if (typeof patch.hcBold === 'boolean') st.hcBold = patch.hcBold;
  if (/^(xxs|xs|small|medium|ml|large|xlarge|xxl)$/.test(patch.hcSize)) st.hcSize = patch.hcSize;
  if (/^(tl|tc|ml|mr|cl|center|cr|bl|br)$/.test(patch.hcPos)) st.hcPos = patch.hcPos;
  if (patch.hcColor !== undefined) st.hcColor = patch.hcColor === 'auto' ? 'auto' : normHex(patch.hcColor, st.hcColor);
  if (typeof patch.hcStroke === 'number' && patch.hcStroke >= 0 && patch.hcStroke <= 10) st.hcStroke = Math.round(patch.hcStroke);
  if (patch.hcStrokeColor !== undefined) st.hcStrokeColor = normHex(patch.hcStrokeColor, st.hcStrokeColor);
  if (/^(none|soft|strong|glow)$/.test(patch.hcShadow)) st.hcShadow = patch.hcShadow;
  if (typeof patch.hcOpacity === 'number' && patch.hcOpacity >= 20 && patch.hcOpacity <= 100) st.hcOpacity = Math.round(patch.hcOpacity);
  if (typeof patch.hcSeconds === 'boolean') st.hcSeconds = patch.hcSeconds;
  if (typeof patch.hcDate === 'boolean') st.hcDate = patch.hcDate;
  if (/^(xxs|xs|small|medium|ml|large|xlarge|xxl)$/.test(patch.hcDateSize)) st.hcDateSize = patch.hcDateSize;
  if (typeof patch.hcDateWeight === 'number' && [300, 500, 600, 700, 800].indexOf(patch.hcDateWeight) >= 0) st.hcDateWeight = patch.hcDateWeight;
  st.spotifyTvAudio = true;
  return st;
}

// MARK: - On-TV Local Samsung Remote Control (127.0.0.1:8001 / tls://127.0.0.1:8002)
function localHttpJson(method, host, port, reqPath, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var req = http.request({ method: method, hostname: host, port: port, path: reqPath, family: 4 }, function (res) {
      var chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        var txt = Buffer.concat(chunks).toString('utf8');
        var j = null;
        try { j = JSON.parse(txt); } catch (e) {}
        resolve({ status: res.statusCode || 0, json: j, text: txt });
      });
    });
    req.setTimeout(timeoutMs || 3000, function () { req.destroy(new Error('local HTTP timeout')); });
    req.on('error', reject);
    req.end();
  });
}

var lastRemoteDiag = [];

function samsungLocalRemote(host, token, keyCode, timeoutMs) {
  // ONLY allows loopback or self LAN IP — Samsung local remote API uses self-signed cert on 8002
  return new Promise(function (resolve) {
    var nameB64 = Buffer.from('Free My TV').toString('base64');
    var wsPath = '/api/v2/channels/samsung.remote.control?name=' + nameB64;
    if (token) wsPath += '&token=' + encodeURIComponent(token);

    var diag = { host: host, hasToken: !!token, key: keyCode || '', status: '', events: [], err: '', at: Date.now() };
    var sock = tls.connect({ host: host, port: 8002, rejectUnauthorized: false, family: 4 });
    var done = false;
    var hs = false;
    var buf = Buffer.alloc(0);
    var wsKey = crypto.randomBytes(16).toString('base64');
    var timer = setTimeout(function () { finish({ ok: false, error: 'timeout' }); }, timeoutMs || 8000);

    function finish(res) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      diag.err = res.error || '';
      diag.ok = !!res.ok;
      lastRemoteDiag.push(diag);
      if (lastRemoteDiag.length > 10) lastRemoteDiag.shift();
      try { sock.destroy(); } catch (e) {}
      resolve(res);
    }

    function sendFrame(opcode, dataBuf) {
      var p = Buffer.isBuffer(dataBuf) ? dataBuf : Buffer.from(String(dataBuf || ''), 'utf8');
      var mask = crypto.randomBytes(4);
      var hdr;
      if (p.length < 126) {
        hdr = Buffer.from([0x80 | (opcode & 0x0f), 0x80 | p.length]);
      } else {
        hdr = Buffer.alloc(4);
        hdr[0] = 0x80 | (opcode & 0x0f); hdr[1] = 0x80 | 126; hdr.writeUInt16BE(p.length, 2);
      }
      var masked = Buffer.alloc(p.length);
      for (var i = 0; i < p.length; i++) masked[i] = p[i] ^ mask[i & 3];
      sock.write(Buffer.concat([hdr, mask, masked]));
    }

    sock.once('secureConnect', function () {
      sock.write('GET ' + wsPath + ' HTTP/1.1\r\nHost: ' + host + ':8002\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ' + wsKey + '\r\nSec-WebSocket-Version: 13\r\n\r\n');
    });

    sock.on('data', function (chunk) {
      buf = Buffer.concat([buf, chunk]);
      if (!hs) {
        var sep = buf.indexOf('\r\n\r\n');
        if (sep < 0) return;
        diag.status = buf.slice(0, sep).toString('ascii').split('\r\n')[0];
        if (diag.status.indexOf('101 ') < 0) return finish({ ok: false, error: 'ws rejected' });
        hs = true;
        buf = buf.slice(sep + 4);
      }
      while (buf.length >= 2) {
        var op = buf[0] & 0x0f;
        var ln = buf[1] & 0x7f;
        var off = 2;
        if (ln === 126) { if (buf.length < 4) break; ln = buf.readUInt16BE(2); off = 4; }
        else if (ln === 127) { if (buf.length < 10) break; ln = buf.readUInt32BE(6); off = 10; }
        if (buf.length < off + ln) break;
        var rawPl = buf.slice(off, off + ln);
        buf = buf.slice(off + ln);
        if (op === 0x9) { try { sendFrame(0xa, rawPl); } catch (e) {} continue; }
        if (op === 0x8) { finish({ ok: false, error: 'closed' }); return; }
        if (op !== 0x1) continue;
        try {
          var m = JSON.parse(rawPl.toString('utf8'));
          if (m && m.event) diag.events.push(m.event);
          if (m.event === 'ms.channel.connect') {
            var newTok = (m.data && m.data.token) ? String(m.data.token) : (token || '');
            if (keyCode) {
              sendFrame(0x1, JSON.stringify({
                method: 'ms.remote.control',
                params: { Cmd: 'Click', DataOfCmd: keyCode, Option: 'false', TypeOfRemote: 'SendRemoteKey' }
              }));
              setTimeout(function () {
                try { sendFrame(0x8, Buffer.alloc(0)); } catch (e) {}
                finish({ ok: true, token: newTok });
              }, 450);
            } else {
              try { sendFrame(0x8, Buffer.alloc(0)); } catch (e) {}
              finish({ ok: true, token: newTok });
            }
          } else if (m.event === 'ms.channel.unauthorized') {
            finish({ ok: false, error: 'unauthorized' });
          } else if (m.event === 'ms.channel.timeOut') {
            finish({ ok: false, error: 'timeout' });
          }
        } catch (e) {}
      }
    });
    sock.on('error', function (e) { finish({ ok: false, error: e.message }); });
    sock.on('close', function () { finish({ ok: false, error: 'closed' }); });
  });
}

function closeNativeSpotifyLocal() {
  var hosts = ['127.0.0.1'];
  var lan = detectSelfLanIp();
  if (lan && lan !== '127.0.0.1') hosts.push(lan);
  hosts.forEach(function (h) {
    localHttpJson('DELETE', h, 8001, '/api/v2/applications/3201606009684', 1500).catch(function () {});
  });
}

// MARK: - Main Service Instance
var started = false;
var server = null;
var speaker = null;
var bridge = null;
var sseClients = [];
var uiGoneTimer = 0;
var lastPowerAt = 0;
var pendingUploads = Object.create(null);

function startService() {
  if (started) return;
  started = true;

  var dataDir = resolveDataDir();
  var photosDir = path.join(dataDir, 'standby-photos');
  var indexFile = path.join(photosDir, 'index.json');
  var secretsFile = path.join(dataDir, '.secrets.json');
  fs.mkdirSync(photosDir, { recursive: true });

  function loadSecrets() {
    try {
      if (fs.existsSync(secretsFile)) return JSON.parse(fs.readFileSync(secretsFile, 'utf8')) || {};
    } catch (e) {}
    return {};
  }
  function saveSecrets(obj) {
    var tmp = secretsFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, secretsFile);
    try { fs.chmodSync(secretsFile, 0o600); } catch (e) {}
  }

  function saveState(st) {
    var tmp = indexFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(st, null, 2), 'utf8');
    fs.renameSync(tmp, indexFile);
  }

  function loadState() {
    var st = {
      version: 1,
      photos: [],
      settings: Object.assign({}, DEFAULT_SETTINGS),
      tvPrefs: {},
      triggerStandbyAt: 0
    };
    try {
      if (fs.existsSync(indexFile)) {
        var raw = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
        if (raw && typeof raw === 'object') {
          st.version = parseInt(raw.version, 10) || 1;
          st.photos = Array.isArray(raw.photos) ? raw.photos : [];
          st.settings = sanitizeSettings(DEFAULT_SETTINGS, raw.settings);
          st.tvPrefs = (raw.tvPrefs && typeof raw.tvPrefs === 'object') ? raw.tvPrefs : {};
          st.triggerStandbyAt = parseInt(raw.triggerStandbyAt, 10) || 0;
        }
      }
    } catch (e) {}

    var changed = false;
    var kept = [];
    var known = Object.create(null);
    for (var i = 0; i < st.photos.length; i++) {
      var p = st.photos[i];
      var fn = p && typeof p.filename === 'string' ? path.basename(p.filename) : '';
      if (fn && known[fn]) { changed = true; continue; } // deduplicate any duplicate filename entry
      var fp = fn ? path.join(photosDir, fn) : '';
      if (fn && fs.existsSync(fp) && fs.statSync(fp).isFile()) {
        p.filename = fn;
        if (!p.kind) {
          var ext = path.extname(fn).toLowerCase();
          p.kind = ALLOWED_EXT[ext] ? ALLOWED_EXT[ext][1] : 'image';
          changed = true;
        }
        kept.push(p);
        known[fn] = true;
      } else {
        changed = true;
      }
    }
    st.photos = kept;
    if (st.settings.wallpaperPin && !st.photos.some(function (x) { return x.id === st.settings.wallpaperPin; })) {
      st.settings.wallpaperPin = '';
      changed = true;
    }

    // Auto-discover files pushed directly into standby-photos/
    try {
      var entries = fs.readdirSync(photosDir);
      for (var j = 0; j < entries.length; j++) {
        var name = entries[j];
        if (known[name]) continue;
        var ext2 = path.extname(name).toLowerCase();
        if (!ALLOWED_EXT[ext2]) continue;
        var full = path.join(photosDir, name);
        var stat = fs.statSync(full);
        if (!stat.isFile()) continue;
        var stem = path.basename(name, ext2).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || crypto.randomBytes(6).toString('hex');
        var pid = st.photos.some(function (x) { return x.id === stem; }) ? crypto.randomBytes(6).toString('hex') : stem;
        var meta = ALLOWED_EXT[ext2];
        var dims = meta[1] !== 'video' ? probeImageDims(full) : [0, 0];
        st.photos.push({
          id: pid,
          name: path.basename(name, ext2).slice(0, 60),
          filename: name,
          mime: meta[0],
          kind: meta[1],
          size: stat.size,
          width: dims[0],
          height: dims[1],
          addedAt: Math.round(stat.mtimeMs)
        });
        known[name] = true;
        changed = true;
      }
    } catch (e) {}

    if (changed) {
      st.version++;
      saveState(st);
    }
    return st;
  }

  function buildManifest() {
    var st = loadState();
    var sec = loadSecrets();
    var outPhotos = st.photos.map(function (p) {
      var w = p.width || 0;
      var h = p.height || 0;
      if ((!w || !h) && p.kind !== 'video') {
        var d = probeImageDims(path.join(photosDir, path.basename(p.filename)));
        w = d[0]; h = d[1];
      }
      return {
        id: p.id,
        name: p.name,
        mime: p.mime,
        kind: p.kind,
        size: p.size,
        width: w,
        height: h,
        addedAt: p.addedAt,
        url: '/media/' + encodeURIComponent(p.filename)
      };
    });
    return {
      version: st.version,
      onTv: true,
      photos: outPhotos,
      settings: st.settings,
      tvPrefs: st.tvPrefs,
      tvPaired: !!sec.tvToken,
      triggerStandbyAt: st.triggerStandbyAt,
      bridge: bridge ? bridge.getStatus() : { active: false }
    };
  }

  function addMediaFile(tmpPath, origName, mimeHint) {
    var mime = String(mimeHint || '').split(';')[0].trim().toLowerCase();
    var ext = MIME_TO_EXT[mime] || path.extname(origName || '').toLowerCase();
    if (!ALLOWED_EXT[ext]) {
      try { fs.unlinkSync(tmpPath); } catch (e) {}
      throw new Error('Formato não suportado');
    }
    var fd = fs.openSync(tmpPath, 'r');
    var head = Buffer.alloc(32);
    var n = fs.readSync(fd, head, 0, 32, 0);
    fs.closeSync(fd);
    if (!validateMagicBytes(head.slice(0, n), ext)) {
      try { fs.unlinkSync(tmpPath); } catch (e) {}
      throw new Error('Arquivo inválido (assinatura não corresponde a imagem/vídeo)');
    }
    var stat = fs.statSync(tmpPath);
    if (stat.size <= 0 || stat.size > MAX_RAW_UPLOAD) {
      try { fs.unlinkSync(tmpPath); } catch (e) {}
      throw new Error('Tamanho inválido');
    }
    var pid = crypto.randomBytes(6).toString('hex');
    var fn = pid + ext;
    var dest = path.join(photosDir, fn);
    var st = loadState(); // Load BEFORE moving into photosDir so auto-discover never duplicates!
    fs.renameSync(tmpPath, dest);
    var info = ALLOWED_EXT[ext];
    var dims = info[1] !== 'video' ? probeImageDims(dest) : [0, 0];
    var cleanName = String(origName || 'Midia').replace(/[\\/:"*?<>|]/g, '').trim().slice(0, 60) || 'Midia';
    var entry = {
      id: pid,
      name: cleanName,
      filename: fn,
      mime: info[0],
      kind: info[1],
      size: stat.size,
      width: dims[0],
      height: dims[1],
      addedAt: Date.now()
    };
    st.photos.push(entry);
    st.version++;
    saveState(st);
    broadcastSse({ type: 'manifest_changed', version: st.version });
    return entry;
  }

  function doPairTv() {
    var sec = loadSecrets();
    var lan = detectSelfLanIp();
    // Prefer TV's real wlan0 LAN IP first (Samsung 8002 binds remote control auth cleanly to LAN interface!)
    var hosts = [];
    if (lan && lan !== '127.0.0.1') hosts.push(lan);
    hosts.push('127.0.0.1');

    function tryHost(idx, lastErr) {
      if (idx >= hosts.length) return Promise.resolve({ ok: false, error: lastErr || 'Falha ao parear' });
      var h = hosts[idx];
      // First try existing token quickly (3.5s); if not accepted, request fresh pair without stale token!
      var firstTry = sec.tvToken
        ? samsungLocalRemote(h, sec.tvToken, null, 3500)
        : Promise.resolve({ ok: false, error: 'no_token' });
      return firstTry.then(function (r0) {
        if (r0.ok && r0.token) {
          sec.tvToken = r0.token;
          sec.tvHost = h;
          saveSecrets(sec);
          return { ok: true, tvPaired: true, host: h };
        }
        return samsungLocalRemote(h, '', null, 20000).then(function (r) {
          if (r.ok && r.token) {
            sec.tvToken = r.token;
            sec.tvHost = h;
            saveSecrets(sec);
            return { ok: true, tvPaired: true, host: h };
          }
          if (r.error === 'unauthorized') {
            return { ok: false, error: 'Recusado na TV' };
          }
          return tryHost(idx + 1, r.error);
        });
      });
    }
    return tryHost(0, '');
  }

  function doPowerOffTv(manual) {
    if (Date.now() - lastPowerAt < 12000) {
      return Promise.resolve({ ok: false, message: 'Comando recente. Aguarde alguns segundos.' });
    }
    var sec = loadSecrets();
    if (!sec.tvToken) {
      return Promise.resolve({ ok: false, message: 'Toque em "Parear TV (1×)" abaixo e clique em Permitir na tela da TV.' });
    }
    if (!manual && speaker && speaker.isPlaying && !speaker.isPaused) {
      return Promise.resolve({ ok: false, message: 'Spotify em reprodução.' });
    }
    var lan = detectSelfLanIp();
    var primary = sec.tvHost || (lan && lan !== '127.0.0.1' ? lan : '127.0.0.1');
    var alt = primary === '127.0.0.1' ? lan : '127.0.0.1';
    var checkHost = primary;

    return localHttpJson('GET', checkHost, 8001, '/api/v2/', 2500).catch(function () {
      checkHost = alt;
      return localHttpJson('GET', checkHost, 8001, '/api/v2/', 2500);
    }).then(function (info) {
      var dev = info && info.json && info.json.device;
      if (!dev || String(dev.PowerState || '').toLowerCase() !== 'on') {
        return { ok: false, message: 'A TV já está desligada ou não respondeu.' };
      }
      lastPowerAt = Date.now();
      var waitMs = manual ? 9000 : 7000;
      return samsungLocalRemote(checkHost, sec.tvToken, 'KEY_POWER', waitMs).then(function (res) {
        if (res.ok) {
          if ((res.token && res.token !== sec.tvToken) || sec.tvHost !== checkHost) {
            sec.tvToken = res.token || sec.tvToken;
            sec.tvHost = checkHost;
            saveSecrets(sec);
          }
          return { ok: true };
        }
        if (alt && alt !== checkHost && res.error !== 'unauthorized') {
          return samsungLocalRemote(alt, sec.tvToken, 'KEY_POWER', 6000).then(function (res2) {
            if (res2.ok) {
              sec.tvToken = res2.token || sec.tvToken;
              sec.tvHost = alt;
              saveSecrets(sec);
              return { ok: true };
            }
            return { ok: false, message: 'Falha ao enviar desligar (' + (res2.error || res.error) + '). Clique em "Parear TV (1×)" abaixo e aceite Permitir na TV.' };
          });
        }
        if (res.error === 'timeout' || res.error === 'unauthorized') {
          return { ok: false, message: 'A TV pediu permissão local: clique em "Parear TV (1×)" abaixo e aceite "Permitir" na tela da TV.' };
        }
        return { ok: false, message: 'Falha ao enviar desligar (' + (res.error || 'erro') + ').' };
      });
    }).catch(function () {
      return { ok: false, message: 'A TV não respondeu ao comando local.' };
    });
  }

  // MARK: - SSE broadcaster to TV WebView (loopback only)
  function broadcastSse(ev) {
    var line = 'data: ' + JSON.stringify(ev) + '\n\n';
    for (var i = sseClients.length - 1; i >= 0; i--) {
      try {
        sseClients[i].write(line);
      } catch (e) {
        sseClients.splice(i, 1);
      }
    }
  }

  // MARK: - Spotify Connect Speaker (100% On-TV)
  speaker = new SpotifySpeaker(dataDir);
  speaker.on('ui_event', function (ev) {
    broadcastSse(ev);
    if (bridge && bridge.active && (ev.type === 'state' || ev.type === 'load' || ev.type === 'stop' || ev.type === 'pair' || ev.type === 'paired')) {
      bridge.notifyPeer('spotify_state', speaker.getState());
    }
  });

  // MARK: - Ephemeral Encrypted Bridge (Strict Allowlist — ZERO secret/shell exposure!)
  bridge = new RemoteBridge(function (op, data) {
    if (op === 'ping') return { pong: true, onTv: true, ts: Date.now() };
    if (op === 'get_manifest') return buildManifest();
    if (op === 'save_settings') {
      var st = loadState();
      st.settings = sanitizeSettings(st.settings, data);
      st.version++;
      saveState(st);
      broadcastSse({ type: 'manifest_changed', version: st.version });
      return { ok: true, version: st.version, settings: st.settings };
    }
    if (op === 'delete_photo') {
      var id = String(data.id || '');
      if (!SAFE_ID_RE.test(id)) throw new Error('ID inválido');
      var stD = loadState();
      var idx = stD.photos.findIndex(function (p) { return p.id === id; });
      if (idx >= 0) {
        var rm = stD.photos.splice(idx, 1)[0];
        try { fs.unlinkSync(path.join(photosDir, path.basename(rm.filename))); } catch (e) {}
        if (stD.settings.wallpaperPin === id) stD.settings.wallpaperPin = '';
        stD.version++;
        saveState(stD);
        broadcastSse({ type: 'manifest_changed', version: stD.version });
      }
      return { ok: true, version: stD.version };
    }
    if (op === 'clear_photos') {
      var stC = loadState();
      stC.photos.forEach(function (p) {
        try { fs.unlinkSync(path.join(photosDir, path.basename(p.filename))); } catch (e) {}
      });
      stC.photos = [];
      stC.settings.wallpaperPin = '';
      stC.version++;
      saveState(stC);
      broadcastSse({ type: 'manifest_changed', version: stC.version });
      return { ok: true, version: stC.version };
    }
    if (op === 'reorder_photos') {
      var ids = Array.isArray(data.ids) ? data.ids : [];
      var stR = loadState();
      var byId = Object.create(null);
      stR.photos.forEach(function (p) { byId[p.id] = p; });
      var next = [];
      ids.forEach(function (i2) { if (byId[i2]) { next.push(byId[i2]); delete byId[i2]; } });
      Object.keys(byId).forEach(function (k) { next.push(byId[k]); });
      stR.photos = next;
      stR.version++;
      saveState(stR);
      broadcastSse({ type: 'manifest_changed', version: stR.version });
      return { ok: true, version: stR.version };
    }
    if (op === 'trigger_standby') {
      var stT = loadState();
      stT.triggerStandbyAt = Date.now();
      stT.version++;
      saveState(stT);
      broadcastSse({ type: 'trigger_standby', at: stT.triggerStandbyAt });
      return { ok: true };
    }
    if (op === 'upload_init') {
      var upMime = String(data.mime || '').toLowerCase();
      var upName = String(data.name || 'Midia').slice(0, 60);
      var upSize = Number(data.size) || 0;
      var upExt = MIME_TO_EXT[upMime] || path.extname(upName).toLowerCase();
      if (!ALLOWED_EXT[upExt] || upSize <= 0 || upSize > MAX_RAW_UPLOAD) {
        throw new Error('Formato ou tamanho não permitido');
      }
      // Cap concurrent uploads to 2 to protect TV RAM/disk
      var activeIds = Object.keys(pendingUploads);
      if (activeIds.length >= 2) {
        var old = pendingUploads[activeIds[0]];
        try { fs.closeSync(old.fd); } catch (e) {}
        try { fs.unlinkSync(old.tmpPath); } catch (e) {}
        delete pendingUploads[activeIds[0]];
      }
      var uid = crypto.randomBytes(8).toString('hex');
      var tmpP = path.join(photosDir, '.up-' + uid + '.tmp');
      var fd = fs.openSync(tmpP, 'w');
      pendingUploads[uid] = { fd: fd, tmpPath: tmpP, name: upName, mime: upMime, ext: upExt, expected: upSize, received: 0, createdAt: Date.now() };
      return { ok: true, uploadId: uid };
    }
    if (op === 'upload_chunk') {
      var u = pendingUploads[String(data.uploadId || '')];
      if (!u) throw new Error('Upload expirado');
      var raw = Buffer.from(String(data.b64 || ''), 'base64');
      if (!raw.length || u.received + raw.length > MAX_RAW_UPLOAD) {
        try { fs.closeSync(u.fd); } catch (e) {}
        try { fs.unlinkSync(u.tmpPath); } catch (e) {}
        delete pendingUploads[String(data.uploadId || '')];
        throw new Error('Chunk inválido ou grande demais');
      }
      if (u.received === 0 && !validateMagicBytes(raw, u.ext)) {
        try { fs.closeSync(u.fd); } catch (e) {}
        try { fs.unlinkSync(u.tmpPath); } catch (e) {}
        delete pendingUploads[String(data.uploadId || '')];
        throw new Error('Arquivo rejeitado na validação de conteúdo');
      }
      fs.writeSync(u.fd, raw, 0, raw.length, u.received);
      u.received += raw.length;
      return { ok: true, received: u.received };
    }
    if (op === 'upload_finish') {
      var fid = String(data.uploadId || '');
      var u2 = pendingUploads[fid];
      if (!u2) throw new Error('Upload não encontrado');
      delete pendingUploads[fid];
      try { fs.closeSync(u2.fd); } catch (e) {}
      var entry = addMediaFile(u2.tmpPath, u2.name, u2.mime);
      return { ok: true, photo: entry };
    }
    if (op === 'get_thumb') {
      // Returns small preview slice only for images <= 300 KB (larger previews remain crisp on TV, icon shown on phone)
      var tid = String(data.id || '');
      if (!SAFE_ID_RE.test(tid)) return { ok: false };
      var stG = loadState();
      var ph = stG.photos.find(function (x) { return x.id === tid; });
      if (!ph || ph.kind === 'video' || ph.size > 250 * 1024) return { ok: false, tooLarge: true };
      var fp2 = path.join(photosDir, path.basename(ph.filename));
      var b64 = fs.readFileSync(fp2).toString('base64');
      return { ok: true, mime: ph.mime, b64: b64 };
    }
    if (op === 'spotify_state') return speaker.getState();
    if (op === 'spotify_power') {
      if (data.on) {
        closeNativeSpotifyLocal();
        return speaker.start().then(function () { return speaker.getState(); });
      }
      speaker.stop();
      return speaker.getState();
    }
    if (op === 'spotify_control') {
      return speaker.control(String(data.action || '')).then(function (ok) { return { ok: ok }; });
    }
    if (op === 'spotify_config') {
      if (typeof data.deviceName === 'string' && data.deviceName.trim()) {
        speaker.setDeviceName(data.deviceName);
      }
      if (data.authMode === 'device_auth') {
        speaker.enabled = true;
        return speaker.startDevicePair().then(function () { return speaker.getState(); });
      }
      return speaker.getState();
    }
    if (op === 'spotify_logout') {
      return speaker.logout().then(function () { return speaker.getState(); });
    }
    throw new Error('Operação não permitida');
  });

  bridge.on('status', function (bs) {
    broadcastSse({ type: 'bridge_status', bridge: bs });
  });

  // Clean stale abandoned uploads every 5 min
  setInterval(function () {
    var now = Date.now();
    Object.keys(pendingUploads).forEach(function (k) {
      if (now - pendingUploads[k].createdAt > 10 * 60 * 1000) {
        try { fs.closeSync(pendingUploads[k].fd); } catch (e) {}
        try { fs.unlinkSync(pendingUploads[k].tmpPath); } catch (e) {}
        delete pendingUploads[k];
      }
    });
  }, 5 * 60 * 1000);

  // MARK: - Loopback-Only Hardened HTTP Server (127.0.0.1:8765)
  function allowedOrigin(req) {
    var origin = String(req.headers.origin || '').trim();
    if (!origin) return '';
    if (origin === 'null' || origin.indexOf('file://') === 0) return origin;
    if (origin === 'http://127.0.0.1:' + PORT || origin === 'http://localhost:' + PORT) return origin;
    return '';
  }

  function corsHeaders(req) {
    var h = {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Range, X-FMTV-Client, X-FMTV-Manual',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges'
    };
    var ao = allowedOrigin(req);
    if (ao) {
      h['Access-Control-Allow-Origin'] = ao;
      h['Vary'] = 'Origin';
    }
    return h;
  }

  function checkLoopbackHost(req) {
    var host = String(req.headers.host || '').toLowerCase();
    return host === ('127.0.0.1:' + PORT) || host === ('localhost:' + PORT) || host === '127.0.0.1' || host === 'localhost';
  }

  function checkCsrf(req) {
    if (!checkLoopbackHost(req)) return false;
    var origin = String(req.headers.origin || '').trim();
    if (origin && !allowedOrigin(req)) return false;
    if (req.headers['x-fmtv-client'] !== '1') return false;
    return true;
  }

  function sendJson(req, res, code, obj) {
    var body = Buffer.from(JSON.stringify(obj), 'utf8');
    res.writeHead(code, Object.assign({
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(body.length),
      'Cache-Control': 'no-store'
    }, corsHeaders(req)));
    res.end(body);
  }

  function readJson(req, maxBytes) {
    return new Promise(function (resolve, reject) {
      var lim = maxBytes || MAX_JSON_BODY;
      var chunks = [];
      var total = 0;
      req.on('data', function (c) {
        total += c.length;
        if (total > lim) { req.destroy(); reject(new Error('Body too large')); return; }
        chunks.push(c);
      });
      req.on('end', function () {
        if (!total) return resolve({});
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (e) { reject(new Error('Invalid JSON')); }
      });
      req.on('error', reject);
    });
  }

  server = http.createServer(function (req, res) {
    if (!checkLoopbackHost(req)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden host');
      return;
    }

    var parsed = urlMod.parse(req.url || '/', true);
    var p = parsed.pathname || '/';

    if (req.method === 'OPTIONS') {
      res.writeHead(204, Object.assign({ 'Content-Length': '0' }, corsHeaders(req)));
      res.end();
      return;
    }

    // GET routes
    if (req.method === 'GET') {
      if (p === '/api/health') {
        return sendJson(req, res, 200, { ok: true, onTv: true, version: '4.0.5', dataDir: dataDir });
      }
      if (p === '/api/manifest') {
        return sendJson(req, res, 200, buildManifest());
      }
      if (p === '/api/spotify/state') {
        return sendJson(req, res, 200, speaker.getState());
      }
      if (p === '/api/bridge/status') {
        return sendJson(req, res, 200, bridge.getStatus());
      }
      if (p === '/api/spotify/events') {
        clearTimeout(uiGoneTimer);
        uiGoneTimer = 0;
        res.writeHead(200, Object.assign({
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-store',
          'Connection': 'keep-alive'
        }, corsHeaders(req)));
        var resumeEv = speaker.getResumePayload();
        res.write('data: ' + JSON.stringify({ type: 'hello', state: speaker.getState(), bridge: bridge.getStatus() }) + '\n\n');
        if (resumeEv) {
          res.write('data: ' + JSON.stringify(resumeEv) + '\n\n');
        }
        sseClients.push(res);
        req.on('close', function () {
          var idx = sseClients.indexOf(res);
          if (idx >= 0) sseClients.splice(idx, 1);
          if (sseClients.length === 0) {
            clearTimeout(uiGoneTimer);
            uiGoneTimer = setTimeout(function () {
              uiGoneTimer = 0;
              if (sseClients.length === 0 && speaker) speaker.onUiDisconnected();
            }, 2200);
          }
        });
        return;
      }
      var sm = /^\/api\/spotify\/stream\/(\d+)\.ogg$/.exec(p);
      if (sm) {
        return speaker.serveOggStream(req, res, parseInt(sm[1], 10), corsHeaders(req));
      }
      if (p.indexOf('/media/') === 0) {
        var fn = path.basename(decodeURIComponent(p.slice(7)));
        var fp = path.join(photosDir, fn);
        var ext = path.extname(fn).toLowerCase();
        if (!ALLOWED_EXT[ext] || !fs.existsSync(fp)) {
          res.writeHead(404, Object.assign({ 'Content-Type': 'text/plain' }, corsHeaders(req)));
          res.end('Not found');
          return;
        }
        var stat = fs.statSync(fp);
        var total = stat.size;
        var mime = ALLOWED_EXT[ext][0];
        var rng = req.headers.range || '';
        var m = /^bytes=(\d*)-(\d*)$/.exec(rng.trim());
        var start = 0;
        var end = total - 1;
        var code = 200;
        if (m) {
          start = m[1] ? parseInt(m[1], 10) : 0;
          end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : (total - 1);
          if (isNaN(start) || isNaN(end) || start > end || start >= total) {
            res.writeHead(416, Object.assign({ 'Content-Range': 'bytes */' + total }, corsHeaders(req)));
            res.end();
            return;
          }
          code = 206;
        }
        var hdrs = Object.assign({
          'Content-Type': mime,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(end - start + 1),
          'Cache-Control': 'public, max-age=31536000, immutable'
        }, corsHeaders(req));
        if (code === 206) hdrs['Content-Range'] = 'bytes ' + start + '-' + end + '/' + total;
        res.writeHead(code, hdrs);
        var rs = fs.createReadStream(fp, { start: start, end: end });
        rs.on('error', function () { if (!res.writableEnded) res.end(); });
        rs.pipe(res);
        return;
      }
      return sendJson(req, res, 404, { error: 'not found' });
    }

    // POST routes — ALL require strict CSRF check!
    if (req.method === 'POST') {
      if (!checkCsrf(req)) return sendJson(req, res, 403, { error: 'forbidden' });

      if (p === '/api/upload-raw') {
        var origName = String((parsed.query && parsed.query.name) || 'Midia');
        var mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        var tmpFile = path.join(photosDir, '.raw-' + crypto.randomBytes(6).toString('hex') + '.tmp');
        var ws = fs.createWriteStream(tmpFile);
        var totalBytes = 0;
        var failed = false;
        req.on('data', function (chunk) {
          if (failed) return;
          totalBytes += chunk.length;
          if (totalBytes > MAX_RAW_UPLOAD) {
            failed = true;
            ws.destroy();
            try { fs.unlinkSync(tmpFile); } catch (e) {}
            sendJson(req, res, 413, { error: 'Arquivo muito grande' });
            req.destroy();
            return;
          }
          if (!ws.write(chunk)) {
            req.pause();
            ws.once('drain', function () { req.resume(); });
          }
        });
        req.on('end', function () {
          if (failed) return;
          ws.end(function () {
            try {
              var entry = addMediaFile(tmpFile, origName, mime);
              sendJson(req, res, 200, { ok: true, photo: entry });
            } catch (e) {
              sendJson(req, res, 400, { error: e.message });
            }
          });
        });
        req.on('error', function () {
          failed = true;
          ws.destroy();
          try { fs.unlinkSync(tmpFile); } catch (e) {}
        });
        return;
      }

      readJson(req, p === '/api/tvprefs' ? MAX_TVPREFS_BYTES : MAX_JSON_BODY).then(function (body) {
        if (p === '/api/settings') {
          var st = loadState();
          st.settings = sanitizeSettings(st.settings, body);
          st.version++;
          saveState(st);
          return sendJson(req, res, 200, { ok: true, version: st.version, settings: st.settings });
        }
        if (p === '/api/tvprefs') {
          var stP = loadState();
          stP.tvPrefs = body && typeof body === 'object' ? body : {};
          saveState(stP);
          return sendJson(req, res, 200, { ok: true });
        }
        if (p === '/api/delete') {
          var id = String(body.id || '');
          if (!SAFE_ID_RE.test(id)) return sendJson(req, res, 400, { error: 'bad id' });
          var stD = loadState();
          var idx = stD.photos.findIndex(function (x) { return x.id === id; });
          if (idx >= 0) {
            var rm = stD.photos.splice(idx, 1)[0];
            try { fs.unlinkSync(path.join(photosDir, path.basename(rm.filename))); } catch (e) {}
            if (stD.settings.wallpaperPin === id) stD.settings.wallpaperPin = '';
            stD.version++;
            saveState(stD);
          }
          return sendJson(req, res, 200, { ok: true, version: stD.version });
        }
        if (p === '/api/clear') {
          var stC = loadState();
          stC.photos.forEach(function (x) { try { fs.unlinkSync(path.join(photosDir, path.basename(x.filename))); } catch (e) {} });
          stC.photos = [];
          stC.settings.wallpaperPin = '';
          stC.version++;
          saveState(stC);
          return sendJson(req, res, 200, { ok: true, version: stC.version });
        }
        if (p === '/api/reorder') {
          var ids = Array.isArray(body.ids) ? body.ids : [];
          var stR = loadState();
          var map = Object.create(null);
          stR.photos.forEach(function (x) { map[x.id] = x; });
          var ordered = [];
          ids.forEach(function (i2) { if (map[i2]) { ordered.push(map[i2]); delete map[i2]; } });
          Object.keys(map).forEach(function (k) { ordered.push(map[k]); });
          stR.photos = ordered;
          stR.version++;
          saveState(stR);
          return sendJson(req, res, 200, { ok: true, version: stR.version });
        }
        if (p === '/api/trigger-standby') {
          var stT = loadState();
          stT.triggerStandbyAt = Date.now();
          stT.version++;
          saveState(stT);
          return sendJson(req, res, 200, { ok: true });
        }
        if (p === '/api/bridge/open') {
          return bridge.open(!!body.rotate).then(function (bs) {
            sendJson(req, res, 200, { ok: true, bridge: bs });
          });
        }
        if (p === '/api/bridge/close') {
          bridge.close();
          broadcastSse({ type: 'bridge_status', bridge: bridge.getStatus() });
          return sendJson(req, res, 200, { ok: true, bridge: bridge.getStatus() });
        }
        if (p === '/api/spotify/speaker-power') {
          if (body.on) {
            closeNativeSpotifyLocal();
            return speaker.start().then(function (r) {
              sendJson(req, res, 200, Object.assign({ ok: true }, r, { state: speaker.getState() }));
            });
          }
          speaker.stop();
          return sendJson(req, res, 200, { ok: true, speakerOn: false, state: speaker.getState() });
        }
        if (p === '/api/spotify/speaker-config') {
          if (typeof body.deviceName === 'string' && body.deviceName.trim()) speaker.setDeviceName(body.deviceName);
          if (body.authMode === 'device_auth') {
            speaker.enabled = true;
            return speaker.startDevicePair().then(function () {
              sendJson(req, res, 200, { ok: true, state: speaker.getState() });
            });
          }
          return sendJson(req, res, 200, { ok: true, state: speaker.getState() });
        }
        if (p === '/api/spotify/control') {
          return speaker.control(String(body.action || '')).then(function (ok) {
            sendJson(req, res, 200, { ok: ok });
          });
        }
        if (p === '/api/spotify/player-event') {
          speaker.onPlayerEvent(body);
          return sendJson(req, res, 200, { ok: true });
        }
        if (p === '/api/spotify/logout') {
          return speaker.logout().then(function () {
            sendJson(req, res, 200, { ok: true, state: speaker.getState() });
          });
        }
        if (p === '/api/spotify/import-creds') {
          // Loopback-only one-time migration helper (NOT exposed on remote bridge; write-only)
          var imported = false;
          if (body.username && body.storedCred) {
            imported = speaker.importCredentials(body.username, body.storedCred, body.deviceId || '');
            if (body.deviceName) speaker.setDeviceName(body.deviceName);
          }
          if (typeof body.tvToken === 'string' && body.tvToken.trim()) {
            var secImp = loadSecrets();
            secImp.tvToken = body.tvToken.trim();
            saveSecrets(secImp);
          }
          return sendJson(req, res, 200, { ok: true, imported: imported, hasCreds: !!(speaker.username && speaker.storedCred) });
        }
        if (p === '/api/tv-pair') {
          return doPairTv().then(function (r) { sendJson(req, res, 200, r); });
        }
        if (p === '/api/tv-power-off') {
          var manual = req.headers['x-fmtv-manual'] === 'confirmed';
          return doPowerOffTv(manual).then(function (r) { sendJson(req, res, 200, r); });
        }
        return sendJson(req, res, 404, { error: 'not found' });
      }).catch(function (err) {
        sendJson(req, res, 400, { error: (err && err.message) || 'bad request' });
      });
      return;
    }

    sendJson(req, res, 405, { error: 'method not allowed' });
  });

  server.listen(PORT, '127.0.0.1');
}

// Keep service alive even on unexpected network edge-case errors
process.on('uncaughtException', function () {});
process.on('unhandledRejection', function () {});

// CRITICAL TIZEN QUIRK: onStart MUST be synchronous (never async function)!
module.exports.onStart = function () {
  startService();
};
module.exports.onRequest = function () {
  if (!started) startService();
};
module.exports.onExit = function () {
  try { if (speaker) speaker.stop(); } catch (e) {}
  try { if (bridge) bridge.close(); } catch (e) {}
  try { if (server) server.close(); } catch (e) {}
  started = false;
};

if (require.main === module) {
  startService();
}
