'use strict';
// Pure Node.js Spotify Connect Speaker State Machine + Decrypted Ogg Vorbis Range Streamer
// Runs 100% on the Samsung TV inside <tizen:service> with ZERO PC dependency!

var crypto = require('crypto');
var EventEmitter = require('events').EventEmitter;
var fs = require('fs');
var https = require('https');
var os = require('os');
var path = require('path');
var urlMod = require('url');
var core = require('./spotify-core');
var pb = require('./proto');

var MAX_VOL = 65535;
var SPOTIFY_HEADER_LEN = 167; // 0xa7 bytes custom Spotify header before standard OggS
var cdnAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 6 });

function detectMask() {
  try {
    var ifs = os.networkInterfaces();
    var keys = Object.keys(ifs);
    for (var i = 0; i < keys.length; i++) {
      var arr = ifs[keys[i]] || [];
      for (var j = 0; j < arr.length; j++) {
        var a = arr[j];
        if (a && a.family === 'IPv4' && !a.internal && a.cidr) return a.cidr;
      }
    }
  } catch (e) {}
  return '';
}

function SpotifySpeaker(dataDir, opts) {
  EventEmitter.call(this);
  this.dataDir = dataDir;
  this.credsFile = path.join(dataDir, 'spotify-creds.json');
  this.opts = opts || {};

  this.deviceId = '';
  this.deviceName = 'Minha TV';
  this.username = '';
  this.storedCred = null;

  this.enabled = false;
  this.ready = false;
  this.connected = false;
  this.active = false;
  this.activeSince = 0;
  this.activationTs = 0;
  this.lastClusterTs = 0;
  this.volume = MAX_VOL;
  this.lastError = '';

  // Auth / Pairing state
  this.pairUrl = '';
  this.pairCode = '';
  this._pairTimer = 0;
  this._pairDeviceCode = '';

  // Runtime connections
  this.endpoints = null;
  this.ap = null;
  this.dealer = null;
  this.sp = null;
  this.clientToken = '';
  this.accessToken = '';
  this.accessTokenExp = 0;
  this.connectionId = '';
  this._stateTimer = 0;
  this._reconnectTimer = 0;
  this._lastCmd = null;

  // Player & Queue state
  this.sessionId = '';
  this.contextUri = '';
  this.contextUrl = '';
  this.contextMeta = {};
  this.playOrigin = { feature_identifier: '' };
  this.tracks = []; // [{ uri, uid, metadata }]
  this.trackIdx = -1;
  this.queueTracks = []; // explicit user-queued tracks
  this.shuffling = false;
  this.repeatingContext = false;
  this.repeatingTrack = false;

  // Current loaded stream
  this.streamSeq = 0;
  this.currentStream = null; // { seq, uri, uid, meta, aesKey, cdnUrl, oggLen, playbackId }
  this.isPlaying = false;
  this.isPaused = false;
  this.isBuffering = false;
  this._autoPaused = false;
  this.posMs = 0;
  this.posTs = Date.now();
  this._loadGen = 0;
  this._prewarmed = null; // { uri, meta, fileId, fileFormat, aesKey, cdnUrl, oggLen, at }

  this._loadCreds();
  this._cleanAllCaches();
}
SpotifySpeaker.prototype = Object.create(EventEmitter.prototype);

SpotifySpeaker.prototype._cleanAllCaches = function () {
  try {
    if (!fs.existsSync(this.dataDir)) return;
    var list = fs.readdirSync(this.dataDir);
    for (var i = 0; i < list.length; i++) {
      if (list[i].indexOf('.spot-cache-') === 0) {
        try { fs.unlinkSync(path.join(this.dataDir, list[i])); } catch (e) {}
      }
    }
  } catch (e) {}
};

SpotifySpeaker.prototype._disposeStream = function (cs) {
  if (!cs) return;
  cs.aborted = true;
  if (cs.retryTimer) { clearTimeout(cs.retryTimer); cs.retryTimer = 0; }
  if (cs.bgReq) { try { cs.bgReq.destroy(); } catch (e) {} cs.bgReq = null; }
  if (typeof cs.cacheFd === 'number' && cs.cacheFd >= 0) {
    try { fs.closeSync(cs.cacheFd); } catch (e) {}
    cs.cacheFd = -1;
  }
  if (cs.cacheEmitter) {
    try { cs.cacheEmitter.emit('done'); cs.cacheEmitter.removeAllListeners(); } catch (e) {}
  }
  if (cs.cachePath) {
    var cp = cs.cachePath;
    setTimeout(function () { try { fs.unlinkSync(cp); } catch (e) {} }, 1500);
  }
};

SpotifySpeaker.prototype._loadCreds = function () {
  try {
    if (fs.existsSync(this.credsFile)) {
      var d = JSON.parse(fs.readFileSync(this.credsFile, 'utf8'));
      if (d && typeof d === 'object') {
        if (d.deviceId && /^[0-9a-f]{40}$/i.test(d.deviceId)) this.deviceId = d.deviceId.toLowerCase();
        if (d.deviceName) this.deviceName = String(d.deviceName).slice(0, 32);
        if (d.username) this.username = String(d.username);
        if (d.storedCred) this.storedCred = Buffer.from(d.storedCred, 'base64');
      }
    }
  } catch (e) {}
  if (!this.deviceId) {
    this.deviceId = crypto.randomBytes(20).toString('hex');
    this._saveCreds();
  }
};

SpotifySpeaker.prototype._saveCreds = function () {
  try {
    fs.mkdirSync(this.dataDir, { recursive: true });
    var obj = {
      deviceId: this.deviceId,
      deviceName: this.deviceName,
      username: this.username || '',
      storedCred: this.storedCred ? this.storedCred.toString('base64') : ''
    };
    var tmp = this.credsFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.credsFile);
    try { fs.chmodSync(this.credsFile, 0o600); } catch (e) {}
  } catch (e) {}
};

SpotifySpeaker.prototype.setDeviceName = function (name) {
  var clean = String(name || '').replace(/[^A-Za-z0-9À-ÿ _().-]/g, '').trim().slice(0, 32) || 'Minha TV';
  this.deviceName = clean;
  this._saveCreds();
  if (this.enabled && this.connected) {
    this._pushState(3); // NEW_DEVICE
  }
};

SpotifySpeaker.prototype.importCredentials = function (username, storedCredB64, deviceId) {
  if (!username || !storedCredB64) return false;
  this.username = String(username);
  this.storedCred = Buffer.from(String(storedCredB64), 'base64');
  if (deviceId && /^[0-9a-f]{40}$/i.test(deviceId)) this.deviceId = deviceId.toLowerCase();
  this._saveCreds();
  return true;
};

SpotifySpeaker.prototype.logout = function () {
  var wasOn = this.enabled;
  this.stop();
  this.username = '';
  this.storedCred = null;
  this._saveCreds();
  if (wasOn) return this.start();
  return Promise.resolve({ ok: true, speakerOn: false });
};

SpotifySpeaker.prototype.currentPositionMs = function () {
  if (!this.isPlaying || this.isPaused) return Math.max(0, Math.round(this.posMs));
  var dt = Date.now() - this.posTs;
  if (dt < 0 || dt > 600000) dt = 0;
  var dur = this.currentStream && this.currentStream.meta ? this.currentStream.meta.durationMs : 0;
  var p = Math.max(0, Math.round(this.posMs + dt));
  return dur > 0 ? Math.min(dur, p) : p;
};

