// Offline portion of safeExport. No GUI or implicit project replacement.
import fs from 'node:fs';
import {basename,dirname,isAbsolute,join,resolve,parse,sep} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {snapshot,saveSet,requireClosed} from './safe-save.mjs';
import {markBuilt,projectEntry,PRO_LIST} from './pipeline.mjs';
import {sourceMatch} from './auto-edit.mjs';
import {mixSoundtrack} from './native-music.mjs';
import {addLayers} from './title-layers.mjs';


const lower=s=>String(s??'').toLowerCase();
const key=p=>lower(resolve(p));
const stat=p=>fs.lstatSync(p,{throwIfNoEntry:false});
const uuid=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
function segment(s) {
  if(!s||/[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(s)||/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) throw Error('Unsafe path component');
}
function local(p) {
  if(!isAbsolute(p)||/^[\\/]{2}/.test(p)||(process.platform==='win32'&&!/^[a-z]:[\\/]/i.test(p))) throw Error('Expected absolute local path');
  for(const s of p.slice(parse(p).root.length).split(/[\\/]/).filter(Boolean)) segment(s);
}
function directory(p) {
  local(p);
  const chain=[];
  for(let d=resolve(p);d!==dirname(d);d=dirname(d)) chain.push(d);
  for(const d of chain.reverse()) if(!stat(d)?.isDirectory()) throw Error(`Missing or linked directory: ${d}`);
}
function regular(p) {
  directory(dirname(p));segment(basename(p));
  const st=stat(p);
  if(!st?.isFile()||st.nlink!==1) throw Error(`Missing or linked file: ${p}`);
  return st;
}
function bytes(p) { regular(p);return snapshot(p); }
export function checkOutput(output,root) {
  local(output); directory(dirname(output));
  if(!/\.mp4$/i.test(output)||stat(output)||key(output).startsWith(key(root)+sep)) throw Error('Expected unused MP4 outside the project library');
}
function collisions(rows,p) {
  return rows.filter(r=>lower(r.name)===lower(p.name)||lower(r.id)===lower(p.id)||key(r.projectPath)===key(p.projectPath));
}
function identity(rows,p) {
  const matches=collisions(rows,p),r=matches[0];
  if(matches.length!==1||r.name!==p.name||lower(r.id)!==lower(p.id)||key(r.projectPath)!==key(p.projectPath)) throw Error('Ambiguous or stale registration');
}
export function checkCopy(file,copy,registry) {
  const p=JSON.parse(bytes(file));
  for(const k of ['name','id','projectPath','fps','frames','markTrimIn','markTrimEnd','aspectRatio','tracks'])
    if(!isDeepStrictEqual(p[k],copy[k])) throw Error(`Copy changed: ${k}`);
  if(registry) identity(JSON.parse(bytes(registry)).projects,p);
}

// sourceRoot can differ from root for an isolated, read-only library rehearsal.
export function planCopy({root,sourceRoot=root,registry,projectName,templateId,copyName,files,layers,soundtrack},makeCopy) {
  segment(projectName);directory(root);directory(sourceRoot);
  const expected=bytes(registry),list=JSON.parse(expected),rows=list.projects;
  const src=join(sourceRoot,projectName),row=rows.find(p=>p.name===projectName);
  if(!row||!uuid.test(row.id)||key(row.projectPath)!==key(src)) throw Error('Expected registered local project');
  identity(rows,row);directory(src);
  const names=fs.readdirSync(src).filter(f=>/^[a-f\d-]+\.insproj$/i.test(f));
  if(names.length!==1||lower(names[0])!==lower(row.id)+'.insproj') throw Error('Expected unique registered project file');
  const input=join(src,names[0]),original=bytes(input),source=JSON.parse(original);
  if(source.name!==projectName||lower(source.id)!==lower(row.id)||source.projectPath!==src.replaceAll('\\','/')) throw Error('Source identity mismatch');
  if(source.aspectRatio!=='16:9'||source.isPanoramic) throw Error('Expected flat 16:9 timeline');
  const dir=join(root,copyName),copy=makeCopy(source,copyName,dir);

  if(stat(dir)||collisions(rows,copy).length) throw Error('Copy already exists or conflicts with registry');
  const file=join(dir,copy.id+'.insproj');
  const state=bytes(join(src,'autocut_state.json'));
  if(!Number.isSafeInteger(templateId)||templateId<=0||JSON.parse(state).templateId!==templateId) throw Error('Template mismatch');
  const clips=t=>source.tracks.filter(x=>x.type===t).flatMap(x=>x.clips);
  const video=clips(0),music=clips(2);
  if(!video.length||!music.some(c=>c.resourceId===`autocut_bgm:${templateId}`)||
     (files&&!sourceMatch(video.map(c=>c.url),files))) throw Error('Check sources and template music');
  const media=()=>{ for(const c of [...video,...music]) if(c.state||!regular(c.url).size) throw Error('Unavailable media'); };
  media();
  const folders=new Set(),assets=new Map();
  if(soundtrack) {
    for(const f of [soundtrack.file,soundtrack.cue?.file]) if(f) regular(f);
    const generated=[];
    mixSoundtrack(copy,soundtrack,generated);
    for(const entry of generated) assets.set(key(entry.to),entry);
  }
  function collect(from,to) {
    segment(basename(from));
    if(stat(from)?.isDirectory()) {
      directory(from);folders.add(resolve(to));
      for(const f of fs.readdirSync(from)) collect(join(from,f),join(to,f));
    } else {
      regular(from);
      if(assets.has(key(to))) throw Error('Duplicate sidecar');
      assets.set(key(to),{from,to});
    }
  }
  for(const f of ['project_album_info.data','autocut_state.json']) collect(join(src,f),join(dir,f));
  const album=bytes(join(src,'project_album_info.data'));
  if(!JSON.parse(album)?.album_tree) throw Error('Missing album tree');
  for(const f of [projectName,'Graphics']) if(stat(join(src,f))) {
    directory(join(src,f));collect(join(src,f),join(dir,f===projectName?copyName:f));
  }
  if(layers) {
    for(const l of layers) if(l.kind==='png') regular(l.file);
    for(const {from,to,folder} of addLayers(copy,layers)) {
      if(folder) folders.add(resolve(to));
      else collect(from,to);
    }
  }
  for(const t of copy.tracks) for(const c of t.clips) if(c.url) {
    const path=key(c.url);
    if(path.startsWith(key(src)+sep)|| (path.startsWith(key(dir)+sep)&&!assets.has(path))) throw Error('Missing or stale project asset');
  }
  function verify() {
    if(!bytes(input).equals(original)||!bytes(join(src,'autocut_state.json')).equals(state)||!bytes(join(src,'project_album_info.data')).equals(album)) throw Error('Source changed');
    media();checkCopy(file,copy);
    for(const {from,to,data} of assets.values()) if(!(data??bytes(from)).equals(bytes(to))) throw Error('Sidecar copy failed');
  }
  function stage() {
    directory(root);fs.mkdirSync(dir);
    markBuilt(dir,{project:copyName});
    for(const d of folders) {directory(dirname(d));fs.mkdirSync(d);}
    for(const {from,to,data} of assets.values()) {
      if(data) {directory(dirname(to));fs.writeFileSync(to,data,{flag:'wx'});continue;}
      regular(from);directory(dirname(to));fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);
    }
    fs.writeFileSync(file,JSON.stringify(copy,null,4),{flag:'wx'});verify();
  }
  function register() {
    verify();directory(dirname(registry));
    const updated={...list,projects:[...rows,projectEntry(copy,copyName,dir)]};
    const guard=()=>{
      verify();
      if(key(registry)===key(PRO_LIST)) requireClosed();
    };
    saveSet([{file:registry,expected,text:JSON.stringify(updated,null,4)}],{guard,uniqueBackup:true});
    if(!isDeepStrictEqual(JSON.parse(bytes(registry)),updated)) throw Error('Registry readback failed');
    checkCopy(file,copy,registry);
  }
  return {file,copy,stage,register,sidecars:assets.size};
}
