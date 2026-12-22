import test from 'node:test';
import assert from 'node:assert/strict';
import {autoEditState,progress,selectionCount,templateTarget,finishAllowed,templateCatalog} from '../src/auto-edit.mjs';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {planDay,sourceMatch,gridMapping,selectOrImport} from '../src/auto-edit.mjs';
test('never reimport a selection, ambiguous action or recovery run',async()=>{
  const empty={state:'empty',count:0,clicked:false,grid:null};
  for(const [result,recover] of [[{countVerified:true},false],[{...empty,completed:0},false],[{...empty,clicked:true},false],[{state:'unresponsive'},false],[empty,true]]) {
    const calls=[];
    assert.equal(await selectOrImport(({action})=>{calls.push(action);return result;},['a','b','c'],recover),result);
    assert.deepEqual(calls,['select']);
  }
});
test('submit once and wait before attempting selection again',async()=>{
  const calls=[];
  await selectOrImport(({action})=>{calls.push(action);return action==='import'?{submitted:3}:{state:'empty',count:0,clicked:false,grid:null};},['a','b','c'],false,()=>calls.push('wait'));
  assert.deepEqual(calls,['select','import','wait','select']);
});
import {safeCopy} from '../src/safe-export.mjs';
import {beatEdit} from '../src/beat-edit.mjs';
import {mixSoundtrack} from '../src/native-music.mjs';
test('beat edits preserve tracked ranges, fade bounds and total duration',()=>{
  const clip={fps:30,url:'flat.mp4',sourceFrames:150,source_total_frames:150,leftTrim:0,source_left_trim:0,rightTrim:79,source_right_trim:79,audio_setting:{}};
  const track={clips:[{...clip,startFrame:0,url:'sphere.insv'},{...clip,startFrame:71}]};
  const grid={phase:0,bpm:120};
  assert.throws(()=>beatEdit(track,142,grid),/No safe/);
  track.clips.reverse();
  track.clips[0].startFrame=0;track.clips[1].startFrame=71;
  assert.equal(beatEdit(track,142,grid,true).moved,1);
  const c=track.clips[1];
  assert.equal(c.startFrame,75);
  assert.equal(c.audio_setting.maxFadeOut,33);
  assert.equal(c.startFrame+c.sourceFrames-c.rightTrim,142);
});
import {applyAnimation} from '../src/sticker-library.mjs';

test('camera volume is explicit and cues cannot exceed the timeline',()=>{
  const c={type:2,fps:30,startFrame:0,sourceFrames:90,leftTrim:0,rightTrim:0,has_set_play_rate_manually:false,play_rate_track:{},audio_setting:{audioDetached:false,currentVolume:80,currentFadeIn:0,currentFadeOut:0,maxFadeIn:45,maxFadeOut:45}};
  const v={type:0,locked:false,audible:false,clips:[{audio_setting:{audioDetached:false,supportAudio:true}}]};
  const p={fps:30,frames:90,tracks:[{type:2,audible:true,clips:[c]},v]};
  assert.throws(()=>mixSoundtrack(p,{cue:{file:join(tmpdir(),'tone.wav'),startFrame:89,frames:10,volume:30}}),/exceeds|invalid_string/);
  mixSoundtrack(p,{cameraVolume:18});
  assert.equal(v.audible,true);
  assert.equal(v.clips[0].audio_setting.currentVolume,18);
  mixSoundtrack(p,{cameraVolume:0});
  assert.equal(v.audible,false);
});

test('soundtrack preserves internal edges and rejects gaps atomically',()=>{
  const clips=[0,60].map(startFrame=>({type:2,fps:30,startFrame,sourceFrames:60,leftTrim:0,rightTrim:0,audio_setting:{audioDetached:false,currentVolume:100,currentFadeIn:1,currentFadeOut:2,maxFadeIn:60,maxFadeOut:60}}));
  const p={fps:30,frames:120,tracks:[{type:2,audible:true,clips}]};
  clips[1].startFrame++;
  assert.throws(()=>mixSoundtrack(p,{volume:70}),/timing/);
  assert.equal(clips[0].audio_setting.currentVolume,100);
  clips[1].startFrame--;
  assert.throws(()=>mixSoundtrack(p,{fadeIn:60}),/overlapping/);
  mixSoundtrack(p,{volume:70,fadeIn:20,fadeOut:30});
  assert.deepEqual(p.tracks[0].clips.map(({audio_setting:a})=>[a.currentVolume,a.currentFadeIn,a.currentFadeOut]),[[70,20,2],[70,1,30]]);
});
import {addLayers} from '../src/title-layers.mjs';

