import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { dashboardInventory } from '../src/dashboard.mjs';
import { gpxCoverage } from '../src/gpx.mjs';

const videoStart='2026-01-01T01:00:00+01:00';
function track(t,segments) {
  const {root,put}=fixture(t);
  const points=s=>s.map(sec=>`<trkpt lat="42.123" lon="-4"><time>2026-01-01T00:00:${sec}Z</time></trkpt>`).join('');
  put('track.gpx',`<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk>${segments.map(s=>`<trkseg>${points(s)}</trkseg>`).join('')}</trk></gpx>`);
  return {file:join(root,'data','track.gpx'),videoStart};
}
test('GPX union excludes segment breaks, large gaps and overlapping time',t=>{
  const r=gpxCoverage(track(t,[['00','03','09'],['02','04'],['05','07']]),6);
  assert.equal(r.coveredMs,5000);
  assert.equal(r.excludedGaps,1);
  assert.equal(r.coverage,'partial');
  assert.equal(r.syncVerified,false);
  assert.equal(r.imported,false);
  assert.doesNotMatch(JSON.stringify(r),/42\.123|track\.gpx|2026-/);
});
test('explicit GPX offset shifts points later; precision kept at video end',t=>{
  const p=track(t,[['00','02']]);
  assert.equal(gpxCoverage(p,1.334667).coverage,'full');
  assert.equal(gpxCoverage({...p,offsetMs:1000},1.334667).coveredMs,334.667);
  assert.equal(gpxCoverage({...p,offsetMs:-2000},2).coverage,'none');
  assert.equal(gpxCoverage({...p,maxGapMs:1000},2).coverage,'none');
});
test('reject missing time zone, reversed samples and absent duration',t=>{
  const p=track(t,[['02','01']]);
  assert.throws(()=>gpxCoverage(p,3),/Invalid GPX/);
  assert.throws(()=>gpxCoverage({...track(t,[['00','01']]),videoStart:'2026-01-01T00:00:00'},3),/Invalid GPX/);
  assert.throws(()=>gpxCoverage(p),/duration/);
});
test('invalid coordinates, missing samples and DTD are not zero coverage',t=>{
  const {root,put}=fixture(t);
  for (const xml of ['<gpx/>','<!DOCTYPE gpx><gpx/>','<gpx><trk><trkseg><trkpt lat="91" lon="0"><time>2026-01-01T00:00:00Z</time></trkpt></trkseg></trk></gpx>']) {
    put('bad.gpx',xml);
    assert.throws(()=>gpxCoverage({file:join(root,'data','bad.gpx'),videoStart},2),/Invalid GPX/);
  }
});

function route(t,segments,seconds=10,options={}) {
  const {root,put}=fixture(t);
  const point=([s,x,h])=>`<trkpt lat="0" lon="${x}">${h==null?'':`<ele>${h}</ele>`}<time>${new Date(Date.UTC(2026,0,1,0,0,s)).toISOString()}</time></trkpt>`;
  put('profile.gpx',`<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk>${segments.map(seg=>`<trkseg>${seg.map(point).join('')}</trkseg>`).join('')}</trk></gpx>`);
  return gpxCoverage({file:join(root,'data','profile.gpx'),videoStart,profile:true,...options},seconds);
}
test('clip both ends, interpolate altitude and weight interval speeds by time',t=>{
  const {profile:p}=route(t,[[[0,0,-10],[2,.001,10],[6,.001,2]]],4,{offsetMs:-1000});
  assert.deepEqual([p.minElevationM,p.maxElevationM,p.ascentM,p.descentM],[0,10,10,6]);
  assert.ok(Math.abs(p.distanceM-55.59746)<.001);
  assert.equal(p.meanSpeedMps,p.distanceM/4);
  assert.equal(p.peakIntervalSpeedMps,p.distanceM);
  assert.deepEqual(p.preview.map(x=>[x.fromMs,x.toMs]),[[0,1000],[1000,4000]]);
});
test('overlap dropped from motion only; both unique tails retained',t=>{
  const r=route(t,[[[0,0,0],[5,0,5]],[[1,1,400],[3,2,900]]]);
  assert.deepEqual([r.coveredMs,r.profile.uniqueMs,r.profile.ambiguousMs],[5000,3000,2000]);
  assert.equal(r.profile.distanceM,0);
  assert.equal(r.profile.ascentM,3);
});
test('no data differs from stationary, even with full timing coverage',t=>{
  const a=[[0,0,1],[1,0,2]];
  for(const p of [route(t,[a,a],1).profile,route(t,[a],1,{offsetMs:2000}).profile]) {
    assert.deepEqual([p.distanceM,p.meanSpeedMps,p.peakIntervalSpeedMps,p.ascentM],[null,null,null,null]);
    assert.deepEqual(p.preview,[]);
  }
});
test('missing or malformed elevations never turn into zero or bridge samples',t=>{
  const {profile:p}=route(t,[[[0,0,1],[1,0],[2,0,10],[3,0,'NaN'],[4,0,4],[5,0,7]]]);
  assert.deepEqual([p.elevationMs,p.ascentM,p.minElevationM,p.uniqueMs],[1000,3,4,5000]);
  assert.equal(p.preview[0].fromElevationM,null);
});
test('no jumps across long gaps or adjoining segments',t=>{
  const r=route(t,[[[0,0,4],[1,0,5],[7,50,100],[8,50,98]],[[8,90,200],[9,90,200]]]);
  assert.deepEqual([r.excludedGaps,r.profile.distanceM,r.profile.ascentM,r.profile.descentM],[1,0,1,2]);
});
test('dateline takes short arc; profile opt-in and does not echo coordinates',t=>{
  const s=[[[0,179.999],[1,-179.999]]];
  assert.equal(route(t,s,1,{profile:false}).profile,undefined);
  const p=route(t,s).profile;
  assert.ok(Math.abs(p.distanceM-222.39)<.01);
  assert.doesNotMatch(JSON.stringify(p),/179\.999|profile\.gpx|2026-/);
});
test('preview bounded independently of totals',t=>{
  const p=route(t,[Array.from({length:71},(_,i)=>[i,0,i])],70).profile;
  assert.deepEqual([p.preview.length,p.truncated,p.intervals,p.ascentM],[64,true,70,70]);
});

