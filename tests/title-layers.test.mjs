import test from 'node:test';
import assert from 'node:assert/strict';
import {addLayers,layersSchema} from '../src/title-layers.mjs';
const project=()=>({fps:30,frames:180,aspectRatio:'16:9',tracks:[]});
const a={kind:'title',preset:'amber',text:'KÜSTENLICHT',startFrame:0,frames:60};
test('locked styles survive MCP parsing and produce native editable text only',()=>{
  const p=project();
  const layers=['amber','amberHigh','classic'].map((preset,i)=>({...a,preset,startFrame:60*i}));
  assert.deepEqual(addLayers(p,layersSchema.parse(layers)),[]);
  assert.deepEqual(p.tracks.map(t=>t.z),[3,2,1]);
  const clips=p.tracks.map(t=>t.clips[0]).reverse();
  assert.deepEqual(clips.map(c=>[c.font,c.fontSize,c.color,c.x,c.y]),[['Arial',86,'#ffd264',0,0],['Arial',86,'#ffd264',230,216],['Microsoft YaHei UI',72,'#ffffff',0,0]]);
  for(const c of clips) {
    assert.deepEqual([c.text,c.name,c.type,c.scale,c.strokeable,c.strokeSize,c.strokeColor,c.url],[a.text,a.text,3,0.8,true,2,'#000000','']);
    assert.ok(!('preset' in c));
  }
});
test('preset rejects overrides, invisible controls, bad timings and unknown styles atomically',()=>{
  const p=project();
  for(const bad of [{preset:'toString'},{font:'Arial'},{x:0},{scale:1},{color:'#ffffff'},{resourceId:'id'},{enter:{frames:9,x:1}},{frames:59},{startFrame:121},...['A\nB','X\u202e','hello\0','X\t','X\u200b','---',' ','W'.repeat(17),' <b>'].map(text=>({text}))]) {
    assert.throws(()=>addLayers(p,[a,{...a,startFrame:60,...bad}]));
    assert.deepEqual(p,project());
  }
});
test('text collisions in either order and existing trimmed clips refuse without mutation',()=>{
  const p=project(), b={kind:'text',text:'Other',startFrame:59,frames:30};
  for(const input of [[a,b],[b,a],[a,a]]) assert.throws(()=>addLayers(p,input),/overlap/);
  addLayers(p,[a]);
  const before=structuredClone(p);
  assert.throws(()=>addLayers(p,[{...a,startFrame:59}]),/overlap/);
  assert.deepEqual(p,before);
  p.tracks[0].clips[0].leftTrim=1;
  assert.throws(()=>addLayers(p,[{...a,startFrame:60}]),/Unknown text timing/);
});
