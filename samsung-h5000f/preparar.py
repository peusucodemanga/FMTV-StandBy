import hashlib
import json
import pathlib
import re
import subprocess
import xml.dom.minidom
import zipfile

base = pathlib.Path(__file__).resolve().parent
dist = base / 'app'
dist.mkdir(exist_ok=True)
build = base.parent / 'build'
src = build / 'FreeMyTV-H5000F-base.wgt'
assert hashlib.sha256(src.read_bytes()).hexdigest() == '7027ce2e2e3922034fddc3d7dc20b5af14a9f2fee91adf983e29374c28f988bc'

with zipfile.ZipFile(src) as z:
    files = {f: z.read(f) for f in z.namelist() if not f.endswith('/')}


def read(name):
    return (base / name).read_text(encoding='utf-8-sig')


def put(name, data):
    files[name] = data.encode('utf-8')


def once(s, a, b):
    assert s.count(a) == 1, (a, s.count(a))
    return s.replace(a, b)


# 1. Local streaming catalog
labels = dict(
    netflix='Netflix', prime='Prime Video', disney='Disney+', max='HBO Max',
    appletv='Apple TV', globoplay='Globoplay', paramount='Paramount+', crunchyroll='Crunchyroll'
)
animation = ['tt2096673', 'tt2953050', 'tt13622970', 'tt0398286']
picks = []
items = json.loads(read('todos.json'))
for p in items:
    app = p['app']
    tid = p['id']
    assert re.fullmatch('tt[0-9]+', tid)

    def art(kind):
        a = next((base / 'mini').glob(tid + '-' + kind + '.*'))
        assert a.suffix in ('.jpg', '.webp', '.png')
        f = 'art/' + a.name
        files[f] = a.read_bytes()
        return f

    kind = 'movie' if p['kind'] == 'movie' else 'tv'
    year = str(p.get('year') or '')[:4]
    assert re.fullmatch(r'\d{4}', year), (tid, year)
    picks.append(dict(
        id=tid, app=app, source='local', title=p['title'], kind=kind,
        service=labels[app],
        meta='   ·   '.join([labels[app], 'Filme' if kind == 'movie' else 'Série', year]),
        poster=art('p'), backdrop=art('b'),
        animation=(app == 'crunchyroll' or tid in animation)
    ))
assert len(set(p['id'] for p in picks)) == len(picks)
put('catalogo.js', 'window.H5000Picks=' + json.dumps(picks, ensure_ascii=False, separators=(',', ':')) + ';\n')

# 2. Bundled offline Standby media (optional: drop files in atualizacao/standby/)
standby_defaults = []
sdir = base / 'standby'
if sdir.is_dir():
    for idx, fp in enumerate(sorted(sdir.iterdir())):
        ext = fp.suffix.lower()
        if fp.is_file() and ext in ('.jpg', '.jpeg', '.png', '.webp', '.gif', '.mp4', '.webm'):
            rel = f'standby/media-{idx:02d}{ext}'
            files[rel] = fp.read_bytes()
            kind = 'video' if ext in ('.mp4', '.webm') else 'gif' if ext == '.gif' else 'image'
            standby_defaults.append({'name': fp.stem, 'src': rel, 'kind': kind})
put('standby-defaults.js', 'window.H5000StandbyDefaults=' + json.dumps(standby_defaults, ensure_ascii=False) + ';\n')
put('qrcode.js', read('qrcode.js'))
put('standby.js', read('standby.js'))

# 3. config.js
cfg = {
    "tmdbKey": "",
    "tmdbRegion": "BR",
    "latitude": "",
    "longitude": "",
    "city": "",
    "language": "pt",
    "currency": "BRL",
    "temperature": "C",
    "theme": "auto",
    "showCrypto": False,
    "hideAnimation": False,
    "kidsPicks": False,
    "hideApps": [],
    "shelfApps": [],
    "drawerFirst": False,
    "homeButton": True,
    "smartHub": True,
    "standbyServer": "http://192.168.0.26:8765",
    "openPicksIn": "apps",
    "clockFormat": "24"
}
put('config.js', '/* H5000F - local build v3.3.0 */\nwindow.CONFIG = ' + json.dumps(cfg, ensure_ascii=False) + ';\n')

