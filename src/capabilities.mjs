import { WRITABLE, NOT_WRITABLE } from './insprj-write.mjs';

// Routes describe the server, not the current selection or a successful render.
const routes = [
  ['stabilization', 'media_profile', 'Direction lock on isolated copies only'],
  ['stitching', 'media_profile', 'AI or optical flow on isolated copies only; render not verified'],
  ['preferences', 'prefs', 'Settings file, not live dialog state'],
  ['camera', 'camera_caps', 'First stream and optional operator profile only'],
  ['timeline', 'project_read clip_trim track_transitions', 'Saved project, not unsaved timeline edits'],
  ['framing', 'clip_keyframes clip_keyframe_add', 'View nodes, not native Auto Frame'],
  ['deepTrack', 'deeptrack_read deeptrack_bake', 'Saved entries and offline 50 fps type-1 key extraction; no native start or stop'],
  ['autoFrame', '', 'No dedicated native analysis route'],
  ['autoEdit', 'native_auto_edit', 'Does not establish availability of Auto Frame'],
  ['speed', 'native_speed', 'Project route only; media speed writes blocked'],
  ['effects', 'effect_library clip_filter_set', 'Catalog entries may not be installed'],
  ['audio', 'native_music media_write', 'Check support flags before changing a sidecar'],
  ['telemetry', 'capabilities effect_library media_read media_write', 'GPX timing, speed/elevation estimates and dashboard resources do not prove GPS import'],
  ['color', 'ilog_detect lut_preview', 'Bit depth alone cannot identify I-Log'],
  ['export', 'ui_export_settings ui_export verify_export', 'Verify the output, not just the dialog'],
  ['queue', 'export_queue', 'Queue status does not prove a completed file'],
];

export function featureMatrix(names) {
  return routes.map(([feature, keys, limit]) => {
    const tools = keys.split(' ').filter(Boolean).map(key => `studio_${key}`);
    return { feature, tools, registered: tools.length > 0 && tools.every(key => names.has(key)), limit };
  });
}

export function sessionSnapshot(state) {
  const { window, dialogCheck, player, toolbarExport } = state;
  return {
    quiet: window.quiet, minimized: window.iconic, foreground: window.foreground,
    exportDialog: dialogCheck === 'labels' && state.dialogOpen ? 'confirmed' : 'unconfirmed',
    dialogCheck, toolbarDetected: !!toolbarExport, playerLikelyEmpty: player?.likelyEmpty ?? null,
    projectIdentityVerified: false,
  };
}

function entries(project) {
  if (!Array.isArray(project?.tracks)) throw Error('Expected a saved timeline with tracks');
  return project.tracks.flatMap((track, trackIndex) => (track.clips ?? []).map((clip, clipIndex) => ({
    trackIndex, clipIndex, clip, list: clip.deep_track?.deep_track_list,
  })));
}

export function tracking(project, offset = 0, limit = 50) {
  const all = entries(project);
  return { total: all.length, offset, next: offset + limit < all.length ? offset + limit : null,
    clips: all.slice(offset, offset + limit).map(({ trackIndex, clipIndex, clip, list }) => ({
      trackIndex, clipIndex, id: clip.id, savedEntries: Array.isArray(list) ? list.length : null,
      autoCutEntries: Array.isArray(list) ? list.filter(item => item?.auto_cut === true).length : null,
      // These are raw saved units, not seconds or proof of manual tracking.
      segments: Array.isArray(list) ? list.slice(0, 20).map(item => Object.fromEntries(
        ['auto_cut', 'fake', 'type', 'startTime', 'endTime', 'timeline_fps', 'fov', 'distance',
          'yaw_offset', 'pitch_offset', 'roll_offset'].filter(key =>
          Number.isFinite(item?.[key]) || typeof item?.[key] === 'boolean').map(key => [key, item[key]]),
      )) : null,
      truncated: Array.isArray(list) && list.length > 20,
    })), liveProgress: null };
}

export function signalEvidence(clip) {
  const a = clip.audio_setting, d = clip.dashboard_setting;
  const flag = (support, enabled) => support === false ? 'unsupported' :
    support !== true || typeof enabled !== 'boolean' ? 'unknown' : enabled ? 'enabled' : 'disabled';
  const delay = a?.currentTracksDelay;
  const present = s => typeof s === 'string' && s.trim().length > 0;
  return {
    mixing: flag(a?.supportMixing, a?.enableMixing),
    denoise: flag(a?.supportDenoise, a?.enableDenoise),
    tracksDelayRaw: Number.isFinite(delay) && delay !== -2147483648 ? delay : null,
    dashboard: flag(d?.supportDashboard, d?.enableDashboard),
    dashboardConfigured: !d ? null : present(d.dashboardDataId) || present(d.dashboardStyle) ||
      (present(d.dashboardSourceType) && d.dashboardSourceType !== 'TypeNoneData'),
  };
}

export function projectEvidence(project) {
  const all = entries(project);
  const count = match => all.filter(({ clip, list }) => match(clip, list)).length;
  return {
    tracks: project.tracks.length, clips: all.length,
    transitions: project.tracks.reduce((n, track) => n + (track.transitions?.length ?? 0), 0),
    trackingLists: count((c, list) => Array.isArray(list)),
    withTrackingEntries: count((c, list) => Array.isArray(list) && list.length > 0),
    withAutoCutEntries: count((c, list) => Array.isArray(list) && list.some(item => item?.auto_cut === true)),
    withViewKeys: count(c => c.key_frame_track?.node_list?.some(n => n.node_type === 0)),
    withFilterId: count(c => c.effect_filter?.externfilterId),
    withAudioSupport: count(c => c.audio_setting?.supportAudio === true),
    withDenoiseSupport: count(c => c.audio_setting?.supportDenoise === true),
    withDashboardSupport: count(c => c.dashboard_setting?.supportDashboard === true),
    withDashboardConfig: count(c => signalEvidence(c).dashboardConfigured),
    withDenoiseEnabled: count(c => signalEvidence(c).denoise === 'enabled'),
    withMixingEnabled: count(c => signalEvidence(c).mixing === 'enabled'),
    withExplicitTracksDelay: count(c => signalEvidence(c).tracksDelayRaw !== null),
  };
}

export function capabilities(names) {
  return { registeredTools: names.size, routes: featureMatrix(names),
    sidecar: { allowedFields: WRITABLE, blocked: NOT_WRITABLE },
    scope: 'Registration and saved metadata only. Media eligibility and output are not verified.' };
}