SpotifySpeaker.prototype.getState = function () {
  var cs = this.currentStream;
  var meta = cs ? cs.meta : null;
  return {
    speakerOn: !!this.enabled,
    ready: !!this.ready,
    active: !!this.active,
    connected: !!this.connected,
    hasCreds: !!(this.username && this.storedCred && this.storedCred.length),
    userName: this.username || '',
    deviceName: this.deviceName || 'Minha TV',
    playing: !!(this.isPlaying && !this.isPaused),
    paused: !!this.isPaused,
    stopped: !this.isPlaying,
    title: meta ? meta.name : '',
    artist: meta ? (meta.artists || []).join(', ') : '',
    album: meta ? meta.albumName : '',
    coverUrl: meta ? meta.coverUrl : '',
    progressMs: this.currentPositionMs(),
    durationMs: meta ? meta.durationMs : 0,
    volume: this.volume / MAX_VOL,
    streamSeq: cs ? cs.seq : 0,
    pairUrl: this.pairUrl || '',
    pairCode: this.pairCode || '',
    lastError: this.lastError || '',
    tvAudioEnabled: true,
    onTv: true,
    pcAudioMuted: true
  };
};

SpotifySpeaker.prototype._emitUi = function (ev) {
  this.emit('ui_event', ev);
};

SpotifySpeaker.prototype.start = function () {
  var self = this;
  this.enabled = true;
  this.lastError = '';
  clearTimeout(this._reconnectTimer);
  this._reconnectTimer = 0;

  if (!this.username || !this.storedCred || !this.storedCred.length) {
    return this.startDevicePair().then(function () {
      return { ok: true, speakerOn: true, needsPair: true, pairUrl: self.pairUrl, pairCode: self.pairCode };
    });
  }
  return this._connectCloud({ typ: 1, username: this.username, authData: this.storedCred })
    .then(function () {
      return { ok: true, speakerOn: true, connected: true };
    })
    .catch(function (err) {
      self.lastError = err ? err.message : 'connect failed';
      if (err && err.fatalAuth) {
        self.username = '';
        self.storedCred = null;
        self._saveCreds();
        return self.startDevicePair().then(function () {
          return { ok: true, speakerOn: true, needsPair: true, pairUrl: self.pairUrl, pairCode: self.pairCode };
        });
      }
      self._scheduleReconnect();
      return { ok: false, speakerOn: true, error: self.lastError };
    });
};

SpotifySpeaker.prototype.stop = function () {
  this.enabled = false;
  this.ready = false;
  this.connected = false;
  this.active = false;
  this.isPlaying = false;
  this.isPaused = false;
  this.isBuffering = false;
  this._loadGen++;
  clearTimeout(this._pairTimer);
  this._pairTimer = 0;
  this.pairUrl = '';
  this.pairCode = '';
  clearTimeout(this._stateTimer);
  this._stateTimer = 0;
  clearTimeout(this._reconnectTimer);
  this._reconnectTimer = 0;

  var sp = this.sp;
  var cid = this.connectionId;
  if (sp && cid) {
    try { sp.putInactive(cid).catch(function () {}); } catch (e) {}
  }
  this.connectionId = '';
  this._disposeStream(this.currentStream);
  this.currentStream = null;
  this._prewarmed = null;
  this._cleanAllCaches();
  if (this.dealer) { try { this.dealer.close(); } catch (e) {} this.dealer = null; }
  if (this.ap) { try { this.ap.close(); } catch (e) {} this.ap = null; }
  this.sp = null;
  this._emitUi({ type: 'stop' });
};

SpotifySpeaker.prototype.startDevicePair = function () {
  var self = this;
  clearTimeout(this._pairTimer);
  this._pairTimer = 0;
  return core.startDeviceAuth().then(function (d) {
    self.pairCode = d.user_code || '';
    self.pairUrl = d.verification_uri || 'https://spotify.com/pair';
    self._pairDeviceCode = d.device_code || '';
    var intervalMs = Math.max(5, Number(d.interval) || 5) * 1000;
    var expiresAt = Date.now() + (Number(d.expires_in) || 1800) * 1000;
    self._emitUi({ type: 'pair', pairUrl: self.pairUrl, pairCode: self.pairCode });

    function poll() {
      if (!self.enabled || !self._pairDeviceCode || Date.now() > expiresAt) {
        self.pairCode = '';
        self.pairUrl = '';
        self._emitUi({ type: 'state', state: self.getState() });
        return;
      }
      core.pollDeviceToken(self._pairDeviceCode).then(function (r) {
        if (!self.enabled) return;
        if (r.ok && r.accessToken) {
          self.pairCode = '';
          self.pairUrl = '';
          self._pairDeviceCode = '';
          self._connectCloud({ typ: 3, authData: Buffer.from(r.accessToken, 'utf8') })
            .then(function () { self._emitUi({ type: 'paired', state: self.getState() }); })
            .catch(function (e) { self.lastError = e.message; self._emitUi({ type: 'state', state: self.getState() }); });
          return;
        }
        if (r.error === 'authorization_pending' || r.error === 'slow_down') {
          var nextMs = r.error === 'slow_down' ? intervalMs + 3000 : intervalMs;
          self._pairTimer = setTimeout(poll, nextMs);
        } else {
          self.pairCode = '';
          self.pairUrl = '';
          self.lastError = 'pair: ' + r.error;
          self._emitUi({ type: 'state', state: self.getState() });
        }
      }).catch(function () {
        if (self.enabled) self._pairTimer = setTimeout(poll, intervalMs);
      });
    }
    self._pairTimer = setTimeout(poll, intervalMs);
    return { pairUrl: self.pairUrl, pairCode: self.pairCode };
  });
};

SpotifySpeaker.prototype._getAccessToken = function (force) {
  var self = this;
  if (!force && this.accessToken && Date.now() < this.accessTokenExp - 60000) {
    return Promise.resolve(this.accessToken);
  }
  return core.login5Auth(this.deviceId, this.clientToken, this.username, this.storedCred).then(function (l5) {
    self.username = l5.username || self.username;
    if (l5.storedCred && l5.storedCred.length) {
      self.storedCred = l5.storedCred;
      self._saveCreds();
    }
    self.accessToken = l5.accessToken;
    self.accessTokenExp = Date.now() + (l5.expiresIn || 3600) * 1000;
    return self.accessToken;
  });
};

SpotifySpeaker.prototype._scheduleReconnect = function () {
  var self = this;
  if (!this.enabled || this._reconnectTimer) return;
  this._reconnectTimer = setTimeout(function () {
    self._reconnectTimer = 0;
    if (!self.enabled || !self.username || !self.storedCred) return;
    self._connectCloud({ typ: 1, username: self.username, authData: self.storedCred }).catch(function (e) {
      self.lastError = e ? e.message : 'reconnect err';
      self._scheduleReconnect();
    });
  }, 6000);
};

SpotifySpeaker.prototype._connectCloud = function (apCreds) {
  var self = this;
  if (this.dealer) { try { this.dealer.close(); } catch (e) {} this.dealer = null; }
  if (this.ap) { try { this.ap.close(); } catch (e) {} this.ap = null; }
  this.connected = false;
  this.ready = false;
  this.connectionId = '';

  return core.resolveEndpoints().then(function (ep) {
    self.endpoints = ep;
    self.ap = new core.Accesspoint(self.deviceId, ep.ap);
    self.ap.on('disconnect', function () {
      if (self.enabled) self._scheduleReconnect();
    });
    return self.ap.connect(apCreds);
  }).then(function (welcome) {
    self.username = welcome.username;
    self.storedCred = welcome.storedCred;
    self._saveCreds();
    return core.retrieveClientToken(self.deviceId);
  }).then(function (ct) {
    self.clientToken = ct;
    return self._getAccessToken(true);
  }).then(function () {
    self.sp = new core.Spclient(
      self.endpoints.spclient[0],
      self.deviceId,
      self.clientToken,
      function (force) { return self._getAccessToken(force); }
    );
    self.dealer = new core.DealerClient(
      self.endpoints.dealer[0],
      function (force) { return self._getAccessToken(force); }
    );
    var connIdPromise = new Promise(function (resolve, reject) {
      var t = setTimeout(function () { reject(new Error('Dealer connection_id timeout')); }, 12000);
      self.dealer.once('connection_id', function (cid) { clearTimeout(t); resolve(cid); });
    });
    self.dealer.on('message', function (m) { self._onDealerMessage(m); });
    self.dealer.on('request', function (r) { self._onDealerRequest(r); });
    self.dealer.on('disconnect', function () {
      self.connected = false;
      if (self.enabled) self._scheduleReconnect();
    });
    return self.dealer.connect().then(function () { return connIdPromise; });
  }).then(function (cid) {
    self.connectionId = cid;
    self.connected = true;
    self.ready = true;
    self.lastError = '';
    return self._pushState(3); // NEW_DEVICE
  }).then(function () {
    self._emitUi({ type: 'state', state: self.getState() });
  });
};