# 4. config.xml: samsung_home_button=true + application.info + version 2.9.0
HOME_BUTTON_XML = '''    <tizen:app-control>
        <tizen:src name="index.html" reload="disable"/>
        <tizen:operation name="http://tizen.org/appcontrol/operation/default"/>
    </tizen:app-control>
'''
APP_INFO_PRIV = '    <tizen:privilege name="http://tizen.org/privilege/application.info"/>\n'
manifest = files['config.xml'].decode('utf-8')
manifest = once(manifest, 'version="2.1.0"', 'version="3.3.0"')
manifest = once(manifest, 'background-support="disable"', 'background-support="enable"')
manifest = once(manifest, '    <tizen:profile name="tv-samsung"/>\n', HOME_BUTTON_XML + '    <tizen:profile name="tv-samsung"/>\n')
manifest = once(
    manifest,
    '    <tizen:privilege name="http://tizen.org/privilege/application.launch"/>\n',
    '    <tizen:privilege name="http://tizen.org/privilege/application.launch"/>\n' + APP_INFO_PRIV
)
xml.dom.minidom.parseString(manifest.encode('utf-8'))
put('config.xml', manifest)

# 5. tv.js: add exact HUB_IDS installed on UN32H5000FGXZD + broadened Smart Hub detection + 3-stage comeBack + expose comeBack
tvjs = files['tv.js'].decode('utf-8')
tvjs = once(
    tvjs,
    "'OGLLvqej7u.CrunchyrollWebApp': '3202302030097',",
    "'OGLLvqej7u.CrunchyrollWebApp': '3202302030097', 'nbCEREFaoy.mercadoplay': '3202502038731', 'org.tizen.browser': '3202010022079', 'Jz7aUrV2Q4.Twitch': '3202203026841',"
)
tvjs = once(
    tvjs,
    "if (contexts[i].appId === HOME_VIEW) { done(true); return; }",
    "if (contexts[i].appId === HOME_VIEW || /^com\\.samsung\\.tv\\.(homeupdateview|home\\.mainhub|home\\.apps|coba\\.newhome|csfs|home|smarthub)/i.test(contexts[i].appId || '')) { done(true); return; }"
)
tvjs = once(
    tvjs,
    "function launch() { try { window.tizen.application.launch(self); } catch (e) {} }",
    "function launch() { try { window.tizen.application.launch(self, null, function () { post('/api/v2/applications/' + encodeURIComponent(self), 3000); }); } catch (e) { post('/api/v2/applications/' + encodeURIComponent(self), 3000); } }"
)
tvjs = once(
    tvjs,
    "returnHome: function (on) { back.on = canReturn && !!on; if (!back.on) stopWatch(); },",
    "comeBack: comeBack,\n    watchApp: function (id) { if (back.on && id) watchBack(id); },\n    isWatching: function () { return !!back.timer; },\n    stopWatch: stopWatch,\n    returnHome: function (on) { back.on = canReturn && !!on; if (!back.on) stopWatch(); },"
)
# Smart Home Toggle improvements in tv.js:
# 1) Never stop watching homeUp() when port 8001 doesn't know an app id (on === null) — keep Smart Hub detection alive!
tvjs = once(
    tvjs,
    "if (on === null) { stopWatch(); return; }",
    "if (on === null) { back.skipVis = true; return; }"
)
tvjs = once(
    tvjs,
    "if (!back.timer || back.asking) return;",
    "if (!back.timer || back.asking || back.skipVis) return;"
)
tvjs = once(
    tvjs,
    "back.wasUp = null;\n    back.homeAsking = false;",
    "back.wasUp = null;\n    back.homeAsking = false;\n    back.skipVis = false;"
)
# 2) Also watch Live TV / HDMI sources and TV Settings so pressing Home there returns to Free My TV!
tvjs = once(
    tvjs,
    "if (id.indexOf('source:') === 0) samsungSource(id, done);",
    "if (id.indexOf('source:') === 0) samsungSource(id, function (ok) { if (ok) watchBack(SAMSUNG_VIEWER); if (done) done(ok); });"
)
tvjs = once(
    tvjs,
    "if (samsung) samsungSettings(done);",
    "if (samsung) samsungSettings(function (ok) { if (ok) watchBack(SAMSUNG_MENU); if (done) done(ok); });"
)
put('tv.js', tvjs)

