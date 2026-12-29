'use strict';
// Ephemeral End-to-End Encrypted Customization Bridge (MQTT 3.1.1 over WSS + AES-256-GCM)
// Security model:
// - CLOSED by default on boot (zero network traffic until user opens QR Code on TV).
// - Fresh 128-bit room + 256-bit AES-GCM key generated on each session open.
// - Key lives ONLY in URL fragment (#r=...&k=...) so GitHub Pages never sees it.
// - Every message encrypted end-to-end with AES-256-GCM + random 96-bit IV + AAD + anti-replay seq/ts.
// - Auto-closes after 15 min idle (30 min hard cap) or explicit close.

var crypto = require('crypto');
var EventEmitter = require('events').EventEmitter;
var tls = require('tls');

var BROKERS = [
  { host: 'broker.emqx.io', port: 8084, path: '/mqtt' },
  { host: 'broker.hivemq.com', port: 8884, path: '/mqtt' }
];
var PANEL_BASE_URL = 'https://peusucodemanga.github.io/FMTV-StandBy/painel/';
var IDLE_TTL_MS = 15 * 60 * 1000;
var HARD_TTL_MS = 30 * 60 * 1000;
var MAX_TS_SKEW_MS = 5 * 60 * 1000;
var MAX_FRAME_BYTES = 512 * 1024;

function b64uEncode(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// MARK: - Minimal MQTT 3.1.1 packet encoders/decoders
function encodeRemLen(n) {
  var out = [];
  do {
    var b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 128;
    out.push(b);
  } while (n > 0);
  return Buffer.from(out);
}

function mqttStr(s) {
  var b = Buffer.from(String(s), 'utf8');
  var h = Buffer.alloc(2);
  h.writeUInt16BE(b.length, 0);
  return Buffer.concat([h, b]);
}

function buildMqttConnect(clientId) {
  var vh = Buffer.concat([
    mqttStr('MQTT'),
    Buffer.from([4, 0x02, 0x00, 30]) // v3.1.1, cleanSession=1, keepAlive=30s
  ]);
  var pl = mqttStr(clientId);
  var body = Buffer.concat([vh, pl]);
  return Buffer.concat([Buffer.from([0x10]), encodeRemLen(body.length), body]);
}

function buildMqttSubscribe(pktId, topic) {
  var vh = Buffer.alloc(2);
  vh.writeUInt16BE(pktId & 0xffff, 0);
  var pl = Buffer.concat([mqttStr(topic), Buffer.from([0x00])]); // QoS 0
  var body = Buffer.concat([vh, pl]);
  return Buffer.concat([Buffer.from([0x82]), encodeRemLen(body.length), body]);
}

function buildMqttPublish(topic, payloadBuf) {
  var t = mqttStr(topic);
  var p = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf), 'utf8');
  var body = Buffer.concat([t, p]);
  return Buffer.concat([Buffer.from([0x30]), encodeRemLen(body.length), body]);
}

// MARK: - Lightweight RFC 6455 WSS + MQTT 3.1.1 client (zero external deps, TLS verified)
function MqttWssClient(broker) {
  EventEmitter.call(this);
  this.broker = broker;
  this.sock = null;
  this.wsBuf = Buffer.alloc(0);
  this.mqttBuf = Buffer.alloc(0);
  this.frag = null;
  this.pingTimer = 0;
  this.closed = false;
  this.ready = false;
  this.pktId = 1;
}
MqttWssClient.prototype = Object.create(EventEmitter.prototype);