// MARK: - Connect State Protobuf Builder
SpotifySpeaker.prototype._encodeProvidedTrack = function (t) {
  if (!t || !t.uri) return Buffer.alloc(0);
  return Buffer.concat([
    pb.fString(1, t.uri),
    pb.fString(2, t.uid || ''),
    pb.fMapSS(3, t.metadata || {}),
    pb.fString(6, t.provider || 'context'),
    pb.fString(8, t.albumUri || ''),
    pb.fString(10, t.artistUri || '')
  ]);
};

SpotifySpeaker.prototype._buildPutStateBody = function (reason) {
  var mask = detectMask();
  var metaMap = { tier1_port: '0' };
  if (mask) metaMap.device_address_mask = mask;

  var caps = Buffer.concat([
    pb.fBool(2, true),    // can_be_player
    pb.fBool(5, true),    // gaia_eq_connect_id
    pb.fBool(7, true),    // is_observable
    pb.fVarint(8, 64),    // volume_steps
    pb.fRepeatedStr(9, ['audio/track', 'audio/episode', 'audio/media']),
    pb.fBool(10, true),   // command_acks
    pb.fBool(15, true),   // supports_playlist_v2
    pb.fBool(16, true),   // is_controllable
    pb.fBool(18, true),   // supports_set_backend_metadata
    pb.fBool(19, true),   // supports_transfer_command
    pb.fBool(20, true),   // supports_command_request
    pb.fBool(23, true),   // supports_gzip_pushes
    pb.fBool(25, true)    // supports_set_options_command
  ]);

  var devInfo = Buffer.concat([
    pb.fBool(1, true),                       // can_play
    pb.fVarint(2, this.volume >>> 0),        // volume (0..65535)
    pb.fString(3, this.deviceName),          // name
    pb.fBytesAlways(4, caps),                // capabilities
    pb.fString(6, 'FreeMyTV 4.0.0'),         // device_software_version
    pb.fVarint(7, 4),                        // DeviceType.SPEAKER = 4
    pb.fString(9, '3.2.6'),                  // spirc_version
    pb.fString(10, this.deviceId),           // device_id
    pb.fString(13, core.CLIENT_ID_HEX),      // client_id
    pb.fString(14, 'FreeMyTV'),              // brand
    pb.fString(15, 'SamsungTV'),             // model
    pb.fMapSS(16, metaMap),                  // metadata_map
    pb.fString(23, 'premium')                // license
  ]);

  var cs = this.currentStream;
  var curTrackBuf = Buffer.alloc(0);
  if (cs) {
    var m = cs.meta || {};
    var tMeta = Object.assign({}, cs.rawMeta || {});
    if (m.name) tMeta.title = m.name;
    if (m.albumName) tMeta.album_title = m.albumName;
    if (m.albumUri) tMeta.album_uri = m.albumUri;
    if (m.artistUri) tMeta.artist_uri = m.artistUri;
    if (m.artists && m.artists.length) tMeta.artist_name = m.artists[0];
    if (m.coverHex) {
      var imgUri = 'spotify:image:' + m.coverHex;
      tMeta.image_url = imgUri;
      tMeta.image_small_url = imgUri;
      tMeta.image_large_url = imgUri;
      tMeta.image_xlarge_url = imgUri;
    }
    curTrackBuf = this._encodeProvidedTrack({
      uri: cs.uri,
      uid: cs.uid,
      metadata: tMeta,
      provider: cs.provider || 'context',
      albumUri: m.albumUri || '',
      artistUri: m.artistUri || ''
    });
  }

  var prevBufs = [];
  for (var pi = Math.max(0, this.trackIdx - 5); pi < this.trackIdx && pi < this.tracks.length; pi++) {
    prevBufs.push(this._encodeProvidedTrack(this.tracks[pi]));
  }
  var nextBufs = [];
  for (var qi = 0; qi < this.queueTracks.length && nextBufs.length < 10; qi++) {
    nextBufs.push(this._encodeProvidedTrack(Object.assign({ provider: 'queue' }, this.queueTracks[qi])));
  }
  for (var ni = this.trackIdx + 1; ni < this.tracks.length && nextBufs.length < 15; ni++) {
    nextBufs.push(this._encodeProvidedTrack(this.tracks[ni]));
  }

  var optsBuf = Buffer.concat([
    pb.fBool(1, this.shuffling),
    pb.fBool(2, this.repeatingContext),
    pb.fBool(3, this.repeatingTrack)
  ]);

  var originBuf = pb.fString(1, (this.playOrigin && this.playOrigin.feature_identifier) || '');
  var idxBuf = this.trackIdx >= 0 ? pb.fVarint(2, this.trackIdx) : Buffer.alloc(0);
  var nowMs = Date.now();
  var posMs = this.currentPositionMs();
  var durMs = cs && cs.meta ? cs.meta.durationMs : 0;
  var speed = (this.isPlaying && !this.isPaused) ? 1.0 : 0.0;

  var playerState = Buffer.concat([
    pb.fVarint(1, BigInt(nowMs)),
    pb.fString(2, this.contextUri),
    pb.fString(3, this.contextUrl),
    pb.fBytesAlways(5, originBuf),
    idxBuf.length ? pb.fBytesAlways(6, idxBuf) : Buffer.alloc(0),
    curTrackBuf.length ? pb.fBytesAlways(7, curTrackBuf) : Buffer.alloc(0),
    cs ? pb.fString(8, cs.playbackId) : Buffer.alloc(0),
    pb.fDouble(9, speed),
    pb.fVarint(10, BigInt(posMs)),
    pb.fVarint(11, BigInt(durMs)),
    pb.fBool(12, this.isPlaying),
    pb.fBool(13, this.isPaused),
    pb.fBool(14, this.isBuffering),
    pb.fBool(15, true),
    pb.fBytesAlways(16, optsBuf),
    pb.fBytesAlways(18, Buffer.alloc(0)), // Suppressions
    pb.fRepeatedBytes(19, prevBufs),
    pb.fRepeatedBytes(20, nextBufs),
    pb.fMapSS(21, this.contextMeta),
    pb.fString(23, this.sessionId)
  ]);

  var device = Buffer.concat([
    pb.fBytesAlways(1, devInfo),
    pb.fBytesAlways(2, playerState)
  ]);

  return Buffer.concat([
    pb.fBytesAlways(2, device),
    pb.fVarint(3, 2),                       // MemberType.CONNECT_STATE = 2
    pb.fBool(4, this.active),               // is_active
    pb.fVarint(5, reason || 4),             // PutStateReason
    this._lastCmd ? pb.fString(7, this._lastCmd.sent_by_device_id || '') : Buffer.alloc(0),
    this._lastCmd && this._lastCmd.message_id ? pb.fVarint(8, this._lastCmd.message_id) : Buffer.alloc(0),
    this.activeSince ? pb.fVarint(9, BigInt(this.activeSince)) : Buffer.alloc(0),
    pb.fVarint(12, BigInt(nowMs))
  ]);
};