test('cut uses source times and shifts GPX before interpolating both edges',t=>{
  const r=route(t,[[[0,0,10],[4,.004,18]]],6,{offsetMs:500,window:{fromMs:1500,toMs:3500}});
  const p=r.profile;
  assert.deepEqual([r.durationMs,r.coveredMs,p.minElevationM,p.maxElevationM,p.ascentM],[2000,2000,12,16,4]);
  assert.ok(Math.abs(p.distanceM-222.39)<.01);
  assert.deepEqual([p.preview[0].fromMs,p.preview[0].toMs],[1500,3500]);
});
test('cut to EOF retains submillisecond precision without profile',t=>{
  const r=gpxCoverage({...track(t,[['00','04']]),window:{fromMs:1250.001}},2.334667);
  assert.deepEqual([r.window.sourceDurationMs,r.window.toMs,r.durationMs,r.coveredMs,r.profile],[2334.667,2334.667,1084.666,1084.666,undefined]);
});
test('missing spans at both edges and inside cut exclude overlapping coverage',t=>{
  const r=route(t,[[[2,0],[4,0],[10,0],[11,0]],[[3,0],[5,0]]],13,{window:{fromMs:1000,toMs:12000}});
  assert.deepEqual(r.window.missingPreview.map(i=>[i.fromMs,i.toMs]),[[1000,2000],[5000,10000],[11000,12000]]);
  assert.deepEqual([r.excludedGaps,r.uncoveredMs,r.profile.ambiguousMs,r.profile.uniqueMs],[1,7000,1000,3000]);
});
test('adjacent edges alone do not cover a cut',t=>{
  const window={fromMs:1000,toMs:3000};
  const r=route(t,[[[0,0],[1,1]],[[3,1],[4,2]]],4,{window});
  assert.deepEqual(r.window.missingPreview,[window]);
  assert.deepEqual([r.coverage,r.profile.distanceM],['none',null]);
});
test('reject empty, reversed, out of source and subprecision cuts',t=>{
  const p=track(t,[['00','02']]);
  for(const [fromMs,toMs] of [[-1,2],[1,1],[2,1],[2000,undefined],[1,2000.001],[1,1.0001],[NaN,2],[0,null]])
    assert.throws(()=>gpxCoverage({...p,window:{fromMs,toMs}},2),/GPX window/);
});
test('missing preview limit does not truncate totals',t=>{
  const segments=Array.from({length:70},(_,i)=>[[2*i,0],[2*i+1,0]]);
  const r=route(t,segments,140,{window:{fromMs:0}});
  assert.deepEqual([r.window.missingCount,r.window.missingPreview.length,r.uncoveredMs],[70,64,70000]);
});

function fixture(t) {
  const root = mkdtempSync(join(process.env.TMPDIR || tmpdir(),'dashboard-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return {root,put(name,bytes){const p=join(root,'data',name);mkdirSync(dirname(p),{recursive:true});writeFileSync(p,bytes);}};
}
test('styles keep explicit false distinct from unspecified visibility',t=>{
  const {root,put}=fixture(t);
  put('dashboardSystem.xml','<root><style_list><style style_name="a" style_uuid="id"><item_style_list><item_style item_type="speed" item_visible="false"/><item_style item_type="slope"/></item_style_list></style></style_list></root>');
  const r=dashboardInventory(root);
  assert.deepEqual(r.systemStyles[0].items,[{type:'speed',visible:false},{type:'slope',visible:null}]);
  assert.equal(r.issues.length,3);
  assert.equal(r.selectableVerified,false);
});
test('resource stems ignore case, not suffixes; previews never imply data',t=>{
  const {root,put}=fixture(t);
  put('dashboardSystem.xml','<broken>');
  put('web_dashboard/src/pages/sport/mask/template/library/Style/images/speed/icon.svg','icon');
  put('web_dashboard/pages/sport/mask/template/library/style/fonts/file.ttf','font');
  put('web_dashboard/public/sport/controller/template/Style2.png','cover');
  put('web_dashboard/public/sport/controller/template/style.jpg','');
  const r=dashboardInventory(root);
  assert.deepEqual(r.issues,['system-styles-unreadable']);
  assert.deepEqual(r.webResources,[{key:'Style',images:1,fonts:1,previews:0,imageGroups:['speed']},{key:'Style2',images:0,fonts:0,previews:1,imageGroups:[]}]);
  assert.equal(r.renderedVerified,false);
  assert.ok(!JSON.stringify(r).includes('dashboard-'));
});
