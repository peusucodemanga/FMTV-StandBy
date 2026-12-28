/*
 * Free My TV — Standby Media, Rich Clock & Eco Manager (H5000F v2.4)
 */
window.StandbyMgr = (function () {
  'use strict';

  var PREFS_KEY = 'h5000.standby.prefs.v2';
  var SERVER_KEY = 'h5000.standby.server.v1';
  var DB_NAME = 'fmtv_standby_db_v2';
  var STORE_NAME = 'media';
  var MAX_CACHE_BYTES = 12 * 1024 * 1024;
  var LEGACY_COLORS = { white: '#FFFFFF', warm: '#FFE08A', ice: '#9FD8FF', mint: '#7CF5C8' };

  var DEFAULT_SERVER = (window.CONFIG && window.CONFIG.standbyServer) || 'http://192.168.0.26:8765';
  var prefs = {
    mode: 'custom',
    fitMode: 'contain',
    idleMin: 3,
    intervalSec: 15,
    mediaDurationSec: 180,
    ecoMin: 10,
    showClock: true,
    clockStyle: 'glass',
    clockFont: 'modern',
    clockSize: 'medium',
    clockPos: 'bl',
    clockColor: '#FFFFFF',
    clockStroke: 0,
    clockStrokeColor: '#000000',
    clockShadow: 'soft',
    clockOpacity: 100,
    clockSeconds: false,
    clockDate: true
  };
  var serverUrl = DEFAULT_SERVER;
  var items = [];
  var online = false;
  var syncing = false;
  var lastVersion = 0;
  var lastTrigger = 0;
  var dbRef = null;
  var listeners = [];
  var triggerCb = null;

  function normHex(val, fallback) {
    if (typeof val !== 'string') return fallback;
    var v = val.trim();
    if (LEGACY_COLORS[v.toLowerCase()]) return LEGACY_COLORS[v.toLowerCase()];
    return /^#[0-9a-fA-F]{6}$/.test(v) ? v.toUpperCase() : fallback;
  }

  function applyPrefsObj(obj) {
    if (!obj || typeof obj !== 'object') return;
    if (/^(custom|picks|clock)$/.test(obj.mode)) prefs.mode = obj.mode;
    if (/^(contain|cover)$/.test(obj.fitMode)) prefs.fitMode = obj.fitMode;
    if (typeof obj.idleMin === 'number' && obj.idleMin >= 0) prefs.idleMin = obj.idleMin;
    if (typeof obj.intervalSec === 'number' && obj.intervalSec >= 4) prefs.intervalSec = obj.intervalSec;
    if (typeof obj.mediaDurationSec === 'number' && obj.mediaDurationSec >= 0) prefs.mediaDurationSec = obj.mediaDurationSec;
    if (typeof obj.ecoMin === 'number' && obj.ecoMin >= 0) prefs.ecoMin = obj.ecoMin;
    if (typeof obj.showClock === 'boolean') prefs.showClock = obj.showClock;
    if (/^(glass|dark|none|outline|pill|neon)$/.test(obj.clockStyle)) prefs.clockStyle = obj.clockStyle;
    if (/^(modern|serif|mono|bold|thin|round)$/.test(obj.clockFont)) prefs.clockFont = obj.clockFont;
    if (/^(small|medium|large|xlarge)$/.test(obj.clockSize)) prefs.clockSize = obj.clockSize;
    if (/^(bl|br|tl|tr|center)$/.test(obj.clockPos)) prefs.clockPos = obj.clockPos;
    if (obj.clockColor !== undefined) prefs.clockColor = normHex(obj.clockColor, prefs.clockColor);
    if (typeof obj.clockStroke === 'number' && obj.clockStroke >= 0 && obj.clockStroke <= 10) prefs.clockStroke = obj.clockStroke;
    if (obj.clockStrokeColor !== undefined) prefs.clockStrokeColor = normHex(obj.clockStrokeColor, prefs.clockStrokeColor);
    if (/^(none|soft|strong|glow)$/.test(obj.clockShadow)) prefs.clockShadow = obj.clockShadow;
    if (typeof obj.clockOpacity === 'number' && obj.clockOpacity >= 20 && obj.clockOpacity <= 100) prefs.clockOpacity = obj.clockOpacity;
    if (typeof obj.clockSeconds === 'boolean') prefs.clockSeconds = obj.clockSeconds;
    if (typeof obj.clockDate === 'boolean') prefs.clockDate = obj.clockDate;
  }

  try { applyPrefsObj(JSON.parse(localStorage.getItem(PREFS_KEY) || 'null')); } catch (e) {}
  try {
    var savedS = localStorage.getItem(SERVER_KEY);
    if (savedS && /^https?:\/\/.+/.test(savedS.trim())) serverUrl = savedS.trim().replace(/\/+$/, '');
  } catch (e) {}

  function notify() {
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](); } catch (e) {}
    }
  }

  function pushPrefsToServer() {
    if (!online) return;
    try {
      var x = new XMLHttpRequest();
      x.open('POST', serverUrl + '/api/settings', true);
      x.timeout = 3000;
      x.setRequestHeader('Content-Type', 'application/json');
      x.send(JSON.stringify(prefs));
    } catch (e) {}
  }

  function savePrefs(pushRemote) {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) {}
    if (pushRemote !== false) pushPrefsToServer();
    notify();
  }

  function openDB(done) {
    if (dbRef) { done(dbRef); return; }
    if (!window.indexedDB) { done(null); return; }
    try {
      var req = window.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function (e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      };
      req.onsuccess = function (e) { dbRef = e.target.result; done(dbRef); };
      req.onerror = function () { done(null); };
    } catch (e) { done(null); }
  }

  function loadFromDB(done) {
    openDB(function (db) {
      if (!db) { if (done) done(); return; }
      try {
        var tx = db.transaction(STORE_NAME, 'readonly');
        var store = tx.objectStore(STORE_NAME);
        var finish = function (rows) {
          rows.sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
          items = rows.map(function (r) {
            return { id: r.id, name: r.name || 'Mídia', kind: r.kind || 'image', mime: r.mime || 'image/jpeg', src: r.dataUrl || '', remoteUrl: r.remoteUrl || '', size: r.size || 0 };
          });
          notify();
          if (done) done();
        };
        if (store.getAll) {
          var req = store.getAll();
          req.onsuccess = function () { finish(req.result || []); };
          req.onerror = function () { if (done) done(); };
        } else {
          var out = [], cur = store.openCursor();
          cur.onsuccess = function (ev) {
            var c = ev.target.result;
            if (c) { out.push(c.value); c.continue(); } else finish(out);
          };
          cur.onerror = function () { if (done) done(); };
        }
      } catch (e) { if (done) done(); }
    });
  }

  function saveItemsToDB(list, done) {
    openDB(function (db) {
      if (!db) { if (done) done(); return; }
      try {
        var tx = db.transaction(STORE_NAME, 'readwrite');
        var store = tx.objectStore(STORE_NAME);
        store.clear();
        for (var i = 0; i < list.length; i++) {
          var it = list[i];
          store.put({ id: it.id, name: it.name, kind: it.kind, mime: it.mime, dataUrl: it.src || '', remoteUrl: it.remoteUrl || '', size: it.size || 0, order: i });
        }
        tx.oncomplete = function () { if (done) done(); };
        tx.onerror = function () { if (done) done(); };
      } catch (e) { if (done) done(); }
    });
  }

  function httpJson(url, done) {
    var x = new XMLHttpRequest(), over = false;
    x.open('GET', url, true);
    x.timeout = 4000;
    x.onreadystatechange = function () {
      if (x.readyState !== 4 || over) return;
      over = true;
      if (x.status !== 200) { done(new Error('HTTP ' + x.status)); return; }
      try { done(null, JSON.parse(x.responseText)); } catch (e) { done(e); }
    };
    x.ontimeout = x.onerror = function () { if (!over) { over = true; done(new Error('offline')); } };
    try { x.send(); } catch (e) { if (!over) { over = true; done(e); } }
  }

  function fetchDataUrl(url, done) {
    var x = new XMLHttpRequest(), over = false;
    x.open('GET', url, true);
    x.responseType = 'blob';
    x.timeout = 12000;
    x.onload = function () {
      if (over) return;
      over = true;
      if (x.status !== 200 || !x.response) { done(null); return; }
      var reader = new FileReader();
      reader.onloadend = function () { done(typeof reader.result === 'string' ? reader.result : null); };
      reader.onerror = function () { done(null); };
      reader.readAsDataURL(x.response);
    };
    x.ontimeout = x.onerror = function () { if (!over) { over = true; done(null); } };
    try { x.send(); } catch (e) { if (!over) { over = true; done(null); } }
  }

  function sync(force, done) {
    if (syncing) { if (done) done(online); return; }
    syncing = true;
    var base = serverUrl;
    httpJson(base + '/api/manifest', function (err, man) {
      if (err || !man || !Array.isArray(man.photos)) {
        syncing = false;
        if (online) { online = false; notify(); }
        if (done) done(false);
        return;
      }
      var wasOnline = online;
      online = true;
      if (man.triggerStandbyAt && man.triggerStandbyAt > lastTrigger) {
        var firstCheck = lastTrigger === 0;
        lastTrigger = man.triggerStandbyAt;
        if (!firstCheck && triggerCb) setTimeout(function () { triggerCb(); }, 50);
      }
      if (!force && man.version === lastVersion && wasOnline) {
        syncing = false;
        if (done) done(true);
        return;
      }
      if (man.settings && man.version !== lastVersion) {
        applyPrefsObj(man.settings);
        try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) {}
      }

      var existing = {};
      for (var i = 0; i < items.length; i++) existing[items[i].id] = items[i];
      var nextList = new Array(man.photos.length);
      var pending = 0;

      function finishSync() {
        var clean = [];
        for (var k = 0; k < nextList.length; k++) if (nextList[k]) clean.push(nextList[k]);
        items = clean;
        lastVersion = man.version;
        saveItemsToDB(items, function () {
          syncing = false;
          notify();
          if (done) done(true);
        });
      }

      if (!man.photos.length) { finishSync(); return; }
      for (var j = 0; j < man.photos.length; j++) {
        (function (idx, item) {
          var kind = item.kind || (item.mime && item.mime.indexOf('video/') === 0 ? 'video' : item.mime === 'image/gif' ? 'gif' : 'image');
          var remoteUrl = base + item.url;
          var prev = existing[item.id];
          if (kind === 'video' && (item.size || 0) > MAX_CACHE_BYTES) {
            nextList[idx] = { id: item.id, name: item.name || 'Vídeo', kind: kind, mime: item.mime || 'video/mp4', src: '', remoteUrl: remoteUrl, size: item.size || 0 };
            return;
          }
          if (prev && prev.src) {
            nextList[idx] = { id: item.id, name: item.name || 'Mídia', kind: kind, mime: item.mime || prev.mime, src: prev.src, remoteUrl: remoteUrl, size: item.size || prev.size };
            return;
          }
          pending++;
          fetchDataUrl(remoteUrl, function (dataUrl) {
            if (dataUrl || kind === 'video') {
              nextList[idx] = { id: item.id, name: item.name || 'Mídia', kind: kind, mime: item.mime || 'image/jpeg', src: dataUrl || '', remoteUrl: remoteUrl, size: item.size || 0 };
            }
            if (--pending === 0) finishSync();
          });
        })(j, man.photos[j]);
      }
      if (pending === 0) finishSync();
    });
  }

  function bundledPhotos() {
    var list = window.H5000StandbyDefaults || [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      out.push({ id: 'bundle-' + i, name: list[i].name || 'Foto', kind: list[i].kind || 'image', mime: list[i].mime || 'image/jpeg', src: list[i].src, remoteUrl: '' });
    }
    return out;
  }

  function activeMedia() {
    if (items.length) return items.filter(function (it) { return !!(it.src || (online && it.remoteUrl)); });
    return bundledPhotos();
  }

  function setServer(url) {
    var clean = String(url || '').trim().replace(/\/+$/, '');
    if (clean && !/^https?:\/\//i.test(clean)) clean = 'http://' + clean;
    if (!/^https?:\/\/[A-Za-z0-9._-]+(:\d{1,5})?$/i.test(clean)) return false;
    serverUrl = clean;
    lastVersion = 0;
    try { localStorage.setItem(SERVER_KEY, serverUrl); } catch (e) {}
    notify();
    sync(true);
    return true;
  }

  loadFromDB(function () { sync(false); });

  return {
    onChange: function (fn) { listeners.push(fn); },
    onTrigger: function (fn) { triggerCb = fn; },
    sync: sync,
    isOnline: function () { return online; },
    serverUrl: function () { return serverUrl; },
    setServer: setServer,
    photos: activeMedia,
    uploadedCount: function () { return items.length; },
    mode: function () { return prefs.mode; },
    setMode: function (m) { if (/^(custom|picks|clock)$/.test(m)) { prefs.mode = m; savePrefs(); } },
    fitMode: function () { return prefs.fitMode; },
    setFitMode: function (f) { if (/^(contain|cover)$/.test(f)) { prefs.fitMode = f; savePrefs(); } },
    idleMin: function () { return prefs.idleMin; },
    setIdleMin: function (m) { prefs.idleMin = m; savePrefs(); },
    idleMs: function () { return prefs.idleMin > 0 ? prefs.idleMin * 60000 : 0; },
    intervalSec: function () { return prefs.intervalSec; },
    setIntervalSec: function (s) { prefs.intervalSec = s; savePrefs(); },
    intervalMs: function () { return Math.max(4, prefs.intervalSec) * 1000; },
    mediaDurationSec: function () { return prefs.mediaDurationSec; },
    setMediaDurationSec: function (s) { prefs.mediaDurationSec = s; savePrefs(); },
    mediaDurationMs: function () { return prefs.mediaDurationSec > 0 ? prefs.mediaDurationSec * 1000 : 0; },
    ecoMin: function () { return prefs.ecoMin; },
    setEcoMin: function (m) { prefs.ecoMin = m; savePrefs(); },
    ecoMs: function () { return prefs.ecoMin > 0 ? prefs.ecoMin * 60000 : 0; },
    showClock: function () { return prefs.showClock !== false; },
    setShowClock: function (on) { prefs.showClock = !!on; savePrefs(); },
    clockStyle: function () { return prefs.clockStyle; },
    setClockStyle: function (v) { if (/^(glass|dark|none|outline|pill|neon)$/.test(v)) { prefs.clockStyle = v; savePrefs(); } },
    clockFont: function () { return prefs.clockFont; },
    setClockFont: function (v) { if (/^(modern|serif|mono|bold|thin|round)$/.test(v)) { prefs.clockFont = v; savePrefs(); } },
    clockSize: function () { return prefs.clockSize; },
    setClockSize: function (v) { if (/^(small|medium|large|xlarge)$/.test(v)) { prefs.clockSize = v; savePrefs(); } },
    clockPos: function () { return prefs.clockPos; },
    setClockPos: function (v) { if (/^(bl|br|tl|tr|center)$/.test(v)) { prefs.clockPos = v; savePrefs(); } },
    clockColor: function () { return prefs.clockColor; },
    setClockColor: function (v) { prefs.clockColor = normHex(v, prefs.clockColor); savePrefs(); },
    clockStroke: function () { return prefs.clockStroke; },
    setClockStroke: function (v) { if (typeof v === 'number' && v >= 0 && v <= 10) { prefs.clockStroke = v; savePrefs(); } },
    clockStrokeColor: function () { return prefs.clockStrokeColor; },
    setClockStrokeColor: function (v) { prefs.clockStrokeColor = normHex(v, prefs.clockStrokeColor); savePrefs(); },
    clockShadow: function () { return prefs.clockShadow; },
    setClockShadow: function (v) { if (/^(none|soft|strong|glow)$/.test(v)) { prefs.clockShadow = v; savePrefs(); } },
    clockOpacity: function () { return prefs.clockOpacity; },
    setClockOpacity: function (v) { if (typeof v === 'number' && v >= 20 && v <= 100) { prefs.clockOpacity = v; savePrefs(); } },
    clockSeconds: function () { return prefs.clockSeconds === true; },
    setClockSeconds: function (on) { prefs.clockSeconds = !!on; savePrefs(); },
    clockDate: function () { return prefs.clockDate !== false; },
    setClockDate: function (on) { prefs.clockDate = !!on; savePrefs(); }
  };
})();
