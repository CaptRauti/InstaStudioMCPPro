import {readFileSync,readdirSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {studioDir} from './studio-path.mjs';
import {z} from 'zod';
const labels={渐显:'fade',渐隐:'fade',弹入:'bounce',向右滑动:'right',向左滑动:'left',向上滑动:'up',向下滑动:'down',放大:'grow',缩小:'shrink',旋出:'spin',字幕滚动:'credits',旋转:'rotate',翻转:'flip',闪烁:'blink',心跳:'pulse',弹幕滚动:'scroll'};
const extensions={in:'animatedstickerinanimation',out:'animatedstickeroutanimation',period:'animatedstickeranimation'};
const spec=z.object({name:z.string().min(1).max(64),ms:z.number().int().min(100).max(10000)}).strict().optional();
export const animationSchema=z.object({in:spec,out:spec,period:spec}).strict();
export function stickerLibrary(root=join(studioDir(),'Resources','stickeranimation')) {
  const result=[];
  for(const [phase,ext] of Object.entries(extensions)) {
    const dir=join(root,phase);
    if(!lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()) continue;
    const files=readdirSync(dir);
    const present=file=>{const s=lstatSync(join(dir,file),{throwIfNoEntry:false});return s?.isFile()&&s.size>0;};
    for(const file of files.filter(f=>f.endsWith('.json'))) {
      const id=file.slice(0,-5);
      if(!z.string().uuid().safeParse(id).success||!present(file)) continue;
      let meta;
      try {meta=JSON.parse(readFileSync(join(dir,file),'utf8'));} catch {continue;}
      if(meta?.UUID!==id) continue;
      const label=String(meta.素材名称??'');
      const name=Object.entries(labels).find(([key])=>label.includes(key))?.[1]??id;
      const ready=present(id+'.lic')&&files.some(f=>f.startsWith(id+'.')&&f.endsWith('.'+ext)&&present(f));
      result.push({phase,id,name,label,ready,preview:present(id+'.webp')?join(dir,id+'.webp'):null});
    }
  }
  return result;
}
export function applyAnimation(clip,animation,library) {
  animation=animationSchema.parse(animation);
  if(!Number.isSafeInteger(clip.sourceFrames)||clip.sourceFrames<1||(clip.fps!==undefined&&clip.fps!==30)) throw Error('Expected positive sticker frames at 30 fps');
  const {in:intro,out:exit,period}=animation;
  if(!intro&&!exit&&!period) throw Error('Empty sticker animation');
  if(period&&(intro||exit)) throw Error('Use period separately');
  if(((intro?.ms??0)+(exit?.ms??0)+(period?.ms??0))*30>clip.sourceFrames*1000) throw Error('Animation exceeds sticker duration');
  const fields={};
  for(const [phase,s] of Object.entries(animation)) {
    if(!s) continue;
    const match=library.filter(e=>e.phase===phase&&e.ready&&(e.name===s.name||e.id===s.name));
    if(match.length!==1) throw Error(`Missing or ambiguous local animation: ${phase}/${s.name}`);
    fields[phase+'AnimationId']=match[0].id;
    fields[phase+'AnimationDurationMs']=s.ms;
  }
  Object.assign(clip,fields);
}
