import test from 'node:test';
import assert from 'node:assert/strict';
import { mediaProfile, planProfile, emptyTrackingId, inspectProfile } from '../src/media-profile.mjs';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { serialiseStudioJson } from '../src/insprj-serialise.mjs';
import { trackingScope, autoFrameEvidence } from '../src/tracking-scope.mjs';
import { capabilities, projectEvidence, sessionSnapshot, tracking, signalEvidence } from '../src/capabilities.mjs';

const id = 'a658c8db-53d5-43d5-bcab-148e5119ffb3';
const specimen = () => ({id:'C:/temp/test.insv',projects:[{id:'p',clip:{id,url:'C:/temp/test.insv',
  deep_track:{save_path:'D:/original/'+id,cache_path:'',original_clip_id:'',deep_track_list:[]}}}]});
test('never detach saved or unfamiliar tracking data', () => {
  for (const patch of [{cache_path:'x'},{original_clip_id:'y'},{extra:true},{deep_track_list:[{}]},{save_path:'D:/other'}]) {
    const doc = specimen(); Object.assign(doc.projects[0].clip.deep_track,patch);
    assert.throws(()=>emptyTrackingId(doc));
  }
  const doc = specimen(); doc.projects[0].clip.id = '../escape';
  assert.throws(()=>emptyTrackingId(doc));
  assert.throws(()=>emptyTrackingId({...specimen(),projects:[...specimen().projects,...specimen().projects]}));
});
test('offline copy gets a fresh empty directory and does not change source or media identity', t => {
  const outputRoot = mkdtempSync(join(process.env.TMPDIR || tmpdir(),'profile-'));
  t.after(()=>rmSync(outputRoot,{recursive:true,force:true}));
  const file = join(outputRoot,'test.insprj'), raw=serialiseStudioJson(specimen());
  writeFileSync(file,raw);
  assert.throws(()=>inspectProfile({file,localizeEmptyTracking:true}),/outputRoot/);
  const r = inspectProfile({file,outputRoot,localizeEmptyTracking:true});
  assert.deepEqual(readdirSync(r.localTrackingDirectory),[]);
  assert.equal(readFileSync(file,'utf8'),raw);
  assert.equal(readFileSync(r.output,'utf8'),raw.replace('D:/original/'+id,r.localTrackingDirectory));
  assert.equal(r.outputTrackingScope.isolationVerified,false);
});

test('a copied source can still point into the original tracking directory', () => {
  const clip = { url: 'C:/scratch/test.insv', deep_track: { save_path: 'D:/original/abc' } };
  const entry = { shared: true, shared_deep_track_project_path: 'D:/original',
    last_saved_media_id: 'F:/test.insv', media_instances: [
      { media_id: 'F:/test.insv', project_dir: 'D:/original' },
      { media_id: 'c:\\scratch\\test.insv', project_dir: 'D:/copy' }] };
  assert.deepEqual(trackingScope(clip, { entries: [entry] }), { status:'shared', instances:2,
    inInstance:false, inSharedRoot:true, isolationVerified:false });
  assert.equal(trackingScope(clip, {entries:[entry,entry]}).status,'ambiguous');
  assert.equal(trackingScope(clip, {entries:[]}).status,'not-indexed');
});

test('tracking directory requires a path boundary and never authorizes writes', () => {
  const clip = {url:'C:/a.insv',deep_track:{save_path:'D:/copy2/abc'}};
  const index = {entries:[{media_instances:[{media_id:clip.url,project_dir:'D:/copy'}]}]};
  assert.equal(trackingScope(clip,index).status,'external');
  clip.deep_track.save_path='D:/copy/abc';
  assert.equal(trackingScope(clip,index).isolationVerified,false);
  assert.equal(trackingScope(clip,null).status,'unknown');
});

test('Auto Frame source duration is not edit length or a native eligibility verdict', () => {
  const clip = { url:'C:/a.insv', sourceFrames:300, fps:30, frames:20 };
  assert.equal(autoFrameEvidence(clip).length,'too-short');
  const long = autoFrameEvidence({...clip,sourceFrames:301});
  assert.equal(long.length,'above-threshold');
  assert.equal(long.eligible,null);
  assert.equal(autoFrameEvidence({...clip,fps:0}).length,'unknown');
});

