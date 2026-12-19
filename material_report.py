"""Build an offline, matched-camera texture study from capture-local output."""
from pathlib import Path
from PIL import Image
import json,io,base64,sys
d=Path('iterations/surfaces')
test=d/('cpu' if '--cpu' in sys.argv else 'generated')
control=d/('cpu-ref' if '--cpu' in sys.argv else 'ref')
metrics=json.loads((d/'metrics.json').read_text())
rows=json.loads((test/'materials.json').read_text())
mats={r['key']:r for r in rows}
names=dict(cast='澆置混凝土',lime='灰泥',wood='木材',paint='塗漆',steel='金屬板',grip='橡膠')
views=dict(clock='西牆時鐘',clockLow='時鐘仰視',clockSide='時鐘側面',cast='混凝土',stem='跳台支柱',lip='跳台前緣',rad='暖氣片',seat='救生椅',wood='木椅',port='圓窗')
def uri(path):
    im=Image.open(path).convert('RGB')
    buf=io.BytesIO()
    im.save(buf,'WEBP',quality=96,method=5)
    return 'data:image/webp;base64,'+base64.b64encode(buf.getvalue()).decode()
shots=[]
for f in sorted(test.glob('*.png')):
    key,state=f.stem.split('-')
    old=d/'before'/f.name
    shots.append([views[key]+(' · 1986' if state=='use' else ' · 雨天'),uri(control/f.name),uri(f),uri(old) if old.exists() else ''])
assert len(shots)==15 and len(mats)==54
page="""<!doctype html><html lang=zh-Hant><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Azure Pool  ·  材質對照</title>
<style>body{background:#0d191b;color:#e1ebe4;max-width:1050px;margin:5vw auto;padding:0 4vw;font:16px/1.65 system-ui}article{position:relative}img{display:block;width:100%}#right{position:absolute;inset:0}#bar{position:absolute;top:0;bottom:0;border-left:2px solid white}input{width:100%;accent-color:#ace2ce}select,button{padding:10px;background:#1b3639;color:white;border:1px solid #548282;border-radius:5px;margin:4px}a,small{color:#9dd6c5}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(285px,1fr));gap:28px}figure{margin:0}figure div,header{display:flex;justify-content:space-between}figure img{width:49%}td,th{text-align:left;padding:5px;border-bottom:1px solid #274044}table{width:100%}h2{margin-top:2em}</style>
<small>AZURE POOL　 /　 MATERIAL STUDY</small><h1>同一束光下的材質</h1>
<select id="pose" aria-label="機位"></select><select id="mode"><option value=1>實拍貼圖對照</option><option value=3>改版前後</option></select>
<header><span id="label"></span><span>程序生成</span></header>
<article><img id="left"><img id="right"><div id="bar"></div></article>
<input type=range min=0 max=100 value=50 aria-label="左右比較" id="split">
<p>拖動分隔線比較。實拍組使用 Poly Haven 掃描資料經正規化後的貼圖，兩組共用相機、光照與著色器。改版前後另包含模型和材質設定的變更，僅六個機位有舊版紀錄。</p>
<h2>六組表面樣本</h2><p>左為掃描，右為生成。灰階顯示相對明度。下方依序列出明度、粗糙度、高度在壓縮後的紋理統計相對誤差，衡量細節分布，不代表整體畫面相似度。</p><section>"""
for key,m in metrics.items():
    source=m['source']
    page+=f'<figure><a href="https://polyhaven.com/a/{source}">{names[key]} ↗ {source}</a><div>'
    for tag in ('ref','generated'):
        page+='<img src="'+uri(d/f'{key}-{tag}.png')+'">'
    page+='</div>'+'　'.join(f'{v:.2%}' for v in m['decoded']['rms_relative_error'])+'</figure>'
page+='</section><h2>建築與道具材質清單</h2><p>依瀏覽器實際綁定整理。數值為著色器調整前的基準，表面磨損與雨水會改變結果。天空、水體與天氣特效另行繪製。</p><table><tr><th>材質</th><th>來源</th><th>粗糙度</th><th>金屬度</th></tr>'
for key,r in sorted(mats.items()):
    page+=f"<tr><td>{key}</td><td>{names.get(r.get('surface'),'既有材質')}</td><td>{r.get('r','—')}</td><td>{r.get('metal','—')}</td></tr>"
page+='</table><script>const shots='+json.dumps(shots)+""";
const get=id=>document.getElementById(id),pose=get('pose'),mode=get('mode'),split=get('split');
shots.forEach((s,i)=>pose.add(new Option(s[0],i)));
pose.value=shots.findIndex(s=>s[0]=='西牆時鐘 · 1986');
function show(){
 const s=shots[pose.value];mode.options[1].disabled=!s[3];if(!s[3])mode.value=1;
 get('left').src=s[mode.value];get('right').src=s[2];get('label').textContent=mode.value==1?'實拍貼圖':'改版前';
 get('right').style.clipPath='inset(0 0 0 '+split.value+'%)';get('bar').style.left=split.value+'%';
}
pose.onchange=mode.onchange=split.oninput=show;show()</script></html>"""
Path('docs/material-study.html').write_text(page)