# 6. index.html: include Samsung $WEBAPIS, move #ambient & #saver OUTSIDE #stage for native crisp resolution, add #eco!
html = files['index.html'].decode('utf-8')
html = once(html, '<link rel="stylesheet" href="home.css">', '<link rel="stylesheet" href="home.css">\n<script type="text/javascript" src="$WEBAPIS/webapis/webapis.js"></script>')
html = once(html, '<div id="stage">', '<div id="homeBg"><div class="hb-slide"></div><div class="hb-slide"></div><div class="hb-veil"></div></div>\n<div id="stage">')
html = once(html, '<div id="drawer"', read('paineis.html') + '\n  <div id="drawer"')
MINI_SPOT_HTML = '''<div id="speakerToast"><span class="sp-dot"></span><span id="speakerToastTxt"></span></div>
<audio id="spotAudio" preload="none"></audio>'''
html = once(
    html,
    '  <div id="ambient" class="layer"></div>\n  <div id="saver" class="layer"></div>\n  <div id="toast"></div>\n</div>',
    '  <div id="toast"></div>\n</div>\n<div id="ambient" class="native-fs"></div>\n<div id="saver" class="native-fs"></div>\n' + MINI_SPOT_HTML + '\n<div id="eco"><div id="ecoShift"><div id="ecoClock"></div><div id="ecoMsg">Modo Economia de Energia · Pressione qualquer tecla para voltar</div></div></div>'
)
html = once(
    html,
    '<script src="home.js">',
    '<script src="qrcode.js"></script>\n<script src="standby-defaults.js"></script>\n<script src="standby.js"></script>\n<script src="catalogo.js"></script>\n<script src="home.js">'
)
put('index.html', html)
put('home.css', files['home.css'].decode('utf-8') + '\n' + read('paineis.css'))

# 7. data.js: local art + auto-backup tvPrefs when saved
d = files['data.js'].decode('utf-8')
d = once(d, 'function save() { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) {} }',
         'function save() { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) {} if (window.StandbyMgr && window.StandbyMgr.backupTvPrefs) window.StandbyMgr.backupTvPrefs(); }')
d = once(d, 'image: function (path, size) { return !path', r"image: function (path, size) { if(/^(art\/tt\d+-[bp]|standby\/media-\d+)\.(jpg|jpeg|webp|png|gif)$/.test(path||''))return path; return !path")
d = once(d, 'poster: function (p, size) {', "poster: function (p, size) { if(p.source==='local') return Data.image(p.poster,size);")
put('data.js', d)

# 8. home.js patches
s = files['home.js'].decode('utf-8')


def sub(a, b):
    global s
    s = once(s, a, b)


sub('  function sheetOpen() {', read('adicoes.js') + '\n  function sheetOpen() {')
sub('  function updateFocus() {', '  function updateFocus() {\n    syncShelf(); updateFPS();')
sub("var names = [tr('Explore'), tr('Movies'), tr('Shows')];", "var names = ['Destaques', 'Filmes', 'Séries'];")
sub("return Data.hasKey() && !Prefs.topClock();", "return homeShowsPicks() && (Data.hasKey() || localPicks.length>0) && !Prefs.topClock();")
sub('var only = !Prefs.topClock() && Data.showsOnly();', 'var only = homeShowsPicks() && !localPicks.length && !Prefs.topClock() && Data.showsOnly();')
sub('if (!Data.hasKey() && st.tab !==', 'if (!localPicks.length && !Data.hasKey() && st.tab !==')
sub('var list = Prefs.topClock() ? [] : Data.picks(TAB_KIND[st.tab]);', 'var list = (!homeShowsPicks() || Prefs.topClock()) ? [] : listing(TAB_KIND[st.tab]);')
sub("var p = list[c], card = el('div', 'card', holder);", "var p = list[c], card = el('div', p.source==='local'?'card local':'card', holder);")
sub("      el('div', 'layer back', img);", "      el('div', 'layer back', img);\n      addCardAppBadge(img, p);")
sub("el('div', 'name', card, I18N.name(p.title));", "el('div', 'name', card, (pinned.indexOf(p.id)>=0?'★  ':'')+I18N.name(p.title));")
sub("    Data.setApps(apps);", "    Data.setApps(apps);\n      collectPicks();")

