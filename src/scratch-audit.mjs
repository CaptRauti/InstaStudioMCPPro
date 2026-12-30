import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { readPaths } from './prefs.mjs';
import { openMedia } from './open-media.mjs';
import { compareVariants } from './scratch-compare.mjs';
import { nativePreflight } from './native-gate.mjs';

// Snapshot only. Never follow links, open an external document reference or
// infer a running Studio's effective settings from its saved preferences.
const win = process.platform === 'win32';
const key = s => win ? path.resolve(s).toLowerCase() : path.resolve(s);
function requireThat(condition, code) {
  if (!condition) throw Object.assign(new Error(code), { code });
}
function absolute(s) {
  requireThat(typeof s === 'string' && (win ? /^[a-z]:[\\/]/i.test(s) : /^\/(?!\/)/.test(s)), 'NONLOCAL_PATH');
  const parts = s.slice(win ? 3 : 1).split(/[\\/]/);
  requireThat(!parts.some(p => !p || /[:\0]|[. ]$/.test(p) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)), 'UNSAFE_COMPONENT');
  return path.resolve(s);
}
function inspect(p, root, kind) {
  const file = absolute(p);
  if (root) requireThat(key(file).startsWith(key(root) + path.sep), 'OUTSIDE_ROOT');
  let current = root || path.parse(file).root;
  for (const part of path.relative(current, file).split(path.sep)) {
    current = path.join(current, part);
    requireThat(!fs.lstatSync(current).isSymbolicLink(), 'LINK');
  }
  requireThat(key(fs.realpathSync.native(file)) === key(file), 'REDIRECT');
  const stat = fs.lstatSync(file);
  if (stat.isFile()) requireThat(stat.nlink === 1 && stat.size > 0, 'SHARED_OR_EMPTY_FILE');
  requireThat(kind === 'dir' ? stat.isDirectory() : kind === 'file' ? stat.isFile() : stat.isFile() || stat.isDirectory(), 'WRONG_TYPE');
  return file;
}
function scan(value, root, references, depth = 0) {
  requireThat(depth < 64, 'NESTING_LIMIT');
  if (value && typeof value === 'object') {
    for (const [k,v] of Object.entries(value)) { scan(k, root, references, depth+1); scan(v, root, references, depth+1); }
  } else if (typeof value === 'string') {
    // Studio's built-in Qt logo token is not a filesystem reference.
    if (value === ':resource/default_logo_0.png') return;
    const s = value.trim();
    if (/^[{\["]/.test(s)) return scan(JSON.parse(s), root, references, depth+1);
    if (/^[a-z]:|^[/\\]/i.test(s)) references.add(key(inspect(value, root)));
    else requireThat(!/[\\/]|^[a-z][\w+.-]*:|^%[^%]+%/i.test(s), 'UNRESOLVED_REFERENCE');
  }
}
// Revalidate after asynchronous work. Keep evidence independent of the parsed
// objects, which compareVariants normalizes in place. This is not a lock.
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function guard(root) {
  const entries = new Map();
  function stamp(p) {
    const s = fs.lstatSync(p,{bigint:true});
    return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.nlink,s.mode].join(':');
  }
  function remember(p,kind) {
    const id = key(p), before = stamp(p);
    if (entries.has(id)) requireThat(entries.get(id).before === before,'SCRATCH_CHANGED');
    else entries.set(id,{p,kind,before});
    return entries.get(id);
  }
  remember(root,'root');
  function verify() {
    try {
      for (const {p,kind,before,hash} of entries.values()) {
        inspect(p,kind === 'root' ? null : root,kind === 'root' || kind === 'empty' ? 'dir' : 'file');
        requireThat(stamp(p) === before,'SCRATCH_CHANGED');
        if (kind === 'empty') requireThat(!fs.readdirSync(p).length,'SCRATCH_CHANGED');
        if (kind === 'document') requireThat(digest(fs.readFileSync(p)) === hash,'SCRATCH_CHANGED');
      }
      for (const {p,before} of entries.values()) requireThat(stamp(p) === before,'SCRATCH_CHANGED');
    } catch { requireThat(false,'SCRATCH_CHANGED'); }
  }
  return {remember,verify};
}
const changed = () => ({offlineChecksPassed:false,nativeIsolationVerified:false,launched:false,issue:'SCRATCH_CHANGED'});
export async function auditScratch(file, options, deps = {}) {
  const left = {}, right = {};
  const report = await inspectDraft(file, options, deps, left);
  if (!report.offlineChecksPassed) return report;
  const other = options.compare;
  if (other) {
    report.offlineChecksPassed = false;
    report.variant = await inspectDraft(other.path, other, deps, right);
    if (!report.variant.offlineChecksPassed) report.issue = 'INVALID_VARIANT';
    else {
      try {
        left.verify(); right.verify();
        report.comparison = await compareVariants(left, right, other);
        report.offlineChecksPassed = true;
      } catch (e) {
        if (e.code === 'SCRATCH_CHANGED') return changed();
        report.issue = e.code || 'INVALID_COMPARISON';
      }
    }
  }
  try {
    left.verify(); right.verify?.();
    report.snapshotRechecked = true;
  } catch { return changed(); }
  return report;
}
export async function scratchSnapshot(file, options, deps = {}) {
  const snapshot = {};
  const report = await inspectDraft(file, options, deps, snapshot);
  if (!report.offlineChecksPassed) throw Error(report.issue);
  snapshot.verify();
  return { ...snapshot, report };
}
async function inspectDraft(file, {root, output, sidecars}, {prefs=readPaths, lookup=openMedia}, snapshot) {
  const report = { offlineChecksPassed:false, nativeIsolationVerified:false, launched:false };
  const media = new Map();
  try {
    root = inspect(root, null, 'dir');
    const {remember,verify} = guard(root);
    const empty = p => {
      inspect(p, root, 'dir'); remember(p,'empty');
      requireThat(!fs.readdirSync(p).length, 'NOT_EMPTY');
    };
    empty(output);
    const references = new Set();
    const read = p => {
      inspect(p, root, 'file');
      requireThat(fs.statSync(p).size <= 16*1024*1024, 'DOCUMENT_LIMIT');
      const entry = remember(p,'document'), bytes = fs.readFileSync(p);
      entry.hash = digest(bytes);
      const doc = JSON.parse(bytes.toString('utf8'));
      scan(doc, root, references);
      return doc;
    };
    const project = read(file), dir = path.dirname(file);
    requireThat(/\.insproj$/i.test(file) && key(project.projectPath) === key(dir) && project.name === path.basename(dir), 'PROJECT_IDENTITY');
    const album = read(path.join(dir, 'project_album_info.data'));
    const ids = new Set(), dirs = new Set([key(output)]);
    function checkClip(c, parent) {
      requireThat(!c.srcId && !c.resourceId, 'INHERITED_SOURCE');
      const d = c.deep_track;
      requireThat(d && !d.cache_path && !d.original_clip_id && Array.isArray(d.deep_track_list) && !d.deep_track_list.length, 'TRACKING_STATE');
      requireThat(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(c.id) && !ids.has(c.id.toLowerCase()), 'CLIP_ID');
      ids.add(c.id.toLowerCase());
      empty(d.save_path);
      requireThat(!dirs.has(key(d.save_path)), 'DIRECTORY_ALIAS');
      requireThat(key(d.save_path) === key(path.join(parent,c.id)), 'TRACKING_PATH');
      dirs.add(key(d.save_path));
      requireThat(/\.(mp4|insv|mov)$/i.test(c.url), 'MEDIA_TYPE');
      const source = inspect(c.url, root, 'file');
      remember(source,'media');
      return key(source);
    }
    for (const t of project.tracks) for (const c of t.clips) {
      requireThat(t.type === 0, 'NOT_VIDEO');
      const id = checkClip(c, path.join(dir, project.name));
      media.set(id, c.url);
    }
    requireThat(media.size && media.size === sidecars.length, 'SIDECAR_COUNT');
    const {nodes,root_uuids} = album.album_tree;
    requireThat(root_uuids.length === nodes.length && new Set(root_uuids).size === nodes.length &&
      new Set(nodes.map(n=>n.node_uuid)).size === nodes.length && nodes.every(n=>n.type === 'Footage' &&
        !n.parent_uuid && n.node_uuid && root_uuids.includes(n.node_uuid)), 'ALBUM_TREE');
    for (const list of [album.tab_media_uuids, album.album_tree.nodes.map(n=>n.media_card_uuid), Object.keys(album.media_card_snapshots)]) {
      requireThat(list.length === media.size && [...media.values()].every(s=>list.includes(s) && album.media_card_snapshots[s]?.uuid === s), 'ALBUM');
    }
    const remaining = new Set(media.keys()), docs = [];
    for (const p of sidecars) {
      const doc = read(p), item = doc.projects[0];
      requireThat(/\.insprj$/i.test(p) && doc.projects.length === 1 && item.id && doc.selectedId === item.id && doc.id === item.clip.url, 'SIDECAR_IDENTITY');
      requireThat(remaining.delete(checkClip(item.clip, path.dirname(p))), 'SIDECAR_SOURCE');
      docs.push(doc);
    }
    dirs.delete(key(output));
    const assets=new Set();
    for (const t of project.tracks) for (const tr of t.transitions??[]) {
      const i=t.clips.findIndex(c=>c.id===tr.prevClip);
      requireThat(t.type===0 && i>=0 && t.clips[i+1]?.id===tr.nextClip && !!tr.nextClip &&
        /^[a-f0-9-]{36}$/i.test(tr.id) && key(tr.path)===key(path.join(root,'transitions',tr.id+'.videotransition')) && !assets.has(key(tr.path)), 'TRANSITION_REFERENCE');
      const payload=inspect(tr.path,root,'file');
      requireThat(fs.statSync(payload).size<=16*1024**2,'DOCUMENT_LIMIT');
      remember(payload,'document').hash=digest(fs.readFileSync(payload));
      assets.add(key(payload));
    }
    if(assets.size) report.transitionFiles=assets.size;
    for(const t of project.tracks) for(const c of t.clips){
      const f=c.effect_filter, p=f?.externfilterResourcePath;
      if(!p&&!f?.externfilterId) continue;
      requireThat(!!p && typeof f.externfilterId==='string' && !!f.externfilterId &&
        Number.isInteger(f.externfilterOpacity)&&f.externfilterOpacity>=0&&f.externfilterOpacity<=100&&
        key(p)===key(path.join(root,'filters',c.id+'.cube.binary')), 'LUT_REFERENCE');
      const payload=inspect(p,root,'file'),size=fs.statSync(payload).size;
      requireThat(size>0&&size<=16*1024**2,'LUT_SIZE');
      remember(payload,'document').hash=digest(fs.readFileSync(payload));
      assets.add(key(payload)); report.lutFiles=(report.lutFiles??0)+1;
    }
    for (const ref of references) requireThat(ref === key(dir) || media.has(ref) || dirs.has(ref) || assets.has(ref), 'UNDECLARED_REFERENCE');
    Object.assign(snapshot, {root:key(root), project, album, docs, verify});
    Object.assign(report, {offlineChecksPassed:true, media:media.size, trackingDirectories:ids.size});
  } catch (e) { return {...report, issue:e.code || 'INVALID_DOCUMENT'}; }
  let preferences;
  try { preferences = prefs(); const saved = preferences.paths.export_location; report.exportPreferenceMatches = saved ? key(absolute(saved)) === key(output) : null; }
  catch { report.exportPreferenceMatches = null; }
  report.library = [];
  for (const source of media.values()) {
    try {
      const r = await lookup({file:source,libraryCheckOnly:true});
      report.library.push({card:r.card?.status ?? 'unknown', tracking:r.tracking?.status ?? 'unknown'});
    } catch { report.library.push({card:'unknown',tracking:'unknown'}); }
  }
  report.nativePreflight = nativePreflight({root,output,saved:preferences,library:report.library});
  return report;
}
