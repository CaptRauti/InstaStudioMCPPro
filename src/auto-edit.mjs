import {capture,click,windowInfo,runExport} from './ui.mjs';
import {randomInt} from 'node:crypto';
import {ocrImage,findText} from './ocr.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {execFileSync} from 'node:child_process';
import {listProjects} from './pipeline.mjs';
import {readFileSync,readdirSync,statSync} from 'node:fs';
import {studioRoots} from './assets.mjs';
import {probeMedia} from './export-verify.mjs';
import {join,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {unlinkSync} from 'node:fs';

export function gridMapping(lines,files) {
  const keys=files.map(f=>{
    const m=/^VID_\d{8}_\d{6}_(?:00_)?(\d{3}\.(?:mp4|insv))$/i.exec(basename(f));
    return m?.[1].toLowerCase();
  });
  if(keys.some(k=>!k)||new Set(keys).size!==keys.length||keys.length<3||keys.length>15) return null;
  const captions=lines.map(l=>{
    const m=/^vid([0-9osi]{3})(mp4|insv)$/.exec(l.text.toLowerCase().replace(/[ _.]/g,''));
    if(!m) return null;
    const digits=m[1].replaceAll('s','5').replaceAll('o','0').replaceAll('i','1');
    return {key:digits+'.'+m[2],slot:1+Math.floor(l.words[0].y/100)};
  }).filter(Boolean);
  const slots=keys.map(k=>captions.filter(c=>c.key===k));
  if(slots.some(s=>s.length!==1)) return null;
  const result=slots.map(s=>s[0].slot);
  return new Set(result).size===keys.length?result:null;
}

export async function selectOrImport(edit,files,alreadyImported,waitReady) {
  const first=await edit({action:'select',files});
  if(first.countVerified||alreadyImported||first.clicked!==false||first.state!=='empty'||first.count!==0||first.completed!==undefined||first.grid!==null) return first;
  const result=await edit({action:'import',files});
  if(result.submitted!==files.length) throw Error('Import not confirmed; inspect Studio before retrying');
  await waitReady();
  return edit({action:'select',files});
}

function locate(screen,files,reveal=false) {
  const w=windowInfo();
  if(w.width!==1384||w.height!==900||w.iconic||!files?.every(populated)||!['empty','selection'].includes(screen.state)) return null;
  const words=ocrImage(screen.screenshot,{}).words??[];
  const shifts=[0,23].filter(s=>words.filter(a=>a.text==='VID'&&a.x>=155&&a.x<480&&Math.abs(a.y-206+s)<4).length>=2);
  if(shifts.length!==1) return null;
  const shift=shifts[0],target=screen.screenshot+'.grid.png';
  try {
    execFileSync('python',[fileURLToPath(new URL('./auto_grid.py',import.meta.url)),screen.screenshot,target,String(shift)],{windowsHide:true,timeout:6000});
    const slots=gridMapping(ocrImage(target,{}).lines??[],files);
    if(!slots&&reveal&&!shift&&screen.state==='empty'&&windowInfo().hwnd===w.hwnd) {
      execFileSync('python',['-c',`import sys,time,win32gui as g
h=int(sys.argv[1])
if g.GetWindowText(h)!='Insta360 Studio': raise RuntimeError('Window changed')
x,y=g.ClientToScreen(h,(300,550))
g.PostMessage(h,522,(-120 & 65535)<<16,((y&65535)<<16)+(x&65535))
time.sleep(.8)`,String(w.hwnd)],{windowsHide:true,timeout:4000});
      const next=read();
      if(next.state!=='empty') throw Error(`Grid changed while scrolling: ${next.state}`);
      return locate(next,files);
    }
    return slots&&slots.every(i=>i>0&&i<=(shift?18:15))?{slots,shift,hwnd:w.hwnd}:null;
  } finally { try {unlinkSync(target);} catch {} }
}

function populated(file) {
  try { const s=statSync(file); return s.isFile()&&s.size>0; } catch { return false; }
}

export function templateCatalog(root=join(studioRoots().download,'template')) {
  const templates=[];
  let dirs;
  try { dirs=readdirSync(root,{withFileTypes:true}); }
  catch(e) { if(e.code==='ENOENT') return {available:false,templates}; throw e; }
  for(const entry of dirs) {
    if(!entry.isDirectory()||!/^\d+$/.test(entry.name)) continue;
    const templateId=Number(entry.name);
    const load=file=>JSON.parse(readFileSync(join(root,entry.name,file),'utf8').replace(/^\uFEFF/,''));
    try {
      const m=load('resource_manifest.json'), t=load('template.json');
      if(String(m.templateId)!==entry.name||!Array.isArray(m.resources)) throw Error('Invalid manifest');
      const required=m.resources.filter(r=>r.required);
      const missing=required.filter(r=>r.status!=='Ready'||!(r.kind==='sticker'
        ? populated(r.effectLocalPath)&&(!r.verifyId||populated(r.licenseLocalPath)) : populated(r.localPath)));
      const musicPresent=populated(m.musicPath);
      templates.push({templateId,ratio:t.templateRatio,nominalClips:t.fixedClipNum,musicId:t.bgm?.musicID,
        studioReady:m.ready===true,musicPresent,missing:missing.map(r=>r.resourceType??r.kind),
        resourcesPresent:musicPresent&&required.length>0&&!missing.length});
    } catch { templates.push({templateId,resourcesPresent:false,error:'Unreadable or inconsistent template'}); }
  }
  return {available:true,templates:templates.sort((a,b)=>a.templateId-b.templateId)};
}

export function planDay(folders,day,limit=8,probe=probeMedia) {
  if(!folders?.length||!/^\d{8}$/.test(day??'')||!Number.isInteger(limit)||limit<3||limit>15)
    throw Error('Expected local folders, YYYYMMDD and limit 3..15');
  const found=new Map(), rejected=[];
  for(const dir of folders) {
    for(const entry of readdirSync(dir,{withFileTypes:true})) {
      const m=/^VID_(\d{8})_([01]\d[0-5]\d[0-5]\d|2[0-3][0-5]\d[0-5]\d)_(?:\d+\.mp4|00_\d+\.insv)$/i.exec(entry.name);
      if(!entry.isFile()||!m||m[1]!==day) continue;
      const file=join(dir,entry.name);
      found.set(file.toLowerCase(),{file,time:m[2],sphere:/\.insv$/i.test(file)});
    }
  }
  const all=[...found.values()].sort((a,b)=>a.time.localeCompare(b.time)||a.file.localeCompare(b.file));
  const valid=[];
  for(const clip of all) {
    const meta=probe(clip.file,{retries:0});
    if(!(meta?.width>0&&meta.height>0&&meta.duration>=3)) rejected.push(clip.file);
    else valid.push({...clip,seconds:meta.duration});
  }
  // Keep the first and last shot, then balance formats and fill the widest gaps.
  const selected=new Set(valid.length?[0,valid.length-1]:[]);
  while(selected.size<Math.min(limit,valid.length)) {
    const used=[...selected];
    let best=-1,score=-1;
    for(let i=0;i<valid.length;i++) {
      if(selected.has(i)) continue;
      const same=used.filter(j=>valid[j].sphere===valid[i].sphere).length;
      const stamp=k=>{
        const s=valid[k].time;
        return Number(s.slice(0,2))*3600+Number(s.slice(2,4))*60+Number(s.slice(4));
      };
      const rank=(used.length-same)*86400+Math.min(...used.map(j=>Math.abs(stamp(i)-stamp(j))));
      if(rank>score) {best=i;score=rank;}
    }
    selected.add(best);
  }
  const clips=valid.filter((_,i)=>selected.has(i));
  return {day,candidates:all.length,rejected,clips,files:clips.map(c=>c.file),canSubmit:clips.length>=3};
}

export function sourceMatch(urls,files) {
  const key=s=>s.replaceAll('\\','/').toLowerCase();
  const expected=new Set(files.map(key)),actual=new Set(urls.map(key));
  return expected.size===files.length&&actual.size===expected.size&&[...actual].every(s=>expected.has(s));
}

function artifact(name,filesExpected) {
  const matches=listProjects().filter(p=>p.name===name);
  if(matches.length!==1) throw Error('Expected one registered project by exact name');
  const dir=matches[0].projectPath;
  const files=readdirSync(dir).filter(f=>/^[a-f0-9-]+\.insproj$/i.test(f));
  if(files.length!==1) throw Error('Expected a unique main project');
  const project=join(dir,files[0]);
  const state=JSON.parse(readFileSync(join(dir,'autocut_state.json'),'utf8'));
  const p=JSON.parse(readFileSync(project,'utf8'));
  const clips=p.tracks.filter(t=>t.type===0).flatMap(t=>t.clips);
  if(!state.templateId||!clips.length||!(p.frames>0)) throw Error('No completed Auto Edit timeline');
  const urls=[...new Set(clips.map(c=>c.url))];
  const music=p.tracks.filter(t=>t.type===2).flatMap(t=>t.clips.map(c=>({id:c.resourceId,file:c.url})));
  return {state:'draft',project,template:state.templateId,music,scene:state.userScene,frames:p.frames,fps:p.fps,clips:clips.length,sources:urls.length,files:urls.map(u=>basename(u)),sphereClips:clips.filter(c=>/\.insv$/i.test(c.url)).length,
    sourcesMatch:filesExpected?sourceMatch(urls,filesExpected):undefined,
    selectionOrderMatch:filesExpected&&Array.isArray(state.selectionOrder)?state.selectionOrder.length===filesExpected.length&&
      state.selectionOrder.every((u,i)=>sourceMatch([u],[filesExpected[i]])):undefined,
    mediaPresent:clips.every(c=>!c.state&&populated(c.url))&&music.length>0&&music.every(m=>populated(m.file))};
}

export function autoEditState(lines) {
  const text=lines.join('\n');
  if(/Verstanden/.test(text)&&/Auto-Bearbeitung|Clips neu anordnen|Analyse Starten/.test(text)) return 'tutorial';

  if (/Etwas ist schief|nicht unterstützt|Material zu kurz|fehlgeschlagen/i.test(text)) return 'blocked';
  if (/Analysiere Szenen|Extrahiere Highlights|Erzählung aufbauen|Synchronisiere zum Takt|Füge Übergänge und Filter hinzu/i.test(text)) return 'generating';
  if(/Vorlage wechseln/.test(text)) return 'confirmation';
  if(/Vorlagen|Abgespieltes Projekt/.test(text)&&(/Summer Trip|Travel Bliss|Into the Art/.test(text)||
    (/Medien Vorlage/.test(text)&&/Automatisch gespeichert/.test(text)&&/Auto-match/.test(text)))) return 'template-editor';
  if (!/Auto-Bearbeitung/i.test(text)) return 'unknown';
  if (/Ziehe Aufnahmen hierher/i.test(text)) return 'empty';
  if (/Fertig\s*\(\d+\)|Gesamtdauer|Ausgewählte Clips/i.test(text)) return 'selection';
  if (/Neues Projekt/i.test(text)&&/Projektbibliothek/i.test(text)) return 'home';
  return 'unknown';
}

export function progress(lines) {
  if(autoEditState(lines)!=='generating') return null;
  const match=lines.join(' ').match(/(\d{1,3}(?:[.,]\d+)?)\s*%/);
  const value=Number(match?.[1].replace(',','.'));
  return value<=100?value:null;
}

function read() {
  const responding=execFileSync('powershell.exe',['-NoProfile','-Command',`(Get-Process 'Insta360 Studio' -ErrorAction SilentlyContinue | Select-Object -First 1).Responding`],{encoding:'utf8',timeout:8000,windowsHide:true}).trim();
  if(responding!=='True') return {state:responding==='False'?'unresponsive':'unavailable'};
  const screenshot=capture({mode:'print'}).path;
  const result=ocrImage(screenshot,{});
  if(!result.ok) return {state:'unknown',screenshot};
  const lines=result.lines.map(l=>l.text);
  const hits=findText(result,'Auto-Bearbeitung').filter(h=>/^Auto-Bearbeitung$/i.test(h.text));
  const state=autoEditState(lines);
  const count=selectionCount(lines,state);
  const done=findText(result,'Fertig').filter(h=>/^Fertig$/i.test(h.text));
  return {state,screenshot,count,percent:progress(lines),done:done.length===1?done[0]:null,button:hits.length===1?hits[0]:null};
}

export function selectionCount(lines,state) {
  if(state==='empty') return 0;
  if(state!=='selection') return null;
  const raw=lines.join(' ').match(/Fertig\s*\((\d+|l|I|S)\)/i)?.[1];
  return Number(raw?.replace(/^[lI]$/,'1').replace(/^S$/,'5'))||null;
}

export function templateTarget(lines,hits,name,label) {
  if(!name||!label||autoEditState(lines)!=='template-editor'||!lines.some(s=>s===name||s===name+' v')) return null;
  const matches=hits.filter(h=>h.level==='line'&&h.text===label&&h.x>=155&&h.x<=430&&h.y>=180&&h.y<=1100);
  return matches.length===1?{x:matches[0].x,y:matches[0].y-53}:null;
}

export function finishAllowed(draft,lines,projectName,templateId) {
  return Boolean(projectName&&templateId&&draft.template===templateId&&draft.fps===30&&draft.mediaPresent&&draft.sourcesMatch!==false&&
    draft.music.some(m=>m.id===`autocut_bgm:${templateId}`)&&autoEditState(lines)==='template-editor'&&
    lines.filter(s=>s===projectName||s===projectName+' v').length===1);
}

let finishing=false;
export async function nativeAutoEdit({action='status',slot,expected,projectName,files,templateName,templateId,output,music,folders,day,limit,copyName,resolution,layers,soundtrack}) {
  if(soundtrack&&action!=='safeExport') throw Error('Soundtrack requires safeExport');
  if(layers&&action!=='safeExport') throw Error('Layers require safeExport');
  if(action==='plan') return planDay(folders,day,limit);
  if(action==='catalog') return templateCatalog();
  if(action==='inspect') return artifact(projectName,files);
  if(finishing) throw Error('Auto Edit export already in progress');
  if(action==='safeExport') {
    if(music) throw Error('Safe export preserves template music');
    finishing=true;
    try {
      const {safeExport}=await import('./safe-export.mjs');
      return await safeExport({files,projectName,templateId,copyName,output,resolution,layers,soundtrack});
    } finally { finishing=false; }
  }
  const first=read();
  if(action==='grid'||action==='select') {
    const grid=locate(first,files,action==='select'&&files?.length>=3);
    if(!grid||action==='grid'||first.state!=='empty') return {...first,grid,clicked:false};
    let current=first;
    for(let i=0;i<files.length;i++) {
      const step=await nativeAutoEdit({action:'append',expected:i,files,slot:grid.slots[i]});
      if(!step.verified) return {...step,completed:i,verified:false};
      current=step;
    }
    return {...current,grid,completed:files.length,verified:false,countVerified:true};
  }
  if(action==='finish') {
    if(!output||first.state!=='template-editor') return {ok:false,clicked:false,state:first.state,error:'Expected a new output and open template editor'};
    const draft=artifact(projectName,files);
    if(draft.sourcesMatch===false) return {ok:false,clicked:false,error:'Timeline sources differ from the requested files'};
    const lines=ocrImage(first.screenshot,{}).lines.map(l=>l.text);
    if(!finishAllowed(draft,lines,projectName,templateId)) return {ok:false,clicked:false,error:'Check project title, template, media and 30 fps timeline'};
    finishing=true;
    try {
      // Short digit suffixes can merge into the extension in German OCR.
      const words=['River','Summer','Blue','Trip','Ocean','Road','Valley','Travel','Mountain','Green','Sunset','Winter'];
      const sourceName=Array.from({length:3},()=>words[randomInt(words.length)]).join('')+'Film.mp4';
      const result=await runExport({stage:'full',verify:true,settings:{Dateiname:sourceName},
        finalize:{output,music,frames:draft.frames}});
      return {ok:result.ok&&result.finalize?.ok===true,source:result.file,finalize:result.finalize,
        checks:result.verify?.checks,code:result.code,crash:result.crash,error:result.error};
    } finally { finishing=false; }
  }
  if(action==='template') {
    if(first.state!=='template-editor'||!templateName||!templateId) return {...first,clicked:false,verified:false};
    const before=artifact(projectName);
    const r=ocrImage(first.screenshot,{});
    const target=templateTarget(r.lines.map(l=>l.text),findText(r,templateName),projectName,templateName);
    const w=windowInfo();
    if(!target||w.iconic||w.width!==2576||w.height!==1568||before.template===templateId) return {...before,clicked:false,verified:false};
    click(target);
    for(let i=0;i<20;i++) {
      await delay(1200);
      try {
        const after=artifact(projectName);
        if(after.project===before.project&&after.template===templateId&&after.music.some(m=>m.id===`autocut_bgm:${templateId}`)) return {...after,clicked:true,verified:true};
      } catch(error) { if(!(error instanceof SyntaxError)&&error.code!=='ENOENT') throw error; }
    }
    return {...read(),clicked:true,verified:false};
  }
  if(action==='import') {
    if(first.state!=='empty') return {...first,clicked:false};
    if(folders&&files) throw Error('Specify folders and day or explicit files, not both');
    const plan=folders?planDay(folders,day,limit):undefined;
    if(plan&&!plan.canSubmit) return {plan,clicked:false};
    files=plan?.files??files;
    const current=plan?read():first;
    if(current.state!=='empty'||!files?.length) return {...current,clicked:false};
    const hits=findText(ocrImage(current.screenshot,{}),'Importieren').filter(h=>h.text==='Importieren');
    if(hits.length!==1) return {...current,clicked:false};
    const {hwnd}=windowInfo();
    click({x:hits[0].x,y:hits[0].y});
    execFileSync('python',['-X','utf8',fileURLToPath(new URL('./auto_import.py',import.meta.url)),String(hwnd)],{input:JSON.stringify(files),windowsHide:true,timeout:12000});
    await delay(5000);
    return {...read(),plan,submitted:files.length,verified:false};
  }
  if(action==='append'||action==='generate') {
    if(!['empty','selection'].includes(first.state)||first.count!==expected||!Number.isInteger(expected)) return {...first,clicked:false};
    const w=windowInfo();
    if(w.width!==1384||w.height!==900||w.iconic) throw Error('Expected visible 1384x900 Auto Edit window');
    if(action==='append') {
      const grid=files?locate(first,files):null;
      if(files&&(!grid||grid.hwnd!==w.hwnd||grid.slots[expected]!==slot)) return {...first,clicked:false};
      if(!Number.isInteger(slot)||slot<1||slot>(grid?.shift?18:15)) throw Error('Invalid grid slot');
      const x=209+108*((slot-1)%3),y=147+136*Math.floor((slot-1)/3)-(grid?.shift??0);
      execFileSync('python',['-c',`import ctypes as c,time,sys
u=c.windll.user32
w,x,y=map(int,sys.argv[1:]); title=c.create_unicode_buffer(256);u.GetWindowTextW(w,title,256)
if title.value!='Insta360 Studio': raise RuntimeError('Window changed')
def post(msg,key,a,b):
 if not u.PostMessageW(w,msg,key,(b<<16)+a): raise RuntimeError('Post failed')
post(513,1,x,y)
try:
 time.sleep(.15)
 for i in range(1,21):
  post(512,1,x+(1230-x)*i//20,y+(823-y)*i//20);time.sleep(.04)
finally: post(514,0,1230,823)`,String(w.hwnd),String(x),String(y)],{windowsHide:true,timeout:6000});
    } else {
      if(expected<3||!first.done||first.done.x<1200||first.done.y<700) return {...first,clicked:false};
      click({x:first.done.x,y:first.done.y});
    }
    await delay(2000);
    let next=read();
    for(let i=0;i<4&&['unknown','unresponsive'].includes(next.state);i++){await delay(2000);next=read();}
    return {...next,clicked:true,verified:action==='append'?next.count===expected+1:next.state==='generating'};
  }
  if(action!=='open'||first.state!=='home'||!first.button) return {...first,clicked:false};
  click({x:first.button.x,y:first.button.y});
  await delay(3000);
  let next=read();
  for(let i=0;i<3&&['home','unknown','unresponsive'].includes(next.state);i++){await delay(2500);next=read();}
  return {...next,clicked:true,opened:['empty','selection'].includes(next.state)};
}
