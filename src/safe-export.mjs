import {linkSync,mkdtempSync,rmSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes} from 'node:crypto';
import {PRO_LIST,projectsRoot,openProjectAt} from './pipeline.mjs';
import {planCopy,checkCopy,checkOutput} from './safe-stage.mjs';
import {requireClosed} from './safe-save.mjs';
import {newProjectFrom} from './project.mjs';
import {prepareFinalization} from './exact-export.mjs';
import {capture,runExport} from './ui.mjs';
import {ocrImage} from './ocr.mjs';
import {zoomOcr} from './export-dialog.mjs';
import {probeMedia} from './export-verify.mjs';


export function safeCopy(source,name,dir) {
  if(!/^Safe[A-Za-z]{4,12}$/.test(name)||basename(dir)!==name) throw Error('Expected Safe followed by 4-12 letters');
  if(source.fps!==30||source.markTrimIn!==0||source.markTrimEnd!==source.frames||!Number.isSafeInteger(source.frames)||source.frames<=0) throw Error('Expected full 30 fps timeline');
  const base=newProjectFrom(source,{name,projectPath:dir});
  const copy=structuredClone(source);
  for(const key of ['name','projectPath','id','creationTime','lastModifiedTime']) copy[key]=base[key];
  const prefix=source.projectPath+'/'+source.name+'/';
  for(const t of copy.tracks) for(const c of t.clips) {
    const graphics=source.projectPath+'/Graphics/';
    if(t.type===5&&c.url?.startsWith(graphics)) {
      const file=c.url.slice(graphics.length);
      if(!/^[a-f0-9-]{36}\.png$/i.test(file)) throw Error('Unexpected graphics path');
      c.url=copy.projectPath+'/Graphics/'+file;
    }
    const path=c.deep_track?.save_path;
    if(!path) continue;
    if(!path.startsWith(prefix)||!/^[-a-f0-9]{36}$/i.test(path.slice(prefix.length))) throw Error('Unexpected tracking path');
    c.deep_track.save_path=copy.projectPath+'/'+name+'/'+path.slice(prefix.length);
  }
  return copy;
}

export async function safeExport({files,projectName,templateId,copyName,output,resolution='1080p',layers,soundtrack}) {
  if(!['1080p','4K'].includes(resolution)) throw Error('Unsupported resolution');
  const root=projectsRoot();
  checkOutput(output,root);
  requireClosed();
  const saved=planCopy({root,registry:PRO_LIST,projectName,templateId,copyName,files,layers,soundtrack},safeCopy);
  const {copy}=saved;
  await prepareFinalization({output,frames:copy.frames},'full',true);
  requireClosed();
  saved.stage();
  checkOutput(output,root);
  saved.register();
  const check=()=>checkCopy(saved.file,copy,PRO_LIST);
  const opened=await openProjectAt(saved.file,{expectedCopy:copy});
  if(!opened.ok) throw Error(opened.error);
  return exportEditor({copyName,project:saved.file,frames:copy.frames,output,resolution,check});
}

export async function exportEditor({copyName,project,frames,output,resolution,check}) {
  const root=projectsRoot();
  const shot=capture({mode:'print'});
  const lines=ocrImage(shot.path).lines.map(l=>l.text);
  const title=copyName+' v';
  const confirmed=lines.includes(title)||(lines.includes(copyName)&&lines.some(l=>l.toLowerCase()===title.toLowerCase()));
  if(!confirmed||!lines.some(l=>/Exporti/.test(l))) {
    const region={x:shot.width-476,w:476};
    const info=zoomOcr(shot.path,{...region,y:55,h:415,factor:3}).words;
    const bar=zoomOcr(shot.path,{...region,y:0,h:90,factor:2}).words;
    const label=info.find(w=>w.text==='Name');
    if(!label||!info.some(w=>w.text==='Projekt-Info')||!info.some(w=>w.text===copyName&&w.x>label.x&&Math.abs(w.y-label.y)<8)||!bar.some(w=>/^Exporti/.test(w.text))) throw Error('Cannot confirm editor title');
  }
  check();
  const width=resolution==='4K'?3840:1920;
  checkOutput(output,root);
  const tmp=mkdtempSync(join(dirname(output),'.safe-export-'));
  try {
    const file=join(tmp,'checked.mp4');
    const suffix=Array.from(randomBytes(8),b=>'abcdefghknoprstu'[b%16]).join('');
    const r=await runExport({stage:'full',verify:true,timeoutMs:1800000,settings:{Auflösung:String(width),Dateiname:'Reise'+suffix+'.mp4'},finalize:{output:file,frames}});
    if(!r.ok||!r.finalize?.ok) return {ok:false,copyName,source:r.file,code:r.code,crash:r.crash,error:r.error||'Export verification failed'};
    const m=probeMedia(file);
    if(m?.width!==width||m.height!==width*9/16) throw Error('Unexpected output resolution');
    await promisify(execFile)('ffmpeg',['-nostdin','-v','error','-xerror','-i',file,'-map','0:v:0','-map','0:a:0','-f','null','-'],{windowsHide:true,timeout:900000});
    check();
    checkOutput(output,root);
    linkSync(file,output);
    return {ok:true,copyName,project,source:r.file,width,height:m.height,decoded:true,finalize:{...r.finalize,file:output}};
  } finally { rmSync(tmp,{recursive:true,force:true}); }
}
