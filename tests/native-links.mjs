// Read-only, single-source Trial project. Never resolve a path supplied by an index.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {confirmDestination,nativePreflight} from '../src/native-gate.mjs';
import {trackingScope} from '../src/tracking-scope.mjs';
import {readPaths} from '../src/prefs.mjs';
const name='VID_20261119_132538_259.mp4';
const eq=(a,b)=>typeof a==='string' && a.replaceAll('\\','/')===b.replaceAll('\\','/');
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
export function inspectLinks(root){
  const at=(...p)=>path.join(root,...p), media=at('media',name), project=at('TimelineProject','Trial');
  const kit=fileURLToPath(new URL('./native-kit.mjs',import.meta.url));
  const baseline=JSON.parse(execFileSync(process.execPath,[kit,'audit',root],{encoding:'utf8'}));
  const saved=readPaths({file:at('profile-model','startup.ini')});
  const fail=[],check=(label,ok)=>{if(!ok)fail.push(label)};
  function read(...p){
    const f=at(...p),dir=path.dirname(f);
    try{confirmDestination(dir,dir)}catch{throw Error(`Missing or unsafe parent: ${p.join('/')}`)}
    const s=fs.lstatSync(f);if(!s.isFile()||s.nlink!==1||s.size>64000000)throw Error('Unsafe input');
    return JSON.parse(fs.readFileSync(f,'utf8'));
  }
  function dir(d){try{return !!confirmDestination(d,d)}catch{return false}}
  const registry=read('profile-model','nle/pro.insproj');
  const cards=read('profile-model','workspace/media_card/local/media_cards.json');
  const album=read('profile-model','workspace/album/local/local_media_album_info.data');
  const index=read('FootageProject','footage_mapping_index.json');
  const one=a=>Array.isArray(a)&&a.length===1;
  const single=a=>one(a)&&eq(a[0],media);
  const card=cards.media_cards[0],node=album.album_tree.nodes[0];
  check('card',one(cards.media_cards)&&eq(card.uuid,media)&&single(card.associate_files));
  check('album',one(album.album_tree.nodes)&&node.type==='Footage'&&node.parent_uuid===''&&uuid(node.node_uuid)&&eq(node.media_card_uuid,media)&&one(album.album_tree.root_uuids)&&album.album_tree.root_uuids[0]===node.node_uuid&&single(album.tab_media_uuids));
  const entry=index.entries[0],inst=entry?.media_instances?.[0];
  check('index',one(index.entries)&&one(entry.media_instances)&&inst.is_cloud===false&&eq(inst.media_id,media)&&single(inst.source_paths)&&eq(entry.last_saved_media_id,media)&&entry.footage_id===`${name}+30+3840x2160+${fs.statSync(media).size}`);
  const leaf=path.basename(inst?.project_dir??'');
  const footage=at('FootageProject',leaf);
  check('instance',/^[a-f0-9]{32}$/i.test(leaf)&&eq(inst.project_dir,footage)&&dir(footage));
  check('shared-root',entry?.shared===false&&!entry.shared_deep_track_project_path);
  const reg=registry.projects[0];
  if(!one(registry.projects)||!uuid(reg.id)||reg.name!=='Trial'||!eq(reg.projectPath,project))throw Error('Registry mismatch');
  const doc=read('TimelineProject','Trial',reg.id+'.insproj');
  check('project',uuid(doc.id)&&doc.id.toLowerCase()===reg.id.toLowerCase()&&doc.name===reg.name&&eq(doc.projectPath,project)&&[doc,reg].every(p=>p.fps===30&&p.frames===40&&p.markTrimIn===0&&p.markTrimEnd===40));
  const tracks=doc.tracks.filter(t=>t.clips.length),clip=tracks[0]?.clips[0];
  check('clip',one(tracks)&&tracks[0].type===0&&one(tracks[0].clips)&&clip.state===0&&eq(clip.url,media)&&clip.source_total_frames===40&&clip.sourceFrames===40&&clip.leftTrim===0&&clip.rightTrim===0&&clip.startFrame===0);
  const track=uuid(clip?.id)&&path.join(project,'Trial',clip.id);
  check('timeline-tracking',track&&eq(clip.deep_track?.save_path,track)&&dir(track));
  const scope=trackingScope(clip,index);
  const gate=nativePreflight({root,output:at('exports'),saved,library:[{tracking:scope.status}]});
  return {sha:baseline.sha,violations:fail,scope,gate,activationAllowed:false};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const result=inspectLinks(process.argv[2]);console.log(JSON.stringify(result,null,2));
  if(result.violations.length||result.gate.blockers.length)process.exitCode=1;
}