# Shelf "+ Editar apps" tile
a = s.index('  function renderShelf()')
b = s.index('  // MARK: - Drawer', a)
area = s[a:b].replace('shelf.length', '(shelf.length + 1)')
area = once(area, 'face(shelf[i], t, wordFit(shelf[i].title, tw, 30));', """if(i===shelf.length){
        setClass(t,'barTools',true);
        el('div','plus',t,'＋');
        el('div','editLabel',t,'Editar apps');
      }else face(shelf[i], t, wordFit(shelf[i].title, tw, 30));""")
s = s[:a] + area + s[b:]

sub('Math.min(shelf.length - 1, st.shelf + dx)', 'Math.min(shelf.length, st.shelf + dx)')
sub('else if (shelf.length) { st.zone = Z.SHELF; st.shelf = nearest', 'else { st.zone = Z.SHELF; st.shelf = nearest')
sub('if (st.zone !== Z.SHELF && shelf.length)', 'if (st.zone !== Z.SHELF)')
sub('if (shelf[st.shelf]) launcher(', "if(st.shelf===shelf.length){editFromBar=true;openShelfEdit();return;}\n        if (shelf[st.shelf]) launcher(")
sub("forInputs ? tr('Inputs') : tr('Shelf')", "forInputs ? tr('Inputs') : 'Editar apps'")
sub("tr('shelf|Off')", "(forInputs?tr('shelf|Off'):'＋ Adicionar')")
sub("tr('OK adds or removes an app. ← → change the order.')", "'OK adiciona ou remove   ·   ← → muda a ordem   ·   Voltar conclui'")
sub("      setClass($('shelfedit'), 'open', false);\n      openSettings();", """      setClass($('shelfedit'), 'open', false);
      if(editFromBar){ editFromBar=false;st.zone=Z.SHELF;st.shelf=shelf.length;updateFocus();return; }
      openSettings();""")

# Drawer shortcuts (Samsung old Hub removed from Drawer — accessible ONLY via Settings row #1!)
sub("    drawerItems.push({label: tr('Home Settings'), symbol: 'settings', run: openSettings});",
    "    drawerItems.push({label: 'Standby', symbol: 'bedtime', run: startStandbyNow});\n    drawerItems.push({label: 'Mini Spotify (0)', symbol: 'speaker', run: function () { closeDrawer(); openMiniSpot(); }});\n    drawerItems.push({label: tr('Home Settings'), symbol: 'settings', run: openSettings});")
sub("    if (TV.canOpenHub) drawerItems.push({label: 'Smart Hub', symbol: 'home', run: smartHub});",
    "    /* Old Samsung Hub intentionally only reachable via Settings -> 1st option */")

# Settings rows + Clock, Home Clock & Wallpaper Customization subpages
sub("    if (settingsPage === 'quotes') return quoteRows();",
    "    if (settingsPage === 'quotes') return quoteRows();\n    if (settingsPage === 'clock') return clockSettingsRows();\n    if (settingsPage === 'homeclock') return homeClockSettingsRows();\n    if (settingsPage === 'wallpaper') return wallpaperSettingsRows();")
sub("    title.appendChild(document.createTextNode(settingsPage === 'quotes' ? tr('Quotes widget') : tr('Home Settings')));",
    "    title.appendChild(document.createTextNode(settingsPage === 'quotes' ? tr('Quotes widget') : settingsPage === 'clock' ? 'Relógio do Standby' : settingsPage === 'homeclock' ? 'Relógio da Área de Trabalho' : settingsPage === 'wallpaper' ? 'Personalizar Wallpaper' : tr('Home Settings')));")
sub("    c.firstChild.textContent = formatDate('format|h:mm', d.getTime());",
    "    c.firstChild.textContent = formatHomeClockTime(d);\n    applyHomeClockVisuals();")
sub("    var rows = [\n      {label: tr('Language'),",
    "    var rows = standbySettingsRows().concat([\n      {label: tr('Language'),")
