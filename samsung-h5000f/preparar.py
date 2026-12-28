"""Cria o pacote com os arquivos testados em app/, preservando o pacote assinado."""
from pathlib import Path
import xml.etree.ElementTree as ET
import zipfile, subprocess, json
here=Path(__file__).resolve().parent
app=here/'app'
build=here.parent/'build'
cfg=ET.parse(app/'config.xml').getroot()
if cfg.get('version')!='3.3.6':raise RuntimeError('Confira a versao antes de empacotar')
names=[p.relative_to(app).as_posix() for p in app.rglob('*') if p.is_file() and not p.is_symlink()]
if any(n in names for n in ('author-signature.xml','signature1.xml')):raise RuntimeError('Assinatura antiga na pasta de fontes')
scripts={p:(app/p).read_text(encoding='utf-8-sig') for p in names if p.endswith('.js')}
subprocess.run(['node.exe','-e',"const vm=require('node:vm');for(let [k,v] of Object.entries(JSON.parse(require('fs').readFileSync(0,'utf8'))))new vm.Script(v,{filename:k})"],input=json.dumps(scripts).encode('utf-8'),check=True)
out=build/'FreeMyTV-336-base.wgt'
with zipfile.ZipFile(out,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=8) as z:
    for n in sorted(names):z.writestr(n,(app/n).read_bytes())
with zipfile.ZipFile(out) as z:
    if z.testzip() is not None:raise RuntimeError('Pacote invalido')
print('Free My TV 3.3.6 OK',len(names),'arquivos')
