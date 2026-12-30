import {z} from 'zod';
import {WRITABLE} from './insprj-write.mjs';
const sliders=WRITABLE.colour.filter(k=>k.startsWith('colorAdjust'));
export const gradeSchema=z.object({enabled:z.boolean(),reset:z.boolean().optional(),
  values:z.object(Object.fromEntries(sliders.map(k=>[k,z.number().int().min(-100).max(100).optional()]))).strict().optional()}).strict();
export const denoiseSchema=z.object({enabled:z.boolean(),type:z.number().int().nonnegative().optional()}).strict();

const targetIds=z.array(z.string().uuid()).min(1).max(256);
const delta=z.object(Object.fromEntries(sliders.map(k=>[k,z.number().int().min(-200).max(200).optional()]))).strict()
  .refine(d=>Object.values(d).some(Boolean),'Specify at least one nonzero offset');
export const batchGradeSchema=z.union([
  z.object({ids:targetIds,delta}).strict(),
  z.object({ids:targetIds,from:z.string().uuid(),fields:z.array(z.enum(sliders)).min(1).max(sliders.length)}).strict()
]).describe('Enable manual colour on retained IDs. Add slider deltas or copy named fields from an enabled retained clip. No clipping.');

export function batchGrade(project,track,requests=[],input) {
  const {ids,delta,from,fields}=batchGradeSchema.parse(input);
  const clips=new Map(track.clips.map(c=>[c.id,c]));
  const selected=new Set(ids);
  if(clips.size!==track.clips.length || selected.size!==ids.length || ids.some(id=>!clips.has(id)))
    throw Error('Unknown or duplicate colour target');
  if(requests.some(r=>r.grade&&(selected.has(r.id)||r.id===from))) throw Error('Overlapping clip grade');
  const donor=clips.get(from)?.media_process;
  if(from && (selected.has(from)||donor?.supportColorAdjust!==true||donor.enableColorAdjust!==true||new Set(fields).size!==fields.length))
    throw Error('Require distinct enabled colour donor and unique fields');
  function read(m,key,id) {
    const v=m?.[key],min=key==='colorAdjustDefinition'?m?.colorAdjustDefinitionMin:m?.colorAdjustCommonMin,max=m?.colorAdjustCommonMax;
    if(![min,max,v].every(Number.isSafeInteger)||v<min||v>max||Math.abs(v)>100) throw Error(`Invalid source slider ${id}: ${key}`);
    return v;
  }
  const plan=ids.map(id=>{
    const c=clips.get(id), values={};
    for(const key of fields??Object.keys(delta)) {
      const current=read(c.media_process,key,id);
      values[key]=from?read(donor,key,from):current+delta[key];
      if(Math.abs(values[key])>100) throw Error(`Exceeded colour bounds ${id}: ${key}`);
    }
    const copy={media_process:{...c.media_process}};
    const changes=effects(project,copy,{enabled:true,values});
    return {id,changes};
  });
  // Commit only after every target passed its own native limits.
  for(const {id,changes} of plan) for(const {field,value} of changes) clips.get(id).media_process[field]=value;
  return plan;
}

export function effects(project,c,grade,denoise) {
  const edits=[];
  function set(block,field,value) {
    const before=c[block][field];
    if(typeof before!==typeof value || (typeof value==='number' && !Number.isSafeInteger(before))) throw Error('Missing native field: '+field);
    if(before!==value) edits.push({block,field,before,value});
  }
  if(grade) {
    const m=c.media_process;
    if(project.enableEffects!==true || m?.supportColorAdjust!==true) throw Error('Manual colour unsupported or project effects disabled');
    set('media_process','enableColorAdjust',grade.enabled);
    for(const field of sliders) {
      const value=grade.values?.[field] ?? (grade.reset ? 0 : undefined);
      if(value===undefined) continue;
      const min=field==='colorAdjustDefinition'?m.colorAdjustDefinitionMin:m.colorAdjustCommonMin;
      if(!Number.isSafeInteger(min)||!Number.isSafeInteger(m.colorAdjustCommonMax)||value<min||value>m.colorAdjustCommonMax)
        throw Error('Missing or exceeded colour bounds: '+field);
      set('media_process',field,value);
    }
  }
  if(denoise) {
    const a=c.audio_setting;
    if(a?.supportAudio!==true || a.audioDetached!==false || a.supportDenoise!==true || !Array.isArray(a.supportDenoiseTypes) ||
      !a.supportDenoiseTypes.includes(denoise.type??a.currentDenoiseType) || (!denoise.enabled && denoise.type!==undefined))
      throw Error('Unsupported audio denoise selection');
    set('audio_setting','enableDenoise',denoise.enabled);
    if(denoise.type!==undefined) set('audio_setting','currentDenoiseType',denoise.type);
  }
  for(const {block,field,value} of edits) c[block][field]=value;
  return edits;
}
