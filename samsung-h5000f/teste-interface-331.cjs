const fs=require("node:fs"),path=require("node:path");
const {JSDOM,VirtualConsole}=require(process.env.TOOLSDIR+'/node_modules/jsdom');
const root=path.join(__dirname,'atualizacao','app');
const files=f=>fs.readFileSync(path.join(root,f),'utf8');
const errors=[],vc=new VirtualConsole();vc.on("jsdomError",e=>errors.push(e.message.slice(0,110)));
const dom=new JSDOM(files('index.html'),{runScripts:'outside-only',url:'https://tv.invalid/',pretendToBeVisual:true,virtualConsole:vc});
const w=dom.window,doc=w.document;
let errorsList=errors;const assert=require('node:assert/strict');
let opened=[],timers=[],off=0,speaker=false,playing=true,hub=0,now=w.Date.now(),raf=null;
function press(...nums){for(let n of nums){doc.dispatchEvent(new w.KeyboardEvent('keydown',{bubbles:true,keyCode:n,cancelable:true}));assert.deepEqual(errors,[])}}
const L=37,U=38,R=39,D=40,O=13,B=10009;
const sel=q=>doc.querySelector(q),count=q=>doc.querySelectorAll(q).length;
async function run(){
try{
w.requestAnimationFrame=fn=>{raf=t=>{raf=null;fn(t)};return 1};w.cancelAnimationFrame=()=>{raf=null};
w.HTMLMediaElement.prototype.pause=w.HTMLMediaElement.prototype.load=()=>{};
w.HTMLMediaElement.prototype.play=function(){this.onplaying?.();return Promise.resolve()};
w.Date.now=()=>now;w.setInterval=(fn,ms)=>{timers.push({fn,ms});return timers.length};w.clearInterval=id=>{if(id)timers[id-1].stop=true};
w.HTMLCanvasElement.prototype.getContext=()=>({measureText:s=>({width:s.length*15}),drawImage(){},clearRect(){},getImageData(){return {data:new Uint8ClampedArray(400)}}});
w.XMLHttpRequest=function(){this.open=function(){};this.send=function(){};this.setRequestHeader=function(){};this.abort=function(){}};
w.WebSocket=undefined;w.fetch=()=>Promise.reject(new Error('offline'));
Object.defineProperty(w.navigator,'language',{value:'pt-BR'});
for(const item of doc.querySelectorAll('script[src]')){
 let name=item.getAttribute('src');if(!/^[\w.-]+\.js$/.test(name))continue;
 if(name==='home.js'){
  const names=['Netflix','YouTube','Prime Video','Disney+','HBO Max','Apple TV','Globoplay','Crunchyroll','Paramount+','Spotify','Plex'];
  const ids=['org.tizen.netflix-app','9Ur5IzDKqV.TizenYouTube','org.tizen.primevideo','MCmYXNxgcu.DisneyPlus','5b8c3eb16b.BeamCTVDev','com.samsung.tv.aria-video','LnLzvqrcEY.globo','OGLLvqej7u.CrunchyrollWebApp','paramount'];
  w.TV.apps=done=>done(w.JSON.parse(JSON.stringify(names.map((title,i)=>({title,id:ids[i]||'test'+i,icon:'',color:''})))));
  w.TV.inputs=done=>done([{key:'hdmi1',id:'hdmi1',label:'HDMI 1',connected:true,symbol:'hdmi'}]);
  w.TV.launch=(id,params,cb)=>{opened.push(id);cb?.(true)};w.TV.keys.back=10009;w.Data.refresh=()=>{};w.TV.smartHub=cb=>{hub++;cb(true)};
  const sm=w.StandbyMgr;
  sm.requestTvPowerOff=cb=>{off++;cb(true)};sm.setSpeakerPower=(v,cb)=>{speaker=v;cb?.(true)};sm.getSpotifyState=cb=>cb({playing});
  w.localStorage.setItem('h5000.home.v331','1');sm.setHomeMode('both');
 }
 w.eval(files(name)+'\n//# sourceURL='+name);
}
const t=w.FreeMyTV;
function drawerItem(rx){press(D);let nodes=Array.from(doc.querySelectorAll('#drawer .key'));let pos=nodes.findIndex(e=>rx.test(e.textContent));assert(pos>=0,nodes.map(x=>x.textContent).join(',')+' zone '+t.state.zone);t.state.drawer=pos;press(O)}
function row(rx){let pos=Array.from(doc.querySelectorAll('#settings .row')).findIndex(n=>rx.test(n.textContent));assert(pos>=0,'row '+rx);t.state.row=pos;press(O)}
assert.match(sel('#title').textContent,/Netflix/);assert.equal(count('.card'),14);
press(R,R);await new Promise(r=>setTimeout(r,230));assert.match(sel('#title').textContent,/Prime Video/);assert.equal(count('.card'),8);
press(L,L,U,U,O);assert.equal(count('.card'),69);press(D);
let seen=new Set();for(let i=0;i<69;i++){seen.add(sel('.card.focus .name').textContent);assert(count('.card[data-loaded]')<=8);assert.equal(count('.card[data-back]'),1);press(R)}
assert.equal(seen.size,69);console.log('OK 69 titles, 8 services, limited images');
press(U,R);assert.equal(count('.card'),27);press(R);assert.equal(count('.card'),42);press(L,L,D);
const saved='h5000.saved.v1',set=w.Storage.prototype.setItem;
w.Storage.prototype.setItem=function(k,v){if(k===saved)throw Error('quota');set.call(this,k,v)};
press(O,R,O,O);assert.match(sel('#saveLocal').textContent,/Salvar/);press(B);w.Storage.prototype.setItem=set;
press(O,R,O);assert.equal(JSON.parse(w.localStorage.getItem(saved)).length,1);assert.match(sel('.card .name').textContent,/★/);
w.Storage.prototype.setItem=function(k,v){if(k===saved)throw Error('quota');set.call(this,k,v)};press(O,R,O,O);assert.match(sel('#saveLocal').textContent,/Remover/);press(B);
w.Storage.prototype.setItem=set;
console.log('OK save, rollback after failed save and removal');
press(B,49,50);assert.deepEqual(opened,['org.tizen.netflix-app','9Ur5IzDKqV.TizenYouTube']);
press(51);assert.equal(t.state.zone,'settings');press(O);row(/HDMI 1/);press(B,51);assert.equal(opened.pop(),'hdmi1');
const input=doc.createElement('input');doc.body.append(input);input.focus();for(let k of [48,49,51]){let e=new w.KeyboardEvent('keydown',{keyCode:k,bubbles:true,cancelable:true});input.dispatchEvent(e);assert(!e.defaultPrevented)}input.blur();assert.equal(speaker,false);assert.equal(opened.length,2);
console.log('OK 0-9, assignment, HDMI, typing');
t.showAmbient();t.hideAmbient();t.showSaver();t.hideSaver();
press(D);assert(!Array.from(doc.querySelectorAll('#drawer .key')).some(e=>/Caixinha|Mini Spotify/i.test(e.textContent)));press(U);
press(48);assert(speaker);
const power=timers.find(v=>v.fn.toString().includes('pOffLimit')).fn;let now0=now;
for(let i=1;i<=50;i++){now=now0+i*30000;power()}assert.equal(off,0);
playing=false;now+=30000;power();assert.equal(off,0);
now+=19.5*60000;power();assert(!sel('#offWarning').hidden);
press(R);assert(sel('#offWarning').hidden);assert.equal(off,0);
press(48);assert(!speaker);
console.log('OK ambient, saver, music for 25 min, cancel shutdown');
press(B);drawerItem(/configura|settings|ajustes|defini/i);assert(!Array.from(doc.querySelectorAll('#settings .row')).some(e=>/Caixinha|Mini Spotify/i.test(e.textContent)));row(/Modo leve/);assert(doc.body.classList.contains('lightweight'));row(/Abrir Hub antigo/);assert.equal(hub,1);console.log('OK hub, lite mode');
press(D,D);assert(sel('#perf.detailed'));for(let i=0;i<=122;i++)raf(i*1000/60);assert.equal(sel('#appFrames').textContent,'60,0');press(O);for(let i=0;i<=900;i++)raf(i*1000/30);assert.match(sel('#toast').textContent,/P95/);assert(!raf);
console.log('OK frame stats');assert.deepEqual(errors,[]);
}finally{w.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});