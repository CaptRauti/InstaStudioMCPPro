import {randomUUID} from 'node:crypto';
import {lstatSync,openSync,readSync,closeSync} from 'node:fs';
import {basename,join} from 'node:path';
import {z} from 'zod';
import {animationSchema,applyAnimation,stickerLibrary} from './sticker-library.mjs';
import {readPng} from './png.mjs';

const axis=z.number().min(-1).max(1);
const pose=z.object({frames:z.number().int().min(6).max(60),x:axis.optional(),y:axis.optional(),scale:z.number().min(0.05).max(5).optional()}).strict();
const timing={startFrame:z.number().int().nonnegative(),frames:z.number().int().positive(),
  enter:pose.optional(),exit:pose.optional(),
  x:z.number().min(-1).max(1).default(0),y:z.number().min(-1).max(1).default(0),scale:z.number().min(0.05).max(5).default(1)};
// Reuse observed native text styles, never catalog previews or arbitrary resource IDs.
const amber={font:'Arial',fontSize:86,color:'#ffd264',scale:0.8,x:0,y:0};
const presets={amber,amberHigh:{...amber,x:0.12,y:0.2},
  classic:{font:'Microsoft YaHei UI',fontSize:72,color:'#ffffff',scale:0.8,x:0,y:0}};
