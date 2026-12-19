"""Swap only the six texture payloads inside a built page for matched captures."""
import json,sys,subprocess,tempfile
from pathlib import Path
def parse(path):
    return json.loads(path.read_text().split('scans=')[1].strip().rstrip(';'))
root=Path(sys.argv[1])
html=(root/'index.html').read_text()
with tempfile.TemporaryDirectory() as d:
    path=Path(d)/'control.js'
    subprocess.run([sys.executable,'pack_surfaces.py','--reference','--out',str(path)],check=True)
    controls=parse(path)
    for key,value in parse(root/'src/scan_data.js').items():
        assert html.count(value)==1,key
        html=html.replace(value,controls[key])
Path(sys.argv[2]).write_text(html)
