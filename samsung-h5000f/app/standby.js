/*
 * Free My TV — Standby Photo Manager (H5000F)
 * - Stores uploaded photos permanently in TV IndexedDB so Standby works even with PC turned off.
 * - Syncs with local PC photo server via Wi-Fi when available (QR code mobile upload).
 * - Supports bundled default photos (window.H5000StandbyDefaults) and movie backdrop fallback.
 */
window.StandbyMgr = (function () {
  'use strict';

  var PREFS_KEY = 'h5000.standby.prefs.v1';
  var SERVER_KEY = 'h5000.standby.server.v1';
  var META_KEY = 'h5000.standby.meta.v1';
  var DB_NAME = 'fmtv_standby_db';
  var STORE_NAME = 'photos';

  var DEFAULT_SERVER = (window.CONFIG && window.CONFIG.standbyServer) || 'http://192.168.0.26:8765';
  var prefs = { mode: 'custom', idleMin: 3, intervalSec: 15, showClock: true };
  var serverUrl = DEFAULT_SERVER;
  var photos = [];       // [{id, name, src}] — in-memory ready-to-render list
  var online = false;
  var syncing = false;
  var lastVersion = 0;
  var lastTrigger = 0;
  var lastSyncText = '';
  var dbRef = null;
  var listeners = [];
  var triggerCb = null;

  try {
    var savedP = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
    if (savedP && typeof savedP === 'object') {
      if (/^(custom|picks|clock)$/.test(savedP.mode)) prefs.mode = savedP.mode;
      if (typeof savedP.idleMin === 'number') prefs.idleMin = savedP.idleMin;
      if (typeof savedP.intervalSec === 'number') prefs.intervalSec = savedP.intervalSec;
      if (typeof savedP.showClock === 'boolean') prefs.showClock = savedP.showClock;
    }
  } catch (e) {}

  try {
    var savedS = localStorage.getItem(SERVER_KEY);
    if (savedS && /^https?:\/\/.+/.test(savedS.trim())) serverUrl = savedS.trim().replace(/\/+$/, '');
  } catch (e) {}

  function savePrefs() {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) {}
    notify();
  }

  function notify() {
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](); } catch (e) {}
    }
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
        var req = store.getAll ? store.getAll() : null;
        if (req) {
          req.onsuccess = function () {
            var rows = req.result || [];
            rows.sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
            photos = rows.map(function (r) { return { id: r.id, name: r.name || 'Foto', src: r.dataUrl }; });
            notify();
            if (done) done();
          };
          req.onerror = function () { if (done) done(); };
        } else {
          var out = [];
          var cur = store.openCursor();
          cur.onsuccess = function (ev) {
            var c = ev.target.result;
            if (c) { out.push(c.value); c.continue(); }
            else {
              out.sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
              photos = out.map(function (r) { return { id: r.id, name: r.name || 'Foto', src: r.dataUrl }; });
              notify();
              if (done) done();
            }
          };
          cur.onerror = function () { if (done) done(); };
        }
      } catch (e) { if (done) done(); }
    });
  }

  function savePhotosToDB(list, done) {
    openDB(function (db) {
      if (!db) { if (done) done(); return; }
      try {
        var tx = db.transaction(STORE_NAME, 'readwrite');
        var store = tx.objectStore(STORE_NAME);
        store.clear();
        for (var i = 0; i < list.length; i++) {
          store.put({ id: list[i].id, name: list[i].name, dataUrl: list[i].src, order: i });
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
    x.timeout = 8000;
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
      // Remote trigger ("Ativar Standby na TV agora" from phone)
      if (man.triggerStandbyAt && man.triggerStandbyAt > lastTrigger) {
        var firstCheck = lastTrigger === 0;
        lastTrigger = man.triggerStandbyAt;
        if (!firstCheck && triggerCb) {
          setTimeout(function () { triggerCb(); }, 50);
        }
      }
      if (!force && man.version === lastVersion && wasOnline) {
        syncing = false;
        if (done) done(true);
        return;
      }
      // Apply remote settings if version bumped
      if (man.settings && man.version !== lastVersion && lastVersion !== 0) {
        var ms = man.settings;
        if (/^(custom|picks|clock)$/.test(ms.mode)) prefs.mode = ms.mode;
        if (typeof ms.idleMin === 'number') prefs.idleMin = ms.idleMin;
        if (typeof ms.intervalSec === 'number') prefs.intervalSec = ms.intervalSec;
        if (typeof ms.showClock === 'boolean') prefs.showClock = ms.showClock;
        try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) {}
      }

      var existing = {};
      for (var i = 0; i < photos.length; i++) existing[photos[i].id] = photos[i];
      var nextList = new Array(man.photos.length);
      var pending = 0;

      function finishSync() {
        var clean = [];
        for (var k = 0; k < nextList.length; k++) if (nextList[k]) clean.push(nextList[k]);
        photos = clean;
        lastVersion = man.version;
        lastSyncText = 'Sincronizado';
        try { localStorage.setItem(META_KEY, JSON.stringify({ version: lastVersion, count: photos.length })); } catch (e) {}
        savePhotosToDB(photos, function () {
          syncing = false;
          notify();
          if (done) done(true);
        });
      }

      if (!man.photos.length) {
        finishSync();
        return;
      }
      for (var j = 0; j < man.photos.length; j++) {
        (function (idx, item) {
          if (existing[item.id]) {
            nextList[idx] = { id: item.id, name: item.name || 'Foto', src: existing[item.id].src };
            return;
          }
          pending++;
          fetchDataUrl(base + item.url, function (dataUrl) {
            if (dataUrl) nextList[idx] = { id: item.id, name: item.name || 'Foto', src: dataUrl };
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
      out.push({ id: 'bundle-' + i, name: list[i].name || 'Foto', src: list[i].src });
    }
    return out;
  }

  function activePhotos() {
    if (photos.length) return photos.slice();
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

  // Load cached offline photos immediately on boot, then try background sync
  loadFromDB(function () {
    sync(false);
  });

  return {
    onChange: function (fn) { listeners.push(fn); },
    onTrigger: function (fn) { triggerCb = fn; },
    sync: sync,
    isOnline: function () { return online; },
    isSyncing: function () { return syncing; },
    serverUrl: function () { return serverUrl; },
    setServer: setServer,
    photos: activePhotos,
    uploadedCount: function () { return photos.length; },
    mode: function () { return prefs.mode; },
    setMode: function (m) { if (/^(custom|picks|clock)$/.test(m)) { prefs.mode = m; savePrefs(); } },
    idleMin: function () { return prefs.idleMin; },
    setIdleMin: function (m) { prefs.idleMin = m; savePrefs(); },
    idleMs: function () { return prefs.idleMin > 0 ? prefs.idleMin * 60000 : 0; },
    intervalSec: function () { return prefs.intervalSec; },
    setIntervalSec: function (s) { prefs.intervalSec = s; savePrefs(); },
    intervalMs: function () { return Math.max(4, prefs.intervalSec) * 1000; },
    showClock: function () { return prefs.showClock !== false; },
    setShowClock: function (on) { prefs.showClock = !!on; savePrefs(); }
  };
})();
