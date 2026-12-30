import test from 'node:test';
import assert from 'node:assert/strict';
import {trajectory,bakeKeys,bakeSchema,bakeExcerpt} from '../src/deeptrack-bake.mjs';

test('excerpt cuts before reduction, maps exact endpoints and leaves input unchanged',()=>{
  const {doc,rows}=fixture(), samples=trajectory(doc,rows), before=structuredClone(samples);
  const r=bakeExcerpt(samples,{range:{sourceIn:1,sourceOut:3,timelineStart:800}});
  assert.deepEqual(r.key_frame_track.node_list.filter(k=>!k.node_type).map(k=>[k.time,k.src_time,k.pan]),[[0,1,0.5],[1,2,Math.atan2(Math.sin(0.1),Math.cos(0.1))]]);
  assert.deepEqual(r.mapping.keys.map(k=>[k.sourceFrame,k.timelineFrame]),[[1,800],[2,801]]);
  assert.equal(r.mapping.timelineEnd,802);assert.deepEqual(before,samples);
});
for(const [sourceIn,sourceOut] of [[0,5],[2,3],[3,2],[2,2]]) test(`refuse excerpt ${sourceIn}:${sourceOut}`,()=>{
  const {doc,rows}=fixture();assert.throws(()=>bakeExcerpt(trajectory(doc,rows),{range:{sourceIn,sourceOut,timelineStart:0}}),/Range/);
});
test('excerpt timeline defaults to zero and rejects subframes and negative times',()=>{
  const parse=range=>bakeSchema.parse({file:'x',database:'y',range:{sourceIn:2,sourceOut:4,...range}});
  assert.equal(parse({}).range.timelineStart,0);assert.throws(()=>parse({timelineStart:-1}));assert.throws(()=>parse({sourceIn:0.1}));
});

const moving=()=>[{frame:0,yaw:0,tilt:0,fov:90},{frame:2,yaw:15,tilt:-4,fov:60},{frame:3,yaw:15,tilt:-4,fov:60}];
test('framing retains anchors and adds offsets to the measured track',()=>{
  const {doc,rows}=fixture(),s=trajectory(doc,rows),before=structuredClone(s);
  const k=bakeExcerpt(s,{framing:moving()}).key_frame_track.node_list.find(k=>k.time===2);
  assert(Math.abs(k.pan-.1-Math.PI/12)<1e-10);assert(Math.abs(k.tilt+Math.PI/45)<1e-10);assert.equal(k.fov,Math.PI/3);assert.deepEqual(s,before);
});
test('FOV alone forces extra keys',()=>{
  const s=Array.from({length:21},(_,time)=>({time,pan:0,tilt:0,fov:1,distance:1,roll:0}));
  const r=bakeExcerpt(s,{framing:[moving()[0],{frame:20,yaw:0,tilt:0,fov:50}]});
  assert(r.views>2);assert(r.maxLinearErrorDegrees<=.25);
});
for(const [name,edit] of Object.entries({start:o=>o.framing[0].frame=1,end:o=>o.framing[2].frame=4,repeat:o=>o.framing[1].frame=0,seam:o=>o.framing[1].yaw=180,staticYaw:o=>o.yawDegrees=0,staticZoom:o=>o.fovDegrees=85,pole:o=>o.framing[1].tilt=90}))
  test('refuse framing '+name,()=>{const {doc,rows}=fixture(),s=trajectory(doc,rows),o={framing:moving()};s[2].tilt=.1;edit(o);assert.throws(()=>bakeExcerpt(s,o),/framing|Framing/);});
function fixture(){
  const s={name:'segment',id:110,type:1,startTime:0,src_start_time:0,endTime:4,src_end_time:4,
    fov:1.5,distance:1,fake:false,flags:0,yaw_offset:0,pitch_offset:0,roll_offset:0};
  const keys=[0,3].map(time=>({time,src_time:time,name:s.name,state:3,node_type:0,pan:0,tilt:0,roll:0,fov:1.5,distance:1}));
  const clip={url:'test.insv',fps:50,sourceFrames:7,leftTrim:0,rightTrim:0,has_set_play_rate_manually:false,
    play_rate_track:{},deep_track:{deep_track_list:[s]},key_frame_track:{node_list:keys}};
  const doc={projects:[{id:'p',clip}],selectedId:'p',id:clip.url};
  const rows=[0,0,1,2,3,4].map((t,i)=>[110,t,t*20,[0,0.01,0.5,0.1,0,0.2][i],0,0,1.5,1]);
  return {doc,rows,s,keys,clip};
}
test('bake matches first zero, drops exclusive endpoint, adds keys for motion and pairs curves',()=>{
  const {doc,rows}=fixture(), samples=trajectory(doc,rows);
  assert.deepEqual(samples.map(v=>v.pan),[0,0.5,0.1,0]);
  const r=bakeKeys(samples,{yawDegrees:90,fovDegrees:90});
  const nodes=r.key_frame_track.node_list;
  assert.equal(nodes.length,7);assert.equal(nodes[0].pan,Math.PI/2);assert.equal(nodes.at(-1).time,3);
  for(let i=0;i<nodes.length;i+=2){
    assert.equal(nodes[i].fov,Math.PI/2);assert.equal(nodes[i].state,7);
    if(i)assert.equal(nodes[i-1].name,nodes[i-2].name+'-'+nodes[i].name);
  }
});
test('bake interpolates over the yaw seam using the short arc',()=>{
  const samples=[179,-180,-179].map((v,time)=>({pan:v*Math.PI/180,time,tilt:0,fov:1}));
  const r=bakeKeys(samples);assert.equal(r.views,2);assert(r.maxLinearErrorDegrees<1e-8);
});
for(const [what,edit] of Object.entries({auto:({s})=>s.auto_cut=true,offset:({s})=>s.pitch_offset=1,
  mismatch:({rows})=>rows[3][0]++,timing:({rows})=>rows[2][2]++,missing:({rows})=>rows.pop(),
  wrongEnd:({keys})=>keys[1].pan=0.1,rate:({clip})=>clip.fps=30,invalid:({rows})=>rows[1][4]=NaN}))
  test('bake refuses '+what,()=>{const f=fixture();edit(f);assert.throws(()=>trajectory(f.doc,f.rows));});
test('bake validates range before reading files',()=>{
  for(const opts of [{step:0},{yawDegrees:181},{toleranceDegrees:0},{fovDegrees:160}])
    assert.equal(bakeSchema.safeParse({file:'x',database:'y',...opts}).success,false);
});
