const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const appDir = path.join(__dirname, 'atualizacao', 'app');

assert(fs.readFileSync(path.join(appDir, 'config.xml'), 'utf8').includes('version="3.3.7"'), 'config.xml must be 3.3.7');
const cfgJs = fs.readFileSync(path.join(appDir, 'config.js'), 'utf8');
assert(cfgJs.includes('"city": "Aracaju, SE"') && cfgJs.includes('"latitude": "-10.9472"') && cfgJs.includes('"longitude": "-37.0731"'), 'Default city must be Aracaju, SE');

const standbyJs = fs.readFileSync(path.join(appDir, 'standby.js'), 'utf8');
assert(standbyJs.includes("homeMode: 'standby'") && !standbyJs.includes("prefs.homeMode='both'"), 'Default homeMode must stay standby (Imagens do Standby) with no forced migration to series');
assert(!standbyJs.includes('launchSpotifyPc'), 'standby.js must not contain launchSpotifyPc');

const css = fs.readFileSync(path.join(appDir, 'home.css'), 'utf8');
assert(css.includes('overflow:visible; contain:layout style;') && css.includes('#clock.hc-custom.hc-style-none { background:transparent; border:0; border-radius:0;'), 'Home clock must not clip with contain:paint');
assert(css.includes('body.night #homeBg { background:#000000; }') && css.includes('#homeBg:not(.has-media) .hb-veil { opacity:0; }'), 'Home pre-load background must be solid white/black matching theme');
assert(css.includes('#speakerToast') && !css.includes('#miniSpot'), 'CSS must use minimal #speakerToast and no #miniSpot HUD');

const html = fs.readFileSync(path.join(appDir, 'index.html'), 'utf8');
assert(html.includes('id="speakerToast"') && html.includes('id="spotAudio"') && html.includes('id="offWarning"'), 'index.html must include speakerToast, spotAudio, and offWarning');
assert(!html.includes('id="miniSpot"'), 'index.html must not contain miniSpot HUD');

const homeJs = fs.readFileSync(path.join(appDir, 'home.js'), 'utf8');
assert(homeJs.includes("'Caixinha ligada!'") && homeJs.includes("'Caixinha desligada!'") && homeJs.includes('}, 3000);'), 'home.js must show 3s Caixinha ligada!/desligada! toast on key 0');
assert(homeJs.includes('setSpeakerPower(true') && homeJs.includes('setSpeakerPower(false)'), 'home.js must toggle speaker power on/off');
assert(!homeJs.includes("label:'Caixinha (0)'") && !homeJs.includes("label: 'Caixinha de som (Botão 0)'") && !homeJs.includes('Mini Spotify'), 'Drawer and Settings must not have Mini Spotify / Caixinha button');
assert(homeJs.includes('if(k===48){handleMiniSpotKey(48);return;}'), 'Key 0 must toggle speaker without calling poke(false) so Standby stays open');
assert(homeJs.includes('var fav=shelf[n-1];'), 'Number keys 1-9 must map to favorite shelf positions by default');
assert(css.includes('#saver.native-fs .clock {\n  position:absolute; z-index:20;') || css.includes('z-index:20; padding:2.4vh'), 'Standby clock must sit above wallpaper dimmer');
assert(homeJs.includes('function saverBrightnessParts(b)') && homeJs.includes('Math.max(-80, Math.min(100'), 'Two-stage Standby brightness must keep clock bright until wallpaper hits 10%');
assert(homeJs.includes('checkSelfHomeReturn()') && homeJs.includes("label: 'Abrir Hub antigo da Samsung'"), 'OS-mode Home lock must stay intact');
assert(homeJs.includes('closeNativeSpotifyOnTv') && !homeJs.includes('if (!window.StandbyMgr.spotifyTvAudio()) return;'), 'Speaker mode must always play on TV and close native Spotify app');

const srv = fs.readFileSync(path.join(__dirname, 'standby-server.py'), 'utf8');
assert(srv.includes('/api/spotify/speaker-power') && srv.includes('set_speaker_power') && srv.includes('dns-sd') && srv.includes('power_off_paired_tv') && srv.includes('id="tvOffBtn"'), 'Server must support speaker-power, Bonjour dns-sd, and safe TV power-off button');
assert(srv.includes('class PulseAudioTcpSink') && srv.includes('audio_backend: pulseaudio') && srv.includes('close_tv_native_spotify'), 'Server must route Spotify audio exclusively via PulseAudioTcpSink with zero PC sound');
assert(srv.includes('_check_csrf') && srv.includes('function escHtml'), 'Security hardening must stay intact');

console.log('ALL v3.3.7 TV-ONLY SPEAKER + NO MINI SPOTIFY BUTTON + SECURITY CHECKS PASSED!');
