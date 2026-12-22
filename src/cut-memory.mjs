import { z } from 'zod';
import { appendFile, readFile, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const genre = z.enum(['travel','family','sport','portrait']);
const style = z.enum(['smart','smart-plus','showcase','travel','cinematic','action','clean']);
const vote = z.object({genre,style,accepted:z.boolean()}).strict();
const row = z.object({genre,style,yes:z.number().int().min(0).max(100000),no:z.number().int().min(0).max(100000)}).strict();
const pack = z.object({version:z.literal(1),rows:z.array(row).max(28)}).strict();
export const memoryInput = z.object({action:z.enum(['rate','recommend','export']),genre,feedback:vote.optional(),community:pack.optional()});
export async function cutMemory(input, dir=join(homedir(),'.studio-cut-memory')) {
  const {action,genre,feedback,community}=memoryInput.parse(input);
  if ((action==='rate')!==Boolean(feedback) || (feedback && feedback.genre!==genre) || (community && action!=='recommend')) throw Error('Invalid feedback or community scope');
  const file=join(dir,'votes.jsonl');
  const load=async()=>{
    const text=await readFile(file,'utf8').catch(e=>{if(e.code==='ENOENT') return ''; throw e;});
    return text.split('\n').filter(Boolean).map(s=>vote.parse(JSON.parse(s))).filter(v=>v.genre===genre);
  };
  let votes=await load();
  if (feedback) {
    await mkdir(dir,{recursive:true});
    await appendFile(file,JSON.stringify(feedback)+'\n',{mode:0o600});
    const previous=votes.length;
    votes=await load();
    if (!votes.slice(previous).some(v=>v.style===feedback.style && v.accepted===feedback.accepted)) throw Error('Feedback readback failed');
  }
  const rows=style.options.map(style=>{
    const local=votes.filter(v=>v.style===style), yes=local.filter(v=>v.accepted).length;
    return {genre,style,yes,no:local.length-yes};
  });
  if(action==='export') return pack.parse({version:1,rows:rows.filter(r=>r.yes+r.no>=5)});
  const ranking=rows.map(r=>{
    const remote=community?.rows.filter(v=>v.genre===genre && v.style===r.style)??[];
    if(remote.length>1) throw Error('Duplicate community row');
    const {yes=0,no=0}=remote[0]??{}, weight=Math.min(1,2/Math.max(1,yes+no));
    return {...r,score:(1+r.yes+yes*weight)/(2+r.yes+r.no+(yes+no)*weight)};
  }).sort((a,b)=>b.score-a.score);
  return {genre,localVotes:votes.length,recommendation:ranking[0].score>0.5?ranking[0].style:null,ranking};
}