sub("      {label: tr('Quotes widget'), value: quotesValue(), opens: true, quotes: true,\n        step: function (d) { if (d >= 0) openQuotes(); }}\n    ];",
    "      {label: tr('Quotes widget'), value: quotesValue(), opens: true, quotes: true,\n        step: function (d) { if (d >= 0) openQuotes(); }}\n    ]);")

# Replace showSaver with showCustomSaver, ensure hideSaver stops videos, apply rich clock visuals & seconds
sub('  function showSaver() {', '  function showSaver() { showCustomSaver(); }\n  function _origShowSaver() {')
sub("    clock.firstChild.textContent = formatDate('format|h:mm', d.getTime());",
    "    clock.firstChild.textContent = formatStandbyTime(d);")
sub("    a.querySelector('.clock').textContent = formatDate('format|h:mm', d.getTime());",
    "    a.querySelector('.clock').textContent = formatStandbyTime(d);")
sub("    saverOn = false;\n    clearTimeout(saverTimer);\n    setClass($('saver'), 'on', false);",
    "    saverOn = false;updateFPS();\n    clearTimeout(saverTimer);\n    stopSaverVideos();\n    setClass($('saver'), 'on', false);\n    positionMiniSpot();\n    updateHomeBg(false);\n    startHomeSecTicker();")
sub("    ambientOn = true;\n    setClass(a, 'on', true);",
    "    el('div', 'saver-dim', a); el('div', 'saver-hud', a);\n    ambientOn = true;updateFPS();\n    stopHomeBg();\n    stopHomeSecTicker();\n    setTVScreenSaver(false);\n    applyClockVisuals(a);\n    applySaverBrightness();\n    positionMiniSpot();\n    startClockSecTicker();")
sub("    ambientOn = false;\n    clearInterval(ambientTimer);",
    "    ambientOn = false;\n    clearInterval(ambientTimer);\n    clearInterval(clockSecTimer); clockSecTimer = 0;\n    positionMiniSpot();\n    updateHomeBg(false);\n    startHomeSecTicker();")

# Wake from Eco Mode on poke() & intercept Key 0 / Mini Spotify & Standby D-pad controls BEFORE poke()
sub("  function poke(ok) {\n    idleAt = Date.now();",
    "  function poke(ok) {\n    idleAt = Date.now(); powerOffSent = false;\n    if (ecoOn) { exitEcoMode(); return true; }")
sub("    if (poke(k === TV.keys.ok)) { e.preventDefault(); return; }",
    "    if (handleMiniSpotKey(k)) { e.preventDefault(); return; }\n    if (handleStandbyKey(k)) { e.preventDefault(); return; }\n    if (poke(k === TV.keys.ok)) { e.preventDefault(); return; }")

# Input handlers
sub('  function closeSheets() {', '  function closeSheets() {\n    editFromBar=false;dismissChoice();if(standbyOpen)closeStandbyQR(false);')
sub('  function activate() {', '  function activate() {\n    if(standbyOpen){actStandbyQR();return;}\n    if(actionCard){actChoice();return;}\n    if(perfFull){perfFull=false;updateFPS();return;}')
sub('        openTarget(cards[st.card], pickTarget(cards[st.card]));', """        if(cards[st.card] && cards[st.card].source==='local'){optionsFor(cards[st.card]);return;}
        openTarget(cards[st.card], pickTarget(cards[st.card]));""")
sub("  function move(dx, dy) {", """  function move(dx, dy) {
    if(standbyOpen){if(!standbyEditing && dx){standbyBtn=Math.max(0,Math.min(2,standbyBtn+dx));drawStandbyButtons();}return;}
    if(actionCard){if(dx){actionIndex=dx<0?0:1;drawChoice();}return;}
    if(perfFull){if(dy<0){perfFull=false;updateFPS();}return;}""")
sub("        else if (dy < 0) { closeDrawer(); return; }", "        else if (dy < 0) { closeDrawer(); return; }\n        else if(dy>0){perfFull=true;updateFPS();return;}")
sub('  function back() {', """  function back() {
    if(standbyOpen){if(standbyEditing){cancelStandbyServerEdit();}else{closeStandbyQR(true);}return;}
    if(actionCard){dismissChoice();return;}
    if(perfFull){perfFull=false;updateFPS();return;}""")