const title=z.object({kind:z.literal('title'),preset:z.enum(['amber','amberHigh','classic']),
  startFrame:timing.startFrame,frames:z.number().int().min(60),
  text:z.string().min(1).max(16).regex(/^[A-Za-z0-9À-ÖØ-öø-ÿẞ .,:!?&'’()–-]+$/u)
    .refine(s=>s===s.trim()&&/[\p{L}\p{N}]/u.test(s),'Use a short single-line title without outer spaces')}).strict();
export const layersSchema=z.array(z.discriminatedUnion('kind',[
  title,
  z.object({...timing,kind:z.literal('text'),text:z.string().trim().min(1).max(96),font:z.string().trim().min(1).max(80).default('Microsoft YaHei UI'),fontSize:z.number().int().min(12).max(160).default(72),color:z.string().regex(/^#[0-9a-f]{6}$/i).default('#ffffff')}).strict(),
  z.object({...timing,kind:z.literal('png'),animation:animationSchema.optional(),templateIntroMs:z.number().int().min(100).max(3000).optional(),file:z.string().regex(/^[A-Za-z]:[\\/][^:\r\n]+\.png$/i)}).strict()
])).min(1).max(24);

function animatedClips(clip,{enter,exit}) {
  if(!enter&&!exit) return [clip];
  const hold=clip.sourceFrames-(enter?.frames??0)-(exit?.frames??0);
  if(hold<3) throw Error('Animation requires at least three hold frames');
  const clips=[];
  let startFrame=clip.startFrame;
  function append(frames,values) {
    clips.push({...clip,...values,id:randomUUID(),startFrame,sourceFrames:frames,source_total_frames:frames});
    startFrame+=frames;
  }
  function ramp(target,incoming) {
    if(!target) return;
    const keys=['x','y','scale'].filter(k=>target[k]!==undefined&&target[k]!==clip[k]);
    if(!keys.length) throw Error('Animation pose must differ from hold');
    // One-frame cuts intermittently disappear in Studio 6.1.2 exports.
    const steps=Math.floor(target.frames/3);
    for(let i=0;i<steps;i++) {
      const u=incoming?1-i/steps:(i+1)/steps;
      const weight=u*u*(3-2*u);
      const duration=Math.round((i+1)*target.frames/steps)-Math.round(i*target.frames/steps);
      append(duration,Object.fromEntries(keys.map(k=>[k,weight===1?target[k]:clip[k]+weight*(target[k]-clip[k])])));
    }
  }
  ramp(enter,true);
  append(hold,{});
  ramp(exit,false);
  return clips;
}

function checkTitleWindows(project,layers) {
  const titles=layers.filter(l=>l.kind==='title');
  if(!titles.length) return;
  const existing=project.tracks.filter(t=>t.type===3).flatMap(t=>t.clips);
  for(const a of titles) {
    function check(start,length) {
      if(!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(length)||length<=0||!Number.isSafeInteger(start+length)) throw Error('Unknown text timing');
      if(start<a.startFrame+a.frames && a.startFrame<start+length) throw Error('Title overlaps another text clip');
    }
    for(const b of layers) if(a!==b&&b.kind!=='png') check(b.startFrame,b.frames);
    for(const c of existing) {
      if(c.leftTrim!==0||c.rightTrim!==0||c.sourceFrames!==c.source_total_frames||Object.keys(c.play_rate_track??{}).length) throw Error('Unknown text timing');
      check(c.startFrame,c.sourceFrames);
    }
  }
}

export function addLayers(project,input) {
  const layers=layersSchema.parse(input),tracks=[],assets=[];
  if(project.fps!==30||project.aspectRatio!=='16:9') throw Error('Layers require 16:9 at 30 fps');
  if(!Number.isSafeInteger(project.frames)||project.frames<=0) throw Error('Invalid timeline length');
  checkTitleWindows(project,layers);
  let zIndex=Math.max(0,...project.tracks.map(t=>t.z));
  let library;
  for(const layer of layers) {
    const item=layer.kind==='title'?{...layer,...presets[layer.preset],kind:'text'}:layer;
    const {frames,startFrame,x,y,scale}=item;
    if(startFrame+frames>project.frames) throw Error('Layer exceeds timeline');
    const text=item.kind==='text',id=randomUUID();
    const clip={id,startFrame,sourceFrames:frames,source_total_frames:frames,x,y,scale,rotation:0,ratio:text?3:8,fps:30,online:true,importTime:Date.now(),
      autocutAlgorithmView:false,autocutBusinessId:'',autocutHashId:'',default_factor:1,has_set_play_rate_manually:false,lastTrimEditTime:0,
      leftTrim:0,rightTrim:0,source_left_trim:0,source_right_trim:0,play_rate_track:{},roughTrimmed:false,srcId:'',subtype:0,
      supplementFrameType:'SupplementFrameTypeNormal',supplement_frame_type:0,userRemovedNextTransition:false,viewEditTime:0};
    if(text) Object.assign(clip,{type:3,name:item.text,text:item.text,font:item.font,fontSize:item.fontSize,color:item.color,strokeColor:'#000000',strokeSize:2,strokeable:true,resourceId:'528B6AFF-72F6-4F17-A38D-13AB5775EE30',url:''});
    else {
      const st=lstatSync(item.file);
      if(!st.isFile()||st.size>16777216) throw Error('Expected local PNG up to 16 MiB');
      const head=Buffer.alloc(26),fd=openSync(item.file,'r');
      try {readSync(fd,head);} finally {closeSync(fd);}
      if(head.readUInt32BE(16)>4096||head.readUInt32BE(20)>4096||head[25]!==6) throw Error('Use an RGBA PNG up to 4096 x 4096');
      readPng(item.file);
      const to=join(project.projectPath,'Graphics',id+'.png');
      assets.push({from:item.file,to,folder:false});
      Object.assign(clip,{type:4,name:basename(item.file),url:to.replaceAll('\\','/'),resourceId:id,horizontalFlip:false,verticalFlip:false,inAnimationId:'',outAnimationId:'',periodAnimationId:'',inAnimationDurationMs:0,outAnimationDurationMs:0,periodAnimationDurationMs:0});
    }
    if(item.animation) {
      if(item.templateIntroMs||item.enter||item.exit) throw Error('Choose one sticker animation mode');
      applyAnimation(clip,item.animation,library??=stickerLibrary());
    }
    if(item.templateIntroMs) {
      if(item.enter||item.exit||item.templateIntroMs*30>frames*1000) throw Error('Native intro requires a single sufficiently long sticker');
      const ids=new Set(project.tracks.filter(t=>t.type===5).flatMap(t=>t.clips.map(c=>c.inAnimationId)).filter(Boolean));
      if(ids.size!==1) throw Error('Expected exactly one distinct sticker intro in the source');
      clip.inAnimationId=z.string().uuid().parse([...ids][0]);
      clip.inAnimationDurationMs=item.templateIntroMs;
    }
    const clips=animatedClips(clip,item);
    for(const c of clips) {
      c.x=Math.round(c.x*1920);
      c.y=Math.round(c.y*1080);
    }
    tracks.push({type:text?3:5,id:randomUUID(),visible:true,audible:true,locked:false,clips,transitions:[],z:++zIndex});
  }
  project.tracks.unshift(...tracks.reverse());
  if(assets.length) assets.push({folder:true,to:join(project.projectPath,'Graphics')});
  return assets;
}
