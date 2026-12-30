import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { planProfile } from './media-profile.mjs';

function check(ok, code) {
  if (!ok) throw Object.assign(new Error(code), {code});
}
const profiles = {directionOn:{directionLock:true}, directionOff:{directionLock:false}, ai:{stitching:'ai'}, optical:{stitching:'optical'}};
const stamp = file => {
  const s = fs.lstatSync(file,{bigint:true});
  check(s.isFile() && s.nlink === 1n && s.size > 0n, 'MEDIA_CHANGED');
  return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs];
};
// Inputs are private, parsed snapshots from inspectDraft. Normalize only
// independently checked identities, never arbitrary strings or profile blocks.
export async function compareVariants(a,b,{sourceIndex,profile}) {
  check(a.root !== b.root && ![a,b].some((x,i)=>x.root.startsWith((i?a:b).root+path.sep)), 'OVERLAPPING_ROOTS');
  const ids = new Set(), names = new Set();
  function unique(set,s,code) {
    check(typeof s === 'string' && s.trim() && !set.has(s.toLowerCase()),code);
    set.add(s.toLowerCase());
  }
  function normalize({project,album,docs}) {
    const urls = album.tab_media_uuids;
    unique(names,project.name,'REUSED_NAME'); unique(ids,project.id,'REUSED_ID');
    delete project.name; delete project.projectPath; delete project.id;
    const snapshots = [], sides = [];
    function clip(c) {
      unique(ids,c.id,'REUSED_ID');
      const idx = urls.indexOf(c.url);
      check(idx >= 0 && c.name === path.basename(c.url),'CLIP_NAME');
      delete c.id; delete c.name; delete c.deep_track.save_path; c.url = idx;
    }
    for (const t of project.tracks) for (const c of t.clips) clip(c);
    for (const [i,url] of urls.entries()) {
      const name = path.basename(url), snap = album.media_card_snapshots[url];
      unique(names,name,'REUSED_NAME');
      check(snap.display_name === name,'ALBUM_NAME');
      delete snap.display_name; delete snap.uuid; snapshots.push(snap);
      const doc = docs.find(d=>d.id === url), item = doc?.projects[0];
      check(item,'SIDECAR_SOURCE'); unique(ids,item.id,'REUSED_ID');
      delete item.id; delete doc.selectedId; doc.id = i; clip(item.clip); sides.push(doc);
    }
    for (const n of album.album_tree.nodes) {
      check(n.name === path.basename(n.media_card_uuid),'ALBUM_NAME');
      delete n.name; n.media_card_uuid = urls.indexOf(n.media_card_uuid);
    }
    album.media_card_snapshots = snapshots; delete album.tab_media_uuids;
    return {urls,project,album,sides};
  }
  const left = normalize(a), right = normalize(b);
  check(isDeepStrictEqual(left.project,right.project),'TIMELINE_DRIFT');
  check(isDeepStrictEqual(left.album,right.album),'ALBUM_DRIFT');
  const target = left.sides[sourceIndex]?.projects[0].clip;
  check(target && Object.hasOwn(profiles,profile),'INVALID_PROFILE_TARGET');
  let changes;
  try { changes = planProfile(target,profiles[profile]); } catch { check(false,'UNSUPPORTED_PROFILE'); }
  check(changes.length,'NO_PROFILE_CHANGE');
  for (const {block,field,value} of changes) target[block][field] = value;
  check(isDeepStrictEqual(left.sides,right.sides),'SIDECAR_DRIFT');
  const files = [...left.urls,...right.urls], before = files.map(stamp);
  check(before.reduce((n,s)=>n+s[2],0n) <= 1024n**3n,'PAIR_SIZE_LIMIT');
  let bytesPerVariant = 0;
  for (const [i,url] of left.urls.entries()) {
    const other = right.urls[i];
    check(path.extname(url) === path.extname(other) && before[i][2] === before[i+left.urls.length][2],'MEDIA_DRIFT');
    const peer = await fs.promises.open(other,'r');
    const buffer = Buffer.alloc(1024*1024);
    let bytes = 0;
    try {
      for await (const chunk of fs.createReadStream(url,{highWaterMark:buffer.length})) {
        check(bytes + chunk.length <= Number(before[i][2]),'MEDIA_CHANGED');
        const read = await peer.read(buffer,0,chunk.length,bytes);
        check(read.bytesRead === chunk.length && chunk.equals(buffer.subarray(0,chunk.length)),'MEDIA_DRIFT');
        bytes += chunk.length;
      }
      check(BigInt(bytes) === before[i][2],'MEDIA_CHANGED');
    } finally { await peer.close(); }
    bytesPerVariant += bytes;
  }
  check(isDeepStrictEqual(before,files.map(stamp)),'MEDIA_CHANGED');
  return {sourceIndex,profile,changes,bytesPerVariant,renderVerified:false};
}