test('local animation selection checks phase, availability, ambiguity and duration before mutation',()=>{
  const lib=['in','out','period'].map(phase=>({phase,name:'test',id:phase,ready:true}));
  const c={sourceFrames:30},s={name:'test',ms:500};
  assert.throws(()=>applyAnimation(c,{in:s,out:s},lib.slice(0,1)),/Missing/);
  assert.throws(()=>applyAnimation(c,{in:s},lib.concat(lib)),/ambiguous/);
  assert.throws(()=>applyAnimation(c,{out:s,period:s},lib),/separately/);
  assert.throws(()=>applyAnimation(c,{in:s,out:{...s,ms:501}},lib),/exceeds/);
  assert.deepEqual(c,{sourceFrames:30});
  applyAnimation(c,{in:s,out:s},lib);
  assert.equal(c.inAnimationId,'in');
  assert.equal(c.outAnimationDurationMs,500);
  const loop={sourceFrames:60};
  applyAnimation(loop,{period:s},lib);
  assert.equal(loop.periodAnimationId,'period');
});

test('direct animation calls reject invalid timing and unknown phases atomically',()=>{
  const lib=[{phase:'in',name:'fade',id:'intro',ready:true}];
  const c={sourceFrames:3,fps:30};
  const spec={name:'fade',ms:100};
  for(const ms of [-1,0,99,100.1,101,NaN]) assert.throws(()=>applyAnimation(c,{in:{...spec,ms}},lib));
  assert.throws(()=>applyAnimation(c,{in:spec,other:spec},lib));
  assert.throws(()=>applyAnimation({...c,fps:60},{in:spec},lib),/30 fps/);
  assert.throws(()=>applyAnimation({},{in:spec},lib),/frames/);
  assert.deepEqual(c,{sourceFrames:3,fps:30});
  applyAnimation(c,{in:spec},lib);
  assert.equal(c.inAnimationDurationMs,100);
});