MqttWssClient.prototype._sendWs = function (opcode, payload) {
  if (!this.sock || this.closed) return;
  var p = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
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

MqttWssClient.prototype.connect = function (clientId) {
  var self = this;
  return new Promise(function (resolve, reject) {
    var b = self.broker;
    var sock = tls.connect({
      host: b.host,
      port: b.port,
      servername: b.host,
      family: 4
    });
    self.sock = sock;
    var hsDone = false;
    var connAcked = false;
    var rawHdr = Buffer.alloc(0);
    var wsKey = crypto.randomBytes(16).toString('base64');
    var timer = setTimeout(function () {
      sock.destroy(new Error('MQTT WSS connect timeout'));
    }, 10000);

    function fail(err) {
      clearTimeout(timer);
      if (!connAcked) reject(err);
      else if (!self.closed) { self.close(); self.emit('disconnect', err); }
    }

    sock.once('secureConnect', function () {
      var req = 'GET ' + b.path + ' HTTP/1.1\r\n' +
        'Host: ' + b.host + '\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Key: ' + wsKey + '\r\n' +
        'Sec-WebSocket-Version: 13\r\n' +
        'Sec-WebSocket-Protocol: mqtt\r\n\r\n';
      sock.write(req);
    });

    self.once('_connack', function (rc) {
      clearTimeout(timer);
      if (rc !== 0) {
        sock.destroy();
        return reject(new Error('MQTT CONNACK rc=' + rc));
      }
      connAcked = true;
      self.ready = true;
      self.pingTimer = setInterval(function () {
        try { self._sendWs(0x2, Buffer.from([0xc0, 0x00])); } catch (e) {}
      }, 20000);
      resolve();
    });

    sock.on('data', function (chunk) {
      if (!hsDone) {
        rawHdr = Buffer.concat([rawHdr, chunk]);
        if (rawHdr.length > 16384) return fail(new Error('WS header too large'));
        var sep = rawHdr.indexOf('\r\n\r\n');
        if (sep < 0) return;
        var head = rawHdr.slice(0, sep).toString('ascii');
        if (head.indexOf('101 ') < 0) return fail(new Error('WS rejected: ' + head.split('\r\n')[0]));
        hsDone = true;
        self.wsBuf = rawHdr.slice(sep + 4);
        rawHdr = null;
        self._sendWs(0x2, buildMqttConnect(clientId));
        self._parseWs();
        return;
      }
      self.wsBuf = self.wsBuf.length ? Buffer.concat([self.wsBuf, chunk]) : chunk;
      if (self.wsBuf.length > MAX_FRAME_BYTES * 2) return fail(new Error('WS buffer overflow'));
      self._parseWs();
    });

    sock.on('error', fail);
    sock.on('close', function () { fail(new Error('MQTT WSS closed')); });
  });
};

MqttWssClient.prototype._parseWs = function () {
  var b = this.wsBuf;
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
    if (ln > MAX_FRAME_BYTES) {
      this.close();
      this.emit('disconnect', new Error('WS frame too large'));
      return;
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
      this._sendWs(0xa, payload);
    } else if (op === 0x8) {
      this.close();
      this.emit('disconnect', new Error('WS server close'));
      break;
    } else if (op === 0x2 || op === 0x1 || op === 0x0) {
      if (!this.frag) this.frag = [];
      this.frag.push(payload);
      if (fin) {
        var full = Buffer.concat(this.frag);
        this.frag = null;
        this.mqttBuf = this.mqttBuf.length ? Buffer.concat([this.mqttBuf, full]) : full;
        this._parseMqtt();
      }
    }
  }
  this.wsBuf = b;
};

MqttWssClient.prototype._parseMqtt = function () {
  var b = this.mqttBuf;
  while (b.length >= 2) {
    var ptype = b[0] >>> 4;
    var flags = b[0] & 0x0f;
    var mult = 1;
    var remLen = 0;
    var pos = 1;
    var done = false;
    while (pos < b.length && pos <= 4) {
      var enc = b[pos++];
      remLen += (enc & 0x7f) * mult;
      if ((enc & 0x80) === 0) { done = true; break; }
      mult *= 128;
    }
    if (!done) break;
    if (b.length < pos + remLen) break;
    var body = b.slice(pos, pos + remLen);
    b = b.slice(pos + remLen);

    if (ptype === 2 && body.length >= 2) {
      this.emit('_connack', body[1]);
    } else if (ptype === 3 && body.length >= 2) {
      var tLen = body.readUInt16BE(0);
      var qos = (flags >>> 1) & 3;
      var pStart = 2 + tLen + (qos > 0 ? 2 : 0);
      if (pStart <= body.length) {
        var topic = body.slice(2, 2 + tLen).toString('utf8');
        var msg = body.slice(pStart);
        this.emit('publish', topic, msg);
      }
    }
  }
  this.mqttBuf = b;
};

MqttWssClient.prototype.subscribe = function (topic) {
  if (!this.ready || this.closed) return;
  this._sendWs(0x2, buildMqttSubscribe(this.pktId++, topic));
};

