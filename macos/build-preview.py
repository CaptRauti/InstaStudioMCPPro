from pathlib import Path
import hashlib, json, zipfile, sys
root = Path(__file__).resolve().parents[1]
name = 'InstaStudioMCPPro-macOS-2.2.0-preview.1'
files = ['LICENSE','scripts/privacy.py','macos/desktop.mjs','macos/desktop.test.mjs','macos/inspect.mjs']
files += ['src/'+f+'.mjs' for f in 'keyframes highlights montage rhythm tour-preview director-mode dialogue privacy'.split()]
data = {k:(root/k).read_bytes() for k in files}
data['README.txt']=(root/'macos/INSTALL-preview.txt').read_bytes()
manifest,lock=[json.loads((root/'macos'/file).read_bytes()) for file in ('package.json','package-lock.json')]
for obj in (manifest,lock,lock['packages']['']):
    obj.update(name='insta-studio-mcp-macos',version='2.2.0-preview.1')
manifest['scripts']={'start':'node macos/desktop.mjs','test':'node --test macos/desktop.test.mjs'}
for k,v in [('package.json',manifest),('package-lock.json',lock)]:
    data[k]=(json.dumps(v,indent=2)+'\n').encode()
data['setup.command']=b'''#!/bin/bash
set -eu
cd "$(dirname "$0")"
export PATH="${PATH}:/opt/homebrew/bin:/usr/local/bin"
for bin in node npm ffmpeg ffprobe; do command -v "$bin" || { echo "Missing $bin - see README.txt"; exit 1; }; done
node -e 'if(parseInt(process.versions.node)<20)process.exit(1)'
shasum -a 256 -c SHA256SUMS.txt
npm ci --ignore-scripts --no-audit --no-fund
npm test
node -e 'console.log(JSON.stringify({mcpServers:{"insta-studio-mac":{command:process.execPath,args:[require("node:path").resolve("macos/desktop.mjs")]}}},null,2))'
'''
data['SHA256SUMS.txt']=''.join(hashlib.sha256(v).hexdigest()+'  '+k+'\n' for k,v in sorted(data.items())).encode()
p=Path(sys.argv[1])/(name+'.zip');p.parent.mkdir(parents=True,exist_ok=True)
with zipfile.ZipFile(p,'w') as archive:
    for key,value in data.items():
        entry=zipfile.ZipInfo(name+'/'+key);entry.create_system=3;entry.external_attr=(0o100755 if key=='setup.command' else 0o100644)<<16
        archive.writestr(entry,value,compress_type=zipfile.ZIP_DEFLATED)
print(p,hashlib.sha256(p.read_bytes()).hexdigest())
