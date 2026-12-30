import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { resolveTarget } from './insprj-write.mjs';
import { serialiseStudioJson } from './insprj-serialise.mjs';
import { tracking, signalEvidence } from './capabilities.mjs';
import { localTrackingScope, autoFrameEvidence } from './tracking-scope.mjs';

const blocks = ['stab_setting', 'stitching_setting', 'stitching_optimization', 'dewarp_setting',
  'media_process', 'audio_setting', 'dashboard_setting'];

export function mediaProfile(clip) {
  const settings = Object.fromEntries(blocks.map(key => {
    const group = clip[key];
    return [key, group == null ? null : Object.fromEntries(Object.entries(group).filter(([name, value]) =>
      typeof value === 'boolean' || Number.isFinite(value) ||
      (name.startsWith('support') && Array.isArray(value) && value.every(Number.isFinite))))];
  }));
  const [saved] = tracking({ tracks: [{ clips: [clip] }] }).clips;
  const { savedEntries, segments, truncated } = saved;
  return { settings, signals: signalEvidence(clip), tracking: { savedEntries, segments, truncated }, liveVerified: false };
}

export function planProfile(clip, { directionLock, stitching }) {
  const changes = [];
  function set(block, field, value) {
    const before = clip[block][field];
    if (typeof before !== 'boolean') throw Error(`Missing boolean ${field}`);
    if (before !== value) changes.push({ block, field, before, value });
  }
  if (directionLock !== undefined) {
    const s = clip.stab_setting;
    if (typeof directionLock !== 'boolean' || s?.modifiable !== true || s.supportDirectionalLock !== true ||
      s.supportStab !== true || s.enableStab !== true || s.enableFpv !== false || s.enablePanoFpv !== false || s.enableImmerrsionStab !== false)
      throw Error('Direction lock requires supported, active, editable stabilization without FPV or immersion');
    set('stab_setting', 'enableDirectionalLock', directionLock);
  }
  if (stitching !== undefined) {
    const s = clip.stitching_optimization;
    if (!['ai', 'optical'].includes(stitching) || s?.supportAIStitching !== true || s.supportOpticalFlowStitching !== true ||
      s.enableDynamicStitching !== false || s.enableImageFusionStitching !== true || s.ignoreOpticalFlowStitching !== false ||
      s.enableAIStitching === s.enableOpticalFlowStitching || s.optimizedOffset !== '')
      throw Error('Unsupported or ambiguous stitching state; calibrated offsets are not rewritten');
    set('stitching_optimization', 'enableAIStitching', stitching === 'ai');
    set('stitching_optimization', 'enableOpticalFlowStitching', stitching === 'optical');
  }
  return changes;
}

export function emptyTrackingId(doc) {
  const clip = doc.projects?.[0]?.clip, d = clip?.deep_track;
  if (doc.projects?.length !== 1 || typeof doc.id !== 'string' || !doc.id || doc.id !== clip?.url ||
      typeof clip.id !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(clip.id) ||
      !d || Object.keys(d).length !== 4 || d.cache_path !== '' || d.original_clip_id !== '' ||
      !Array.isArray(d.deep_track_list) || d.deep_track_list.length || typeof d.save_path !== 'string' ||
      !d.save_path.replaceAll('\\','/').endsWith('/' + clip.id))
    throw Error('Require one matching clip with an empty, recognized Deep Track record');
  return clip.id;
}

export function inspectProfile({ file, index, outputRoot, localizeEmptyTracking = false, ...options }) {
  if (!isAbsolute(file) || !/\.insprj$/i.test(file)) throw Error('Expected absolute .insprj path');
  const target = resolveTarget({ file, index });
  if (!target.ok) throw Error(target.note);
  const clip = target.project.clip;
  if (!clip) throw Error('Missing media clip');
  const changes = planProfile(clip, options);
  if (localizeEmptyTracking) {
    emptyTrackingId(target.doc);
    if (!outputRoot) throw Error('localizeEmptyTracking requires outputRoot');
  }
  const result = { before: mediaProfile(clip), changes, output: null,
    trackingScope: localTrackingScope(clip), autoFrame: autoFrameEvidence(clip),
    note: 'Offline copies retain references. Do not start tracking or import a copy on the strength of file verification.' };
  if (!changes.length && !localizeEmptyTracking) return result;
  for (const { block, field, value } of changes) clip[block][field] = value;
  result.after = mediaProfile(clip);
  if (outputRoot === undefined) return result;
  if (!isAbsolute(outputRoot) || !target.formatOk) throw Error('Require absolute output directory and byte-preserving Studio JSON');
  if (readFileSync(file, 'utf8') !== target.raw) throw Error('Source changed during preparation');
  const dir = mkdtempSync(join(outputRoot, 'studio-profile-'));
  const output = join(dir, 'footage_project.insprj');
  if (localizeEmptyTracking) {
    const save = join(dir, clip.id);
    mkdirSync(save);
    clip.deep_track.save_path = save.replaceAll('\\','/');
  }
  const text = serialiseStudioJson(target.doc);
  writeFileSync(output, text, { flag: 'wx' });
  const check = resolveTarget({ file: output, index });
  if (!check.ok || check.raw !== text || JSON.stringify(check.project.clip) !== JSON.stringify(clip))
    throw Error('Copy verification failed');
  if (localizeEmptyTracking) {
    result.localTrackingDirectory = check.project.clip.deep_track.save_path;
    result.outputTrackingScope = localTrackingScope(check.project.clip);
    result.note = 'Only the offline save_path was relocated. Media identity and Studio mapping are unchanged. Not cleared for native tracking.';
  }
  return { ...result, output, fileVerified: true };
}
