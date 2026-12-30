import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {auditScratch} from '../src/scratch-audit.mjs';
import {forkDraft} from '../src/scratch-fork.mjs';
import {recut,sweep,cameraRoute} from '../src/scratch-timeline.mjs';
import {forkSchema} from '../src/scratch-fork.mjs';
import {lutSchema,planLuts} from '../src/scratch-lut.mjs';
import {EMPTY_FILTER} from '../src/filters.mjs';
import {nativePreflight,confirmDestination} from '../src/native-gate.mjs';
import {confirmExportWindow} from '../src/ui.mjs';
import {confirmDialogCapture,parseDialogDir,readExportText} from '../src/export-dialog.mjs';

test('export OCR requires matching zoomed values and rejects clipped paths',()=>{
  const row={value:'D•JTest29',click:{x:600,y:300}};
  const ocr=text=>({ok:true,words:[{text}]});
  assert.equal(readExportText('',row,()=>ocr('D:/Test29')),'D:/Test29');
  assert.equal(readExportText('',row,(_,r)=>ocr(`D:/Test${r.factor}`)),'');
  assert.equal(readExportText('',{...row,value:'C:/U sers/user/A. .ta/Local/out'},()=>ocr('C:/out')),'');
  assert.equal(readExportText('',{...row,value:'8291102.mp4'},()=>ocr('B291102.mp4')),'B291102.mp4');
});

test('export path OCR must belong to both the expected and current window',()=>{
  const w={hwnd:21,ownerPid:31};
  confirmDialogCapture(w,{...w},{...w});
  for(const wrong of [null,{}, {...w,hwnd:22},{...w,ownerPid:32}]) for(const i of [0,1,2]) {
    const args=[w,w,w]; args[i]=wrong;
    assert.throws(()=>confirmDialogCapture(...args),{code:'WINDOW_CHANGED'});
  }
});
test('export path OCR rejects ellipsis even inside a component',()=>{
  for(const dots of ['…','⋯','...','. . .','. .','‥','︙'])
    assert.equal(parseDialogDir(`C:/test${dots}data/out`),'');
  assert.equal(parseDialogDir('C:/test.v2/out/'),'C:\\test.v2\\out');
});

test('explicit export rejects changed caption target, capture owner, dialog or button',()=>{
  const window={hwnd:31,ownerPid:55};
  const initial={window,capturedWindow:window,dialogOpen:false};
  const good={...initial,dialogOpen:true,dialogCheck:'labels',dialogExport:{cx:70,cy:90}};
  confirmExportWindow(initial,good,good,good);
  for(const key of ['window','capturedWindow']) for(const prop of ['hwnd','ownerPid']) {
    for(let i=0;i<4;i++) {
      const states=[initial,good,good,good];
      states[i]={...states[i],[key]:{...window,[prop]:99}};
      assert.throws(()=>confirmExportWindow(...states),/window or confirmation/);
    }
  }
  for(const delta of [{dialogOpen:false},{dialogCheck:'accent-only'},{dialogExport:{cx:70,cy:91}},{capturedWindow:null}])
    assert.throws(()=>confirmExportWindow(initial,good,good,{...good,...delta}),/confirmation|not clicking/);
});

function nativeFixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'native-gate-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const output=path.join(root,'exports'); fs.mkdirSync(output);
  return {root,output};
}
test('native preflight cannot promote saved preferences to effective process evidence',t=>{
  const {root,output}=nativeFixture(t);
  const saved={file:path.join(root,'startup.ini'),paths:{export_location:output,workspace_location:root+'-other',footage_project_location:path.join(root,'FootageProject')}};
  const r=nativePreflight({root,output,saved,library:[{tracking:'shared'}]});
  assert.equal(r.activationAllowed,false);assert.equal(r.checks.output,'local-candidate');
  assert.equal(r.checks.timeline,'outside');assert.equal(r.checks.index,'missing');
  assert(r.blockers.includes('tracking'));assert(r.blockers.includes('effective-process-paths-unverified'));
  assert.equal(nativePreflight({root,output}).checks.output,'unknown');
});
test('explicit export folder rejects absent, changed, relative, missing or redirected targets',t=>{
  const {root,output}=nativeFixture(t),id=confirmDestination(output,output+path.sep);
  const link=path.join(root,'alias');fs.symlinkSync(output,link,'junction');
  for(const [a,b] of [[output,null],[output,root],[link,link],['exports','exports'],[output+'2',output+'2'],[output,output+path.sep+'..']])
    assert.throws(()=>confirmDestination(a,b,id),{code:'DESTINATION_UNCONFIRMED'});
  fs.renameSync(output,output+'-old');fs.mkdirSync(output);
  assert.throws(()=>confirmDestination(output,output,id),{code:'DESTINATION_UNCONFIRMED'});
});
test('scratch LUT selects exact version, no paths or ambiguous requests',()=>{
  for(const lut of [{opacity:-1},{opacity:101},{opacity:0.5},{clear:true,opacity:50},{id:'a',opacity:3},{opacity:10,path:'file'}])
    assert.equal(lutSchema.safeParse(lut).success,false);
  for(const opacity of [0,100])assert.deepEqual(lutSchema.parse({opacity}),{opacity});
});
test('scratch LUT rejects absent payloads, disabled effects and empty retune',t=>{
  const {root}=joinFixture(t),c={id:randomUUID(),effect_filter:{...EMPTY_FILTER}};
  const run=(lut,enableEffects=true)=>planLuts({enableEffects},{clips:[c]},[{id:c.id,lut}],root);
  assert.throws(()=>run({opacity:20}),/No existing/);
  assert.throws(()=>run({opacity:20},false),/disabled/);
  assert.throws(()=>run({id:'missing',version:'1',opacity:100}),/installed/);
  Object.assign(c.effect_filter,{externfilterId:'old',externfilterOpacity:1});
  assert.deepEqual(run({clear:true}),[]);assert.deepEqual(c.effect_filter,EMPTY_FILTER);
});
import {joinSchema,planJoins,resolveJoins} from '../src/scratch-joins.mjs';
test('existing gaps require explicit intent; preserve retains metadata with fresh identity',t=>{
  const {req,run,clips}=joinFixture(t),old={...run([req])[0].entry,userEdited:true};
  const resolve=(existingTransitions,transitions)=>resolveJoins({enableEffects:true},{clips,transitions:[old]},{existingTransitions,transitions});
  assert.throws(()=>resolve(),/Select/);
  assert.throws(()=>resolve('replace'),/requires/);
  for(const mode of ['preserve','remove'])assert.throws(()=>resolve(mode,[req]),/Use replace/);
  const [{entry}]=resolve('preserve');assert.notEqual(entry.id,old.id);assert.deepEqual({...entry,id:old.id},old);
  assert.deepEqual(resolve('remove'),[]);
});
test('preserve fails closed on dropped, reversed, duplicate and shortened gaps',t=>{
  const {req,run,clips}=joinFixture(t),old=run([req])[0].entry;
  const resolve=(items,transitions=[old])=>resolveJoins({enableEffects:true},{clips:items,transitions},{existingTransitions:'preserve'});
  assert.throws(()=>resolve(clips.slice(1)),/adjacent/);assert.throws(()=>resolve([...clips].reverse()),/adjacent/);
  assert.throws(()=>resolve(clips,[old,old]),/Duplicate/);assert.throws(()=>resolve(clips,[]),/No existing/);
  clips[0].rightTrim=12;assert.throws(()=>resolve(clips),/trimmed/);
});
function joinFixture(t){
  const root=fs.mkdtempSync(path.join(process.env.HERMES_HOME?path.join(process.env.HERMES_HOME,'cache','scratch'):os.tmpdir(),'JoinTest-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const resourceId=randomUUID(),dir=path.join(root,resourceId,'1');fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'info.json'),JSON.stringify({name:'Test',supportedAspectRatio:'16v9|1v1'}));
  fs.writeFileSync(path.join(dir,'test.videotransition'),'unit test');
  const clips=[0,20,40].map(startFrame=>({id:randomUUID(),startFrame,sourceFrames:30,leftTrim:5,rightTrim:5}));
  const req={resourceId,prevClip:clips[0].id,nextClip:clips[1].id,frames:14};
  const run=(requests,overrides={})=>planJoins({enableEffects:true,aspectRatio:'16:9',...overrides},{clips},requests,root);
  return {req,run,clips,root};
}
test('joins bind final neighbors without modifying clips',t=>{
  const {req,run,clips}=joinFixture(t),before=structuredClone(clips);
  const plan=run([{...req,prevClip:clips[1].id,nextClip:clips[2].id},req]);
  assert.deepEqual(plan.map(p=>p.index),[0,1]);assert.notEqual(plan[0].entry.id,plan[1].entry.id);assert.deepEqual(clips,before);
});
test('joins reject wrong gap, duplicate, short trim and unknown asset',t=>{
  const {req,run,clips}=joinFixture(t);
  assert.throws(()=>run([{...req,nextClip:clips[2].id}]),/adjacent/);assert.throws(()=>run([req,req]),/Duplicate/);
  assert.throws(()=>run([{...req,frames:21}]),/trimmed/);assert.throws(()=>run([{...req,resourceId:randomUUID()}]),/installed/);
});
test('joins enforce ratio, effects, integer limits and no supplied paths',t=>{
  const {req,run}=joinFixture(t);assert.throws(()=>run([req],{aspectRatio:'2:1'}),/ratio/);assert.throws(()=>run([req],{enableEffects:false}),/effects/);
  for(const extra of [{frames:5},{frames:61},{frames:7.5},{path:'external'}])assert.throws(()=>joinSchema.parse({...req,...extra}));
});
function routeTrial(){
  const {project,track,nodes}=cutFixture(),c=track.clips[0];project.aspectRatio='16:9';
  c.stab_setting={enableStab:true};c.dewarp_setting={fov_distance_range:{min_fov:10,max_fov:150,min_distance:0,max_distance:1}};
  for(const k of nodes.filter(k=>!k.node_type))Object.assign(k,{tilt:0,roll:0.1,distance:0.6,fov:1,auto_fov:0});
  const route=[{frame:0,pan:0,tilt:0,fov:85,distance:0.6},{frame:3,pan:45,tilt:-90,fov:145,distance:1}];
  return {project,c,route,nodes};
}
test('route eases all four fields without replacing curves',()=>{
  const {project,c,route,nodes}=routeTrial(),before=structuredClone(nodes);
  assert.deepEqual(cameraRoute(project,c,route).sourceFrames,[1,2,4]);
  const k=nodes[2],s=7/27;
  for(const [a,b] of [[k.pan,s*Math.PI/4],[k.tilt,-s*Math.PI/2],[k.fov,(85+60*s)*Math.PI/180],[k.distance,0.6+0.4*s]])assert(Math.abs(a-b)<1e-10);
  assert.equal(nodes[4].tilt,-Math.PI/2);assert.equal(k.roll,0.1);for(const i of [1,3])assert.deepEqual(nodes[i],before[i]);
});
test('route can hold a target',()=>{const {project,c,route,nodes}=routeTrial();route.splice(1,0,{...route[1],frame:1});cameraRoute(project,c,route);assert.equal(nodes[2].fov,nodes[4].fov);});
for(const [name,edit] of Object.entries({seam:x=>x.route[1].pan=180,limit:x=>x.route[1].fov=151,missing:x=>delete x.c.dewarp_setting,auto:x=>x.nodes[4].auto_fov=1,stabilization:x=>x.c.stab_setting.enableStab=false,aspect:x=>x.project.aspectRatio='2:1',gap:x=>x.route.splice(1,0,{...x.route[1],frame:2}),duplicate:x=>x.route.push(x.route[1]),end:x=>x.route[1].frame=1,badTilt:x=>x.route[0].tilt=91}))test('route rejects '+name,()=>{const x=routeTrial();edit(x);const before=structuredClone(x.c);assert.throws(()=>cameraRoute(x.project,x.c,x.route));assert.deepEqual(x.c,before);});
test('route refuses simultaneous yaw sweep',()=>{const a={path:'a',scratch:{root:'r',output:'o',sidecars:['s']},clips:[{id:randomUUID(),route:routeTrial().route}]};forkSchema.parse(a);a.clips[0].yawSweep={from:0,to:10};assert.throws(()=>forkSchema.parse(a),/Choose route/);});
import {transferMotion} from '../src/scratch-motion.mjs';
function motionTrial(){
  const x=insertionTrial();x.project.fps=30;x.c.deep_track={deep_track_list:[]};x.c.startFrame=12;
  for(const k of x.nodes.filter(n=>!n.node_type))k.roll=0;
  x.samples=Array.from({length:7},(_,i)=>({pan:i/10,tilt:0,distance:1,fov:1}));return x;
}
test('motion uses fractional donor positions but integer target time',()=>{
  const {project,c,samples}=motionTrial(),r=transferMotion(project,c,samples,1);
  assert.deepEqual(r.mapping.at(-1),{donor:6,source:4,timeline:15});assert.deepEqual(r.inserted,[2]);
  assert.ok(Math.abs(c.key_frame_track.node_list[4].pan-13/30)<1e-12);
});
for(const [label,edit] of Object.entries({short:x=>x.samples.pop(),roll:x=>x.nodes[0].roll=.2,tracking:x=>x.c.deep_track.deep_track_list.push({}),custom:x=>x.nodes[3].type=2,rate:x=>x.project.fps=29.97,seam:x=>x.samples[2].pan=-3.1}))
  test('motion refuses '+label,()=>{const x=motionTrial();edit(x);const before=structuredClone(x.c);assert.throws(()=>transferMotion(x.project,x.c,x.samples,1));assert.deepEqual(x.c,before);});
test('relative movement keeps first trimmed key and lens',()=>{
  const {project,c,samples,nodes}=motionTrial();
  Object.assign(nodes[0],{pan:-.42,tilt:.1,fov:1.13});
  const start=structuredClone(nodes[0]);
  samples.forEach((s,i)=>s.tilt=.3+i/20);
  const r=transferMotion(project,c,samples,1,'target-start'),keys=c.key_frame_track.node_list.filter(k=>!k.node_type);
  assert.equal(r.anchor,'target-start');assert.deepEqual(keys[0],start);
  for(const [i,k] of keys.entries()){
    assert.equal(k.distance,start.distance);assert.equal(k.fov,start.fov);
    assert.ok(Math.abs(k.pan-start.pan-i/6)<1e-12&&Math.abs(k.tilt-start.tilt-i/12)<1e-12);
  }
});
for(const [label,edit] of Object.entries({yaw:x=>x.nodes[0].pan=3,pole:x=>{x.nodes[0].tilt=1.5;x.samples[5].tilt=.2;},lens:x=>x.nodes[0].distance=1.1,fov:x=>x.nodes[0].fov=3,skippedSeam:x=>{x.project.fps=25;x.samples[1].pan=-3.13;}}))
  test('anchored motion rejects '+label+' without writes',()=>{const x=motionTrial();edit(x);const before=structuredClone(x.c);assert.throws(()=>transferMotion(x.project,x.c,x.samples,0,'target-start'));assert.deepEqual(x.c,before);});
test('motion window preserves outside curve, both endpoints and fractional timing',()=>{
  const {project,c,samples,nodes}=motionTrial();
  Object.assign(nodes[2],{pan:0,fov:1,distance:.4});Object.assign(nodes[4],{pan:.6,fov:2,distance:.8});
  samples[2].pan=.55;
  const before=structuredClone(nodes),r=transferMotion(project,c,samples,0,'target-both',{start:1,end:4});
  const out=c.key_frame_track.node_list;
  assert.deepEqual(out.slice(0,3),before.slice(0,3));assert.deepEqual(out.at(-1),before.at(-1));
  assert.deepEqual(r.inserted,[2]);assert.deepEqual(r.sourceFrames,[2,3,4]);assert.equal(r.mapping[0].timeline,13);
  assert.ok(Math.abs(out[4].pan-(.3+.35*2/3))<1e-12);
  assert.ok(Math.abs(out[4].fov-1.5)<1e-12&&Math.abs(out[4].distance-.6)<1e-12);
});
for(const [label,edit] of Object.entries({missing:x=>delete x.window,wrongAnchor:x=>x.anchor='donor',unkeyed:x=>x.window={start:0,end:3},tooShort:x=>x.window.end=3,overrun:x=>x.window.end=5,custom:x=>x.nodes[3].point1X=.1,seam:x=>{x.nodes[2].pan=-2;x.nodes[4].pan=2;},lens:x=>x.nodes[4].fov=3}))
  test('window fails atomically: '+label,()=>{
    const x={...motionTrial(),window:{start:1,end:4},anchor:'target-both'};edit(x);const before=structuredClone(x.c);
    assert.throws(()=>transferMotion(x.project,x.c,x.samples,0,x.anchor,x.window));assert.deepEqual(x.c,before);
  });
for(const strength of [0,.25,1,undefined])test('bridge deviation strength '+strength,()=>{
  const {project,c,samples,nodes}=motionTrial();
  Object.assign(nodes[2],{pan:0,fov:1,distance:.4});Object.assign(nodes[4],{pan:.6,fov:2,distance:.8});
  samples[2].pan=.55;
  const r=transferMotion(project,c,samples,0,'target-both',{start:1,end:4},strength);
  const mid=c.key_frame_track.node_list[4];assert.equal(r.strength,strength??1);
  assert.ok(Math.abs(mid.pan-(.3+.35*2/3*(strength??1)))<1e-12);
  assert.ok(Math.abs(mid.fov-1.5)<1e-12&&Math.abs(mid.distance-.6)<1e-12);
});
test('invalid strength or wrong anchor never edits keys',()=>{
  const {project,c,samples}=motionTrial(),before=structuredClone(c);
  for(const s of [-1,1.1,null,NaN,'0',false,Infinity])
    assert.throws(()=>transferMotion(project,c,samples,0,'target-both',{start:1,end:4},s),/strength/);
  assert.throws(()=>transferMotion(project,c,samples,0,'target-start',undefined,0),/strength/);
  assert.deepEqual(c,before);
});
function insertionTrial(){
  const x=routeTrial(),{nodes,route}=x;
  for(const i of [0,2,4])nodes[i].name=randomUUID();
  for(const i of [1,3])nodes[i].name=nodes[i-1].name+'-'+nodes[i+1].name;
  Object.assign(nodes[3],{point1X:.5,point1Y:.5,point2X:.5,point2Y:.5,type:1});
  route.splice(1,0,{...route[1],frame:2});return x;
}
test('insert route target, retain custom curve elsewhere and reuse key on repeat',()=>{
  const {project,c,route,nodes}=insertionTrial(),before=structuredClone(nodes);
  assert.deepEqual(cameraRoute(project,c,route,true).inserted,[2]);
  const n=c.key_frame_track.node_list;
  assert.equal(n.length,7);assert.deepEqual(n[1],before[1]);assert.equal(n[4].src_time,3);assert.equal(n[4].roll,.1);
  assert.equal(n[4].tilt,-Math.PI/2);assert.equal(n[4].time,2);
  for(const i of [3,5])assert.deepEqual(n[i],{...before[3],name:n[i-1].name+'-'+n[i+1].name});
  const once=structuredClone(n);assert.deepEqual(cameraRoute(project,c,route,true).inserted,[]);assert.deepEqual(c.key_frame_track.node_list,once);
});
for(const [label,edit] of Object.entries({custom:n=>n[3].point2Y=.4,unknown:n=>n[3].meta=true,kind:n=>n[3].type=2,roll:n=>n[2].roll=.3,extra:n=>n[4].locked=true,missing:n=>delete n[3].point2X}))
  test('refuse unsafe route split: '+label,()=>{
    const {project,c,route,nodes}=insertionTrial();edit(nodes);const before=structuredClone(c);
    assert.throws(()=>cameraRoute(project,c,route,true),/Cannot/);assert.deepEqual(c,before);
  });
test('insertion without route is rejected',()=>assert.throws(()=>forkSchema.parse({path:'p',scratch:{root:'r',output:'o',sidecars:['s']},clips:[{id:randomUUID(),directionLock:true,insertKeys:true}]}),/requires route/));
import {boundaryNodes,trimSchema} from '../src/scratch-timeline.mjs';
function edgeTrial(){
  const x=insertionTrial();
  x.trim={start:0,end:3,boundaries:[x.route[1]]};return x;
}
test('trim inserts one explicit end, leaving the interior custom curve alone',()=>{
  const {project,c,trim,nodes}=edgeTrial(),before=structuredClone(nodes);
  const result=boundaryNodes(project,c,trimSchema.parse(trim));
  assert.deepEqual(result.slice(0,3),before.slice(0,3));assert.deepEqual(nodes,before);
  assert.equal(result[4].src_time,3);assert.equal(result[4].tilt,-Math.PI/2);
});
test('two explicit cut points inside the same standard curve',()=>{
  const {project,c,trim,nodes}=edgeTrial();c.sourceFrames+=3;nodes[4].time+=3;nodes[4].src_time+=3;
  trim.start=2;trim.end=5;trim.boundaries.push({...trim.boundaries[0],frame:4,pan:-15});
  const out=boundaryNodes(project,c,trim);assert.deepEqual(out.filter(n=>!n.node_type).map(n=>n.src_time),[1,2,3,5,7]);
  assert.equal(out[5].name,out[4].name+'-'+out[6].name);
});
for(const [name,modify] of Object.entries({existing:x=>x.trim.boundaries[0].frame=1,extra:x=>x.trim.boundaries.push(x.route[0]),roll:x=>x.nodes[4].roll=.2,custom:x=>x.nodes[3].point1Y=.2,seam:x=>x.trim.boundaries[0].pan=-180,lens:x=>x.trim.boundaries[0].fov=160,auto:x=>x.nodes[0].auto_fov=1,empty:x=>x.trim.boundaries=[]}))test('boundary refuses '+name,()=>{
  const x=edgeTrial();modify(x);const before=structuredClone(x.c);assert.throws(()=>boundaryNodes(x.project,x.c,x.trim));assert.deepEqual(x.c,before);
});
test('explicit trim cannot be overridden by sweep or route',()=>{
  const {trim,route}=edgeTrial();for(const edit of [{route},{yawSweep:{from:0,to:10}}])assert.throws(()=>forkSchema.parse({path:'p',scratch:{root:'r',output:'o',sidecars:['s']},clips:[{id:randomUUID(),trim,...edit}]}),/conflict/);
});
function cutFixture(){
  const project={frames:7,markTrimIn:0,markTrimEnd:7,markTrimVisible:false,isPanoramic:false};
  const clips=['a','b'].map((id,i)=>({id,sourceFrames:i?5:6,leftTrim:1,rightTrim:1,startFrame:i?4:0,audio_setting:{audioDetached:false}}));
  const nodes=[0,1,3].flatMap(time=>[{name:String(time),time,src_time:time+1,node_type:0,state:7,is_headtrack:0,pan:0.1},
    {node_type:1,name:time?'1-3':'0-1',point1X:0.2}]).slice(0,-1);
  Object.assign(clips[0],{url:'a.insv',enable_user_keyframe:true,key_frame_track:{node_list:nodes}});
  return {project,track:{clips},nodes};
}
test('cut preserves attached clip identity and applies range after reordering',()=>{
  const {project,track}=cutFixture(),first=track.clips[0];recut(project,track,['b','a'],{start:1,end:6});
  assert.equal(first,track.clips[1]);assert.deepEqual(track.clips.map(c=>c.startFrame),[0,3]);
  assert.deepEqual([project.markTrimIn,project.markTrimEnd,project.markTrimVisible],[1,6,true]);
});
for(const order of [['a'],['b','b'],['b','c']])test('refuse order '+order,()=>{
  const {project,track}=cutFixture();assert.throws(()=>recut(project,track,order),/Order/);
});
test('refuse ambiguous subset, detached audio and empty range',()=>{
  const {project,track}=cutFixture();project.markTrimIn=1;
  assert.throws(()=>recut(project,track,['b','a']),/range/);
  assert.throws(()=>recut(project,track,null,{start:3,end:3}),/range/);
  track.clips[1].audio_setting.audioDetached=true;
  assert.throws(()=>recut(project,track,['b','a'],{start:1,end:7}),/attached/);
});
test('sweep adds eased displacement without altering curves or tilt',()=>{
  const {project,track,nodes}=cutFixture(),before=structuredClone(nodes);sweep(project,track.clips[0],{from:0,to:90});
  assert.equal(nodes[0].pan,0.1);assert.equal(nodes[4].pan,0.1+Math.PI/2);
  assert(Math.abs(nodes[2].pan-0.1-7*Math.PI/54)<1e-10);assert.deepEqual(nodes[1],before[1]);
});
for(const [label,edit] of Object.entries({link:n=>n[1].name='bad',clock:n=>n[2].src_time++,seam:n=>n[4].pan=3,state:n=>n[4].state=3}))
  test('sweep refuses '+label+' before mutation',()=>{const {project,track,nodes}=cutFixture();edit(nodes);const before=structuredClone(nodes);
    assert.throws(()=>sweep(project,track.clips[0],{from:10,to:30}));assert.deepEqual(nodes,before);});
import {effects} from '../src/scratch-effects.mjs';
import {WRITABLE} from '../src/insprj-write.mjs';

function effectClip(){return {media_process:{...Object.fromEntries(WRITABLE.colour.map(k=>[k,30])),
  enableColorAdjust:true,supportColorAdjust:true,colorAdjustCommonMin:-100,colorAdjustCommonMax:100,colorAdjustDefinitionMin:0},
  audio_setting:{supportAudio:true,audioDetached:false,supportDenoise:true,supportDenoiseTypes:[1,2],currentDenoiseType:1,enableDenoise:false}};}
test('manual reset applies overrides last and keeps slider limits',()=>{
  const c=effectClip();effects({enableEffects:true},c,{enabled:true,reset:true,values:{colorAdjustExposure:5}},{enabled:true,type:2});
  assert.equal(c.media_process.colorAdjustExposure,5);assert.equal(c.media_process.colorAdjustContrast,0);
  assert.equal(c.media_process.colorAdjustCommonMax,100);assert.equal(c.audio_setting.currentDenoiseType,2);
  effects({enableEffects:true},c,{enabled:false});assert.equal(c.media_process.colorAdjustExposure,5);
});
test('refuse unsupported denoise without changing colour, and reject negative definition',()=>{
  const c=effectClip();assert.throws(()=>effects({enableEffects:true},c,{enabled:false},{enabled:true,type:3}),/denoise/);
  assert.deepEqual(c,effectClip());assert.throws(()=>effects({enableEffects:true},c,{enabled:true,values:{colorAdjustDefinition:-1}}),/bounds/);
  assert.throws(()=>effects({enableEffects:false},c,{enabled:true}),/disabled/);
});

async function audioFixture(t,change=()=>{}) {
  const f=fixture(t),track=f.data.tracks[0];
  Object.assign(track,{audible:true,locked:false,transitions:[]});
  Object.assign(f.data,{frames:30,fps:30});
  Object.assign(f.clip,{state:0,type:1,startFrame:0,fps:30,sourceFrames:80,source_total_frames:80,leftTrim:30,rightTrim:20,
    has_set_play_rate_manually:false,play_rate_track:{},audio_setting:{audioDetached:false,supportAudio:true,
    currentVolume:100,currentFadeIn:1,currentFadeOut:3,maxFadeIn:24,maxFadeOut:24}});
  change(f.clip,track);await f.check();
  const args={path:f.file,scratch:f.options,clips:[{id:f.clip.id,audio:{volume:0,fadeIn:9}}]};
  return {f,args,run:()=>forkDraft(args,{lookup:()=>({}),prefs:()=>({paths:{}})})};
}
test('fork copies media and album, isolates tracking and reads back zeros and preserved fades',async t=>{
  const {f,run}=await audioFixture(t), raw=fs.readFileSync(f.file);
  const r=await run(); t.after(()=>fs.rmSync(r.scratch.root,{recursive:true,force:true}));
  assert.deepEqual(r.edits.timeline[0].readback,{volume:0,fadeIn:9,fadeOut:3});
  assert.equal(r.nativeIsolationVerified,false);assert.equal(r.audit.offlineChecksPassed,true);
  const c=JSON.parse(fs.readFileSync(r.path)).tracks[0].clips[0];
  assert.notEqual(c.id,f.clip.id);assert.notEqual(c.url,f.url);assert.equal(fs.statSync(c.url).nlink,1);
  assert.deepEqual(fs.readFileSync(c.url),fs.readFileSync(f.url));assert.deepEqual(fs.readFileSync(f.file),raw);
  assert.deepEqual(fs.readdirSync(c.deep_track.save_path),[]);assert.deepEqual(fs.readdirSync(r.scratch.output),[]);
});
for(const [what,change] of Object.entries({locked:(c,t)=>t.locked=true,muted:(c,t)=>t.audible=false,
  detached:c=>c.audio_setting.audioDetached=true,speed:c=>c.play_rate_track={unknown:1},
  limit:c=>c.audio_setting.maxFadeIn=8,overlap:c=>c.audio_setting.currentFadeOut=22}))
  test('fork refuses '+what,async t=>{const {run}=await audioFixture(t,change);await assert.rejects(run,/Require|audio/);});
test('fork rejects duplicate targets and unknown fields',async t=>{
  const {args,run}=await audioFixture(t);args.clips.push(args.clips[0]);await assert.rejects(run,/duplicate/);
  args.clips.pop();args.clips[0].audio.gain=1;await assert.rejects(run,/gain/);
});

function fixture(t,tag='Test',trackingId=randomUUID()) {
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'scratch-audit-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,tag), file=path.join(dir,'draft.insproj'), output=path.join(root,'out');
  const url=path.join(root,tag+'.insv'), side=path.join(root,'one.insprj');
  fs.mkdirSync(output); fs.writeFileSync(url,'test');
  function make(parent,id=randomUUID()) {
    const save_path=path.join(parent,id);
    fs.mkdirSync(save_path,{recursive:true});
    return {url,id,name:path.basename(url),deep_track:{save_path,deep_track_list:[]}};
  }
  const clip=make(path.join(dir,tag)), other=make(root,trackingId), selectedId=randomUUID();
  const data={id:randomUUID(),name:tag,projectPath:dir,tracks:[{type:0,clips:[clip]}],logo:':resource/default_logo_0.png'};
  const album={tab_media_uuids:[url],album_tree:{root_uuids:['n'],nodes:[{node_uuid:'n',type:'Footage',media_card_uuid:url}]},media_card_snapshots:{[url]:{uuid:url}}};
  album.album_tree.nodes[0].name=album.media_card_snapshots[url].display_name=path.basename(url);
  const options={root,output,sidecars:[side]};
  const calls=[];
  async function check() {
    fs.writeFileSync(file,JSON.stringify(data));
    fs.writeFileSync(path.join(dir,'project_album_info.data'),JSON.stringify(album));
    fs.writeFileSync(side,JSON.stringify({id:url,selectedId,projects:[{id:selectedId,clip:other}]}));
    return auditScratch(file,options,{prefs:()=>({paths:{export_location:output}}),lookup:args=>{calls.push(args);return {};}});
  }
  return {check,clip,other,options,url,data,calls,album,file};
}
test('offline pass never grants native permission or launches Studio',async t=>{
  const f=fixture(t), r=await f.check();
  assert.equal(r.offlineChecksPassed,true);assert.equal(r.nativeIsolationVerified,false);
  assert.equal(r.trackingDirectories,2);assert.equal(r.exportPreferenceMatches,true);
  assert.deepEqual(f.calls,[{file:f.url,libraryCheckOnly:true}]);
});
test('reject nested document keys outside root before library lookup',async t=>{
  const f=fixture(t);f.data.json=JSON.stringify([{[f.options.root+'2'+path.sep+'outside']:1}]);
  assert.equal((await f.check()).issue,'OUTSIDE_ROOT');assert.equal(f.calls.length,0);
});
test('reject relative traversal, network references and malformed embedded JSON',async t=>{
  const f=fixture(t); for(const bad of ['../other','\\\\host\\share','file:///external','{broken']) {
    f.data.extra=bad;assert.equal((await f.check()).offlineChecksPassed,false);
  }
});
test('reject a hardlinked media file',async t=>{
  const f=fixture(t);fs.linkSync(f.url,f.url+'.alias');assert.equal((await f.check()).issue,'SHARED_OR_EMPTY_FILE');
});
test('reject junction even inside root',async t=>{
  const f=fixture(t), alias=f.options.output+'-junction';fs.symlinkSync(f.options.output,alias,'junction');
  f.options.output=alias;assert.equal((await f.check()).issue,'LINK');
});
test('reject reused tracking folder and inherited source identity',async t=>{
  const f=fixture(t);f.other.deep_track.save_path=f.clip.deep_track.save_path;
  assert.equal((await f.check()).issue,'DIRECTORY_ALIAS');f.clip.srcId=randomUUID();assert.equal((await f.check()).issue,'INHERITED_SOURCE');
});
test('reject output alias and occupied destination',async t=>{
  const f=fixture(t);f.options.output=f.other.deep_track.save_path;assert.equal((await f.check()).issue,'DIRECTORY_ALIAS');
  fs.writeFileSync(path.join(f.options.output,'existing'),'x');assert.equal((await f.check()).issue,'NOT_EMPTY');
});
test('reject stale album and nonempty tracking segments',async t=>{
  const f=fixture(t);f.album.tab_media_uuids=[];assert.equal((await f.check()).issue,'ALBUM');
  f.clip.deep_track.deep_track_list.push({});assert.equal((await f.check()).issue,'TRACKING_STATE');
});
test('reject a hidden local dependency even in the same scratch root',async t=>{
  const f=fixture(t), hidden=path.join(f.options.root,'old.insv');fs.writeFileSync(hidden,'old');
  f.data.config=JSON.stringify({media:hidden});assert.equal((await f.check()).issue,'UNDECLARED_REFERENCE');
});
test('album root must point to the actual footage node',async t=>{
  const f=fixture(t);f.album.album_tree.root_uuids=['old'];assert.equal((await f.check()).issue,'ALBUM_TREE');
});

function pair(t,reuse=false){
  const a=fixture(t,'Control'),b=fixture(t,'Variant',reuse?a.clip.id:undefined);
  for(const f of [a,b]) f.other.stab_setting={modifiable:true,supportDirectionalLock:true,supportStab:true,
    enableStab:true,enableDirectionalLock:f===b,enableFpv:false,enablePanoFpv:false,enableImmerrsionStab:false};
  a.options.compare={...b.options,path:b.file,sourceIndex:0,profile:'directionOn'};
  return {a,b,run:async()=>{await b.check();return a.check();}};
}
test('independent pair compares bytes without granting live access',async t=>{
  const {run}=pair(t),r=await run();assert.equal(r.offlineChecksPassed,true);
  assert.equal(r.comparison.bytesPerVariant,4);assert.equal(r.comparison.changes.length,1);
  assert.equal(r.nativeIsolationVerified,false);assert.equal(r.comparison.renderVerified,false);
});
test('a reused tracking ID across timeline and Media fails across roots',async t=>{
  assert.equal((await pair(t,true).run()).issue,'REUSED_ID');
});
test('the same draft cannot be its own control',async t=>{
  const {a}=pair(t);const {root,output,sidecars}=a.options;
  Object.assign(a.options.compare,{root,output,sidecars,path:a.file});assert.equal((await a.check()).issue,'OVERLAPPING_ROOTS');
});
test('same length is not byte identity',async t=>{
  const {b,run}=pair(t);fs.writeFileSync(b.url,'tesX');assert.equal((await run()).issue,'MEDIA_DRIFT');
});
test('reject unrelated sidecar, timeline and album differences',async t=>{
  const {b,run}=pair(t);b.other.volume=0;assert.equal((await run()).issue,'SIDECAR_DRIFT');
  b.clip.leftTrim=1;assert.equal((await run()).issue,'TIMELINE_DRIFT');
  delete b.clip.leftTrim;b.album.version=2;assert.equal((await run()).issue,'ALBUM_DRIFT');
});
test('reject unmodified, unsupported and out-of-range profiles',async t=>{
  const {a,run}=pair(t);a.options.compare.profile='directionOff';assert.equal((await run()).issue,'NO_PROFILE_CHANGE');
  a.options.compare.profile='ai';assert.equal((await run()).issue,'UNSUPPORTED_PROFILE');
  a.options.compare.sourceIndex=1;assert.equal((await run()).issue,'INVALID_PROFILE_TARGET');
});
test('variant failing its own audit cannot leave the pair green',async t=>{
  const {b,run}=pair(t);b.other.srcId='external';const r=await run();
  assert.equal(r.offlineChecksPassed,false);assert.equal(r.variant.issue,'INHERITED_SOURCE');assert.equal(r.comparison,undefined);
});

test('single draft: a new output during library lookup invalidates the snapshot',async t=>{
  const f=fixture(t);await f.check();
  const r=await auditScratch(f.file,f.options,{prefs:()=>({paths:{}}),lookup:async()=>{
    fs.writeFileSync(path.join(f.options.output,'unexpected'),'x');return {};
  }});
  assert.equal(r.issue,'SCRATCH_CHANGED');assert.equal(r.offlineChecksPassed,false);
  assert.equal(r.library,undefined);
});

for(const [label,mutate] of [
  ['control project',a=>fs.appendFileSync(a.file,' ')],
  ['variant album',(_,b)=>fs.unlinkSync(path.join(path.dirname(b.file),'project_album_info.data'))],
  ['variant sidecar',(_,b)=>{
    const p=b.options.sidecars[0], s=fs.statSync(p);
    fs.writeFileSync(p,fs.readFileSync(p,'utf8').replace('true','null'));
    fs.utimesSync(p,s.atime,s.mtime);
  }],
  ['tracking contents',a=>fs.writeFileSync(path.join(a.clip.deep_track.save_path,'track'),'x')],
  ['empty tracking replacement',(_,b)=>{
    const p=b.other.deep_track.save_path;fs.renameSync(p,p+'-old');fs.mkdirSync(p);
  }],
  ['output junction',(_,b)=>{
    const p=b.options.output;fs.renameSync(p,p+'-old');fs.symlinkSync(p+'-old',p,'junction');
  }],
]) test(`discard comparison on concurrent change: ${label}`,async t=>{
  const {a,b,run}=pair(t),original=fs.createReadStream;
  const stream=t.mock.method(fs,'createReadStream',function(...args){
    const s=original.apply(this,args);s.once('end',()=>mutate(a,b));return s;
  });
  const r=await run();assert.equal(stream.mock.callCount(),1);
  assert.equal(r.issue,'SCRATCH_CHANGED');assert.equal(r.offlineChecksPassed,false);
  assert.equal(r.comparison,undefined);assert.notEqual(r.variant?.offlineChecksPassed,true);
});

import {subset,passageEdits,passagesSchema,trimCuts} from '../src/scratch-passages.mjs';
function trimTrial(change=()=>{}){
  const t=mixTrack(),p={frames:60,markTrimIn:0,markTrimEnd:60},c=t.clips[0];
  const key=time=>({name:'k'+time,time,src_time:time+2,node_type:0,state:7,is_headtrack:0});
  Object.assign(c,{default_factor:1,source_left_trim:2,source_right_trim:3,enable_user_keyframe:true,key_frame_track:{node_list:[key(0),{node_type:1,name:'k0-k5'},key(5),{node_type:1,name:'k5-k14',point1X:0.31},key(14)]}});
  const trim={start:5,end:15};change(c,trim);trimCuts(p,t,[{id:'a',trim}]);return {t,p,c};
}
test('trim preserves key source times, curves and following sync',()=>{
  const {p,t,c}=trimTrial(),[a,b,d]=c.key_frame_track.node_list;
  assert.deepEqual([a.time,d.time,a.src_time,d.src_time,b.point1X],[0,9,7,16,0.31]);
  assert.deepEqual([c.leftTrim,c.rightTrim,c.source_left_trim,c.source_right_trim,p.frames,p.markTrimEnd],[7,8,7,8,50,50]);assert.deepEqual(t.clips.map(c=>c.startFrame),[0,10,30]);
});
test('unkeyed trim supports arbitrary cut',()=>assert.equal(trimTrial((c,t)=>{c.key_frame_track={};t.start=3;}).p.frames,52));
for(const [name,change,message] of [
 ['interpolated edge',(_,t)=>t.start=4,/boundaries/],['bad source',c=>c.source_right_trim++,/inconsistent/],['overrun',(_,t)=>t.end=21,/Invalid trim/],['fade overlap',c=>c.audio_setting.currentFadeOut=10,/fade/],['bad curve',c=>c.key_frame_track.node_list[1].name='bad',/curve/],['wrong time',c=>c.key_frame_track.node_list[2].src_time++,/trim key/]
])test('trim rejects '+name,()=>assert.throws(()=>trimTrial(change),message));
function mixTrack(){return {clips:['a','b','c'].map((id,i)=>({id,url:id,type:1,startFrame:i*20,sourceFrames:25,leftTrim:2,rightTrim:3,audio_setting:{audioDetached:false,supportAudio:true,currentVolume:[75,0,33][i],currentFadeIn:1,currentFadeOut:1,maxFadeIn:15,maxFadeOut:15}}))};}
const span={start:0,end:60,retainPercent:50,fadeIn:4,fadeOut:8};
test('passage scales, rounds and preserves silence; only outer fades',()=>{
  const t=mixTrack(),edits=passageEdits(t,[span],[{id:'a',directionLock:true}]);
  assert.deepEqual(edits.map(e=>Object.values(e.audio)),[[38,4,0],[0,0,0],[17,0,8]]);assert.equal(edits[0].directionLock,true);assert.deepEqual(t,mixTrack());
});
test('adjacent independent passages',()=>assert.deepEqual(passageEdits(mixTrack(),[{...span,end:20},{...span,start:20,retainPercent:100}],[]).map(e=>e.audio.volume),[38,0,33]));
for(const [name,opts] of Object.entries({partial:{start:1},tail:{end:59},empty:{start:60},limit:{fadeOut:16},overlap:{end:20,fadeIn:15}}))test('reject passage '+name,()=>assert.throws(()=>passageEdits(mixTrack(),[{...span,...opts}],[]),/boundaries|fade/));
test('no double gain',()=>{assert.throws(()=>passageEdits(mixTrack(),[span,span],[]),/Overlapping/);assert.throws(()=>passageEdits(mixTrack(),[span],[{id:'b',audio:{volume:12}}]),/explicit/);});
test('strict attenuation',()=>{for(const retainPercent of [-1,0.5,101])assert.equal(passagesSchema.safeParse([{...span,retainPercent}]).success,false);});
test('keep compacts timeline and album; repeated sources retained once',()=>{
  const p={frames:60,markTrimIn:0,markTrimEnd:60},t=mixTrack(),docs=[{id:'a'},{id:'b'}];t.clips[2].url='a';
  const album={album_tree:{nodes:docs.map(({id})=>({media_card_uuid:id,node_uuid:id})),root_uuids:['b','a']},media_card_snapshots:{a:{},b:{}},tab_media_uuids:['a','b']};
  assert.deepEqual(subset(p,t,album,docs,['c','a']),['a','c']);assert.deepEqual(t.clips.map(c=>c.startFrame),[0,20]);assert.deepEqual([p.frames,p.markTrimEnd],[40,40]);assert.deepEqual(docs,[{id:'a'}]);assert.deepEqual(album.album_tree.root_uuids,['a']);assert.deepEqual(album.tab_media_uuids,['a']);assert.deepEqual(album.media_card_snapshots,{a:{}});
});
test('keep refuses duplicate or unknown IDs and implicit marker loss',()=>{for(const ids of [['a','a'],['x'],[]])assert.throws(()=>subset({},mixTrack(),{},[],ids),/ID/);assert.throws(()=>subset({markTrimIn:1},mixTrack(),{},[],['a']),/range/);});