SpotifySpeaker.prototype._pushState = function (reason) {
  var self = this;
  if (!this.sp || !this.connectionId || !this.enabled) return Promise.resolve();
  var body = this._buildPutStateBody(reason || 4);
  return this.sp.putConnectState(this.connectionId, body).then(function (r) {
    if (r.status !== 200) {
      self.lastError = 'putState HTTP ' + r.status;
    }
    return r;
  }).catch(function (e) {
    self.lastError = e ? e.message : 'putState err';
  });
};

SpotifySpeaker.prototype._schedulePush = function (reason) {
  var self = this;
  clearTimeout(this._stateTimer);
  this._stateTimer = setTimeout(function () {
    self._stateTimer = 0;
    self._pushState(reason || 4);
  }, 180);
};

// MARK: - Dealer Message & Command Handling
SpotifySpeaker.prototype._onDealerMessage = function (msg) {
  var uri = msg.uri || '';
  if (uri.indexOf('hm://connect-state/v1/connect/volume') === 0 && msg.payload && msg.payload.length) {
    try {
      var vf = pb.decodeFields(msg.payload);
      var vol = Math.max(0, Math.min(MAX_VOL, pb.getNum(vf, 1, this.volume)));
      this.volume = vol;
      this._emitUi({ type: 'volume', volume: vol / MAX_VOL });
      this._schedulePush(5); // VOLUME_CHANGED
    } catch (e) {}
    return;
  }
  if (uri.indexOf('hm://connect-state/v1/cluster') === 0 && msg.payload && msg.payload.length) {
    try {
      var uf = pb.decodeFields(msg.payload);
      var clBuf = pb.getBytes(uf, 1);
      if (!clBuf) return;
      var cf = pb.decodeFields(clBuf);
      var activeDev = pb.getStr(cf, 2, '');
      var psBuf = pb.getBytes(cf, 3);
      var psTs = psBuf ? pb.getNum(pb.decodeFields(psBuf), 1, 0) : 0;
      if (!this.active) {
        this.lastClusterTs = Math.max(this.lastClusterTs, psTs);
      } else if (activeDev && activeDev !== this.deviceId && psTs > this.activationTs) {
        // Playback moved to another device
        this.active = false;
        this.activeSince = 0;
        this.isPlaying = false;
        this.isPaused = false;
        this._loadGen++;
        this._disposeStream(this.currentStream);
        this.currentStream = null;
        this._emitUi({ type: 'stop' });
        this._emitUi({ type: 'state', state: this.getState() });
      }
    } catch (e) {}
  }
};

SpotifySpeaker.prototype._onDealerRequest = function (req) {
  var self = this;
  var p = req.payload || {};
  var cmd = p.command || {};
  var ep = cmd.endpoint || '';
  this._lastCmd = { message_id: p.message_id || 0, sent_by_device_id: p.sent_by_device_id || '' };

  function finish(ok) {
    try { if (self.dealer) self.dealer.sendReply(req.key, ok !== false); } catch (e) {}
  }

  try {
    if (ep === 'transfer') {
      this._handleTransfer(cmd).then(function () { finish(true); }, function () { finish(false); });
      return;
    }
    if (ep === 'play') {
      this._handlePlay(cmd).then(function () { finish(true); }, function () { finish(false); });
      return;
    }
    if (ep === 'pause') {
      this.posMs = this.currentPositionMs();
      this.posTs = Date.now();
      this.isPaused = true;
      this._autoPaused = false;
      this._emitUi({ type: 'pause' });
      this._schedulePush(4);
      finish(true);
      return;
    }
    if (ep === 'resume') {
      this.posTs = Date.now();
      this.isPaused = false;
      this._autoPaused = false;
      this.isPlaying = !!this.currentStream;
      this._emitUi({
        type: 'resume',
        seq: this.currentStream ? this.currentStream.seq : 0,
        positionMs: this.currentPositionMs(),
        volume: this.volume / MAX_VOL
      });
      this._schedulePush(4);
      finish(true);
      return;
    }
    if (ep === 'seek_to') {
      var target = Number(cmd.value || 0);
      if (cmd.relative === 'current') target = this.currentPositionMs() + target;
      this.posMs = Math.max(0, target);
      this.posTs = Date.now();
      this._emitUi({
        type: 'seek',
        seq: this.currentStream ? this.currentStream.seq : 0,
        positionMs: this.posMs,
        volume: this.volume / MAX_VOL,
        paused: this.isPaused
      });
      this._schedulePush(4);
      finish(true);
      return;
    }
    if (ep === 'skip_next') {
      this.nextTrack(true).then(function () { finish(true); }, function () { finish(false); });
      return;
    }
    if (ep === 'skip_prev') {
      this.prevTrack().then(function () { finish(true); }, function () { finish(false); });
      return;
    }
    if (ep === 'set_shuffling_context') {
      this.shuffling = !!(cmd.value === true || cmd.shuffling_context === true);
      this._schedulePush(4);
      finish(true);
      return;
    }
    if (ep === 'set_repeating_context') {
      this.repeatingContext = !!(cmd.value === true || cmd.repeating_context === true);
      this._schedulePush(4);
      finish(true);
      return;
    }
    if (ep === 'set_repeating_track') {
      this.repeatingTrack = !!(cmd.value === true || cmd.repeating_track === true);
      this._schedulePush(4);
      finish(true);
      return;
    }
    if (ep === 'set_options') {
      if (typeof cmd.shuffling_context === 'boolean') this.shuffling = cmd.shuffling_context;
      if (typeof cmd.repeating_context === 'boolean') this.repeatingContext = cmd.repeating_context;
      if (typeof cmd.repeating_track === 'boolean') this.repeatingTrack = cmd.repeating_track;
      this._schedulePush(4);
      finish(true);
      return;
    }
    if (ep === 'add_to_queue' && cmd.track && cmd.track.uri) {
      this.queueTracks.push({ uri: cmd.track.uri, uid: cmd.track.uid || ('q' + Date.now()), metadata: cmd.track.metadata || {} });
      this._schedulePush(4);
      finish(true);
      return;
    }
    if (ep === 'set_queue') {
      if (Array.isArray(cmd.next_tracks)) {
        this.queueTracks = cmd.next_tracks.filter(function (t) { return t && t.uri && t.provider === 'queue'; });
      }
      this._schedulePush(4);
      finish(true);
      return;
    }
    finish(true);
  } catch (e) {
    finish(false);
  }
};

function decodeContextTrackProto(buf) {
  var f = pb.decodeFields(buf);
  var uri = pb.getStr(f, 1, '');
  var uid = pb.getStr(f, 2, '');
  var gid = pb.getBytes(f, 3);
  var meta = pb.getMapSS(f, 4);
  if (!uri && gid && gid.length === 16) uri = 'spotify:track:' + core.hexToBase62(gid.toString('hex'));
  return { uri: uri, uid: uid, metadata: meta };
}

function decodeContextProto(buf) {
  var f = pb.decodeFields(buf);
  var ctx = {
    uri: pb.getStr(f, 1, ''),
    url: pb.getStr(f, 2, ''),
    metadata: pb.getMapSS(f, 3),
    pages: []
  };
  var pages = pb.all(f, 5);
  for (var i = 0; i < pages.length; i++) {
    var pf = pb.decodeFields(pages[i].v);
    var tlist = pb.all(pf, 4).map(function (x) { return decodeContextTrackProto(x.v); });
    ctx.pages.push({ page_url: pb.getStr(pf, 1, ''), next_page_url: pb.getStr(pf, 2, ''), tracks: tlist });
  }
  return ctx;
}

