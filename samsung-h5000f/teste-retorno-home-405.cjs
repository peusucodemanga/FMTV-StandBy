'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SELF = 'FreeMyTVio.FreeMyTV';
const HOME_VIEW = 'com.samsung.tv.homeupdateview';
const CSFS = 'com.samsung.tv.csfs';
const NETFLIX_TIZEN = 'org.tizen.netflix-app';
const NETFLIX_HUB = '3201907018807';
const YT_TIZEN = '9Ur5IzDKqV.TizenYouTube';
const YT_HUB = '111299001912';
const PRIME_TIZEN = 'org.tizen.primevideo';
const PRIME_HUB = '3201910019365';

const tvSrc = fs.readFileSync(path.join(__dirname, 'app', 'tv.js'), 'utf8');

function createTvSim(opts) {
  let now = 0;
  const queue = [];
  const intervals = {};
  let nextId = 1;
  const state = {
    hidden: false,
    back: [],
    apps8001: Object.assign({
      [NETFLIX_HUB]: { running: false, visible: false },
      [YT_HUB]: { running: false, visible: false },
      [PRIME_HUB]: { running: false, visible: false },
      '3201606009684': { running: false, visible: false }
    }, (opts && opts.apps8001) || {}),
    contexts: ((opts && opts.contexts) || [SELF]).slice()
  };

  function later(ms, fn) {
    const id = nextId++;
    queue.push({ id, at: now + ms, fn, cancelled: false });
    return id;
  }

  function XMLHttpRequest() {}
  XMLHttpRequest.prototype.open = function (m, url) {
    this.method = m;
    this.id = decodeURIComponent(url.split('/').pop());
  };
  XMLHttpRequest.prototype.setRequestHeader = function () {};
  XMLHttpRequest.prototype.send = function () {
    const x = this;
    later(18, function () {
      const rec = state.apps8001[x.id];
      x.readyState = 4;
      if (!rec) {
        x.status = 404;
        x.responseText = '{"code":404}';
      } else {
        x.status = 200;
        x.responseText = JSON.stringify({ id: x.id, running: !!rec.running, visible: !!rec.visible });
      }
      if (x.onreadystatechange) x.onreadystatechange();
    });
  };

  const doc = { documentElement: { className: '' }, addEventListener: function () {} };
  Object.defineProperty(doc, 'hidden', { get: function () { return state.hidden; } });

  const application = {
    getCurrentApplication: function () { return { appInfo: { id: SELF, version: '4.0.5' } }; },
    launch: function (id, ok) {
      if (id === SELF) { state.back.push(now); state.hidden = false; return; }
      if (ok) later(5, ok);
    },
    launchAppControl: function (ctrl, id) {
      if (id === SELF) { state.back.push(now); state.hidden = false; }
    },
    getAppsContext: function (ok) {
      later(4, function () {
        ok(state.contexts.map(function (c) { return { appId: c }; }));
      });
    }
  };

  const sandbox = {
    window: { tizen: { application, ApplicationControl: function () {} }, CONFIG: { homeButton: true, smartHub: true } },
    navigator: { userAgent: 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 8.0) AppleWebKit/537.36', language: 'pt-BR' },
    document: doc,
    localStorage: { getItem: function () { return null; }, setItem: function () {} },
    XMLHttpRequest,
    Date: { now: function () { return now; } },
    setTimeout: function (fn, ms) { return later(ms || 0, fn); },
    clearTimeout: function (id) {
      for (const q of queue) if (q.id === id) q.cancelled = true;
    },
    setInterval: function (fn, ms) {
      const id = nextId++;
      intervals[id] = true;
      (function tick() {
        later(state.hidden ? Math.max(ms, 1000) : ms, function () {
          if (intervals[id]) { fn(); tick(); }
        });
      })();
      return id;
    },
    clearInterval: function (id) { delete intervals[id]; }
  };
  sandbox.window.document = doc;
  vm.runInNewContext(tvSrc, sandbox, { filename: 'tv.js' });
  const TV = sandbox.TV;
  TV.returnHome(true);

  function advance(ms) {
    const target = now + ms;
    while (true) {
      let best = -1;
      for (let i = 0; i < queue.length; i++) {
        if (!queue[i].cancelled && queue[i].at <= target && (best < 0 || queue[i].at < queue[best].at)) best = i;
      }
      if (best < 0) break;
      const item = queue.splice(best, 1)[0];
      now = item.at;
      item.fn();
    }
    now = target;
  }

  // Mirrors home.js checkSelfHomeReturn logic against real TV.inspectForeground
  let gen = 0, g1 = 0, g2 = 0, g3 = 0;
  function clearGuards() { gen++; sandbox.clearTimeout(g1); sandbox.clearTimeout(g2); sandbox.clearTimeout(g3); }
  function triggerSelfHomeReturn(speakerOn) {
    clearGuards();
    if (!state.hidden || TV.isWatching()) return;
    const myGen = gen;
    let homeHits = 0;
    function probe(stepIdx) {
      if (myGen !== gen || !state.hidden || TV.isWatching()) return;
      TV.inspectForeground({ ignoreSpotify: !!speakerOn }, function (info) {
        if (myGen !== gen || !state.hidden || TV.isWatching() || !info) return;
        if (info.visibleAppId) { clearGuards(); TV.watchApp(info.visibleAppId); return; }
        if (info.newlyRunningId) { clearGuards(); TV.watchApp(info.newlyRunningId); return; }
        if (info.newExternalCtx) { clearGuards(); TV.watchApp(info.newExternalCtx); return; }
        if (info.homeUp === true) {
          homeHits++;
          if ((info.newHome && stepIdx >= 0) || homeHits >= 2) {
            clearGuards();
            TV.comeBack();
          }
        }
      });
    }
    g1 = sandbox.setTimeout(function () { probe(0); }, 320);
    g2 = sandbox.setTimeout(function () { probe(1); }, 760);
    g3 = sandbox.setTimeout(function () { probe(2); }, 1350);
  }

  return { TV, state, advance, triggerSelfHomeReturn };
}

