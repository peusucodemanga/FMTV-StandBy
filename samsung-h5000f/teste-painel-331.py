"""Exercita o painel com dublês. Não inicia o servidor nem acessa a rede."""
import ast, pathlib, types, json, threading, io, time, subprocess
here=pathlib.Path(__file__).resolve().parent
body=(here/'standby-server.py').read_text(encoding='utf-8-sig')
tree=ast.parse(body)
mobile=next(ast.literal_eval(n.value) for n in tree.body if isinstance(n,ast.Assign) and getattr(n.targets[0],'id','')=='MOBILE_HTML')
assert mobile.count('id="tvOffBtn"')==1
script=mobile.split('<script>',1)[1].split('</script>')[0]
subprocess.run(['node.exe','--check'],input=script.encode(),check=True)
fragment=script[script.index('const tvOffButton'):script.index("$('testBtn').onclick")]
mock=r"""
const assert = require('node:assert/strict');
let part={},confirmed=false,sent=0;
const $=x=>part[x]||(part[x]={}), window={confirm:()=>confirmed};
const setTimeout=()=>0;
async function api(path,opts){assert.equal(path,'/api/tv-power-off');assert.equal(opts.method,'POST');assert.equal(opts.headers['X-FMTV-Manual'],'confirmed');sent++;return {ok:true}}
"""
subprocess.run(['node.exe'],input=(mock+fragment+"""
(async()=>{await tvOffButton.onclick();assert.equal(sent,0);confirmed=true;
await Promise.all([tvOffButton.onclick(),tvOffButton.onclick()]);assert.equal(sent,1);assert(tvOffButton.disabled);
console.log('OK cancel, confirm, double tap');})().catch(e=>{console.error(e);process.exitCode=1});
""").encode(),check=True)
fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='power_off_paired_tv')
calls=[]
model='UN32H5000FGXZD'
state={'PowerState':'on','modelName':model}
def fake(*args,**kwargs): calls.append(kwargs['key_code']);return {'ok':True}
env=dict(POWER_LOCK=threading.Lock(),LOCK=threading.Lock(),LAST_POWER_AT=-100,time=time,
    load_state=lambda:dict(tvIp='192.168.0.13',tvToken='test'),is_private_lan_ip=lambda ip:True,
    urllib=types.SimpleNamespace(request=types.SimpleNamespace(urlopen=lambda *args,**kw: io.BytesIO(json.dumps({'device':state}).encode()))),
    get_spotify_state=lambda **kw:dict(playing=True),samsung_tv_remote=fake,json=json)
exec(compile(ast.Module(body=[fn],type_ignores=[]),'mock','exec'),env)
power=env['power_off_paired_tv']
assert not power()['ok']
state['PowerState']='standby'
assert not power(manual=True)['ok']
state.update(PowerState='on',modelName='other')
assert not power(manual=True)['ok']
state['modelName']=model
assert not calls
assert power(manual=True)['ok'] and not power(manual=True)['ok']
assert calls==['KEY_POWER']
print('OK speaker, TV off, wrong model, manual action, cooldown')
