import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { link, lstat, mkdir, open, readFile, readdir, unlink } from 'node:fs/promises';
import { portraitSchema, renderPortrait } from './portrait.mjs';
import { auditFrames } from './frame-audit.mjs';

export const renderJobSchema = z.object({
  action: z.enum(['start','status','check','resume']),
  jobId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  portrait: portraitSchema.optional().describe('Required only for start. Resume uses the stored request.'),
  revision: z.number().int().positive().optional().describe('Required for resume: revision returned by check'),
}).strict();

const stamp = z.string().min(1);
const eventSchema = z.object({
  jobId: renderJobSchema.shape.jobId, revision: z.number().int().positive(), at: z.string().datetime(),
  host: z.string(), pid: z.number().int().positive(), portrait: portraitSchema, source: stamp,
  state: z.enum(['rendering','auditing','failed','complete']), recoveredPid: z.number().optional(),
  artifact: stamp.optional(), result: z.record(z.unknown()).optional(),
  coverage: z.record(z.unknown()).optional(), error: z.string().optional(),
}).strict();

async function fingerprint(path) {
  const s = await lstat(path, {bigint:true});
  if (!s.isFile() || !s.size) throw Error(`Expected nonempty regular file: ${path}`);
  return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
}

async function vacant(path) {
  try { await lstat(path); } catch (e) { if (e.code==='ENOENT') return; throw e; }
  throw Error('Output already exists; refusing to adopt or overwrite it');
}

// The latest running event IS the lock. Publishing revision N+1 exclusively
// prevents two readers of N from both taking ownership, even during recovery.
// A crash before link leaves only an ignored temporary file, never half JSON.
async function append(dir, data) {
  const event = eventSchema.parse({...data, revision:data.revision+1, at:new Date().toISOString(),
    host:hostname(), pid:process.pid});
  const tmp = join(dir, `${randomUUID()}.tmp`);
  const fd = await open(tmp,'wx',0o600);
  try {
    try { await fd.writeFile(JSON.stringify(event)); await fd.sync(); } finally { await fd.close(); }
    await link(tmp,join(dir,`${event.revision}.json`));
  } catch (e) {
    if (e.code==='EEXIST') throw Error('Job revision collision; check status');
    throw e;
  } finally { await unlink(tmp).catch(()=>{}); }
  return event;
}

async function latest(dir, jobId) {
  let names;
  try { names = await readdir(dir); } catch (e) { if (e.code==='ENOENT') return; throw e; }
  const files = names.filter(n=>n.endsWith('.json'));
  if (!files.length) return;
  const revision = files.length;
  if (files.some(n=>!/^([1-9]\d*)\.json$/.test(n) || parseInt(n,10)>revision)) throw Error('Broken job sequence');
  const event = eventSchema.parse(JSON.parse(await readFile(join(dir,`${revision}.json`),'utf8')));
  if (event.jobId!==jobId || event.revision!==revision) throw Error('Job journal mismatch');
  return event;
}

function owner(event) {
  if (!['rendering','auditing'].includes(event.state)) return 'released';
  if (event.host!==hostname()) return 'unknown';
  try { process.kill(event.pid,0); return 'live'; }
  catch (e) { return e.code==='ESRCH' ? 'stale' : 'unknown'; }
}

async function checkFiles({portrait,source,artifact}) {
  if (await fingerprint(portrait.file)!==source) throw Error('Source changed');
  if (!artifact) return vacant(portrait.output);
  if (await fingerprint(portrait.output)!==artifact) throw Error('Output changed');
}

export function createRenderJob({root=join(process.env.LOCALAPPDATA || homedir(),'studio-mcp','render-jobs'),
  render=renderPortrait, audit=auditFrames}={}) {
  return async function handle(input) {
    const {action,jobId,portrait,revision} = renderJobSchema.parse(input);
    if ((action==='start') !== Boolean(portrait)) throw Error('Supply portrait only on start');
    if ((action==='resume') !== Boolean(revision)) throw Error('Supply check revision only on resume');
    const dir = join(root,`job-${jobId}`);
    let event = await latest(dir,jobId);
    if (action==='start') {
      if (event) throw Error('Job already exists');
      portrait.file=resolve(portrait.file);
      portrait.output=resolve(portrait.output);
      const source=await fingerprint(portrait.file);
      await vacant(portrait.output);
      await mkdir(dir,{recursive:true,mode:0o700});
      event=await append(dir,{revision:0,jobId,portrait,source,state:'rendering'});
    } else {
      if (!event) throw Error('Unknown job');
      const lock=owner(event);
      if (action==='status') return {...event,lock,ok:event.state==='complete'};
      if (revision && revision!==event.revision) throw Error('Stale revision');
      const next=event.artifact ? 'auditing' : 'rendering';
      try {
        if (event.state==='complete') throw Error('Job already complete');
        if (lock==='live' || lock==='unknown') throw Error(`Job locked: ${lock}`);
        await checkFiles(event);
      } catch (e) {
        if (action==='check') return {jobId,revision:event.revision,lock,ok:false,resumable:false,reason:e.message};
        throw e;
      }
      if (action==='check') return {jobId,revision:event.revision,lock,ok:true,resumable:true,next};
      event=await append(dir,{...event,state:next,error:undefined,coverage:undefined,
        recoveredPid:lock==='stale' ? event.pid : undefined});
    }

    let coverage;
    try {
      await checkFiles(event);
      if (event.state==='rendering') {
        const result=await render({...event.portrait});
        if (!result?.ok || result.output!==event.portrait.output) throw Error('Unexpected render result');
        const artifact=await fingerprint(result.output);
        event=await append(dir,{...event,state:'auditing',artifact,result});
        await checkFiles(event);
      }
      coverage=await audit({file:event.portrait.output});
      await checkFiles(event);
      if (coverage?.ok!==true || coverage.status!=='full') throw Error(`Frame audit: ${coverage?.status ?? 'unknown'}`);
    } catch (e) {
      const failed=await append(dir,{...event,state:'failed',coverage,error:String(e?.message ?? e)});
      return {...failed,ok:false};
    }
    return {...await append(dir,{...event,state:'complete',coverage}),ok:true};
  };
}

export const renderJob = createRenderJob();