MqttWssClient.prototype.publish = function (topic, buf) {
  if (!this.ready || this.closed) return;
  this._sendWs(0x2, buildMqttPublish(topic, buf));
};

MqttWssClient.prototype.close = function () {
  this.closed = true;
  this.ready = false;
  clearInterval(this.pingTimer);
  this.pingTimer = 0;
  try { if (this.sock) this.sock.destroy(); } catch (e) {}
  this.sock = null;
};

// MARK: - Ephemeral Encrypted Bridge Manager
function RemoteBridge(onCommand) {
  EventEmitter.call(this);
  this.onCommand = onCommand;
  this.active = false;
  this.connected = false;
  this.room = '';
  this.key = null;
  this.keyB64 = '';
  this.brokerIdx = 0;
  this.openedAt = 0;
  this.lastActivityAt = 0;
  this.expiresAt = 0;
  this.client = null;
  this.ttlTimer = 0;
  this.reconnectTimer = 0;
  this.seenSeq = Object.create(null); // cid -> highest seen seq
  this.outSeq = 1;
  this.peerConnected = false;
  this.lastError = '';
}
RemoteBridge.prototype = Object.create(EventEmitter.prototype);

RemoteBridge.prototype.getStatus = function () {
  var now = Date.now();
  var remMs = this.active ? Math.max(0, this.expiresAt - now) : 0;
  return {
    active: !!this.active,
    connected: !!this.connected,
    peerConnected: !!this.peerConnected,
    qrUrl: this.active ? (PANEL_BASE_URL + '#r=' + this.room + '&k=' + this.keyB64 + '&b=' + this.brokerIdx) : '',
    expiresInSec: Math.ceil(remMs / 1000),
    broker: this.active ? BROKERS[this.brokerIdx].host : '',
    lastError: this.lastError || ''
  };
};

RemoteBridge.prototype._encrypt = function (obj, dir) {
  var iv = crypto.randomBytes(12);
  var aad = Buffer.from(this.room + ':' + dir, 'utf8');
  var cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
  cipher.setAAD(aad);
  var plain = Buffer.from(JSON.stringify(obj), 'utf8');
  var ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  var tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([1]), iv, tag, ct]);
};

RemoteBridge.prototype._decrypt = function (buf, dir) {
  if (!Buffer.isBuffer(buf) || buf.length < 1 + 12 + 16 + 2) return null;
  if (buf[0] !== 1) return null;
  try {
    var iv = buf.slice(1, 13);
    var tag = buf.slice(13, 29);
    var ct = buf.slice(29);
    var aad = Buffer.from(this.room + ':' + dir, 'utf8');
    var dec = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    dec.setAAD(aad);
    dec.setAuthTag(tag);
    var plain = Buffer.concat([dec.update(ct), dec.final()]);
    return JSON.parse(plain.toString('utf8'));
  } catch (e) {
    return null;
  }
};

RemoteBridge.prototype._touch = function () {
  var now = Date.now();
  this.lastActivityAt = now;
  var hardEnd = this.openedAt + HARD_TTL_MS;
  this.expiresAt = Math.min(hardEnd, now + IDLE_TTL_MS);
};

RemoteBridge.prototype.open = function (forceRotate) {
  var self = this;
  var now = Date.now();
  if (this.active && !forceRotate && now < this.expiresAt - 60000) {
    this._touch();
    return Promise.resolve(this.getStatus());
  }
  this.close();
  this.active = true;
  this.connected = false;
  this.peerConnected = false;
  this.lastError = '';
  this.room = 'f' + b64uEncode(crypto.randomBytes(16));
  this.key = crypto.randomBytes(32);
  this.keyB64 = b64uEncode(this.key);
  this.openedAt = now;
  this.lastActivityAt = now;
  this.expiresAt = now + IDLE_TTL_MS;
  this.seenSeq = Object.create(null);
  this.outSeq = 1;

  this.ttlTimer = setInterval(function () {
    if (!self.active) return;
    if (Date.now() >= self.expiresAt) {
      self.close();
      self.emit('status', self.getStatus());
    }
  }, 5000);

  return this._connectBroker(0).then(function () {
    self.emit('status', self.getStatus());
    return self.getStatus();
  }).catch(function (err) {
    self.lastError = err ? err.message : 'bridge connect failed';
    self.emit('status', self.getStatus());
    return self.getStatus();
  });
};

