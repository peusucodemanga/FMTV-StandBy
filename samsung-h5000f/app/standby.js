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

  var DEFAULT_SERVER = (window.CONFIG && window.CONFIG.standbyServer) || 'http://127.0.0.1:8765';
  var SERVICE_APP_ID = 'FreeMyTVio.Service';
  var V4_MIGRATED_KEY = 'h5000.standby.v4migrated';
  var bridgeInfo = { active: false, connected: false, peerConnected: false, qrUrl: '', expiresInSec: 0 };
  var lastServiceLaunchAt = 0;

  function isLocalTvUrl(u) {
    return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(String(u || '').trim());
  }

  function ensureTvService(done) {
    var now = Date.now();
    if (now - lastServiceLaunchAt < 2500) {
      if (done) done(true);
      return;
    }
    lastServiceLaunchAt = now;
    try {
      if (window.tizen && window.tizen.application && window.tizen.ApplicationControl) {
        var ctrl = new window.tizen.ApplicationControl('http://tizen.org/appcontrol/operation/service');
        window.tizen.application.launchAppControl(ctrl, SERVICE_APP_ID,
          function () { if (done) done(true); },
          function () { if (done) done(false); });
        return;
      }
    } catch (e) {}
    if (done) done(false);
  }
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
    if (typeof obj.saverBrightness === 'number' && obj.saverBrightness >= -80 && obj.saverBrightness <= 100) prefs.saverBrightness = Math.round(obj.saverBrightness);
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
    var v4done = localStorage.getItem(V4_MIGRATED_KEY) === '1';
    var savedS = localStorage.getItem(SERVER_KEY);
    if (!v4done && isLocalTvUrl(DEFAULT_SERVER)) {
      serverUrl = DEFAULT_SERVER;
      localStorage.setItem(SERVER_KEY, serverUrl);
      localStorage.setItem(V4_MIGRATED_KEY, '1');
    } else if (savedS && /^https?:\/\/.+/.test(savedS.trim())) {
      serverUrl = savedS.trim().replace(/\/+$/, '');
    }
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

  var SAVED='h5000.saved.v1', NEED_BACKUP='h5000.backup.pending.v1';
  var backupPending=false,writing=false,revision=0,backupRevision=0,saveTimer=0;
  var sendAt=0,sendFails=0,readAt=0,readFails=0,waiters=[],statusText='',readEpoch=0;
  var MEDIA_CAP=36*1024*1024, staged=Object.create(null), galleryGeneration=0;
  try{backupPending=localStorage.getItem(NEED_BACKUP)==='1';}catch(e){}
  function delay(failures){
    if(isLocalTvUrl(serverUrl)) return Math.min(6000, 750*Math.pow(2,Math.min(3,failures-1)));
    return Math.min(300000,15000*Math.pow(2,Math.min(5,failures-1)));
  }
  var bootFallbackItem = null;
  function saveBootFallbackToDB(entry) {
    openDB(function (db) {
      if (!db || !entry) return;
      try {
        var tx = db.transaction(STORE_NAME, 'readwrite');
        var store = tx.objectStore(STORE_NAME);
        store.clear();
        store.put({
          id: entry.id, name: entry.name, kind: 'image',
          mime: entry.mime || 'image/jpeg', dataUrl: entry.src || '',
          remoteUrl: entry.remoteUrl || '', size: entry.size || 0, order: 0
        });
      } catch (e) {}
    });
  }
  function cacheBootFallback(list){
    if(!list || !list.length) return;
    var pick = null;
    for(var i=0;i<list.length;i++){
      if(list[i].kind==='image' && list[i].id===prefs.wallpaperPin && list[i].size>0 && list[i].size<=6000000){ pick=list[i]; break; }
    }
    if(!pick){
      for(var j=0;j<list.length;j++){
        if(list[j].kind==='image' && list[j].size>0 && list[j].size<=2600000){ pick=list[j]; break; }
      }
    }
    if(!pick){
      for(var k=0;k<list.length;k++){
        if(list[k].kind==='image' && list[k].size>0 && list[k].size<=6000000){
          if(!pick || list[k].size < pick.size) pick=list[k];
        }
      }
    }
    if(!pick || !pick.remoteUrl) return;
    if(bootFallbackItem && bootFallbackItem.id===pick.id && bootFallbackItem.size===pick.size && bootFallbackItem.src) return;
    fetchDataUrl(pick.remoteUrl, pick.size, function(src){
      if(!src) return;
      bootFallbackItem = { id: pick.id, name: pick.name, kind: 'image', mime: pick.mime || 'image/jpeg', src: src, remoteUrl: pick.remoteUrl, size: pick.size };
      saveBootFallbackToDB(bootFallbackItem);
    });
  }
  function setBackupFlag(on){
    backupPending=on;
    try{if(on)localStorage.setItem(NEED_BACKUP,'1');else localStorage.removeItem(NEED_BACKUP);}catch(e){}
  }
  function safePrefs(v){
    var obj={},fields='language temperature theme darkFrom darkUntil blur weather saverWatch cornerClock topClock thickFocus saver dim forecast quotes coins cards hideAnimation shelf shelfConfig returnApp city latitude longitude keylessPicks rpdbStyle servicesOff openPicks boxInput liveInput inputsOrder inputsHidden homeReturns clockFormat liteUI numberKeys'.split(' ');
    fields.forEach(function(k){if(Object.prototype.hasOwnProperty.call(v,k))obj[k]=v[k];});
    return obj;
  }
  function validSaved(v){
    if(!Array.isArray(v))return [];
    return v.filter(function(x,i){return typeof x==='string' && /^tt\d+$/.test(x) && v.indexOf(x)===i;}).slice(0,500);
  }
  function snapshot(){
    var v=safePrefs(JSON.parse(localStorage.getItem(TV_PREFS_KEY)||'{}'));
    v.h5000SavedV1=validSaved(JSON.parse(localStorage.getItem(SAVED)||'[]'));
    return v;
  }
  function restoreMissing(remote){
    if(!remote||typeof remote!=='object')return;
    var changed=false;
    try{
      var normal=safePrefs(remote);
      if(!localStorage.getItem(TV_PREFS_KEY) && Object.keys(normal).length){
        localStorage.setItem(TV_PREFS_KEY,JSON.stringify(normal));changed=true;
      }
      if(localStorage.getItem(SAVED)===null && Array.isArray(remote.h5000SavedV1)){
        var ids=validSaved(remote.h5000SavedV1);
        localStorage.setItem(SAVED,JSON.stringify(ids));if(ids.length)changed=true;
      }else if(localStorage.getItem(SAVED)!==null && !Array.isArray(remote.h5000SavedV1)){
        setBackupFlag(true);
      }
    }catch(e){statusText='Sem espaço para restaurar preferências';}
    if(changed && tvPrefsRestoredCb)tvPrefsRestoredCb(normal);
  }
  function queueWrite(){
    clearTimeout(saveTimer);
    if(!online || writing || (!backupPending&&!localDirty))return;
    saveTimer=setTimeout(flushWrites,Math.max(320,sendAt-Date.now()));
  }
  function flushWrites(){
    if(!online||writing||Date.now()<sendAt||(!localDirty&&!backupPending)||document.hidden)return;
    var settings=localDirty, rev=settings?revision:backupRevision, base=serverUrl, ended=false;
    writing=true;
    function finish(ok,data){
      if(ended)return;ended=true;writing=false;
      if(base!==serverUrl){queueWrite();return;}
      if(!ok){
        sendAt=Date.now()+delay(++sendFails);
        statusText='Alterações pendentes · nova tentativa em breve';
        if(sendFails<4)queueWrite();
        return;
      }
      sendAt=0;sendFails=0;
      if(settings){
        if(rev===revision)localDirty=false;
        if(data && typeof data.version==='number')lastVersion=Math.max(lastVersion,data.version);
        persistMeta();
      }else if(rev===backupRevision)setBackupFlag(false);
      if(!backupPending&&!localDirty && statusText.indexOf('Alterações pendentes')===0)statusText='';
      queueWrite();
    }
    try{
      var x=new XMLHttpRequest();
      x.open('POST',base+(settings?'/api/settings':'/api/tvprefs'),true);
      x.timeout=4000;x.setRequestHeader('Content-Type','application/json');x.setRequestHeader('X-FMTV-Client','1');
      x.onload=function(){
        var r;try{r=JSON.parse(x.responseText);}catch(e){}
        finish(x.status===200 && r && r.ok===true,r);
      };
      x.onerror=x.onabort=x.ontimeout=function(){finish(false);};
      x.send(JSON.stringify(settings?prefs:snapshot()));
    }catch(e){finish(false);}
  }
  function backupTvPrefs(){backupRevision++;setBackupFlag(true);queueWrite();}
  function savePrefs(pushRemote){
    hasLocalPrefs=true;revision++;localDirty=true;persistMeta();
    if(pushRemote!==false)queueWrite();notify();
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
    // Read the current gallery before accepting the first remote manifest.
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
          for (var bi = 0; bi < items.length; bi++) {
            if (items[bi].kind === 'image' && items[bi].src) { bootFallbackItem = items[bi]; break; }
          }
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

  function saveItemsToDB(list,done){
    openDB(function(db){
      if(!db){done(false);return;}
      var tx,finished=false;
      function end(ok){if(!finished){finished=true;done(ok);}}
      try{
        tx=db.transaction(STORE_NAME,'readwrite');
        var store=tx.objectStore(STORE_NAME),keep=Object.create(null);
        tx.oncomplete=function(){end(true);};
        tx.onabort=tx.onerror=function(){end(false);};
        list.forEach(function(it,i){
          keep[it.id]=true;
          var old=items[i];
          if(old && old.id===it.id && old.name===it.name && old.src===it.src && old.remoteUrl===it.remoteUrl && old.size===it.size && old.kind===it.kind && old.mime===it.mime)return;
          store.put({id:it.id,name:it.name,kind:it.kind,mime:it.mime,dataUrl:it.src||'',remoteUrl:it.remoteUrl||'',size:it.size||0,order:i});
        });
        items.forEach(function(it){if(!keep[it.id])store.delete(it.id);});
      }catch(e){if(tx)try{tx.abort();}catch(ignored){}end(false);}
    });
  }
  function httpJson(url,done){
    var over=false;
    function end(err,data){if(!over){over=true;done(err,data);}}
    try{
      var x=new XMLHttpRequest();x.open('GET',url,true);x.timeout=4000;
      x.onload=function(){
        if(x.status!==200){end(new Error('HTTP '+x.status));return;}
        var value;try{value=JSON.parse(x.responseText);}catch(e){end(e);return;}
        end(null,value);
      };
      x.onabort=x.ontimeout=x.onerror=function(){end(new Error('offline'));};
      x.send();
    }catch(e){end(e);}
  }
  function fetchDataUrl(url,expected,done){
    var finished=false;
    function end(v){if(!finished){finished=true;done(v);}}
    try{
      var x=new XMLHttpRequest();x.open('GET',url,true);x.responseType='blob';x.timeout=12000;
      x.onload=function(){
        if(x.status!==200||!x.response||!x.response.size||(expected>0&&x.response.size!==expected)){end(null);return;}
        try{
          var reader=new FileReader();
          reader.onload=function(){end(typeof reader.result==='string'?reader.result:null);};
          reader.onerror=reader.onabort=function(){end(null);};
          reader.readAsDataURL(x.response);
        }catch(e){end(null);}
      };
      x.onabort=x.ontimeout=x.onerror=function(){end(null);};x.send();
    }catch(e){end(null);}
  }

  function sync(force,done){
    if(!force && Date.now()<readAt){if(done)done(false,statusText);return;}
    if(done)waiters.push(done);
    if(syncing)return;
    var base=serverUrl, epoch=readEpoch, finished=false;
    syncing=true;
    function end(ok,detail,redraw){
      if(finished)return;
      finished=true;syncing=false;
      if(epoch!==readEpoch){sync(true);return;}
      if(ok){readAt=0;readFails=0;}else readAt=Date.now()+delay(++readFails);
      statusText=ok?'':detail;
      var callbacks=waiters;waiters=[];
      if(redraw)notify();
      callbacks.forEach(function(cb){cb(ok,detail);});
    }
    httpJson(base+'/api/manifest',function(err,man){
      if(epoch!==readEpoch){end(false);return;}
      if(err || !man || !Array.isArray(man.photos) || typeof man.version!=='number'){
        var was=online;online=false;
        if (isLocalTvUrl(base)) {
          ensureTvService();
          end(false,'Iniciando serviço interno da TV…',was);
        } else {
          end(false,'PC indisponível · galeria mantida',was);
        }
        return;
      }
      var changed=!online || tvPaired!==!!man.tvPaired;
      online=true;tvPaired=!!man.tvPaired;
      if (man.bridge && typeof man.bridge === 'object') bridgeInfo = man.bridge;
      restoreMissing(man.tvPrefs||{});
      if(!localDirty && man.settings && (!hasLocalPrefs || man.version>lastVersion)){
        var before=JSON.stringify(prefs);
        applyPrefsObj(man.settings);hasLocalPrefs=true;
        changed=changed || before!==JSON.stringify(prefs);
      }
      if(man.triggerStandbyAt && man.triggerStandbyAt>lastTrigger){
        var first=lastTrigger===0;lastTrigger=man.triggerStandbyAt;
        if(!first && triggerCb)setTimeout(function(){triggerCb();},50);
      }
      if(changed){persistMeta();notify();}
      queueWrite();
      var onTvLocal = isLocalTvUrl(base);
      var old=Object.create(null),seen=Object.create(null),result=[],queue=[],total=0,streamed=0,invalid=false;
      items.forEach(function(it){old[it.id]=it;});
      var order=man.photos.map(function(it,i){return i;});
      order.sort(function(l,r){return Number((man.photos[r]||{}).id===prefs.wallpaperPin)-Number((man.photos[l]||{}).id===prefs.wallpaperPin);});
      order.forEach(function(i){
        var p=man.photos[i];
        if(!p || !p.id || seen[p.id] || typeof p.url!=='string' || !/^\/[^/]/.test(p.url)){invalid=true;return;}
        seen[p.id]=true;
        var size=Number(p.size)||0, k=p.kind || (/^video\//.test(p.mime)?'video':p.mime==='image/gif'?'gif':'image');
        var entry={id:p.id,name:p.name||'Mídia',kind:k,mime:p.mime||'',src:onTvLocal?(base+p.url):'',remoteUrl:base+p.url,size:size};
        result[i]=entry;
        if(size<0){invalid=true;return;}
        if(onTvLocal) return; // Files already live on TV flash disk (2.3 GB) — no IndexedDB copy needed!
        if((k==='video' && size>MAX_CACHE_BYTES)||total+size>MEDIA_CAP){
          streamed++;return;
        }
        total+=size;
        var prev=staged[p.id]||old[p.id];
        if(prev && prev.src && prev.size===size && prev.remoteUrl===entry.remoteUrl)entry.src=prev.src;
        else queue.push(entry);
      });
      if(invalid){end(false,'Lista de mídias inválida · galeria mantida');return;}
      staged=Object.create(null);
      var different=items.length!==result.length || result.some(function(v,i){
        var p=items[i];
        return !p||v.id!==p.id||v.size!==p.size||v.name!==p.name||v.remoteUrl!==p.remoteUrl||v.src!==p.src||v.kind!==p.kind||v.mime!==p.mime;
      });
      function complete(redraw){
        if(epoch!==readEpoch){end(false);return;}
        if(redraw){items=result;galleryGeneration++;}
        if(lastVersion<man.version || redraw){lastVersion=Math.max(lastVersion,man.version);persistMeta();}
        staged=Object.create(null);
        var msg = onTvLocal
          ? ('100% na TV · ' + result.length + (result.length === 1 ? ' mídia salva' : ' mídias salvas'))
          : (streamed ? (result.length-streamed)+' em cache · '+streamed+' via PC' : 'Galeria sincronizada · '+result.length+' mídia(s)');
        end(true, msg, redraw);
      }
      if(onTvLocal){
        complete(different);
        cacheBootFallback(result);
        return;
      }
      if(!different&&!queue.length){complete(false);return;}
      var pending=0,cursor=0,failed=0,committing=false;
      function pump(){
        if(finished||committing)return;
        if(epoch!==readEpoch){end(false);return;}
        while(pending<2 && cursor<queue.length){
          pending++;
          download(queue[cursor++]);
        }
        if(pending || committing || finished)return;
        if(failed){
          end(false,(result.length-failed-streamed)+' de '+(result.length-streamed)+' em cache · galeria anterior mantida',true);
          return;
        }
        committing=true;
        saveItemsToDB(result,function(ok){
          if(!ok){end(false,'Erro ao gravar na TV · galeria anterior mantida',true);return;}
          complete(true);
        });
      }
      function download(entry){
        fetchDataUrl(entry.remoteUrl,entry.size,function(src){
          pending--;
          if(src){entry.src=src;staged[entry.id]=entry;}else failed++;
          pump();
        });
      }
      result.forEach(function(entry){if(entry.src)staged[entry.id]=entry;});
      pump();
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
    serverUrl = clean; readEpoch++; staged=Object.create(null); readAt=sendAt=readFails=sendFails=0;
    lastVersion = 0;
    try { localStorage.setItem(SERVER_KEY, serverUrl); } catch (e) {}
    notify();
    sync(true);
    return true;
  }

  if (isLocalTvUrl(serverUrl)) {
    // Load instant IndexedDB fallback image FIRST (0ms, zero black screen on cold TV boot!), then wake service & sync!
    loadFromDB(function () {
      ensureTvService(function () {
        setTimeout(function () { sync(true); }, 550);
        setTimeout(function () { if (!online) sync(true); }, 1800);
      });
    });
  } else {
    loadFromDB(function () { sync(false); });
  }

  return {
    onChange: function (fn) { listeners.push(fn); },
    onTrigger: function (fn) { triggerCb = fn; },
    onTvPrefsRestored: function (fn) { tvPrefsRestoredCb = fn; },
    backupTvPrefs:backupTvPrefs,
    syncStatus:function(){return statusText;},
    galleryGeneration:function(){return galleryGeneration;},
    sync: sync,
    isOnline: function () { return online; },
    isOnTvService: function () { return isLocalTvUrl(serverUrl); },
    ensureTvService: ensureTvService,
    serverUrl: function () { return serverUrl; },
    setServer: setServer,
    bridgeStatus: function () { return bridgeInfo; },
    setBridgeStatus: function (bs) { if (bs && typeof bs === 'object') { bridgeInfo = bs; notify(); } },
    openBridge: function (rotate, done) {
      try {
        var x = new XMLHttpRequest(), over = false;
        x.open('POST', serverUrl + '/api/bridge/open', true);
        x.timeout = 12000;
        x.setRequestHeader('Content-Type', 'application/json');
        x.setRequestHeader('X-FMTV-Client', '1');
        x.onreadystatechange = function () {
          if (x.readyState !== 4 || over) return;
          over = true;
          var r = null;
          try { r = JSON.parse(x.responseText); } catch (e) {}
          if (r && r.bridge) { bridgeInfo = r.bridge; notify(); }
          if (done) done(!!(r && r.ok), (r && r.bridge) || bridgeInfo);
        };
        x.ontimeout = x.onerror = function () { if (!over) { over = true; if (done) done(false, bridgeInfo); } };
        x.send(JSON.stringify({ rotate: !!rotate }));
      } catch (e) { if (done) done(false, bridgeInfo); }
    },
    closeBridge: function (done) {
      try {
        var x = new XMLHttpRequest(), over = false;
        x.open('POST', serverUrl + '/api/bridge/close', true);
        x.timeout = 5000;
        x.setRequestHeader('Content-Type', 'application/json');
        x.setRequestHeader('X-FMTV-Client', '1');
        x.onreadystatechange = function () {
          if (x.readyState !== 4 || over) return;
          over = true;
          var r = null;
          try { r = JSON.parse(x.responseText); } catch (e) {}
          bridgeInfo = (r && r.bridge) || { active: false, connected: false, peerConnected: false, qrUrl: '', expiresInSec: 0 };
          notify();
          if (done) done(true, bridgeInfo);
        };
        x.ontimeout = x.onerror = function () { if (!over) { over = true; if (done) done(false, bridgeInfo); } };
        x.send('{}');
      } catch (e) { if (done) done(false, bridgeInfo); }
    },
    photos: activeMedia,
    fallbackImage: function () {
      if (bootFallbackItem && bootFallbackItem.src) return bootFallbackItem;
      var list = activeMedia();
      for (var i = 0; i < list.length; i++) {
        if (list[i].kind === 'image' && (list[i].src || list[i].remoteUrl)) return list[i];
      }
      return null;
    },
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
      var n = Math.max(-80, Math.min(100, Math.round(v)));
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
    spotifyTvAudio: function () { return true; },
    setSpotifyTvAudio: function () { prefs.spotifyTvAudio = true; savePrefs(); },
    spotifyAudioUrl: function () { return serverUrl + '/api/spotify/audio.wav?t=' + Date.now(); },
    spotifyEventsUrl: function () { return serverUrl + '/api/spotify/events'; },
    spotifyStreamUrl: function (seq) { return serverUrl + '/api/spotify/stream/' + seq + '.ogg'; },
    sendSpotifyPlayerEvent: function (ev) {
      try {
        var x = new XMLHttpRequest();
        x.open('POST', serverUrl + '/api/spotify/player-event', true);
        x.timeout = 4000;
        x.setRequestHeader('Content-Type', 'application/json');
        x.setRequestHeader('X-FMTV-Client', '1');
        x.send(JSON.stringify(ev || {}));
      } catch (e) {}
    },
    setSpeakerPower: function (on, done) {
      try {
        var x = new XMLHttpRequest(), over = false;
        x.open('POST', serverUrl + '/api/spotify/speaker-power', true);
        x.timeout = 18000;
        x.setRequestHeader('Content-Type', 'application/json');
        x.setRequestHeader('X-FMTV-Client', '1');
        x.onreadystatechange = function () {
          if (x.readyState !== 4 || over) return;
          over = true;
          var r = null;
          try { r = JSON.parse(x.responseText); } catch (e) {}
          if (done) done(x.status === 200 && (!r || r.ok !== false), r);
        };
        x.ontimeout = x.onerror = function () { if (!over) { over = true; if (done) done(false, null); } };
        x.send(JSON.stringify({ on: !!on }));
      } catch (e) { if (done) done(false, null); }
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
