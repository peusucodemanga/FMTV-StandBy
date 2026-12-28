/*
 * Free My TV — Standby Media, Wallpaper, Rich Clock & Persistence Manager (H5000F v2.6)
 */
window.StandbyMgr = (function () {
  'use strict';

  var PREFS_KEY = 'h5000.standby.prefs.v2';
  var VER_KEY = 'h5000.standby.ver.v2';
  var DIRTY_KEY = 'h5000.standby.dirty.v2';
  var SERVER_KEY = 'h5000.standby.server.v1';
  var TV_PREFS_KEY = 'fmtv.prefs';
  var DB_NAME = 'fmtv_standby_db_v2';
  var STORE_NAME = 'media';
  var MAX_CACHE_BYTES = 12 * 1024 * 1024;
  var LEGACY_COLORS = { white: '#FFFFFF', warm: '#FFE08A', ice: '#9FD8FF', mint: '#7CF5C8' };

  var DEFAULT_SERVER = (window.CONFIG && window.CONFIG.standbyServer) || 'http://192.168.0.26:8765';
  var prefs = {
    homeMode: 'standby',
    wallpaperPin: '',
    wallpaperFit: 'cover',
    wallpaperVeil: 40,
    wallpaperBlur: 0,
    wallpaperIntervalSec: 30,
    mode: 'custom',
    fitMode: 'contain',
    idleMin: 3,
    intervalSec: 15,
    mediaDurationSec: 180,
    ecoMin: 10,
    powerOffMin: 20,
    saverBrightness: 100,
    spotifyTvAudio: true,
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
  var serverUrl = DEFAULT_SERVER;
  var items = [];
  var online = false;
  var syncing = false;
  var lastVersion = 0;
  var localDirty = false;
  var hasLocalPrefs = false;
  var lastTrigger = 0;
  var tvPaired = false;
  var dbRef = null;
  var listeners = [];
  var triggerCb = null;
  var tvPrefsRestoredCb = null;

  function normHex(val, fallback) {
    if (typeof val !== 'string') return fallback;
    var v = val.trim();
    if (LEGACY_COLORS[v.toLowerCase()]) return LEGACY_COLORS[v.toLowerCase()];
    return /^#[0-9a-fA-F]{6}$/.test(v) ? v.toUpperCase() : fallback;
  }

  function applyPrefsObj(obj) {
    if (!obj || typeof obj !== 'object') return;
    if (/^(standby|picks|both)$/.test(obj.homeMode)) prefs.homeMode = obj.homeMode;
    if (typeof obj.wallpaperPin === 'string') prefs.wallpaperPin = obj.wallpaperPin.trim();
    if (/^(cover|contain)$/.test(obj.wallpaperFit)) prefs.wallpaperFit = obj.wallpaperFit;
    if (typeof obj.wallpaperVeil === 'number' && obj.wallpaperVeil >= 0 && obj.wallpaperVeil <= 90) prefs.wallpaperVeil = obj.wallpaperVeil;
    if (typeof obj.wallpaperBlur === 'number' && obj.wallpaperBlur >= 0 && obj.wallpaperBlur <= 40) prefs.wallpaperBlur = obj.wallpaperBlur;
    if (typeof obj.wallpaperIntervalSec === 'number' && obj.wallpaperIntervalSec >= 5) prefs.wallpaperIntervalSec = obj.wallpaperIntervalSec;
    if (/^(custom|picks|clock)$/.test(obj.mode)) prefs.mode = obj.mode;
    if (/^(contain|cover)$/.test(obj.fitMode)) prefs.fitMode = obj.fitMode;
    if (typeof obj.idleMin === 'number' && obj.idleMin >= 0) prefs.idleMin = obj.idleMin;
    if (typeof obj.intervalSec === 'number' && obj.intervalSec >= 4) prefs.intervalSec = obj.intervalSec;
    if (typeof obj.mediaDurationSec === 'number' && obj.mediaDurationSec >= 0) prefs.mediaDurationSec = obj.mediaDurationSec;
    if (typeof obj.ecoMin === 'number' && obj.ecoMin >= 0) prefs.ecoMin = obj.ecoMin;
    if (typeof obj.powerOffMin === 'number' && obj.powerOffMin >= 0) prefs.powerOffMin = obj.powerOffMin;
    if (typeof obj.saverBrightness === 'number' && obj.saverBrightness >= 10 && obj.saverBrightness <= 100) prefs.saverBrightness = Math.round(obj.saverBrightness);
    if (typeof obj.spotifyTvAudio === 'boolean') prefs.spotifyTvAudio = obj.spotifyTvAudio;
    if (typeof obj.showClock === 'boolean') prefs.showClock = obj.showClock;
    if (/^(glass|dark|none|outline|pill|neon)$/.test(obj.clockStyle)) prefs.clockStyle = obj.clockStyle;
    if (/^(modern|serif|mono|bold|thin|round)$/.test(obj.clockFont)) prefs.clockFont = obj.clockFont;
    if (typeof obj.clockBold === 'boolean') prefs.clockBold = obj.clockBold;
    if (/^(xxs|xs|small|medium|ml|large|xlarge|xxl)$/.test(obj.clockSize)) prefs.clockSize = obj.clockSize;
    if (/^(bl|br|cl|cr|tl|tr|center)$/.test(obj.clockPos)) prefs.clockPos = obj.clockPos;
    if (obj.clockColor !== undefined) prefs.clockColor = normHex(obj.clockColor, prefs.clockColor);
    if (typeof obj.clockStroke === 'number' && obj.clockStroke >= 0 && obj.clockStroke <= 10) prefs.clockStroke = obj.clockStroke;
    if (obj.clockStrokeColor !== undefined) prefs.clockStrokeColor = normHex(obj.clockStrokeColor, prefs.clockStrokeColor);
    if (/^(none|soft|strong|glow)$/.test(obj.clockShadow)) prefs.clockShadow = obj.clockShadow;
    if (typeof obj.clockOpacity === 'number' && obj.clockOpacity >= 20 && obj.clockOpacity <= 100) prefs.clockOpacity = obj.clockOpacity;
    if (typeof obj.clockSeconds === 'boolean') prefs.clockSeconds = obj.clockSeconds;
    if (typeof obj.clockDate === 'boolean') prefs.clockDate = obj.clockDate;
    if (/^(xxs|xs|small|medium|ml|large|xlarge|xxl)$/.test(obj.clockDateSize)) prefs.clockDateSize = obj.clockDateSize;
    if (typeof obj.clockDateWeight === 'number' && [300, 500, 600, 700, 800].indexOf(obj.clockDateWeight) >= 0) prefs.clockDateWeight = obj.clockDateWeight;
    if (typeof obj.hcFollowStandby === 'boolean') prefs.hcFollowStandby = obj.hcFollowStandby;
    if (typeof obj.hcShow === 'boolean') prefs.hcShow = obj.hcShow;
    if (/^(none|glass|dark|outline|pill|neon)$/.test(obj.hcStyle)) prefs.hcStyle = obj.hcStyle;
    if (/^(modern|serif|mono|bold|thin|round)$/.test(obj.hcFont)) prefs.hcFont = obj.hcFont;
    if (typeof obj.hcBold === 'boolean') prefs.hcBold = obj.hcBold;
    if (/^(xxs|xs|small|medium|ml|large|xlarge|xxl)$/.test(obj.hcSize)) prefs.hcSize = obj.hcSize;
    if (/^(tl|tc|ml|mr|cl|center|cr|bl|br)$/.test(obj.hcPos)) prefs.hcPos = obj.hcPos;
    if (obj.hcColor !== undefined) prefs.hcColor = obj.hcColor === 'auto' ? 'auto' : normHex(obj.hcColor, prefs.hcColor);
    if (typeof obj.hcStroke === 'number' && obj.hcStroke >= 0 && obj.hcStroke <= 10) prefs.hcStroke = obj.hcStroke;
    if (obj.hcStrokeColor !== undefined) prefs.hcStrokeColor = normHex(obj.hcStrokeColor, prefs.hcStrokeColor);
    if (/^(none|soft|strong|glow)$/.test(obj.hcShadow)) prefs.hcShadow = obj.hcShadow;
    if (typeof obj.hcOpacity === 'number' && obj.hcOpacity >= 20 && obj.hcOpacity <= 100) prefs.hcOpacity = obj.hcOpacity;
    if (typeof obj.hcSeconds === 'boolean') prefs.hcSeconds = obj.hcSeconds;
    if (typeof obj.hcDate === 'boolean') prefs.hcDate = obj.hcDate;
    if (/^(xxs|xs|small|medium|ml|large|xlarge|xxl)$/.test(obj.hcDateSize)) prefs.hcDateSize = obj.hcDateSize;
    if (typeof obj.hcDateWeight === 'number' && [300, 500, 600, 700, 800].indexOf(obj.hcDateWeight) >= 0) prefs.hcDateWeight = obj.hcDateWeight;
  }

  try {
    var rawP = localStorage.getItem(PREFS_KEY);
    if (rawP) { hasLocalPrefs = true; applyPrefsObj(JSON.parse(rawP)); }
    lastVersion = parseInt(localStorage.getItem(VER_KEY) || '0', 10) || 0;
    localDirty = localStorage.getItem(DIRTY_KEY) === '1';
  } catch (e) {}
  try {
    var savedS = localStorage.getItem(SERVER_KEY);
    if (savedS && /^https?:\/\/.+/.test(savedS.trim())) serverUrl = savedS.trim().replace(/\/+$/, '');
  } catch (e) {}

  function notify() {
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](); } catch (e) {}
    }
  }

  function persistMeta() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
      localStorage.setItem(VER_KEY, String(lastVersion));
      localStorage.setItem(DIRTY_KEY, localDirty ? '1' : '0');
    } catch (e) {}
  }

  function pushPrefsToServer(done) {
    if (!online) { if (done) done(false); return; }
    try {
      var x = new XMLHttpRequest(), over = false;
      x.open('POST', serverUrl + '/api/settings', true);
      x.timeout = 3500;
      x.setRequestHeader('Content-Type', 'application/json');
      x.setRequestHeader('X-FMTV-Client', '1');
      x.onreadystatechange = function () {
        if (x.readyState !== 4 || over) return;
        over = true;
        if (x.status === 200) {
          try {
            var res = JSON.parse(x.responseText);
            if (res && res.version) lastVersion = res.version;
          } catch (e) {}
          localDirty = false;
          persistMeta();
          if (done) done(true);
        } else if (done) done(false);
      };
      x.ontimeout = x.onerror = function () { if (!over) { over = true; if (done) done(false); } };
      x.send(JSON.stringify(prefs));
    } catch (e) { if (done) done(false); }
  }

  function backupTvPrefs() {
    if (!online) return;
    try {
      var raw = localStorage.getItem(TV_PREFS_KEY);
      if (!raw) return;
      var x = new XMLHttpRequest();
      x.open('POST', serverUrl + '/api/tvprefs', true);
      x.timeout = 3000;
      x.setRequestHeader('Content-Type', 'application/json');
      x.setRequestHeader('X-FMTV-Client', '1');
      x.send(raw);
    } catch (e) {}
  }

  function savePrefs(pushRemote) {
    hasLocalPrefs = true;
    localDirty = true;
    persistMeta();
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
      var wasPaired = tvPaired;
      tvPaired = !!man.tvPaired;
      if (wasPaired !== tvPaired) notify();

      // Restore TV prefs automatically ONLY if TV localStorage was wiped (e.g. after reinstall)
      try {
        if (!localStorage.getItem(TV_PREFS_KEY) && man.tvPrefs && Object.keys(man.tvPrefs).length) {
          localStorage.setItem(TV_PREFS_KEY, JSON.stringify(man.tvPrefs));
          if (tvPrefsRestoredCb) tvPrefsRestoredCb(man.tvPrefs);
        }
      } catch (e) {}

      // If TV has unsynced local changes made while PC was offline, push them to server first
      if (localDirty) {
        pushPrefsToServer(function () {
          syncing = false;
          sync(force, done);
        });
        return;
      }

      if (man.triggerStandbyAt && man.triggerStandbyAt > lastTrigger) {
        var firstCheck = lastTrigger === 0;
        lastTrigger = man.triggerStandbyAt;
        if (!firstCheck && triggerCb) setTimeout(function () { triggerCb(); }, 50);
      }
      if (!force && man.version === lastVersion && wasOnline && items.length === man.photos.length) {
        syncing = false;
        if (done) done(true);
        return;
      }
      // Only overwrite local settings when server has a genuinely newer version OR TV had no local prefs yet
      if (man.settings && (!hasLocalPrefs || man.version > lastVersion)) {
        applyPrefsObj(man.settings);
        hasLocalPrefs = true;
        persistMeta();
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
        persistMeta();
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
    onTvPrefsRestored: function (fn) { tvPrefsRestoredCb = fn; },
    backupTvPrefs: backupTvPrefs,
    sync: sync,
    isOnline: function () { return online; },
    serverUrl: function () { return serverUrl; },
    setServer: setServer,
    photos: activeMedia,
    uploadedCount: function () { return items.length; },
    homeMode: function () { return prefs.homeMode; },
    setHomeMode: function (m) { if (/^(standby|picks|both)$/.test(m)) { prefs.homeMode = m; savePrefs(); } },
    wallpaperPin: function () { return prefs.wallpaperPin; },
    setWallpaperPin: function (id) { prefs.wallpaperPin = String(id || ''); savePrefs(); },
    wallpaperFit: function () { return prefs.wallpaperFit; },
    setWallpaperFit: function (f) { if (/^(cover|contain)$/.test(f)) { prefs.wallpaperFit = f; savePrefs(); } },
    wallpaperVeil: function () { return prefs.wallpaperVeil; },
    setWallpaperVeil: function (v) { if (typeof v === 'number' && v >= 0 && v <= 90) { prefs.wallpaperVeil = v; savePrefs(); } },
    wallpaperBlur: function () { return prefs.wallpaperBlur; },
    setWallpaperBlur: function (v) { if (typeof v === 'number' && v >= 0 && v <= 40) { prefs.wallpaperBlur = v; savePrefs(); } },
    wallpaperIntervalSec: function () { return prefs.wallpaperIntervalSec; },
    setWallpaperIntervalSec: function (v) { if (typeof v === 'number' && v >= 5) { prefs.wallpaperIntervalSec = v; savePrefs(); } },
    wallpaperIntervalMs: function () { return Math.max(5, prefs.wallpaperIntervalSec) * 1000; },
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
    powerOffMin: function () { return prefs.powerOffMin; },
    setPowerOffMin: function (m) { prefs.powerOffMin = m; savePrefs(); },
    powerOffMs: function () { return prefs.powerOffMin > 0 ? prefs.powerOffMin * 60000 : 0; },
    saverBrightness: function () { return prefs.saverBrightness; },
    setSaverBrightness: function (v) {
      var n = Math.max(10, Math.min(100, Math.round(v)));
      if (n !== prefs.saverBrightness) { prefs.saverBrightness = n; savePrefs(); }
    },
    isTvPaired: function () { return tvPaired; },
    pairTv: function (done) {
      if (!online) { if (done) done(false, 'Servidor do PC offline'); return; }
      try {
        var x = new XMLHttpRequest(), over = false;
        x.open('POST', serverUrl + '/api/tv-pair', true);
        x.timeout = 28000;
        x.setRequestHeader('X-FMTV-Client', '1');
        x.onreadystatechange = function () {
          if (x.readyState !== 4 || over) return;
          over = true;
          var r = null;
          try { r = JSON.parse(x.responseText); } catch (e) {}
          if (r && r.ok) { tvPaired = true; notify(); }
          if (done) done(!!(r && r.ok), (r && r.error) || '');
        };
        x.ontimeout = x.onerror = function () { if (!over) { over = true; if (done) done(false, 'tempo esgotado'); } };
        x.send('{}');
      } catch (e) { if (done) done(false, 'erro'); }
    },
    requestTvPowerOff: function (done) {
      if (!online) { if (done) done(false); return; }
      try {
        var x = new XMLHttpRequest(), over = false;
        x.open('POST', serverUrl + '/api/tv-power-off', true);
        x.timeout = 10000;
        x.setRequestHeader('X-FMTV-Client', '1');
        x.onreadystatechange = function () {
          if (x.readyState !== 4 || over) return;
          over = true;
          var r = null;
          try { r = JSON.parse(x.responseText); } catch (e) {}
          if (done) done(!!(r && r.ok));
        };
        x.ontimeout = x.onerror = function () { if (!over) { over = true; if (done) done(false); } };
        x.send('{}');
      } catch (e) { if (done) done(false); }
    },
    spotifyTvAudio: function () { return prefs.spotifyTvAudio !== false; },
    setSpotifyTvAudio: function (on) { prefs.spotifyTvAudio = !!on; savePrefs(); },
    spotifyAudioUrl: function () { return serverUrl + '/api/spotify/audio.wav?t=' + Date.now(); },
    setSpeakerPower: function (on, done) {
      try {
        var x = new XMLHttpRequest(), over = false;
        x.open('POST', serverUrl + '/api/spotify/speaker-power', true);
        x.timeout = 6000;
        x.setRequestHeader('Content-Type', 'application/json');
        x.setRequestHeader('X-FMTV-Client', '1');
        x.onreadystatechange = function () {
          if (x.readyState !== 4 || over) return;
          over = true;
          if (done) done(x.status === 200);
        };
        x.ontimeout = x.onerror = function () { if (!over) { over = true; if (done) done(false); } };
        x.send(JSON.stringify({ on: !!on }));
      } catch (e) { if (done) done(false); }
    },
    getSpotifyState: function (done) {
      httpJson(serverUrl + '/api/spotify/state', function (err, data) {
        if (done) done(err ? null : data);
      });
    },
    controlSpotify: function (action, done) {
      try {
        var x = new XMLHttpRequest(), over = false;
        x.open('POST', serverUrl + '/api/spotify/control', true);
        x.timeout = 4500;
        x.setRequestHeader('Content-Type', 'application/json');
        x.setRequestHeader('X-FMTV-Client', '1');
        x.onreadystatechange = function () {
          if (x.readyState !== 4 || over) return;
          over = true;
          if (done) done(x.status === 200);
        };
        x.ontimeout = x.onerror = function () { if (!over) { over = true; if (done) done(false); } };
        x.send(JSON.stringify({ action: action }));
      } catch (e) { if (done) done(false); }
    },
    launchSpotifyPc: function (done) {
      try {
        var x = new XMLHttpRequest(), over = false;
        x.open('POST', serverUrl + '/api/spotify/launch-pc', true);
        x.timeout = 4500;
        x.setRequestHeader('Content-Type', 'application/json');
        x.setRequestHeader('X-FMTV-Client', '1');
        x.onreadystatechange = function () {
          if (x.readyState !== 4 || over) return;
          over = true;
          if (done) done(x.status === 200);
        };
        x.ontimeout = x.onerror = function () { if (!over) { over = true; if (done) done(false); } };
        x.send('{}');
      } catch (e) { if (done) done(false); }
    },
    showClock: function () { return prefs.showClock !== false; },
    setShowClock: function (on) { prefs.showClock = !!on; savePrefs(); },
    clockStyle: function () { return prefs.clockStyle; },
    setClockStyle: function (v) { if (/^(glass|dark|none|outline|pill|neon)$/.test(v)) { prefs.clockStyle = v; savePrefs(); } },
    clockFont: function () { return prefs.clockFont; },
    setClockFont: function (v) { if (/^(modern|serif|mono|bold|thin|round)$/.test(v)) { prefs.clockFont = v; savePrefs(); } },
    clockBold: function () { return prefs.clockBold === true; },
    setClockBold: function (on) { prefs.clockBold = !!on; savePrefs(); },
    clockSize: function () { return prefs.clockSize; },
    setClockSize: function (v) { if (/^(xxs|xs|small|medium|ml|large|xlarge|xxl)$/.test(v)) { prefs.clockSize = v; savePrefs(); } },
    clockPos: function () { return prefs.clockPos; },
    setClockPos: function (v) { if (/^(bl|br|cl|cr|tl|tr|center)$/.test(v)) { prefs.clockPos = v; savePrefs(); } },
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
    setClockDate: function (on) { prefs.clockDate = !!on; savePrefs(); },
    clockDateSize: function () { return prefs.clockDateSize; },
    setClockDateSize: function (v) { if (/^(xxs|xs|small|medium|ml|large|xlarge|xxl)$/.test(v)) { prefs.clockDateSize = v; savePrefs(); } },
    clockDateWeight: function () { return prefs.clockDateWeight; },
    setClockDateWeight: function (v) { if ([300, 500, 600, 700, 800].indexOf(v) >= 0) { prefs.clockDateWeight = v; savePrefs(); } },
    hcFollowStandby: function () { return prefs.hcFollowStandby === true; },
    setHcFollowStandby: function (on) { prefs.hcFollowStandby = !!on; savePrefs(); },
    hcShow: function () { return prefs.hcShow !== false; },
    setHcShow: function (on) { prefs.hcShow = !!on; savePrefs(); },
    hcStyle: function () { return prefs.hcStyle; },
    setHcStyle: function (v) { if (/^(none|glass|dark|outline|pill|neon)$/.test(v)) { prefs.hcStyle = v; savePrefs(); } },
    hcFont: function () { return prefs.hcFont; },
    setHcFont: function (v) { if (/^(modern|serif|mono|bold|thin|round)$/.test(v)) { prefs.hcFont = v; savePrefs(); } },
    hcBold: function () { return prefs.hcBold === true; },
    setHcBold: function (on) { prefs.hcBold = !!on; savePrefs(); },
    hcSize: function () { return prefs.hcSize; },
    setHcSize: function (v) { if (/^(xxs|xs|small|medium|ml|large|xlarge|xxl)$/.test(v)) { prefs.hcSize = v; savePrefs(); } },
    hcPos: function () { return prefs.hcPos; },
    setHcPos: function (v) { if (/^(tl|tc|ml|mr|cl|center|cr|bl|br)$/.test(v)) { prefs.hcPos = v; savePrefs(); } },
    hcColor: function () { return prefs.hcColor; },
    setHcColor: function (v) { prefs.hcColor = v === 'auto' ? 'auto' : normHex(v, prefs.hcColor); savePrefs(); },
    hcStroke: function () { return prefs.hcStroke; },
    setHcStroke: function (v) { if (typeof v === 'number' && v >= 0 && v <= 10) { prefs.hcStroke = v; savePrefs(); } },
    hcStrokeColor: function () { return prefs.hcStrokeColor; },
    setHcStrokeColor: function (v) { prefs.hcStrokeColor = normHex(v, prefs.hcStrokeColor); savePrefs(); },
    hcShadow: function () { return prefs.hcShadow; },
    setHcShadow: function (v) { if (/^(none|soft|strong|glow)$/.test(v)) { prefs.hcShadow = v; savePrefs(); } },
    hcOpacity: function () { return prefs.hcOpacity; },
    setHcOpacity: function (v) { if (typeof v === 'number' && v >= 20 && v <= 100) { prefs.hcOpacity = v; savePrefs(); } },
    hcSeconds: function () { return prefs.hcSeconds === true; },
    setHcSeconds: function (on) { prefs.hcSeconds = !!on; savePrefs(); },
    hcDate: function () { return prefs.hcDate !== false; },
    setHcDate: function (on) { prefs.hcDate = !!on; savePrefs(); },
    hcDateSize: function () { return prefs.hcDateSize; },
    setHcDateSize: function (v) { if (/^(xxs|xs|small|medium|ml|large|xlarge|xxl)$/.test(v)) { prefs.hcDateSize = v; savePrefs(); } },
    hcDateWeight: function () { return prefs.hcDateWeight; },
    setHcDateWeight: function (v) { if ([300, 500, 600, 700, 800].indexOf(v) >= 0) { prefs.hcDateWeight = v; savePrefs(); } },
    homeClockEffective: function () {
      var f = prefs.hcFollowStandby === true;
      return {
        show: prefs.hcShow !== false,
        pos: prefs.hcPos,
        style: f ? prefs.clockStyle : prefs.hcStyle,
        font: f ? prefs.clockFont : prefs.hcFont,
        bold: f ? (prefs.clockBold === true) : (prefs.hcBold === true),
        size: f ? prefs.clockSize : prefs.hcSize,
        color: f ? prefs.clockColor : prefs.hcColor,
        stroke: f ? prefs.clockStroke : prefs.hcStroke,
        strokeColor: f ? prefs.clockStrokeColor : prefs.hcStrokeColor,
        shadow: f ? prefs.clockShadow : prefs.hcShadow,
        opacity: f ? prefs.clockOpacity : prefs.hcOpacity,
        seconds: f ? (prefs.clockSeconds === true) : (prefs.hcSeconds === true),
        date: f ? (prefs.clockDate !== false) : (prefs.hcDate !== false),
        dateSize: f ? prefs.clockDateSize : prefs.hcDateSize,
        dateWeight: f ? prefs.clockDateWeight : prefs.hcDateWeight
      };
    }
  };
})();