// 1. Physical Netflix button (warm resume: already running in background, flips visible=true)
{
  const sim = createTvSim({
    apps8001: { [NETFLIX_HUB]: { running: true, visible: false } },
    contexts: [SELF, CSFS, NETFLIX_TIZEN]
  });
  sim.TV.snapshotRunning(true);
  sim.advance(100);
  // User presses physical Netflix button -> Free My TV hides, Netflix becomes visible=true
  sim.state.hidden = true;
  sim.state.apps8001[NETFLIX_HUB].visible = true;
  sim.triggerSelfHomeReturn(false);
  sim.advance(5000);
  assert.equal(sim.state.back.length, 0, 'Netflix warm button must NOT bounce back to Free My TV');
  assert.equal(sim.TV.isWatching(), true, 'Must start watching Netflix after physical button launch');

  // Later user presses Home inside Netflix -> Netflix becomes visible=false, Smart Hub opens
  sim.state.apps8001[NETFLIX_HUB].visible = false;
  sim.state.contexts.push(HOME_VIEW);
  sim.advance(2500);
  assert.equal(sim.state.back.length, 1, 'Pressing Home LATER inside Netflix must return to Free My TV');
  console.log('PASS 1: Physical Netflix button (warm) stays in Netflix + later Home returns to FMTV');
}

// 2. Physical Netflix button (cold boot: visible still false at 320ms, running flips false->true)
{
  const sim = createTvSim({ contexts: [SELF, CSFS] });
  sim.TV.snapshotRunning(true);
  sim.advance(100);
  sim.state.hidden = true;
  sim.state.apps8001[NETFLIX_HUB] = { running: true, visible: false };
  sim.state.contexts.push(NETFLIX_TIZEN);
  sim.triggerSelfHomeReturn(false);
  sim.advance(600);
  sim.state.apps8001[NETFLIX_HUB].visible = true;
  sim.advance(4000);
  assert.equal(sim.state.back.length, 0, 'Netflix cold boot via button must NOT bounce back');
  assert.equal(sim.TV.isWatching(), true, 'Cold-booted Netflix must be watched');
  console.log('PASS 2: Physical Netflix button (cold boot) stays in Netflix');
}