sub("    if (st.zone === Z.SETTINGS && settingsPage === 'quotes') { closeQuotes(); return; }",
    "    if (st.zone === Z.SETTINGS && settingsPage === 'quotes') { closeQuotes(); return; }\n    if (st.zone === Z.SETTINGS && settingsPage === 'clock') { closeClockSettings(); return; }\n    if (st.zone === Z.SETTINGS && settingsPage === 'homeclock') { closeHomeClockSettings(); return; }\n    if (st.zone === Z.SETTINGS && settingsPage === 'wallpaper') { closeWallpaperSettings(); return; }")
sub("      TV.launch(id, params || null, function (ok) {",
    "      markExternalLaunch();\n      TV.launch(id, params || null, function (ok) {")
sub("    TV.settings(function (ok) {",
    "    markExternalLaunch();\n    TV.settings(function (ok) {")
sub("    if (night === lastNight) return;\n    lastNight = night;",
    "    if (night === lastNight) return;\n    lastNight = night;\n    applyHomeBgTheme();\n    applyHomeClockVisuals();")
sub("    setClass(body, 'drawer-open', st.zone === Z.DRAWER);",
    "    setClass(body, 'drawer-open', st.zone === Z.DRAWER);\n    applyHomeBgTheme();")
sub("  function typing(k) {", """  function typing(k) {
    if (standbyOpen && standbyEditing) {
      if (k === TV.keys.ok || k === 65376) saveStandbyServerEdit();
      else if (k === TV.keys.back || k === 27 || k === 65385) cancelStandbyServerEdit();
      return true;
    }""")
sub("    node.onmouseover = function () {", "    node.onmouseover = function () {\n      if(actionCard||perfFull||standbyOpen||ecoOn)return;")
sub("    node.onclick = function () { node.onmouseover(); activate(); };", "    node.onclick = function () { if(!actionCard&&!perfFull&&!standbyOpen&&!ecoOn){node.onmouseover(); activate();} };")
sub("    if (document.hidden) return;\n    idleAt = Date.now();", "    exitEcoMode(); updateFPS(); if(document.hidden){dismissChoice();stopHomeBg();stopHomeSecTicker();if(spotAudioOn)stopSpotAudio();checkSelfHomeReturn();return;}\n    clearSelfHomeGuards(); allowOldHub = false; if(TV.returnHome)TV.returnHome(Prefs.homeReturns());\n    idleAt = Date.now(); powerOffSent = false; setTVScreenSaver(false); updateHomeBg(false); startHomeSecTicker(); if(speakerOn && !spotAudioOn)startSpotAudio(); if(window.StandbyMgr)window.StandbyMgr.sync(false);")
# Instant return optimization: avoid full getAppsInfo/DOM rebuild on every return (refresh at most every 5 min)
sub("    loadApps(function () { renderShelf(); renderDrawer(); updateFocus(); Data.refresh(); });",
    "    if (!apps.length || Date.now() - lastAppsLoadAt > 300000) { lastAppsLoadAt = Date.now(); loadApps(function () { renderShelf(); renderDrawer(); updateFocus(); if (homeShowsPicks()) Data.refresh(); }); } else { updateFocus(); if (homeShowsPicks()) Data.refresh(); }")
sub("    checkNight();\n    Data.refresh();\n    applyDim();   // automatic: medium from 22:00, off again at 07:00",
    "    var pOffLimit = window.StandbyMgr ? window.StandbyMgr.powerOffMs() : 1200000;\n    if (pOffLimit > 0 && !document.hidden && !powerOffSent) {\n      var elapsedIdle = Date.now() - idleAt;\n      if (elapsedIdle >= pOffLimit) { triggerTvPowerOff(); return; }\n      if (ecoOn && (pOffLimit - elapsedIdle) <= 45000 && $('ecoMsg')) {\n        $('ecoMsg').textContent = 'Desligando a TV em breve… Pressione qualquer tecla para cancelar';\n        setClass($('ecoMsg'), 'fade', false);\n      }\n    }\n    if (ecoOn) return;\n    checkNight();\n    if (homeShowsPicks() || Prefs.weather() || Prefs.quotes()) Data.refresh();\n    applyDim();")
