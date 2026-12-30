"""Package the client UI from the same sources as the web portal."""
from pathlib import Path
import sys
base = Path(__file__).resolve().parents[1] / 'backend'
out = Path(sys.argv[1]) / 'mobile-shell'
files = {'index.html':'client/index.html','manifest.webmanifest':'manifest.webmanifest','assets/matdaan.css':'matdaan.css'}
for name in ('app.js','survey.js','workspace.js','search-worker.js','workspace.css'):
    files['client/'+name]='client/'+name
for dest, source in files.items():
    data=(base/'web'/source).read_text()
    for prefix in ('/assets/','/client/','/manifest.webmanifest'):
        if dest=='index.html' or prefix=='/client/' and dest=='client/app.js':
            data=data.replace('"'+prefix,'"/mobile-shell'+prefix).replace("'"+prefix,"'/mobile-shell"+prefix)
    path=out/dest
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(data)
for name in ('css/fontawesome.min.css','css/regular.min.css','webfonts/fa-regular-400.woff2'):
    path=out/'assets/fa'/name
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_bytes((base/'node_modules/@fortawesome/fontawesome-free'/name).read_bytes())