function flattenPages(pages) {
  var out = [];
  if (!Array.isArray(pages)) return out;
  for (var i = 0; i < pages.length; i++) {
    var trs = pages[i] && pages[i].tracks;
    if (!Array.isArray(trs)) continue;
    for (var j = 0; j < trs.length; j++) {
      var t = trs[j];
      if (t && t.uri && /^spotify:(track|episode):/.test(t.uri)) {
        out.push({ uri: t.uri, uid: t.uid || '', metadata: t.metadata || {} });
      }
    }
  }
  return out;
}

SpotifySpeaker.prototype._takeOver = function () {
  if (!this.active) {
    this.activationTs = this.lastClusterTs;
    this.active = true;
    this.activeSince = Date.now();
  }
  if (!this.sessionId) this.sessionId = crypto.randomBytes(16).toString('base64');
};

SpotifySpeaker.prototype._resolveContextTracks = function (ctxObj) {
  var self = this;
  var inline = ctxObj ? flattenPages(ctxObj.pages) : [];
  if (inline.length) return Promise.resolve({ tracks: inline, meta: (ctxObj && ctxObj.metadata) || {} });
  var target = (ctxObj && (ctxObj.url || ctxObj.uri)) || '';
  if (!target || !this.sp) return Promise.resolve({ tracks: [], meta: (ctxObj && ctxObj.metadata) || {} });
  return this.sp.resolveContext(target).then(function (resolved) {
    var list = flattenPages(resolved.pages);
    return { tracks: list, meta: Object.assign({}, (ctxObj && ctxObj.metadata) || {}, resolved.metadata || {}) };
  }).catch(function () {
    return { tracks: inline, meta: (ctxObj && ctxObj.metadata) || {} };
  });
};

SpotifySpeaker.prototype._handleTransfer = function (cmd) {
  var self = this;
  this._takeOver();
  var raw = typeof cmd.data === 'string' ? Buffer.from(cmd.data, 'base64') : Buffer.alloc(0);
  if (!raw.length) return Promise.resolve();

  var tf = pb.decodeFields(raw);
  var optBuf = pb.getBytes(tf, 1);
  if (optBuf) {
    var of = pb.decodeFields(optBuf);
    this.shuffling = pb.getBool(of, 1, false);
    this.repeatingContext = pb.getBool(of, 2, false);
    this.repeatingTrack = pb.getBool(of, 3, false);
  }

  var pbBuf = pb.getBytes(tf, 2);
  var curTrack = null;
  var startPos = 0;
  var paused = false;
  if (pbBuf) {
    var pf = pb.decodeFields(pbBuf);
    var ts = pb.getNum(pf, 1, 0);
    var pos = pb.getNum(pf, 2, 0);
    var spd = pb.getDouble(pf, 3, 1);
    paused = pb.getBool(pf, 4, false);
    var ctBuf = pb.getBytes(pf, 5);
    if (ctBuf) curTrack = decodeContextTrackProto(ctBuf);
    startPos = pos;
    if (!paused && spd > 0 && ts > 0) {
      var diff = Date.now() - ts;
      if (diff > 0 && diff < 600000) startPos += Math.round(diff * spd);
    }
  }
  if (cmd.options && cmd.options.restore_paused === 'pause') paused = true;
  if (cmd.options && cmd.options.restore_paused === 'resume') paused = false;

  var sessBuf = pb.getBytes(tf, 3);
  var ctxObj = null;
  var curUid = '';
  if (sessBuf) {
    var sf = pb.decodeFields(sessBuf);
    var poBuf = pb.getBytes(sf, 1);
    if (poBuf) this.playOrigin = { feature_identifier: pb.getStr(pb.decodeFields(poBuf), 1, '') };
    var cxBuf = pb.getBytes(sf, 2);
    if (cxBuf) ctxObj = decodeContextProto(cxBuf);
    curUid = pb.getStr(sf, 3, '');
  }

  var qBuf = pb.getBytes(tf, 4);
  this.queueTracks = [];
  if (qBuf) {
    var qf = pb.decodeFields(qBuf);
    this.queueTracks = pb.all(qf, 1).map(function (x) { return decodeContextTrackProto(x.v); }).filter(function (t) { return !!t.uri; });
  }

  this.contextUri = (ctxObj && ctxObj.uri) || (curTrack ? curTrack.uri : '');
  this.contextUrl = (ctxObj && ctxObj.url) || '';
  this.sessionId = crypto.randomBytes(16).toString('base64');

  return this._resolveContextTracks(ctxObj).then(function (res) {
    self.tracks = res.tracks;
    self.contextMeta = res.meta;
    var idx = -1;
    if (curUid) {
      for (var i = 0; i < self.tracks.length; i++) if (self.tracks[i].uid === curUid) { idx = i; break; }
    }
    if (idx < 0 && curTrack && curTrack.uri) {
      for (var j = 0; j < self.tracks.length; j++) if (self.tracks[j].uri === curTrack.uri) { idx = j; break; }
    }
    if (idx < 0 && curTrack && curTrack.uri) {
      self.tracks.unshift(curTrack);
      idx = 0;
    }
    if (idx < 0 && self.tracks.length) idx = 0;
    if (idx < 0) return;
    self.trackIdx = idx;
    return self._loadTrack(self.tracks[idx], startPos, paused);
  });
};

SpotifySpeaker.prototype._handlePlay = function (cmd) {
  var self = this;
  this._takeOver();
  var ctx = cmd.context || {};
  this.contextUri = ctx.uri || '';
  this.contextUrl = ctx.url || '';
  this.playOrigin = cmd.play_origin || { feature_identifier: '' };
  this.sessionId = crypto.randomBytes(16).toString('base64');
  this.queueTracks = [];

  var opts = cmd.options || {};
  if (opts.player_options_override) {
    var ov = opts.player_options_override;
    if (typeof ov.shuffling_context === 'boolean') this.shuffling = ov.shuffling_context;
    if (typeof ov.repeating_context === 'boolean') this.repeatingContext = ov.repeating_context;
    if (typeof ov.repeating_track === 'boolean') this.repeatingTrack = ov.repeating_track;
  }
  var paused = !!opts.initially_paused;
  var skipTo = opts.skip_to || {};

  return this._resolveContextTracks(ctx).then(function (res) {
    self.tracks = res.tracks;
    self.contextMeta = res.meta;
    if (!self.tracks.length && skipTo.track_uri) {
      self.tracks = [{ uri: skipTo.track_uri, uid: skipTo.track_uid || '', metadata: {} }];
    }
    var idx = 0;
    if (skipTo.track_uid) {
      for (var i = 0; i < self.tracks.length; i++) if (self.tracks[i].uid === skipTo.track_uid) { idx = i; break; }
    } else if (skipTo.track_uri) {
      for (var j = 0; j < self.tracks.length; j++) if (self.tracks[j].uri === skipTo.track_uri) { idx = j; break; }
    } else if (typeof skipTo.track_index === 'number' && skipTo.track_index >= 0 && skipTo.track_index < self.tracks.length) {
      idx = skipTo.track_index;
    }
    if (!self.tracks.length) return;
    self.trackIdx = idx;
    return self._loadTrack(self.tracks[idx], 0, paused);
  });
};

SpotifySpeaker.prototype._resolveTrackAudio = function (parsed) {
  var self = this;
  return this.sp.getTrackOrEpisodeMetadata(parsed).then(function (meta) {
    // Prefer OGG_VORBIS_320(2) -> OGG_VORBIS_160(1) -> OGG_VORBIS_96(0)
    var file = null;
    var pref = [2, 1, 0];
    for (var i = 0; i < pref.length && !file; i++) {
      for (var j = 0; j < meta.files.length; j++) {
        if (meta.files[j].format === pref[i]) { file = meta.files[j]; break; }
      }
    }
    if (!file) throw new Error('No Ogg Vorbis audio file available');
    return self.ap.requestAudioKey(meta.gid, file.fileId).then(function (aesKey) {
      return self.sp.resolveStorage(file.fileId, file.format).then(function (cdnUrl) {
        return core.httpsReq('GET', cdnUrl, { Range: 'bytes=0-0' }, null, 10000).then(function (hr) {
          var cr = hr.headers['content-range'] || '';
          var m = /\/(\d+)$/.exec(cr);
          var rawLen = m ? parseInt(m[1], 10) : parseInt(hr.headers['content-length'] || '0', 10);
          var oggLen = Math.max(0, rawLen - SPOTIFY_HEADER_LEN);
          return {
            uri: parsed.uri,
            meta: meta,
            fileId: file.fileId,
            fileFormat: file.format,
            aesKey: aesKey,
            cdnUrl: cdnUrl,
            oggLen: oggLen,
            at: Date.now()
          };
        });
      });
    });
  });
};

