import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export function requireClosed() {
  if (process.platform !== 'win32') throw Error('Cannot verify Studio state outside Windows');
  const count=execFileSync('powershell',['-NoProfile','-NonInteractive','-Command',
    "$ErrorActionPreference='Stop'; @(Get-Process | Where-Object ProcessName -eq 'Insta360 Studio').Count"],
    {encoding:'utf8',windowsHide:true,timeout:10000}).trim();
  if (count!=='0') throw Error('Close Studio before replacing project files');
}

export function snapshot(file) {
  const st=fs.lstatSync(file,{throwIfNoEntry:false});
  if (!st) return null;
  if (!st.isFile() || st.nlink!==1) throw Error(`Not a regular single-link file: ${file}`);
  return fs.readFileSync(file);
}
const same=(a,b)=>a===null ? b===null : b!==null && a.equals(b);

// Cooperating writers share one directory lock. This is rollback on caught
// failures, not an atomic transaction across a crash or power loss.
export function saveSet(entries,{backup=true,guard=requireClosed,replace=fs.renameSync,uniqueBackup=false}={}) {
  const dir=path.dirname(path.resolve(entries[0].file));
  const lock=path.join(dir,'.studio-mcp-write.lock');
  const token=randomUUID(), staged=new Set(), done=[];
  const stage=(file,bytes)=>{
    const temp=`${file}.${randomUUID()}.tmp`;
    const fd=fs.openSync(temp,'wx');
    staged.add(temp);
    try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (!same(snapshot(temp),bytes)) throw Error('Staging verification failed');
    return temp;
  };
  const fd=fs.openSync(lock,'wx');
  try {
    const names=new Set([path.basename(lock)]);
    function reserve(file) {
      const name=path.basename(file).toLowerCase();
      if (names.has(name)) throw Error(`Conflicting save paths: ${file}`);
      names.add(name);
    }
    const rows=entries.map(({file,text,expected})=>{
      if (path.dirname(path.resolve(file))!==dir) throw Error('Mixed save directories');
      reserve(file);
      const old=snapshot(file);
      if (expected!==undefined && !same(expected,old)) throw Error(`Changed since read: ${file}`);
      return {file,old,bytes:Buffer.from(text)};
    });
    const guarded=rows.some(r=>r.old!==null || path.basename(r.file).toLowerCase()==='pro.insproj');
    if (guarded) guard();
    // Validate all paths before rotating even the first backup.
    for (const r of rows) if (r.old!==null && backup) {
      r.bak=uniqueBackup ? `${r.file}.${token}.bak` : r.file+'.bak';
      reserve(r.bak);
      r.prior=snapshot(r.bak);
      if (uniqueBackup && r.prior!==null) throw Error(`Backup exists: ${r.bak}`);
    }
    for (const r of rows) r.temp=stage(r.file,r.bytes);
    if (guarded) guard();
    for (const r of rows) {
      if (!same(snapshot(r.file),r.old)) throw Error(`Concurrent modification: ${r.file}`);
      if (!r.bak) continue;
      const {bak,prior}=r;
      if (prior!==null) {
        const archive=`${bak}.${token}`;
        fs.copyFileSync(stage(bak,prior),archive,fs.constants.COPYFILE_EXCL);
        if (!same(snapshot(archive),prior)) throw Error(`Archive verification failed: ${archive}`);
      }
      const temp=stage(bak,r.old);
      if (!same(snapshot(bak),prior)) throw Error(`Backup changed: ${bak}`);
      if (prior===null) fs.copyFileSync(temp,bak,fs.constants.COPYFILE_EXCL);
      else fs.renameSync(temp,bak);
      if (!same(snapshot(bak),r.old)) throw Error(`Backup verification failed: ${bak}`);
    }
    for (const r of rows) {
      if (r.bak && !same(snapshot(r.bak),r.old)) throw Error(`Backup changed: ${r.bak}`);
      if (!same(snapshot(r.file),r.old)) throw Error(`Concurrent modification: ${r.file}`);
      if (r.old===null) fs.copyFileSync(r.temp,r.file,fs.constants.COPYFILE_EXCL);
      else replace(r.temp,r.file);
      done.push(r);

      if (!same(snapshot(r.file),r.bytes)) throw Error(`Save verification failed: ${r.file}`);
    }
    return rows.map(r=>r.bak ?? null);
  } catch (error) {
    const failures=[];
    for (const r of done.reverse()) try {
      if (!same(snapshot(r.file),r.bytes)) throw Error('External modification');
      if (r.old===null) fs.unlinkSync(r.file);
      else fs.renameSync(stage(r.file,r.old),r.file);
      if (!same(snapshot(r.file),r.old)) throw Error('Rollback verification failed');
    } catch { failures.push(r.file); }
    if (failures.length) throw Error(`Rollback incomplete: ${failures.join(', ')}; ${error.message}`);
    throw error;
  } finally {
    fs.closeSync(fd);
    try { for (const file of staged) fs.rmSync(file,{force:true}); }
    finally { fs.unlinkSync(lock); }
  }
}
