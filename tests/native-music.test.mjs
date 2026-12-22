import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { inspectMusic, musicSchema, nativeMusic } from '../src/native-music.mjs';

import { mkdir, mkdtemp, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { musicDraftSchema, createMusicDraft, musicLibrary } from '../src/native-music.mjs';

// Empty track and reduced video clip.
const audio = { audible: true, clips: [], id: 'acbd17b8-faff-4ac2-981a-7865755cf35a',
  locked: false, transitions: [], type: 2, visible: true, z: -1 };
const video = { type: 0, clips: [{ type: 1, audio_setting: { audioDetached: false, currentVolume: 100 } }] };

test('empty audio track and camera audio are not evidence of music', () => {
  const project = { tracks: [video, audio] };
  const before = structuredClone(project);
  const r = inspectMusic(project);
  assert.deepEqual(r.audioTracks, [{ index: 1, track: audio }]);
  assert.equal(r.videoAudioSettings, 1);
  assert.equal(r.musicStatus, 'no-evidence');
  assert.deepEqual(project, before);
});

test('unknown audio contents remain unclassified; inspect every track', () => {
  const r = inspectMusic({ tracks: [{ ...audio, clips: [{}] }, video, audio] });
  assert.equal(r.audioTracks.length, 2);
  assert.equal(r.musicStatus, 'unverified-candidates');
  assert.equal(r.writable, false);
});

test('nested audio filename on another track is a hint, not a music diagnosis', () => {
  const r = inspectMusic({ tracks: [{ type: 3, clips: [{ url: 'sample.WAV' }] }] });
  assert.deepEqual(r.candidates, [{ path: '$.tracks[0].clips[0].url' }]);
  assert.equal(r.musicStatus, 'unverified-candidates');
});

test('malformed containers do not return no-evidence', () => {
  for (const tracks of [null, [{}], [{ type: 2, clips: [null] }]]) assert.throws(() => inspectMusic({ tracks }));
});

test('only inspection of absolute project paths is allowed', async () => {
  const file = resolve('sample.insproj');
  assert.equal(musicSchema.parse({ file }).action, 'inspect');
  for (const args of [{ file, action: 'write' }, { file, output: file }, { file: 'sample.insproj' }, { file: file + '.bak' }]) {
    await assert.rejects(nativeMusic(args), { name: 'ZodError' });
  }
});

// Reduced from MCPReelV3_Kopieren / withMusic. Video stub, real silent PCM fixture.
function pcm(samples = 1323000) {
  const b = Buffer.alloc(44 + samples * 2);
  b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(44100, 24); b.writeUInt32LE(88200, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(samples * 2, 40);
  return b;
}
async function fixture(t) {
  const root = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'music-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'input');
  await mkdir(dir);
  await mkdir(join(root, 'Download', 'imported_audio'), { recursive: true });
  const args = { source: join(dir, 'source.insproj'), donor: join(dir, 'donor.insproj'), output: join(root, 'Draft') };
  const resourceId = 'imported_1797192010781_17329c36-d038-4d59-b368-f9c4ee32050b';
  const url = join(root, 'video.mp4').replaceAll('\\', '/');
  const clip = { type: 2, online: false, id: 'ac92f456-6aea-489a-b21b-b5687a1eeba2', name: 'Kuestenlicht.mp3',
    resourceId, url: `${root.replaceAll('\\', '/')}/Download/imported_audio/${resourceId}.wav`, fps: 30,
    sourceFrames: 900, source_total_frames: 900, startFrame: 0, leftTrim: 0, rightTrim: 0,
    source_left_trim: 0, source_right_trim: 0, roughTrimmed: false, has_set_play_rate_manually: false,
    play_rate_track: {}, audio_setting: { audioDetached: false, currentVolume: 100 } };
  await writeFile(clip.url, pcm());
  await writeFile(url, 'stub');
  const source = { projectPath: dir, name: 'input', id: '8F7ED076-38FF-4766-8D5C-E251215FF8F3',
    frames: 900, fps: 30, markTrimIn: 0, markTrimEnd: 900, tracks: [audio, { type: 0, clips: [{
      url, id: '95AC50EA-10A2-483D-81A1-F528274DB488', startFrame: 0, source_total_frames: 900,
      sourceFrames: 900, source_left_trim: 0, source_right_trim: 0,
      has_set_play_rate_manually: false, play_rate_track: {},
      leftTrim: 0, rightTrim: 0, fps: 30, deep_track: { save_path: 'old' } }] }] };
  const donor = structuredClone(source);
  donor.tracks[0].clips.push(clip);
  const album = JSON.stringify({ media_card_snapshots: { [url]: { uuid: url } }, tab_media_uuids: [url],
    album_tree: { nodes: [{ media_card_uuid: url, node_uuid: 'node' }], root_uuids: ['node'] } });
  await writeFile(join(dir, 'project_album_info.data'), album);
  await writeFile(args.source, JSON.stringify(source));
  await writeFile(args.donor, JSON.stringify(donor));
  return { args, source, donor, clip, album };
}

async function libraryFixture(t) {
  const sample = await fixture(t);
  const old = process.env.INSTA360_STUDIO_MEDIA;
  t.after(() => {
    if (old === undefined) delete process.env.INSTA360_STUDIO_MEDIA;
    else process.env.INSTA360_STUDIO_MEDIA = old;
  });
  const root = resolve(sample.args.output, '..');
  process.env.INSTA360_STUDIO_MEDIA = root;
  const dir = join(root, 'Download');
  for (const path of ['info','audio/123/456','template/789/music']) await mkdir(join(dir, path), { recursive: true });
  const localUrl = join(dir,'audio/123/456/123.mp3');
  await writeFile(localUrl, 'presence only');
  await writeFile(join(dir,'template/789/music/bgm.mp3'), 'presence only');
  await writeFile(join(dir,'info/persistent_music.json'), JSON.stringify([
    {musicId:'123',musicName:'Installed',localUrl}, {musicId:'99',musicName:'Unavailable',localUrl:'https://example.invalid'}]));
  return { ...sample, dir };
}

async function mixFixture(t) {
  const {args,source,donor,clip}=await libraryFixture(t);
  Object.assign(clip.audio_setting,{currentFadeIn:0,currentFadeOut:45,maxFadeIn:300,maxFadeOut:300,supportAudio:false});
  const track=source.tracks[1], c=track.clips[0];
  Object.assign(track,{locked:false,audible:true});
  Object.assign(c,{type:1,audio_setting:{...clip.audio_setting,supportAudio:true,currentVolume:36}});
  await writeFile(args.source,JSON.stringify(source));
  await writeFile(args.donor,JSON.stringify(donor));
  const {selection}=(await musicLibrary()).entries[0];
  return {args:{...args,selection},source,donor,clip,videoEdit:{id:c.id,settings:{volume:0,fadeOut:0}}};
}

test('mix preserves omitted values and writes explicit zeros only to the copy', async t => {
  const {args,source,donor,videoEdit}=await mixFixture(t);
  const result=await createMusicDraft({...args,mix:{music:{volume:36,fadeIn:30},video:[videoEdit]}});
  const saved=JSON.parse(await readFile(result.file));
  assert.deepEqual(result.edits.map(e=>e.after),[{volume:36,fadeIn:30,fadeOut:45},{volume:0,fadeIn:0,fadeOut:0}]);
  assert.equal(saved.tracks[0].clips[0].audio_setting.currentFadeOut,45);
  assert.equal(saved.tracks[1].clips[0].audio_setting.currentVolume,0);
  assert.deepEqual(JSON.parse(await readFile(args.source)),source);
  assert.deepEqual(JSON.parse(await readFile(args.donor)),donor);
});

test('refuse unknown controls, missing selection and ambiguous targets before creating a copy',async t=>{
  const {args,videoEdit,clip}=await mixFixture(t);
  await assert.rejects(createMusicDraft({...args,selection:undefined,mix:{music:{volume:1}}}),/selection/);
  for(const mix of [{},{music:{}},{music:{volume:101}},{music:{volume:'15'}},{music:{fadeIn:0.5}},
    {music:{fadeOut:-1}},{music:{fadeOut:301}},{music:{gain:5}},{video:[]},{video:[videoEdit,videoEdit]},
    {music:{fadeIn:30},video:[{...videoEdit,id:clip.id}]}]) await assert.rejects(createMusicDraft({...args,mix}));
  await assert.rejects(access(args.output),{code:'ENOENT'});
});

test('reject missing limits, overlapping fades, detached audio and locked or muted tracks',async t=>{
  const {args,source,videoEdit}=await mixFixture(t);
  for(const patch of [{maxFadeIn:undefined},{audioDetached:true},{supportAudio:false},{currentVolume:null},
    {currentFadeOut:500,maxFadeOut:500,maxFadeIn:500}]) {
    const p=structuredClone(source);
    Object.assign(p.tracks[1].clips[0].audio_setting,patch);
    await writeFile(args.source,JSON.stringify(p));
    await assert.rejects(createMusicDraft({...args,mix:{video:[{id:videoEdit.id,settings:{fadeIn:patch.currentFadeOut?401:3}}]}}),/audio/);
  }
  for(const patch of [{locked:true},{audible:false}]) {
    const p=structuredClone(source); Object.assign(p.tracks[1],patch);
    await writeFile(args.source,JSON.stringify(p));
    await assert.rejects(createMusicDraft({...args,mix:{video:[videoEdit]}}),/video track/);
  }
  await assert.rejects(access(args.output),{code:'ENOENT'});
});

test('only a verified import yields a selection; MP3 listings never authorize edits', async t => {
  const { args, clip } = await libraryFixture(t);
  const { entries, issues } = await musicLibrary({ donor: args.donor });
  assert.deepEqual(issues, []);
  assert.deepEqual(entries.map(e=>e.kind), ['imported','catalog','template']);
  assert.equal(entries[1].name, 'Installed');
  assert.deepEqual(entries.slice(1).map(e=>e.selection), [null,null]);
  const { selection, donorName, pcm } = entries[0];
  assert.equal(donorName, clip.name);
  assert.equal(pcm.samples, 1323000);
  assert.equal((await createMusicDraft({...args, selection})).selectionVerified, true);
});

test('reject stale bytes, wrong ID, path injection and malformed WAV before writing', async t => {
  const { args, clip } = await libraryFixture(t);
  const {selection} = (await musicLibrary()).entries[0];
  for (const resourceId of ['../foo', '123', 'autocut_bgm:789', selection.resourceId.replace('1797','1798')])
    await assert.rejects(createMusicDraft({...args, selection:{...selection,resourceId}}));
  const changed = pcm(); changed[44] = 1;
  await writeFile(clip.url, changed);
  await assert.rejects(createMusicDraft({...args,selection}), /selection changed/);
  await writeFile(clip.url, 'broken');
  const result = await musicLibrary();
  assert.equal(result.entries.some(e=>e.selection), false);
  assert.match(result.issues[0].reason, /PCM16/);
  await assert.rejects(access(args.output), {code:'ENOENT'});
});

test('isolated transfer retains video IDs, imported resource and byte-identical album', async t => {
  const { args, source, donor, clip, album } = await fixture(t);
  const result = await createMusicDraft(args);
  const saved = JSON.parse(await readFile(result.file));
  assert.notEqual(saved.id, source.id);
  assert.equal(result.file, join(args.output, saved.id + '.insproj'));
  assert.equal(saved.projectPath, args.output.replaceAll('\\', '/'));
  const music = saved.tracks[0].clips[0];
  assert.notEqual(music.id, clip.id);
  assert.deepEqual({ ...music, id: clip.id }, clip);
  const c = saved.tracks[1].clips[0];
  assert.equal(c.deep_track.save_path, `${saved.projectPath}/Draft/${source.tracks[1].clips[0].id}`);
  assert.equal((await nativeMusic({ file: result.file })).musicStatus, 'imported-audio');
  assert.equal(await readFile(join(args.output, 'project_album_info.data'), 'utf8'), album);
  await assert.rejects(createMusicDraft(args), { code: 'EEXIST' });
  assert.equal(await readFile(args.source, 'utf8'), JSON.stringify(source));
  assert.equal(await readFile(args.donor, 'utf8'), JSON.stringify(donor));
});

test('reject mismatched, locked, trimmed, ambiguous or missing audio before creating output', async t => {
  const { args, donor, clip } = await fixture(t);
  assert.equal(musicDraftSchema.safeParse({ ...args, register: true }).success, false);
  await assert.rejects(createMusicDraft({ ...args, output: join(donor.projectPath, 'Draft') }), /isolated/);
  await assert.rejects(createMusicDraft({ ...args, source: args.donor }), /0 clips/);
  for (const change of [d => d.fps = 60, d => d.frames++, d => d.tracks[0].locked = true,
    d => d.tracks.push(audio), (d,c) => c.leftTrim++, (d,c) => c.resourceId = 'bad', (d,c) => c.online = true]) {
    const d = structuredClone(donor);
    change(d, d.tracks[0].clips[0]);
    await writeFile(args.donor, JSON.stringify(d));
    await assert.rejects(createMusicDraft(args), /fps|track|WAV/);
  }
  await writeFile(args.donor, JSON.stringify(donor));
  await writeFile(clip.url, 'broken');
  await assert.rejects(createMusicDraft(args), /WAV/);
  await rm(clip.url);
  await assert.rejects(createMusicDraft(args), { code: 'ENOENT' });
  await assert.rejects(access(args.output), { code: 'ENOENT' });
});

test('trimmed 2x then 1x: preserve rate, trims and exact WAV without retiming', async t => {
  const { args, source, clip } = await fixture(t);
  const clips = source.tracks[1].clips;
  const normal = structuredClone(clips[0]);
  Object.assign(clips[0], { sourceFrames: 657, source_total_frames: 1314,
    leftTrim: 16, rightTrim: 581, source_left_trim: 32, source_right_trim: 1162,
    has_set_play_rate_manually: true, play_rate_track: { play_rate_model_list: [{
      startTime: 0, endTime: 1314, minPlayRate: 2, maxPlayRate: 2, name: normal.id }] } });
  clips.push({ ...normal, id: '16a73165-92a1-4491-b7b1-38d9ebecdebc', startFrame: 60, leftTrim: 60, source_left_trim: 60 });
  await writeFile(args.source, JSON.stringify(source));
  const result = await createMusicDraft(args);
  const saved = JSON.parse(await readFile(result.file));
  const timing = ({ deep_track, ...rest }) => rest;
  assert.deepEqual(saved.tracks[1].clips.map(timing), clips.map(timing));
  assert.deepEqual({ ...saved.tracks[0].clips[0], id: clip.id }, clip);
  assert.equal(saved.frames, 900);
  assert.equal(result.studioVerified, false);
  assert.equal(result.registered, false);
});

test('unknown rates and inconsistent source trims cannot fall back to 1x', async t => {
  const { args, source } = await fixture(t);
  for (const patch of [{ source_left_trim: 1 }, { sourceFrames: 450 }, { play_rate_track: [] },
    { has_set_play_rate_manually: true }, { play_rate_track: { play_rate_model_list: [] } },
    { has_set_play_rate_manually: true, sourceFrames: 450, play_rate_track: { play_rate_model_list:
      [{ startTime: 0, endTime: 900, minPlayRate: 2, maxPlayRate: 3 }] } }]) {
    const data = structuredClone(source);
    Object.assign(data.tracks[1].clips[0], patch);
    await writeFile(args.source, JSON.stringify(data));
    await assert.rejects(createMusicDraft(args), /video timeline/);
    await assert.rejects(access(args.output), { code: 'ENOENT' });
  }
});

test('matching donor metadata cannot mask a wrong sample count or malformed PCM', async t => {
  const { args, clip } = await fixture(t);
  const bad = pcm(); bad.writeUInt32LE(0, 40);
  const invalid = pcm(); invalid.writeUInt16LE(3, 20);
  for (const bytes of [pcm(1322999), pcm(1323001), bad, invalid]) {
    await writeFile(clip.url, bytes);
    await assert.rejects(createMusicDraft(args), /WAV/);
    await assert.rejects(access(args.output), { code: 'ENOENT' });
  }
});
