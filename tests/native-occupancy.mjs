// Offline evidence only. Resolve index strings by lookup, never as filesystem arguments.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {confirmDestination} from '../src/native-gate.mjs';
import {inspectLinks} from './native-links.mjs';
const key=s=>typeof s==='string'?s.replaceAll('\\','/').toLowerCase():'';
const id=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const bump=(obj,k)=>obj[k]=(obj[k]??0)+1;
function children(d){confirmDestination(d,d);return fs.readdirSync(d,{withFileTypes:true})}
function read(d,name){
  confirmDestination(d,d);
  const f=path.join(d,name),s=fs.lstatSync(f);
  if(!s.isFile()||s.nlink!==1||s.size>64000000)throw Error('Unsafe input');
  return JSON.parse(fs.readFileSync(f,'utf8'));
}
function occupancy(d){
  let files=0,bytes=0,items=0;const extensions={};
  function walk(dir,depth){
    if(depth>8)throw Error('depth');
    for(const ent of children(dir)){
      if(++items>10000)throw Error('limit');
      const f=path.join(dir,ent.name),s=fs.lstatSync(f);
      if(s.isDirectory())walk(f,depth+1);
      else if(s.isFile()&&s.nlink===1){
        files++;bytes+=s.size;const ext=path.extname(ent.name).toLowerCase();
        bump(extensions,/^\.[a-z0-9_]{1,16}$/.test(ext)?ext:'other');
      }else throw Error('unsafe entry');
    }
  }
  try{walk(d,0)}catch{return {state:'unsafe-or-incomplete'}}
  return {state:bytes?'nonzero':files?'zero-only':items?'folders-only':'empty',files,bytes,extensions};
}
export function inventory(root,nle,observe){
  const timeline=path.join(root,'TimelineProject'),footage=path.join(root,'FootageProject');
  const index=read(footage,'footage_mapping_index.json'),registry=read(nle,'pro.insproj');
  const dirs=(d,re)=>new Map(children(d).filter(e=>re.test(e.name)).map(e=>{const f=path.join(d,e.name);return [key(f),e.isDirectory()?f:null]}));
  const projects=dirs(timeline,/.*/),instances=dirs(footage,/^[a-f0-9]{32}$/i),matches=new Map(),cache=new Map();
  function lookup(map,value,parent){
    const k=key(value),d=map.get(k);
    if(d===null)return {state:'unsafe-or-not-directory'};
    if(!d)return {state:k.startsWith(key(parent)+'/')&&/^[a-f0-9-]+$/.test(k.slice(key(parent).length+1))?'missing':'unmatched'};
    if(!cache.has(d))cache.set(d,occupancy(d));return cache.get(d);
  }
  const byMedia=[],rows=[],summary={projects:0,skipped:0,timeline:{},instance:{},shared:{},relation:{},filesByExtension:{timeline:{},footage:{}}};
  for(const entry of index.entries)for(const m of entry.media_instances){
    const k=key(m.media_id),shared=entry.shared_deep_track_project_path;
    const pair={instance:lookup(instances,m.project_dir,footage),shared:lookup(instances,shared,footage),same:!!key(shared)&&key(shared)===key(m.project_dir)};
    byMedia.push(pair);if(k)matches.set(k,matches.has(k)?null:pair);
  }
  for(const reg of registry.projects){
    const skip=reason=>{summary.skipped++;bump(summary.skipReasons??={},reason)};
    const d=projects.get(key(reg.projectPath));
    if(!id.test(reg.id)){skip('invalid-id');continue}
    if(!d){skip(d===null?'not-directory':key(reg.projectPath).startsWith(key(timeline)+'/')?'unmatched-local':'outside-timeline');continue}
    const file=children(d).find(e=>e.isFile()&&e.name.toLowerCase()===reg.id.toLowerCase()+'.insproj');
    if(!file){skip('no-id-file');continue}
    const doc=read(d,file.name);if(key(doc.projectPath)!==key(d)||key(doc.id)!==key(reg.id)){skip('identity-mismatch');continue}
    summary.projects++;
    const base=path.join(d,path.basename(d));
    const tracks=children(d).some(e=>e.isDirectory()&&e.name===path.basename(d))?dirs(base,id):new Map();
    for(const t of doc.tracks.filter(t=>t.type===0))for(const clip of t.clips){
      const save=clip.deep_track?.save_path,local=lookup(tracks,save,base),pair=matches.get(key(clip.url));
      if(observe){
        if(!id.test(clip.id)||key(save)!==key(path.join(base,clip.id))||!tracks.get(key(save))||local.state==='unsafe-or-incomplete')throw Error('Tracking path not confirmed');
        observe(key(reg.id)+':'+key(clip.id),tracks.get(key(save)),clip.url);
      }
      const relation=pair===undefined?'not-indexed':pair===null?'ambiguous':pair.same?'same':'different';
      bump(summary.timeline,local.state);bump(summary.relation,relation);
      for(const field of ['instance','shared'])bump(summary[field],pair?.[field].state??relation);
      rows.push({project:summary.projects,projectId:reg.id,clip:clip.id,local,expectedId:id.test(clip.id)&&key(save)===key(path.join(base,clip.id)),relation,...pair});
    }
  }
  for(const [d,info] of cache)for(const [ext,n] of Object.entries(info.extensions??{})){
    const target=summary.filesByExtension[d.startsWith(footage+path.sep)?'footage':'timeline'];target[ext]=(target[ext]??0)+n;
  }
  return {summary,rows,byMedia,activationAllowed:false};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const root=process.argv[2],links=inspectLinks(root);
  const result=inventory(root,path.join(root,'profile-model','nle'));
  console.log(JSON.stringify({links,...result},null,2));process.exitCode=1;
}
