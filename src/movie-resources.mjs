import { readdir, readFile, lstat } from 'node:fs/promises';
import { join, isAbsolute, extname } from 'node:path';
import { projectsRoot } from './pipeline.mjs';

const local = s => typeof s==='string' && isAbsolute(s) && !/^[/\\]{2}/.test(s);
async function regular(file,max=Infinity) {
  if (!local(file)) return false;
  const st=await lstat(file).catch(()=>null);
  return Boolean(st?.isFile() && st.size>0 && st.size<=max);
}
async function list(root) {
  if (!local(root)) return [];
  try { return await readdir(root,{withFileTypes:true}); }
  catch(e) { if(e.code==='ENOENT') return []; throw e; }
}

export async function discoverMovie({root=process.env.INSTA360_TEMPLATE_ROOT||projectsRoot(),models=process.env.INSTA360_MODEL_DIR}={}) {
  const result={template:[],flatTemplate:[],musicProject:[],models:[],unreadable:0};
  const dirs=[root,...(await list(root)).filter(d=>d.isDirectory()).map(d=>join(root,d.name))];
  for(const dir of dirs) for(const entry of await list(dir)) {
    if(!entry.isFile() || !/\.insproj$/i.test(entry.name) || /(?:^pro|_backup)\.insproj$/i.test(entry.name)) continue;
    const file=join(dir,entry.name);
    try {
      if(!await regular(file,16*1024*1024)) { result.unreadable++; continue; }
      const p=JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,''));
      if(p.fps!==30 || p.isPanoramic || p.multiViewUsed || !Array.isArray(p.tracks)) continue;
      const clips=p.tracks.find(t=>t.type===0)?.clips??[];
      const usable=c=>local(c.url) && !c.has_set_play_rate_manually && !c.deep_track?.deep_track_list?.length;
      if(p.aspectRatio==='16:9' && clips.some(c=>usable(c)&&/\.insv$/i.test(c.url)&&c.stab_setting)) result.template.push(file);
      if(clips.length && usable(clips[0]) && /\.mp4$/i.test(clips[0].url)) result.flatTemplate.push(file);
      const audio=p.tracks.filter(t=>t.type===2&&t.audible).flatMap(t=>t.clips);
      const m=audio[0];
      if(audio.length===1 && m.startFrame===0 && m.leftTrim===0 && m.sourceFrames-m.rightTrim===p.frames &&
          /\.wav$/i.test(m.url) && await regular(m.url)) result.musicProject.push(file);
    } catch { result.unreadable++; }
  }
  const files=(await list(models)).filter(e=>e.isFile()).map(e=>e.name);
  for(const name of files.filter(s=>/\.prototxt$/i.test(s))) {
    const pair=files.find(s=>s.toLowerCase()===name.slice(0,-extname(name).length).toLowerCase()+'.caffemodel');
    if(pair && await regular(join(models,name)) && await regular(join(models,pair))) result.models.push({network:join(models,name),weights:join(models,pair)});
  }
  return result;
}

export async function resolveMovie(cfg) {
  if(Boolean(cfg.network)!==Boolean(cfg.weights)) throw Error('Provide both network and weights');
  const missing=['template','flatTemplate','musicProject'].filter(k=>!cfg[k]);
  if(!missing.length && cfg.network) return cfg;
  const found=await discoverMovie({root:cfg.templateRoot,models:cfg.modelDir});
  const out={...cfg};
  for(const key of missing) {
    if(found[key].length!==1) throw Error(`Found ${found[key].length} candidates for ${key}; specify it explicitly or narrow templateRoot`);
    out[key]=found[key][0];
  }
  if(!cfg.network) {
    if(found.models.length!==1) throw Error('Set modelDir to one named model pair or specify network and weights');
    Object.assign(out,found.models[0]);
  }
  return out;
}