RemoteBridge.prototype._connectBroker = function (startIdx) {
  var self = this;
  if (!this.active) return Promise.reject(new Error('bridge closed'));
  var idx = startIdx || 0;

  function tryOne() {
    if (!self.active) return Promise.reject(new Error('bridge closed'));
    if (idx >= BROKERS.length) return Promise.reject(new Error('All MQTT brokers failed'));
    var bIdx = idx++;
    var cl = new MqttWssClient(BROKERS[bIdx]);
    var cid = 'fmtv-tv-' + crypto.randomBytes(6).toString('hex');
    return cl.connect(cid).then(function () {
      if (!self.active) { cl.close(); return; }
      self.brokerIdx = bIdx;
      self.client = cl;
      self.connected = true;
      self.lastError = '';
      var inTopic = 'fmtv/s/' + self.room + '/c2t';
      cl.subscribe(inTopic);
      cl.on('publish', function (topic, payload) {
        if (topic === inTopic) self._handleIncoming(payload);
      });
      cl.on('disconnect', function () {
        self.connected = false;
        self.emit('status', self.getStatus());
        if (self.active && Date.now() < self.expiresAt) {
          clearTimeout(self.reconnectTimer);
          self.reconnectTimer = setTimeout(function () {
            if (self.active && Date.now() < self.expiresAt) {
              self._connectBroker(self.brokerIdx).catch(function () {});
            }
          }, 3000);
        }
      });
    }).catch(function () {
      cl.close();
      return tryOne();
    });
  }
  return tryOne();
};

RemoteBridge.prototype._sendReply = function (msg) {
  if (!this.active || !this.connected || !this.client) return;
  try {
    var payload = Object.assign({ seq: this.outSeq++, ts: Date.now() }, msg);
    var enc = this._encrypt(payload, 't2c');
    this.client.publish('fmtv/s/' + this.room + '/t2c', enc);
  } catch (e) {}
};

RemoteBridge.prototype.notifyPeer = function (eventName, data) {
  if (!this.active || !this.connected) return;
  this._sendReply({ ev: eventName, data: data || {} });
};

RemoteBridge.prototype._handleIncoming = function (rawBuf) {
  var self = this;
  if (!this.active || Date.now() >= this.expiresAt) return;
  var msg = this._decrypt(rawBuf, 'c2t');
  if (!msg || typeof msg !== 'object') return;
  // Timestamp & anti-replay check
  var now = Date.now();
  if (typeof msg.ts !== 'number' || Math.abs(now - msg.ts) > MAX_TS_SKEW_MS) return;
  var cid = typeof msg.cid === 'string' && /^[A-Za-z0-9_-]{4,32}$/.test(msg.cid) ? msg.cid : 'default';
  var seq = typeof msg.seq === 'number' ? msg.seq : 0;
  var prev = this.seenSeq[cid] || 0;
  if (seq <= prev) return;
  this.seenSeq[cid] = seq;

  this._touch();
  if (!this.peerConnected) {
    this.peerConnected = true;
    this.emit('status', this.getStatus());
  }

  var reqId = typeof msg.id === 'string' ? msg.id.slice(0, 40) : '';
  var op = typeof msg.op === 'string' ? msg.op : '';
  if (!op) return;

  Promise.resolve().then(function () {
    return self.onCommand(op, msg.data || {});
  }).then(function (result) {
    if (reqId) self._sendReply({ id: reqId, ok: true, data: result || {} });
  }).catch(function (err) {
    if (reqId) self._sendReply({ id: reqId, ok: false, error: (err && err.message) || 'error' });
  });
};

RemoteBridge.prototype.close = function () {
  this.active = false;
  this.connected = false;
  this.peerConnected = false;
  clearInterval(this.ttlTimer);
  this.ttlTimer = 0;
  clearTimeout(this.reconnectTimer);
  this.reconnectTimer = 0;
  if (this.client) {
    try { this.client.close(); } catch (e) {}
    this.client = null;
  }
  this.room = '';
  this.key = null;
  this.keyB64 = '';
  this.seenSeq = Object.create(null);
};

module.exports = RemoteBridge;