// 3. Physical Prime Video button while resident CSFS is in background
{
  const sim = createTvSim({ contexts: [SELF, CSFS] });
  sim.TV.snapshotRunning(true);
  sim.advance(100);
  sim.state.hidden = true;
  // Simulate slow app taking 500ms before appearing on 8001
  sim.triggerSelfHomeReturn(false);
  sim.advance(450);
  sim.state.apps8001[PRIME_HUB] = { running: true, visible: true };
  sim.state.contexts.push(PRIME_TIZEN);
  sim.advance(3000);
  assert.equal(sim.state.back.length, 0, 'Slow Prime Video remote button must NOT bounce back even with resident CSFS');
  assert.equal(sim.TV.isWatching(), true, 'Prime Video must be watched');
  console.log('PASS 3: Slow physical Prime Video button with resident CSFS stays open');
}

// 4. Physical Home button inside Free My TV (new Smart Hub homeupdateview) -> MUST snap back
{
  const sim = createTvSim({ contexts: [SELF] });
  sim.TV.snapshotRunning(true);
  sim.advance(100);
  sim.state.hidden = true;
  sim.state.contexts.push(HOME_VIEW);
  sim.triggerSelfHomeReturn(false);
  sim.advance(1500);
  assert.equal(sim.state.back.length, 1, 'Pressing Home inside FMTV must snap back to FMTV');
  console.log('PASS 4: Home button inside FMTV (new Smart Hub) snaps back cleanly');
}

// 5. Physical Home button inside Free My TV (resident CSFS already in baseline) -> MUST snap back on 2nd check
{
  const sim = createTvSim({ contexts: [SELF, CSFS] });
  sim.TV.snapshotRunning(true);
  sim.advance(100);
  sim.state.hidden = true;
  sim.triggerSelfHomeReturn(false);
  sim.advance(1500);
  assert.equal(sim.state.back.length, 1, 'Home press with resident CSFS must snap back after confirmation');
  console.log('PASS 5: Home button inside FMTV (resident CSFS) snaps back cleanly');
}

// 6. TV Settings / Source / Power off (no Smart Hub opened) -> MUST NOT snap back
{
  const sim = createTvSim({ contexts: [SELF] });
  sim.TV.snapshotRunning(true);
  sim.advance(100);
  sim.state.hidden = true;
  sim.state.contexts.push('org.tizen.menu');
  sim.triggerSelfHomeReturn(false);
  sim.advance(2000);
  assert.equal(sim.state.back.length, 0, 'Settings button must NOT bounce back to FMTV');
  console.log('PASS 6: Settings/Source/Power without Smart Hub never bounces back');
}

// 7. Inside YouTube (watched), user presses physical Netflix button -> MUST hand off watch to Netflix, NOT snap back!
{
  const sim = createTvSim({ contexts: [SELF] });
  sim.TV.snapshotRunning(true);
  sim.advance(100);
  sim.TV.launch(YT_TIZEN, null, function () {});
  sim.state.hidden = true;
  sim.state.apps8001[YT_HUB] = { running: true, visible: true };
  sim.state.contexts.push(YT_TIZEN);
  sim.advance(3000);
  assert.equal(sim.state.back.length, 0);

  // User presses physical Netflix button while watching YouTube!
  sim.state.apps8001[YT_HUB].visible = false;
  sim.state.apps8001[NETFLIX_HUB] = { running: true, visible: true };
  sim.state.contexts.push(NETFLIX_TIZEN);
  sim.advance(4000);
  assert.equal(sim.state.back.length, 0, 'Switching from YouTube to Netflix via remote button must NOT bounce back to FMTV');
  assert.equal(sim.TV.isWatching(), true, 'watchBack must hand off to Netflix');

  // Now user presses Home inside Netflix -> returns to FMTV!
  sim.state.apps8001[NETFLIX_HUB].visible = false;
  sim.state.contexts.push(HOME_VIEW);
  sim.advance(3000);
  assert.equal(sim.state.back.length, 1, 'Pressing Home inside handed-off Netflix must return to FMTV');
  console.log('PASS 7: Direct YouTube -> Netflix remote-button handoff works + later Home returns to FMTV');
}

console.log('ALL HOME-RETURN & REMOTE-BUTTON TESTS PASSED (7/7)!');
