"""Read-only Windows diagnostic. Print categories only; never grant activation."""
import json, os, sys
from pathlib import Path
import psutil

root = Path(sys.argv[1]).resolve(strict=True)
assert root.is_dir() and root.is_relative_to(Path(os.environ['TMPDIR']).resolve(strict=True))
main = psutil.Process(int(sys.argv[2]))
assert main.name().lower() == 'insta360 studio.exe'
services = {'studio-thumbnail-service.exe','studio-exporter-service.exe'}
procs = [main] + [p for p in main.children() if p.name().lower() in services]
profile = Path(os.environ['LOCALAPPDATA'])/'Insta360'/'Insta360 Studio'
markers = {'startup.ini':'profile','pro.insproj':'registry','media_cards.json':'cards','local_media_album_info.data':'album','footage_mapping_index.json':'index','video_export_preset_model.json':'preset'}
rows = []
for p in procs:
    files = p.open_files()
    hits = {}
    for f in files:
        path = Path(f.path).resolve()
        parts = [s.lower() for s in path.parts]
        key = markers.get(path.name.lower())
        if not key and path.is_relative_to(profile/'cache'):
            key = 'production-cache'
        if not key:
            key = next((k for k in ('timelineproject','footageproject','deep_track','deeptrack','exports') if k in parts), None)
        if key:
            label = key + (':scratch' if path.is_relative_to(root) else ':outside')
            hits[label] = hits.get(label,0)+1
    rows.append(dict(pid=p.pid,started=p.create_time(),name=p.name(),openFiles=len(files),hits=hits))
assert all(p.is_running() for p in procs)
print(json.dumps(dict(root=str(root),processes=rows,absence='unknown',activationAllowed=False),indent=2))