test('native sticker intro reuses only an unambiguous source effect',()=>{
  const dir=mkdtempSync(join(tmpdir(),'intro-'));
  try {
    const file=join(dir,'dot.png');
    writeFileSync(file,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFUlEQVR4nGP8z8Dwn4GBgYEJRIAwAB8XAgICR7MUAAAAAElFTkSuQmCC','base64'));
    const p={projectPath:dir,aspectRatio:'16:9',fps:30,frames:90,tracks:[]};
    const item={kind:'png',file,startFrame:0,frames:60,templateIntroMs:1000};
    if(process.platform!=='win32') return;
    assert.throws(()=>addLayers(p,[item]),/distinct/);
    const inAnimationId='098C9311-BDF3-4D4C-9941-FA054E53E06E';
    p.tracks.push({type:5,z:1,clips:[{inAnimationId}]});
    assert.throws(()=>addLayers(p,[{...item,frames:10}]),/sufficiently/);
    addLayers(p,[item]);
    assert.equal(p.tracks[0].clips.length,1);
    assert.equal(p.tracks[0].clips[0].inAnimationId,inAnimationId);
    assert.equal(p.tracks[0].clips[0].inAnimationDurationMs,1000);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('moving titles keep endpoints, timing and unique identities',()=>{
  const p={aspectRatio:'16:9',fps:30,frames:40,tracks:[]};
  const layer={kind:'text',text:'Sky',startFrame:10,frames:30,x:0.2,y:-0.4,enter:{frames:9,x:-1},exit:{frames:10,scale:0.1}};
  for(const enter of [{frames:20,x:0},{frames:3,x:2},{frames:5,x:0.2}]) assert.throws(()=>addLayers(p,[layer,{...layer,enter}]));
  assert.equal(p.tracks.length,0);
  addLayers(p,[layer]);
  const c=p.tracks[0].clips;
  assert.equal(new Set(c.map(v=>v.id)).size,7);
  assert.deepEqual([c[0].x,c[3].x,c[3].sourceFrames,c.at(-1).scale],[-1920,384,11,0.1]);
  let next=10;
  for(const v of c) {
    assert.equal(v.startFrame,next);
    assert.equal(v.y,-432);
    assert.ok(v.sourceFrames>=3);
    next+=v.sourceFrames;
  }
  assert.equal(next,40);
});

test('native titles respect timing, ordering and retain existing tracks',()=>{
  const p={aspectRatio:'16:9',fps:30,frames:150,tracks:[{z:2,type:5,clips:[]}]};
  const title={kind:'text',text:'Herbst',startFrame:60,frames:90};
  assert.throws(()=>addLayers(p,[title,{...title,startFrame:61}]),/exceeds/);
  assert.equal(p.tracks.length,1);
  assert.throws(()=>addLayers(p,[{...title,color:'red'}]));
  assert.throws(()=>addLayers(p,[{kind:'png',startFrame:0,frames:50,file:'../a.png'}]));
  addLayers(p,[title]);
  assert.deepEqual(p.tracks.map(t=>t.type),[3,5]);
  assert.equal(p.tracks[0].clips[0].text,'Herbst');
  assert.equal(p.tracks[0].clips[0].sourceFrames,90);
});

test('safe export preserves overlays and isolates tracking data',()=>{
  const id='12345678-1234-1234-1234-123456789012';
  const source={name:'Draft',projectPath:'D:/Example/Draft',fps:30,frames:90,markTrimIn:0,markTrimEnd:90,
    tracks:[{type:5,clips:[{resourceId:'overlay'}]},{type:0,clips:[{deep_track:{save_path:`D:/Example/Draft/Draft/${id}`}}]}]};
  const result=safeCopy(source,'SafeRiver','D:/Example/SafeRiver');
  assert.deepEqual(result.tracks[0],source.tracks[0]);
  assert.equal(result.tracks[1].clips[0].deep_track.save_path,`D:/Example/SafeRiver/SafeRiver/${id}`);
  assert.equal(source.tracks[1].clips[0].deep_track.save_path,`D:/Example/Draft/Draft/${id}`);
  assert.throws(()=>safeCopy({...source,markTrimIn:1},'SafeRiver','D:/Example/SafeRiver'),/timeline/);
  assert.throws(()=>safeCopy(source,'../Draft','D:/Example/Draft'),/Safe/);
});

test('editor identification does not depend on Summer Trip being visible',()=>{
  assert.equal(autoEditState(['Medien Vorlage','Vorlagen...','Automatisch gespeichert','Auto-match-30fps','Wander Far']),'template-editor');
  assert.equal(autoEditState(['Vorlagen...','Wander Far']),'unknown');
});

test('grid mapping preserves plan order, rejects collisions and handles the sixth row',()=>{
  const files=['051.insv','116.mp4','069.mp4'].map(s=>'VID_20000101_090000_'+(s.endsWith('insv')?'00_':'')+s);
  const lines=['VID_069.mp4','VID OSI.insv','VID 116.mp4'].map((text,i)=>({text,words:[{y:[320,1226,1526][i]}]}));
  assert.deepEqual(gridMapping(lines,files),[13,16,4]);
  assert.equal(gridMapping([...lines,lines[0]],files),null);
  assert.equal(gridMapping(lines.slice(1),files),null);
  assert.equal(gridMapping(lines,[...files,files[0].replace('090000','100000')]),null);
});

test('day selection balances formats and uses clock gaps, not folder order',t=>{
  const root=mkdtempSync(join(tmpdir(),'auto-day-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const name of ['080000_001.mp4','080100_00_002.insv','120000_00_003.insv','160000_004.mp4','160001_10_004.insv','170000_005.mp4'])
    writeFileSync(join(root,'VID_20261114_'+name),'test');
  const probe=file=>({width:100,height:100,duration:file.endsWith('005.mp4')?1:10});
  const p=planDay([root,root],'20261114',3,probe);
  assert.deepEqual(p.clips.map(c=>c.time),['080000','120000','160000']);
  assert.equal(p.rejected.length,1);
  assert.equal(planDay([root],'20261115',3,probe).canSubmit,false);
});

test('match actual timeline sources by full Windows path, not filename or clip count',()=>{
  assert.ok(sourceMatch(['folder/a.mp4','folder/a.mp4'],['folder\\A.mp4']));
  assert.ok(!sourceMatch(['folder/a.mp4'],['elsewhere/a.mp4']));
  assert.ok(!sourceMatch(['folder/a.mp4'],['folder/a.mp4','folder/b.mp4']));
});

test('finish requires the matching visible draft, music, media and timing',()=>{
  const d={template:42,fps:30,mediaPresent:true,music:[{id:'autocut_bgm:42'}]};
  const lines=['Vorlagen','Summer Trip','Test v'];
  assert.ok(finishAllowed(d,lines,'Test',42));
  for(const delta of [{fps:60},{music:[]},{mediaPresent:false},{template:43}])
    assert.equal(finishAllowed({...d,...delta},lines,'Test',42),false);
  for(const extra of ['Test','Fehlgeschlagen']) assert.equal(finishAllowed(d,[...lines,extra],'Test',42),false);
  assert.equal(finishAllowed(d,lines,'Other',42),false);
});

test('catalog separates Studio readiness from missing resources and isolates broken entries',t=>{
  const root=mkdtempSync(join(tmpdir(),'auto-catalog-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,'42'),musicPath=join(dir,'track.mp3'),effectLocalPath=join(dir,'fx');
  mkdirSync(dir);mkdirSync(join(root,'43'));
  writeFileSync(musicPath,'test');writeFileSync(join(dir,'template.json'),'{}');
  writeFileSync(join(dir,'resource_manifest.json'),JSON.stringify({templateId:42,ready:true,musicPath,
    resources:[{required:true,status:'Ready',kind:'sticker',effectLocalPath}]}));
  const [a,b]=templateCatalog(root).templates;
  assert.ok(a.studioReady&&!a.resourcesPresent&&b.error);
  writeFileSync(effectLocalPath,'test');
  assert.ok(templateCatalog(root).templates[0].resourcesPresent);
});

test('OCR substitutions only count inside a selection',()=>{
  assert.equal(selectionCount(['Fertig (S)'],'selection'),5);
  assert.equal(selectionCount(['Fertig (I)'],'selection'),1);
  assert.equal(selectionCount(['Fertig (S)'],'tutorial'),null);
});
test('template switch requires exact project, unambiguous tile and no modal',()=>{
  const lines=['Vorlagen...', 'Summer Trip','Mix v'];
  const tile={level:'line',text:'Summer Trip',x:342,y:294};
  const pick=(ls,hits)=>templateTarget(ls,hits,'Mix','Summer Trip');
  assert.deepEqual(pick(lines,[tile]),{x:342,y:241});
  assert.equal(pick(lines.slice(0,2),[tile]),null);
  assert.equal(pick(lines,[tile,tile]),null);
  assert.equal(pick([...lines,'Vorlage wechseln'],[tile]),null);
});

test('native selection is not generation',()=>{
  assert.equal(autoEditState(['Auto-Bearbeitung','Fertig (3)']),'selection');
  assert.equal(autoEditState(['Auto-Bearbeitung','Verstanden','Fertig (3)']),'tutorial');
  assert.equal(autoEditState(['Auto-Bearbeitung','Ziehe Aufnahmen hierher']),'empty');
  assert.equal(autoEditState(['Auto-Bearbeitung','Medienbibliothek']),'unknown');
});
test('native progress needs an analysis label and a valid percentage',()=>{
  assert.equal(progress(['Extrahiere Highlights 68,6%']),68.6);
  assert.equal(progress(['Analysiere Szenen 0.0%']),0);
  assert.equal(progress(['Analysiere Szenen']),null);
  assert.equal(progress(['Analysiere Szenen 110%']),null);
  assert.equal(progress(['Export 80%']),null);
});