SpotifySpeaker.prototype._peekNextTrackItem = function () {
  if (this.queueTracks.length > 0) return this.queueTracks[0];
  if (!this.tracks.length || this.shuffling) return null;
  var ni = this.trackIdx + 1;
  if (ni >= this.tracks.length) ni = this.repeatingContext ? 0 : -1;
  return ni >= 0 ? this.tracks[ni] : null;
};

SpotifySpeaker.prototype._prewarmNextTrack = function () {
  var self = this;
  if (!this.enabled || !this.sp || !this.ap) return;
  var nextItem = this._peekNextTrackItem();
  if (!nextItem || !nextItem.uri) return;
  if (this._prewarmed && this._prewarmed.uri === nextItem.uri && (Date.now() - this._prewarmed.at) < 600000) return;
  var parsed = core.parseSpotifyUri(nextItem.uri);
  if (!parsed) return;
  this._resolveTrackAudio(parsed).then(function (info) {
    if (self.enabled) self._prewarmed = info;
  }).catch(function () {});
};

SpotifySpeaker.prototype._startTrackCache = function (cs) {
  var self = this;
  if (!cs || cs.aborted || !cs.oggLen || !isSafePublicHttpsUrl(cs.cdnUrl)) return;
  try { fs.mkdirSync(this.dataDir, { recursive: true }); } catch (e) {}
  cs.cachePath = path.join(this.dataDir, '.spot-cache-' + cs.seq + '.ogg');
  cs.cacheEmitter = new EventEmitter();
  cs.cacheEmitter.setMaxListeners(24);
  cs.cachedBytes = 0;
  cs.cacheDone = false;
  cs.cacheFailed = false;
  cs.retries = 0;
  try {
    cs.cacheFd = fs.openSync(cs.cachePath, 'w');
  } catch (e) {
    cs.cachePath = '';
    cs.cacheFd = -1;
    cs.cacheFailed = true;
    return;
  }

  function pumpDownload() {
    if (cs.aborted || cs.cacheDone || cs.cachedBytes >= cs.oggLen) {
      if (!cs.aborted && cs.cachedBytes >= cs.oggLen) {
        cs.cacheDone = true;
        if (cs.cacheFd >= 0) { try { fs.closeSync(cs.cacheFd); } catch (e) {} cs.cacheFd = -1; }
        cs.cacheEmitter.emit('done');
        self._prewarmNextTrack();
      }
      return;
    }
    if (!isSafePublicHttpsUrl(cs.cdnUrl)) {
      cs.cacheFailed = true;
      cs.cacheEmitter.emit('error');
      return;
    }
    var rawStart = cs.cachedBytes + SPOTIFY_HEADER_LEN;
    var rawEnd = cs.oggLen - 1 + SPOTIFY_HEADER_LEN;
    var u = urlMod.parse(cs.cdnUrl);
    var req = https.request({
      method: 'GET',
      hostname: u.hostname,
      port: u.port || 443,
      path: u.path,
      family: 4,
      agent: cdnAgent,
      headers: {
        'User-Agent': core.USER_AGENT,
        'Range': 'bytes=' + rawStart + '-' + rawEnd
      }
    }, function (upRes) {
      if (cs.aborted) { upRes.resume(); return; }
      if (upRes.statusCode !== 200 && upRes.statusCode !== 206) {
        upRes.resume();
        var code = upRes.statusCode;
        if ((code === 403 || code === 404 || code === 410) && cs.retries < 3 && self.sp && cs.fileId) {
          cs.retries++;
          self.sp.resolveStorage(cs.fileId, cs.fileFormat).then(function (newUrl) {
            if (!cs.aborted) { cs.cdnUrl = newUrl; pumpDownload(); }
          }).catch(function () { retryLater(); });
          return;
        }
        retryLater();
        return;
      }
      var decipher = core.makeAudioDecipherAt(cs.aesKey, rawStart);
      upRes.on('data', function (chunk) {
        if (cs.aborted || cs.cacheFd < 0) { upRes.destroy(); return; }
        try {
          var plain = decipher.update(chunk);
          if (plain.length) {
            var remaining = cs.oggLen - cs.cachedBytes;
            if (plain.length > remaining) plain = plain.slice(0, remaining);
            if (plain.length) {
              fs.writeSync(cs.cacheFd, plain, 0, plain.length, cs.cachedBytes);
              cs.cachedBytes += plain.length;
              cs.cacheEmitter.emit('progress');
            }
          }
        } catch (e) {
          upRes.destroy();
          retryLater();
        }
      });
      upRes.on('end', function () {
        if (cs.aborted) return;
        try {
          var tail = decipher.final();
          if (tail.length && cs.cacheFd >= 0 && cs.cachedBytes < cs.oggLen) {
            var rem2 = cs.oggLen - cs.cachedBytes;
            if (tail.length > rem2) tail = tail.slice(0, rem2);
            fs.writeSync(cs.cacheFd, tail, 0, tail.length, cs.cachedBytes);
            cs.cachedBytes += tail.length;
            cs.cacheEmitter.emit('progress');
          }
        } catch (e) {}
        if (cs.cachedBytes >= cs.oggLen) {
          cs.cacheDone = true;
          if (cs.cacheFd >= 0) { try { fs.closeSync(cs.cacheFd); } catch (e) {} cs.cacheFd = -1; }
          cs.cacheEmitter.emit('done');
          self._prewarmNextTrack();
        } else {
          retryLater();
        }
      });
      upRes.on('error', function () {
        if (!cs.aborted) retryLater();
      });
    });
    cs.bgReq = req;
    req.setTimeout(20000, function () { req.destroy(new Error('cache CDN timeout')); });
    req.on('error', function () {
      if (!cs.aborted) retryLater();
    });
    req.end();
  }

  function retryLater() {
    if (cs.aborted || cs.cacheDone) return;
    if (cs.retries >= 6) {
      cs.cacheFailed = true;
      if (cs.cacheFd >= 0) { try { fs.closeSync(cs.cacheFd); } catch (e) {} cs.cacheFd = -1; }
      cs.cacheEmitter.emit('error');
      return;
    }
    var delay = Math.min(4000, 450 * Math.pow(2, cs.retries++));
    clearTimeout(cs.retryTimer);
    cs.retryTimer = setTimeout(function () {
      cs.retryTimer = 0;
      pumpDownload();
    }, delay);
  }

  pumpDownload();
};

