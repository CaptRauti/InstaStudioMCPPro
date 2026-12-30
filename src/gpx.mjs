import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isAbsolute } from 'node:path';

export function gpxCoverage({file,videoStart,offsetMs=0,maxGapMs=5000,profile=false,window},seconds) {
  const us = Math.round(seconds*1e6);
  if (!Number.isSafeInteger(us) || us<=0) throw Error('GPX comparison requires file with measured video duration');
  if (!isAbsolute(file) || !/\.gpx$/i.test(file) || /^[\\/]{2}/.test(file) || file.includes('\0')) throw Error('Expected absolute local GPX path');
  const script = fileURLToPath(new URL('./gpx_coverage.py',import.meta.url));
  const bounds=[];
  if (window !== undefined) {
    const {fromMs,toMs=us/1000}=window ?? {};
    const from=Math.round(fromMs*1000), to=Math.round(toMs*1000);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs<0 || from>=to || toMs>us/1000)
      throw Error('GPX window requires 0 <= fromMs < toMs <= measured duration at microsecond precision');
    bounds.push(String(from),String(to));
  }
  let result;
  try {
    result=JSON.parse(execFileSync(process.env.INSTA360_PYTHON || (process.platform==='darwin'?'python3':'python'),['-I','-B',script,file,videoStart,String(us),String(offsetMs),String(maxGapMs),profile?'1':'0',...bounds],
      {windowsHide:true,timeout:10000,encoding:'utf8',stdio:['ignore','pipe','pipe']}));
  } catch { throw Error('GPX helper failed or timed out; check Python availability'); }
  if (result.error) throw Error(result.error);
  return result;
}
