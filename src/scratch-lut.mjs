import fs from 'node:fs';
import path from 'node:path';
import {z} from 'zod';
import {EMPTY_FILTER,scanInstalledFilters,filterRoot} from './filters.mjs';

const opacity=z.number().int().min(0).max(100);
export const lutSchema=z.union([
  z.object({id:z.string().min(1),version:z.string().min(1),opacity}).strict(),
  z.object({opacity}).strict(),z.object({clear:z.literal(true)}).strict()
]).describe('Installed studio_filters id + version + opacity 0–100; opacity alone adjusts an existing LUT; clear:true removes it.');

const selection=z.object({
  ids:z.array(z.string().uuid()).min(1).max(256),
  existing:z.enum(['reject','preserve','replace']).optional()
}).strict();
export const lookSchema=z.union([
  selection.extend({id:z.string().min(1),version:z.string().min(1),opacity}),
  selection.extend({from:z.string().uuid()})
]).describe('Apply installed id/version/opacity or copy the timeline LUT and opacity from another retained clip (from). Existing looks reject by default; preserve skips them, replace overwrites.');

const neutral=f=>f?.externfilterId===''&&f.externfilterName===''&&f.externfilterResourcePath==='';
function checkLayers(c,docs){
  const side=docs.find(d=>d.id===c.url)?.projects?.[0]?.clip;
  if(c.media_process?.enableLut!==false||side?.media_process?.enableLut!==false||!neutral(side.effect_filter))
    throw Error(`Internal or sidecar LUT not confirmed neutral: ${c.id}`);
}

export function selectLook(track,docs,requests=[],look) {
  const {ids,id,version,opacity:amount,from,existing='reject'}=look;
  const applied=[],preserved=[];
  const selected=new Set(ids);
  if(selected.size!==ids.length) throw Error('Duplicate look target');
  if(requests.some(r=>r.lut&&(selected.has(r.id)||r.id===from))) throw Error('Overlapping clip LUT and look');
  if(from){
    const donors=track.clips.filter(c=>c.id===from);
    if(donors.length!==1||selected.has(from)) throw Error('Require a distinct retained LUT donor');
    checkLayers(donors[0],docs);
    const f=donors[0].effect_filter;
    if(!f?.externfilterId||!f.externfilterResourcePath||typeof f.externfilterName!=='string') throw Error('Missing donor LUT');
    opacity.parse(f.externfilterOpacity);
  }
  for(const c of track.clips){
    if(!selected.delete(c.id)) continue;
    checkLayers(c,docs);
    if(!neutral(c.effect_filter)){
      if(!c.effect_filter?.externfilterId||!c.effect_filter.externfilterResourcePath) throw Error('Incomplete existing look');
      if(existing==='reject') throw Error(`Existing look: ${c.id}`);
      if(existing==='preserve'){preserved.push(c.id);continue;}
    }
    applied.push(c.id);
  }
  if(selected.size) throw Error('Look target not retained');
  if(!applied.length) throw Error('All look targets protected');
  const report={existing,applied,preserved};
  if(from) report.from=from;
  return {report,requests:[...requests,...applied.map(clip=>({id:clip,lut:from?{from}:{id,version,opacity:amount}}))]};
}

export function planLuts(project,track,requests=[],base=filterRoot()) {
  let catalog;
  const wanted=new Map(requests.map(e=>[e.id,e.lut]));
  const plans=[];
  for(const [index,c] of track.clips.entries()) {
    const req=wanted.get(c.id), f=c.effect_filter;
    if(!req&&!f?.externfilterId) continue;
    if(!f||!Object.keys(EMPTY_FILTER).every(k=>Object.hasOwn(f,k))) throw Error('Missing filter fields');
    if(req?.clear){Object.assign(f,EMPTY_FILTER);continue;}
    if(project.enableEffects!==true) throw Error('Effects disabled');
    let source=f.externfilterResourcePath;
    if(req?.from){
      const donor=track.clips.find(other=>other.id===req.from).effect_filter;
      source=donor.externfilterResourcePath;
      f.externfilterId=donor.externfilterId;
      f.externfilterName=donor.externfilterName;
      f.externfilterOpacity=donor.externfilterOpacity;
    }else if(req?.id){
      catalog??=scanInstalledFilters(base);
      const hits=catalog.filter(a=>a.id===req.id&&a.version===req.version);
      if(hits.length!==1) throw Error('Require one installed LUT version');
      const [asset]=hits; source=asset.path;
      const expected=path.join(base,asset.id,asset.version,asset.id+'.cube.binary');
      if(path.resolve(source)!==expected||fs.realpathSync.native(source)!==expected) throw Error('Unexpected LUT path');
      f.externfilterId=asset.id; f.externfilterName=asset.name||asset.id;
    }
    if(!f.externfilterId||!source) throw Error('No existing LUT');
    const st=fs.lstatSync(source);
    if(!st.isFile()||st.nlink!==1||!st.size||st.size>16*1024**2) throw Error('Invalid LUT payload');
    f.externfilterOpacity=opacity.parse(req?.opacity??f.externfilterOpacity);
    plans.push({index,source});
  }
  return plans;
}

export function copyLuts(root,track,plans){
  if(plans.length) fs.mkdirSync(root+'/filters');
  return plans.map(({index,source})=>{
    const c=track.clips[index],target=root+'/filters/'+c.id+'.cube.binary';
    fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL);
    const data=fs.readFileSync(target);
    if(!data.equals(fs.readFileSync(source))) throw Error('LUT copy mismatch');
    c.effect_filter.externfilterResourcePath=target;
    return {index,bytes:data.length,...c.effect_filter};
  });
}