SpotifySpeaker.prototype._loadTrack = function (trackItem, startPosMs, paused) {
  var self = this;
  var parsed = core.parseSpotifyUri(trackItem && trackItem.uri);
  if (!parsed) return Promise.reject(new Error('Unsupported URI: ' + (trackItem && trackItem.uri)));

  var gen = ++this._loadGen;
  this.isBuffering = true;
  this.isPlaying = true;
  this.isPaused = !!paused;
  this.posMs = Math.max(0, Number(startPosMs) || 0);
  this.posTs = Date.now();

  var resolvedPromise;
  if (this._prewarmed && this._prewarmed.uri === parsed.uri && (Date.now() - this._prewarmed.at) < 600000) {
    var cachedInfo = this._prewarmed;
    this._prewarmed = null;
    resolvedPromise = Promise.resolve(cachedInfo);
  } else {
    resolvedPromise = this._resolveTrackAudio(parsed);
  }

  return resolvedPromise.then(function (info) {
    if (gen !== self._loadGen) return null;
    var seq = ++self.streamSeq;
    self._disposeStream(self.currentStream);
    var cs = {
      seq: seq,
      uri: parsed.uri,
      uid: trackItem.uid || '',
      rawMeta: trackItem.metadata || {},
      provider: trackItem.provider || 'context',
      meta: info.meta,
      fileId: info.fileId,
      fileFormat: info.fileFormat,
      aesKey: info.aesKey,
      cdnUrl: info.cdnUrl,
      oggLen: info.oggLen,
      playbackId: crypto.randomBytes(16).toString('hex'),
      aborted: false,
      cachePath: '',
      cacheFd: -1,
      cachedBytes: 0,
      cacheDone: false,
      cacheFailed: false,
      cacheEmitter: null,
      bgReq: null,
      retryTimer: 0
    };
    self.currentStream = cs;
    // Start progressive decrypted local flash cache immediately (eliminates Wi-Fi stutters!)
    self._startTrackCache(cs);
    self._autoPaused = false;
    self.isBuffering = false;
    self.isPlaying = true;
    self.isPaused = !!paused;
    self.posMs = info.meta.durationMs > 0 ? Math.min(info.meta.durationMs, Math.max(0, Number(startPosMs) || 0)) : Math.max(0, Number(startPosMs) || 0);
    self.posTs = Date.now();
    self._emitUi({
      type: 'load',
      seq: seq,
      url: '/api/spotify/stream/' + seq + '.ogg',
      positionMs: self.posMs,
      paused: self.isPaused,
      volume: self.volume / MAX_VOL,
      state: self.getState()
    });
    return self._pushState(4);
  }).catch(function (err) {
    if (gen === self._loadGen) {
      self.lastError = err ? err.message : 'load failed';
      self.isBuffering = false;
      self._emitUi({ type: 'state', state: self.getState() });
    }
    throw err;
  });
};

SpotifySpeaker.prototype.nextTrack = function (userInitiated) {
  if (!this.enabled) return Promise.resolve();
  if (!userInitiated && this.repeatingTrack && this.trackIdx >= 0 && this.tracks[this.trackIdx]) {
    return this._loadTrack(this.tracks[this.trackIdx], 0, false);
  }
  if (this.queueTracks.length > 0) {
    var q = this.queueTracks.shift();
    q.provider = 'queue';
    return this._loadTrack(q, 0, false);
  }
  if (!this.tracks.length) return Promise.resolve();
  var nextIdx;
  if (this.shuffling && this.tracks.length > 1) {
    nextIdx = Math.floor(Math.random() * this.tracks.length);
    if (nextIdx === this.trackIdx) nextIdx = (nextIdx + 1) % this.tracks.length;
  } else {
    nextIdx = this.trackIdx + 1;
    if (nextIdx >= this.tracks.length) {
      if (this.repeatingContext) nextIdx = 0;
      else {
        this.isPlaying = false;
        this.isPaused = false;
        this.posMs = 0;
        this._emitUi({ type: 'stop' });
        return this._pushState(4);
      }
    }
  }
  this.trackIdx = nextIdx;
  return this._loadTrack(this.tracks[nextIdx], 0, false);
};

SpotifySpeaker.prototype.prevTrack = function () {
  if (!this.enabled) return Promise.resolve();
  if (this.currentPositionMs() > 3000 && this.currentStream) {
    this.posMs = 0;
    this.posTs = Date.now();
    this._emitUi({ type: 'seek', positionMs: 0 });
    return this._pushState(4);
  }
  if (!this.tracks.length) return Promise.resolve();
  var prevIdx = this.trackIdx - 1;
  if (prevIdx < 0) prevIdx = this.repeatingContext ? (this.tracks.length - 1) : 0;
  this.trackIdx = prevIdx;
  return this._loadTrack(this.tracks[prevIdx], 0, false);
};

SpotifySpeaker.prototype.control = function (action) {
  if (!this.enabled) return Promise.resolve(false);
  if (action === 'toggle') {
    if (!this.currentStream) return Promise.resolve(false);
    if (this.isPaused) {
      this.posTs = Date.now();
      this.isPaused = false;
      this._autoPaused = false;
      this.isPlaying = true;
      this._emitUi({
        type: 'resume',
        seq: this.currentStream.seq,
        positionMs: this.currentPositionMs(),
        volume: this.volume / MAX_VOL
      });
    } else {
      this.posMs = this.currentPositionMs();
      this.posTs = Date.now();
      this.isPaused = true;
      this._autoPaused = false;
      this._emitUi({ type: 'pause' });
    }
    this._schedulePush(4);
    return Promise.resolve(true);
  }
  if (action === 'next') return this.nextTrack(true).then(function () { return true; }, function () { return false; });
  if (action === 'prev') return this.prevTrack().then(function () { return true; }, function () { return false; });
  if (action === 'seek_fwd' || action === 'seek_back') {
    var delta = action === 'seek_fwd' ? 10000 : -10000;
    this.posMs = Math.max(0, this.currentPositionMs() + delta);
    this.posTs = Date.now();
    this._emitUi({ type: 'seek', positionMs: this.posMs });
    this._schedulePush(4);
    return Promise.resolve(true);
  }
  if (action === 'stop') {
    this.isPlaying = false;
    this.isPaused = false;
    this._emitUi({ type: 'stop' });
    this._schedulePush(4);
    return Promise.resolve(true);
  }
  return Promise.resolve(false);
};

SpotifySpeaker.prototype.onUiDisconnected = function () {
  // When Free My TV UI closes or stays hidden, pause cleanly in Spotify Cloud so progress doesn't drift silently
  if (this.enabled && this.currentStream && this.isPlaying && !this.isPaused) {
    this.posMs = this.currentPositionMs();
    this.posTs = Date.now();
    this.isPaused = true;
    this._autoPaused = true;
    this._schedulePush(4);
  }
};

SpotifySpeaker.prototype.getResumePayload = function () {
  if (!this.enabled || !this.currentStream) return null;
  if (this._autoPaused) {
    this._autoPaused = false;
    this.isPaused = false;
    this.isPlaying = true;
    this.posTs = Date.now();
    this._schedulePush(4);
  }
  return {
    type: 'load',
    seq: this.currentStream.seq,
    url: '/api/spotify/stream/' + this.currentStream.seq + '.ogg',
    positionMs: this.currentPositionMs(),
    paused: !!this.isPaused || !this.isPlaying,
    volume: this.volume / MAX_VOL,
    state: this.getState()
  };
};

SpotifySpeaker.prototype.onPlayerEvent = function (ev) {
  if (!this.enabled || !ev || !this.currentStream) return;
  if (ev.seq && ev.seq !== this.currentStream.seq) return;
  if (ev.type === 'ended') {
    this.nextTrack(false).catch(function () {});
  } else if (ev.type === 'timeupdate' && typeof ev.positionMs === 'number') {
    this.posMs = Math.max(0, ev.positionMs);
    this.posTs = Date.now();
  } else if (ev.type === 'playing') {
    this.isBuffering = false;
    this.isPlaying = true;
    this.isPaused = false;
    this._autoPaused = false;
    if (typeof ev.positionMs === 'number') this.posMs = ev.positionMs;
    this.posTs = Date.now();
    this._schedulePush(4);
  } else if (ev.type === 'error') {
    this.lastError = 'audio element error';
    var cs = this.currentStream;
    // Try refreshing signed CDN URL once before skipping track (handles long pauses!)
    if (cs && !cs.refreshed && cs.fileId && this.sp) {
      cs.refreshed = true;
      var self = this;
      var resumePos = this.currentPositionMs();
      this.sp.resolveStorage(cs.fileId, cs.fileFormat).then(function (newUrl) {
        if (self.currentStream === cs) {
          cs.cdnUrl = newUrl;
          self._emitUi({
            type: 'load',
            seq: cs.seq,
            url: '/api/spotify/stream/' + cs.seq + '.ogg',
            positionMs: resumePos,
            paused: !!self.isPaused,
            volume: self.volume / MAX_VOL,
            state: self.getState()
          });
        }
      }).catch(function () {
        self.nextTrack(false).catch(function () {});
      });
      return;
    }
    this.nextTrack(false).catch(function () {});
  }
};