test('unsupported mixing, sentinel delay and default dashboard are not active signals', () => {
  const c = {audio_setting:{supportMixing:false,enableMixing:true,currentTracksDelay:-2147483648},
    dashboard_setting:{supportDashboard:true,enableDashboard:true,dashboardSourceType:'TypeNoneData'}};
  assert.deepEqual(signalEvidence(c), {mixing:'unsupported',denoise:'unknown',tracksDelayRaw:null,
    dashboard:'enabled',dashboardConfigured:false});
  c.audio_setting.currentTracksDelay = 0;
  c.dashboard_setting.dashboardSourceType = 'TypeGPX';
  const result = projectEvidence({tracks:[{clips:[c,{}]}]});
  assert.equal(result.withMixingEnabled,0);
  assert.equal(result.withExplicitTracksDelay,1);
  assert.equal(result.withDashboardConfig,1);
});

test('media profile keeps supported and enabled distinct without returning paths', () => {
  const clip = { audio_setting: { supportDenoise: true, enableDenoise: false, path: 'private' } };
  const r = mediaProfile(clip);
  assert.deepEqual(r.settings.audio_setting, { supportDenoise: true, enableDenoise: false });
  assert.equal(r.settings.stab_setting, null);
  assert.throws(() => planProfile(clip, { directionLock: true }));
});

test('stitching is an exclusive pair; preserve calibration and reject conflicting states', () => {
  const s = { enableAIStitching: true, enableOpticalFlowStitching: false, supportAIStitching: true,
    supportOpticalFlowStitching: true, enableDynamicStitching: false, enableImageFusionStitching: true,
    ignoreOpticalFlowStitching: false, optimizedOffset: '' };
  const plan = () => planProfile({ stitching_optimization: s }, { stitching: 'optical' });
  assert.deepEqual(plan().map(c => c.value), [false, true]);
  assert.equal(s.enableAIStitching, true);
  s.optimizedOffset = 'calibrated';
  assert.throws(plan);
  s.optimizedOffset = '';
  s.enableOpticalFlowStitching = true;
  assert.throws(plan);
});

test('unknown and empty lists remain distinct across tracks', () => {
  const p = { tracks: [{ clips: [{}] }, { clips: [{ deep_track: { deep_track_list: [] } }] }] };
  assert.equal(tracking(p, 0, 1).next, 1);
  assert.deepEqual(tracking(p).clips.map(c => c.savedEntries), [null, 0]);
  assert.equal(tracking(p, 1).clips[0].trackIndex, 1);
  assert.throws(() => tracking({}), /timeline/);
});

test('bounded tracking data excludes names and preserves false and zero', () => {
  const item = { auto_cut: true, fake: false, startTime: 0, name: 'private' };
  const p = { tracks: [{ clips: [{ deep_track: { deep_track_list: Array(21).fill(item) } }] }] };
  const [c] = tracking(p).clips;
  assert.equal(c.segments.length, 20);
  assert.equal(c.autoCutEntries, 21);
  assert.equal(c.truncated, true);
  assert.deepEqual(c.segments[0], { auto_cut: true, fake: false, startTime: 0 });
  assert.equal(projectEvidence(p).withAutoCutEntries, 1);
});

test('dashboard default is not configuration; curve nodes are not view keys', () => {
  const c = { dashboard_setting: { enableDashboard: true }, key_frame_track: { node_list: [{ node_type: 1 }] } };
  const r = projectEvidence({ tracks: [{ clips: [c], transitions: [{}] }] });
  assert.equal(r.withDashboardConfig, 0);
  assert.equal(r.withViewKeys, 0);
  assert.equal(r.transitions, 1);
});

test('accent without labels does not confirm the export dialog', () => {
  const s = { window: {}, dialogOpen: true, dialogCheck: 'ocr-failed', screenshot: 'private' };
  assert.equal(sessionSnapshot(s).exportDialog, 'unconfirmed');
  assert.equal(sessionSnapshot({ ...s, dialogCheck: 'labels' }).exportDialog, 'confirmed');
  assert.equal('screenshot' in sessionSnapshot(s), false);
});

test('partial routes and absent native Auto Frame remain unavailable', () => {
  const r = capabilities(new Set(['studio_project_read']));
  assert.equal(r.routes.some(row => row.registered), false);
  assert.ok(r.sidecar.blocked.play_rate_track);
});
