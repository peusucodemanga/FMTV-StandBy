const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'atualizacao/app/standby.js'),'utf8');
function sim(start={}){
 const cache={...start},q=[],timers=[],history=[],requests=[],dbdata=new Map();
 let put=0,del=0,err=false,time=10000000;
 const db={transaction(store,mode){const tx={objectStore(){return {getAll(){const req={};timers.push({cb:()=>{req.result=[...dbdata.values()];req.onsuccess({target:req})}});return req},
 put(it){if(!err)dbdata.set(it.id,it);put++},delete(id){if(!err)dbdata.delete(id);del++}}}};if(mode==='readwrite')timers.push({cb:()=>err?tx.onabort():tx.oncomplete()});return tx}};
 const env={document:{hidden:false},Date:{now:()=>time},window:{indexedDB:{open(){let req={result:db};timers.push({cb:()=>req.onsuccess({target:req})});return req}}},localStorage:{getItem:k=>cache[k]??null,setItem:(k,v)=>cache[k]=String(v),removeItem:k=>delete cache[k]},
  setTimeout:(cb,wait)=>{timers.push({cb,wait});return timers.length},clearTimeout:id=>{if(id)timers[id-1].stop=true},
  XMLHttpRequest:function(){this.open=(m,url)=>{this.m=m;this.url=url};this.send=body=>{this.data=body?JSON.parse(body):null;q.push(this);requests.push(this.m+' '+this.url.split('/').pop())};this.setRequestHeader=()=>{}},
  FileReader:function(){this.readAsDataURL=v=>{this.result='data:image/jpeg;base64,MA==';this.onload();this.onloadend?.()}}};
 vm.runInNewContext(src,env);
 const sm=env.window.StandbyMgr;
 function tick(t=0){time+=t;let tasks=timers.filter(x=>!x.stop&&(x.wait||0)<=t);for(let task of tasks){task.stop=true;task.cb()}}
 function reply(status,data={},idx=0){let req=q.splice(idx,1)[0];assert(req);req.status=status;req.responseText=JSON.stringify(data);req.response=status===200?{size:2}:null;req.onload()}
 function manifest(version,n,other={}){reply(200,{version,photos:Array.from({length:n},(_,i)=>({id:'p'+i,url:'/api/photo/p'+i,size:2,mime:'image/jpeg'})),...other})}
 tick();tick();
 return {sm,q,cache,tick,reply,manifest,requests,stats:()=>[put,del],setErr:v=>err=v,history,go:()=>sm.sync(true,(ok,detail)=>history.push([ok,detail]))};
}
const a=sim({'h5000.home.v331':'1'});a.manifest(1,1);a.reply(200);a.tick();assert.equal(a.sm.uploadedCount(),1);
a.go();a.go();assert.equal(a.q.length,1);a.manifest(2,21);
for(let i=0;i<20;i++){assert.equal(a.q.length,Math.min(20-i,2));a.reply(503)}
assert.equal(a.history.length,2);assert(a.history.every(r=>!r[0]));assert.equal(a.sm.uploadedCount(),1);
a.go();a.manifest(2,21);for(let i=0;i<20;i++)a.reply(i===15?503:200);assert.equal(a.sm.uploadedCount(),1);
a.go();a.manifest(2,21);assert.equal(a.q.length,1);a.reply(200);a.tick();assert.equal(a.sm.uploadedCount(),21);
assert.deepEqual(a.stats(),[21,0]);assert(a.history.at(-1)[0]);
a.setErr(true);a.go();a.manifest(3,22);a.reply(200);a.tick();assert.equal(a.sm.uploadedCount(),21);assert(!a.history.at(-1)[0]);
a.setErr(false);a.go();a.manifest(4,0);a.tick();assert.equal(a.sm.uploadedCount(),0);assert(a.history.at(-1)[0]);
console.log('OK gallery 20 errors, max 2 in flight, partial retry, incremental writes, abort, empty reset');
const b=sim({'h5000.standby.dirty.v2':'1'});b.manifest(1,0);b.tick(325);assert.equal(b.q.length,1);b.reply(503);assert.equal(b.q.length,0);b.tick(4000);assert.equal(b.q.length,0);
b.tick(15000);assert.equal(b.q.length,1);b.sm.setHomeMode('both');b.sm.setHomeMode('picks');b.reply(200,{ok:true,version:3});assert.equal(b.cache['h5000.standby.dirty.v2'],'1');b.tick(330);assert.equal(b.q.length,1);assert.equal(b.q[0].data.homeMode,'picks');b.reply(200,{ok:true,version:4});assert.equal(b.cache['h5000.standby.dirty.v2'],'0');
console.log('OK bounded retry, serialized updates, latest preference');
const saved='h5000.saved.v1',prefs='fmtv.prefs';
const c=sim({'h5000.home.v331':'1',[saved]:'["tt123","tt777"]',[prefs]:JSON.stringify({shelf:['app'],numberKeys:{'3':'input:hdmi1'},tmdbKey:'excluded'})});
c.manifest(1,0);c.tick(330);let snap=c.q[0].data;assert.deepEqual(snap.h5000SavedV1,['tt123','tt777']);assert(!snap.tmdbKey);assert.equal(snap.numberKeys[3],'input:hdmi1');c.reply(200,{ok:true});
const d=sim();d.manifest(1,0,{tvPrefs:snap});assert.equal(d.cache[saved],c.cache[saved]);assert.equal(JSON.parse(d.cache[prefs]).shelf[0],'app');assert.equal(d.sm.homeMode(),'standby');
d.cache[saved]='[]';d.go();d.manifest(2,0,{tvPrefs:snap});assert.equal(d.cache[saved],'[]');
console.log('OK backup, no private keys, selective restore, wallpaper + picks');