sub(
    "    if (!document.hidden && !saverOn && !ambientOn && !sheetOpen() && Date.now() - idleAt > SAVER_AFTER) {\n      if (saverMode() === 'clock') showAmbient(); else showSaver();\n    }",
    """    var ecoLimit = window.StandbyMgr ? window.StandbyMgr.ecoMs() : 600000;
    if (ecoLimit > 0 && !spotAudioOn && !document.hidden && Date.now() - idleAt >= ecoLimit) {
      enterEcoMode();
      return;
    }
    var idleLimit = window.StandbyMgr ? window.StandbyMgr.idleMs() : SAVER_AFTER;
    if (idleLimit > 0 && !document.hidden && !saverOn && !ambientOn && !actionCard && !standbyOpen && !sheetOpen() && Date.now() - idleAt >= idleLimit) {
      if (window.StandbyMgr && window.StandbyMgr.mode() === 'clock') showAmbient(); else showSaver();
    }"""
)
sub("  function backdrop(url) {\n    if (url === bgUrl) return;",
    "  function backdrop(url) {\n    if (homeUsesStandbyBg()) return;\n    if (url === bgUrl) return;")
sub("  I18N.set(Prefs.language());\n  direction();", """  $('goService').onclick=function(){actionIndex=0;actChoice();};
  $('saveLocal').onclick=function(){actionIndex=1;actChoice();};
  $('qrTestBtn').onclick=function(){standbyBtn=0;actStandbyQR();};
  $('qrSyncBtn').onclick=function(){standbyBtn=1;actStandbyQR();};
  $('qrEditBtn').onclick=function(){standbyBtn=2;actStandbyQR();};
  registerExtraTvKeys();
  setTVScreenSaver(false);
  var lastHomePicks = homeShowsPicks();
  if (window.StandbyMgr) {
    window.StandbyMgr.onChange(function () {
      if (standbyOpen) renderStandbyQR();
      if (st.zone === Z.SETTINGS) renderSettings();
      var nowPicks = homeShowsPicks();
      if (nowPicks !== lastHomePicks) { lastHomePicks = nowPicks; cards = []; renderCards(); }
      updateHomeBg(false);
      applyHomeClockVisuals();
      if (saverOn) { applyClockVisuals($('saver')); applySaverBrightness(); startClockSecTicker(); var sc=$('saver').querySelector('.clock'); if(sc)tickSaverClock(sc); }
      if (ambientOn) { applyClockVisuals($('ambient')); applySaverBrightness(); startClockSecTicker(); tickAmbient(); }
    });
    window.StandbyMgr.onTrigger(function () {
      if (!document.hidden) startStandbyNow();
    });
    window.StandbyMgr.onTvPrefsRestored(function () {
      try { location.reload(); } catch (e) {}
    });
    setInterval(function () {
      if (!document.hidden && !standbyOpen && !ecoOn) window.StandbyMgr.sync(false);
    }, 30000);
  }
  I18N.set(Prefs.language());
  direction();""")
sub('    if (ambientOn) { hideAmbient(); return true; }', '    if (ambientOn) { hideAmbient();updateFPS(); return true; }')
sub("  loadApps(function () {\n    renderAll();", "  lastAppsLoadAt = Date.now();\n  loadApps(function () {\n    renderAll();\n    updateHomeBg(true);\n    applyHomeClockVisuals();")

put('home.js', s)

# Write unpacked app/
for name, data in files.items():
    target = dist / name
    target.parent.mkdir(exist_ok=True, parents=True)
    target.write_bytes(data)

# Verify JS syntax of every script
scripts = {n: d.decode('utf-8') for n, d in files.items() if n.endswith('.js')}
subprocess.run(
    ['node.exe', '-e', "const vm=require('node:vm');for(let [k,v] of Object.entries(JSON.parse(require('fs').readFileSync(0,'utf8'))))new vm.Script(v,{filename:k})"],
    check=True,
    input=json.dumps(scripts).encode('utf-8')
)

out = build / 'FreeMyTV-330-base.wgt'
with zipfile.ZipFile(out, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=8) as z:
    for k in sorted(files):
        z.writestr(k, files[k])
with zipfile.ZipFile(out) as z:
    assert z.testzip() is None
    print(f'OK v3.3.0: {len(picks)} titulos; {len(standby_defaults)} midias embutidas; {len(files)} arquivos. WGT: {out.stat().st_size} bytes')
