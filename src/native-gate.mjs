import fs from 'node:fs';
import path from 'node:path';

// Diagnostic only. Neither an MCP config override nor a matching saved path
// establishes which profile the running Studio process actually uses.
export function nativePreflight({root, output, saved, library}) {
  const checks = {};
  function check(name, file, expected, kind) {
    checks[name] = 'unknown';
    if (!file || !path.isAbsolute(file)) return;
    const rel = path.relative(root, file);
    if (!rel || rel === '..' || rel.startsWith('..'+path.sep) || path.isAbsolute(rel)) {
      checks[name] = 'outside'; return;
    }
    if (expected && path.relative(expected, file)) { checks[name] = 'different'; return; }
    try {
      const st = cleanPath(file);
      checks[name] = (kind === 'file' ? st.isFile() && st.nlink === 1n && st.size > 0n : st.isDirectory())
        ? 'local-candidate' : 'unsafe';
    } catch (e) { checks[name] = e.code === 'ENOENT' ? 'missing' : 'unsafe'; }
  }
  const p = saved?.paths ?? {};
  const config = saved?.file && path.dirname(saved.file);
  const under = (base, suffix) => base && path.join(base, suffix);
  check('profile', saved?.file, null, 'file');
  check('registry', under(config,'nle/pro.insproj'), null, 'file');
  check('cards', under(config,'workspace/media_card/local/media_cards.json'), null, 'file');
  check('album', under(config,'workspace/album/local/local_media_album_info.data'), null, 'file');
  check('timeline', p.workspace_location, path.join(root,'TimelineProject'));
  check('mediaProjects', p.project_location, path.join(root,'Project'));
  check('footage', p.footage_project_location, path.join(root,'FootageProject'));
  check('index', under(p.footage_project_location,'footage_mapping_index.json'), null, 'file');
  check('output', p.export_location, output);
  const blockers = Object.keys(checks).filter(k=>checks[k] !== 'local-candidate');
  if (!library?.length || library.some(r=>r.tracking !== 'instance-path')) blockers.push('tracking');
  blockers.push('effective-process-paths-unverified','export-dialog-unverified');
  return {checks, blockers, activationAllowed:false};
}

function cleanPath(file) {
  let current = path.parse(file).root;
  for (const part of path.relative(current,file).split(path.sep)) {
    current = path.join(current,part);
    if (fs.lstatSync(current).isSymbolicLink()) throw Error('Redirect');
  }
  if (path.relative(file,fs.realpathSync.native(file))) throw Error('Redirect');
  return fs.lstatSync(file,{bigint:true});
}

// Check the final OCR name before clicking. Do not follow existing links,
// including dangling links, or rely on Studio to auto-number collisions.
export function confirmNewVideo(dir, name, requested) {
  const fail = code => { throw Object.assign(Error(`${code}; export not started`), {code}); };
  if (typeof name !== 'string' || name.trim() !== name || !/^.+\.(mp4|mov|mkv)$/i.test(name) ||
      /[\\/:*?"<>|…\x00-\x1f]|\.\.\./.test(name) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *\./i.test(name) ||
      (requested !== undefined && requested !== name)) fail('FILENAME_UNCONFIRMED');
  const file = path.join(dir,name);
  let occupied;
  try {
    occupied = fs.readdirSync(dir).some(n => n.toLowerCase() === name.toLowerCase()) ||
      fs.lstatSync(file,{throwIfNoEntry:false});
  } catch { fail('FILENAME_UNCONFIRMED'); }
  if (occupied) fail('OUTPUT_EXISTS');
  return file;
}

// Explicit outDir is a constraint, never an OCR fallback for a real export.
export function confirmDestination(asked, observed, previous) {
  const fail = () => { throw Object.assign(Error('Export destination unconfirmed or changed; export not started'),{code:'DESTINATION_UNCONFIRMED'}); };
  for (const p of [asked,observed]) {
    if (typeof p !== 'string' || !path.isAbsolute(p) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(p)) ||
        path.resolve(p) === path.parse(p).root || p.slice(path.parse(p).root.length).split(/[\\/]/).some(s=>/[. ]$|[:\0]/.test(s))) fail();
  }
  if (path.relative(asked,observed)) fail();
  try {
    const st = cleanPath(asked);
    const identity = `${st.dev}:${st.ino}`;
    if (!st.isDirectory() || (previous !== undefined && previous !== identity)) fail();
    return identity;
  } catch { fail(); }
}