// MARK: - Live AES-128-CTR Decrypted Ogg Vorbis HTTP Range Streamer
function isSafePublicHttpsUrl(rawUrl) {
  try {
    var u = urlMod.parse(String(rawUrl || ''));
    if (u.protocol !== 'https:' || !u.hostname) return false;
    var h = u.hostname.toLowerCase();
    if (h === 'localhost' || /\.local$/i.test(h)) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return false;
    if (h.indexOf(':') >= 0) return false;
    return true;
  } catch (e) { return false; }
}

SpotifySpeaker.prototype.serveOggStream = function (req, res, seq, corsHeaders) {
  var hdrBase = Object.assign({ 'X-Content-Type-Options': 'nosniff' }, corsHeaders || {});
  var cs = this.currentStream;
  if (!cs || cs.seq !== seq || !cs.oggLen || !isSafePublicHttpsUrl(cs.cdnUrl)) {
    res.writeHead(404, Object.assign({ 'Content-Type': 'text/plain' }, hdrBase));
    res.end('no stream');
    return;
  }
  var total = cs.oggLen;
  var start = 0;
  var end = total - 1;
  var statusCode = 200;
  var rng = req.headers.range || '';
  var m = /^bytes=(\d*)-(\d*)$/.exec(rng.trim());
  if (m) {
    start = m[1] ? parseInt(m[1], 10) : 0;
    end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : (total - 1);
    if (isNaN(start) || isNaN(end) || start > end || start >= total) {
      res.writeHead(416, Object.assign({ 'Content-Range': 'bytes */' + total }, hdrBase));
      res.end();
      return;
    }
    statusCode = 206;
  }

  var outHdr = Object.assign({
    'Content-Type': 'audio/ogg',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1),
    'Cache-Control': 'no-store'
  }, hdrBase);
  if (statusCode === 206) outHdr['Content-Range'] = 'bytes ' + start + '-' + end + '/' + total;

  // FAST PATH A: Entire requested Range is ALREADY in TV local flash cache -> 0 ms network latency!
  if (cs.cachePath && !cs.cacheFailed && end < cs.cachedBytes) {
    res.writeHead(statusCode, outHdr);
    var rs = fs.createReadStream(cs.cachePath, { start: start, end: end, highWaterMark: 65536 });
    rs.on('error', function () { if (!res.writableEnded) res.end(); });
    req.on('close', function () { try { rs.destroy(); } catch (e) {} });
    rs.pipe(res);
    return;
  }

  // FAST PATH B: Progressive local flash cache stream (sequential playback while downloading!)
  if (cs.cachePath && !cs.cacheFailed && cs.cacheEmitter && start <= cs.cachedBytes + 65536) {
    res.writeHead(statusCode, outHdr);
    var pos = start;
    var rfd = -1;
    var closed = false;
    var waitingDrain = false;
    var chunkBuf = Buffer.allocUnsafe(65536);

    function cleanup() {
      if (closed) return;
      closed = true;
      if (cs.cacheEmitter) {
        cs.cacheEmitter.removeListener('progress', pumpLocal);
        cs.cacheEmitter.removeListener('done', pumpLocal);
        cs.cacheEmitter.removeListener('error', onCacheErr);
      }
      if (rfd >= 0) { try { fs.closeSync(rfd); } catch (e) {} rfd = -1; }
    }

    function onCacheErr() {
      cleanup();
      if (!res.writableEnded) res.end();
    }

    function pumpLocal() {
      if (closed || waitingDrain || res.writableEnded) return;
      if (rfd < 0) {
        try { rfd = fs.openSync(cs.cachePath, 'r'); }
        catch (e) { if (cs.cacheDone || cs.cacheFailed || cs.aborted) onCacheErr(); return; }
      }
      while (!closed && !waitingDrain && pos <= end) {
        var avail = Math.min(end + 1, cs.cachedBytes) - pos;
        if (avail <= 0) break;
        var toRead = Math.min(chunkBuf.length, avail);
        var n = 0;
        try { n = fs.readSync(rfd, chunkBuf, 0, toRead, pos); } catch (e) { onCacheErr(); return; }
        if (n <= 0) break;
        pos += n;
        var slice = Buffer.from(chunkBuf.slice(0, n));
        if (!res.write(slice)) {
          waitingDrain = true;
          res.once('drain', function () { waitingDrain = false; pumpLocal(); });
          return;
        }
      }
      if (pos > end) {
        cleanup();
        if (!res.writableEnded) res.end();
      } else if (cs.aborted || cs.cacheFailed || (cs.cacheDone && pos >= cs.cachedBytes)) {
        cleanup();
        if (!res.writableEnded) res.end();
      }
    }

    cs.cacheEmitter.on('progress', pumpLocal);
    cs.cacheEmitter.on('done', pumpLocal);
    cs.cacheEmitter.on('error', onCacheErr);
    req.on('close', cleanup);
    pumpLocal();
    return;
  }

  // PATH C: Far seek-ahead (e.g., Chromium probing end-of-file for duration or seeking ahead) via keepAlive CDN agent
  var rawStart = start + SPOTIFY_HEADER_LEN;
  var rawEnd = end + SPOTIFY_HEADER_LEN;
  var u = urlMod.parse(cs.cdnUrl);
  var upReq = https.request({
    method: 'GET',
    hostname: u.hostname,
    port: u.port || 443,
    path: u.path,
    family: 4,
    agent: cdnAgent,
    headers: {
      'User-Agent': core.USER_AGENT,
      'Range': 'bytes=' + rawStart + '-' + rawEnd
    }
  }, function (upRes) {
    if (upRes.statusCode !== 200 && upRes.statusCode !== 206) {
      res.writeHead(502, Object.assign({ 'Content-Type': 'text/plain' }, hdrBase));
      res.end('CDN HTTP ' + upRes.statusCode);
      upRes.resume();
      return;
    }
    res.writeHead(statusCode, outHdr);

    var decipher = core.makeAudioDecipherAt(cs.aesKey, rawStart);
    upRes.on('data', function (chunk) {
      try {
        var plain = decipher.update(chunk);
        if (plain.length && !res.writableEnded) {
          if (!res.write(plain)) {
            upRes.pause();
            res.once('drain', function () { upRes.resume(); });
          }
        }
      } catch (e) {
        upRes.destroy();
      }
    });
    upRes.on('end', function () {
      try {
        var tail = decipher.final();
        if (tail.length && !res.writableEnded) res.write(tail);
      } catch (e) {}
      if (!res.writableEnded) res.end();
    });
    upRes.on('error', function () {
      if (!res.writableEnded) res.end();
    });
  });

  upReq.setTimeout(20000, function () { upReq.destroy(new Error('CDN timeout')); });
  upReq.on('error', function () {
    if (!res.headersSent) {
      res.writeHead(502, Object.assign({ 'Content-Type': 'text/plain' }, hdrBase));
    }
    if (!res.writableEnded) res.end();
  });
  req.on('close', function () {
    try { upReq.destroy(); } catch (e) {}
  });
  upReq.end();
};

module.exports = SpotifySpeaker;
