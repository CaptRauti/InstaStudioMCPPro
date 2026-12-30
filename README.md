# Insta Studio MCP Pro

> **Independent project by CaptRauti. Not affiliated with, endorsed by or supported by Insta360.**

[English](README.md) · [Deutsch](docs/readme/README.de.md) · [Français](docs/readme/README.fr.md) · [Español](docs/readme/README.es.md) · [Italiano](docs/readme/README.it.md) · [Português](docs/readme/README.pt.md) · [Nederlands](docs/readme/README.nl.md) · [Polski](docs/readme/README.pl.md) · [Čeština](docs/readme/README.cs.md) · [Slovenčina](docs/readme/README.sk.md) · [Slovenščina](docs/readme/README.sl.md) · [Hrvatski](docs/readme/README.hr.md) · [Română](docs/readme/README.ro.md) · [Български](docs/readme/README.bg.md) · [Ελληνικά](docs/readme/README.el.md) · [Magyar](docs/readme/README.hu.md) · [Dansk](docs/readme/README.da.md) · [Svenska](docs/readme/README.sv.md) · [Suomi](docs/readme/README.fi.md) · [Eesti](docs/readme/README.et.md) · [Latviešu](docs/readme/README.lv.md) · [Lietuvių](docs/readme/README.lt.md) · [Gaeilge](docs/readme/README.ga.md) · [Malti](docs/readme/README.mt.md)

**Turn 360° and flat footage into editable Insta360 Studio projects with your MCP assistant. Plan cuts, adjust framing and check exports on Windows.**

[MIT](LICENSE) · Windows 11 · stdio

Please use GitHub Issues for bug reports and feature requests.

**Windows 2.3.0 RC 1 — Export and editable camera motion.** [Release notes](docs/RELEASE-2.3.0-rc.1.md). For GUI exports, select a short, existing local folder in Studio and pass the same `outDir`. An abbreviated or unreadable path is not a match. The I-Log feature remains experimental.

**2.3.0 · I-Log developer preview (Windows)** — [LUT workflow and limits](#i-log-workflow). Tested with synthetic footage and locally installed Luna and X6 cubes, not validated against confirmed I-Log camera originals. [Creative Control](#220--creative-control) detection remains advisory: a synthetic test pattern triggered face alerts in 9 of 120 frames. Never use detection alone to approve publication.

**2.1.0 · Easy Setup & Reliability** — A native Windows export produced 27,001 frames at 3840 × 2160 with H.264 and AAC (900.03 seconds). Studio may temporarily stop responding while loading. Allow up to four minutes for library detection and configure a longer client timeout. A timeout does not establish a crash.

## Let your agent set it up

1. Install Insta360 Studio on Windows and open it once.
2. Paste the following into your **local AI agent**, not PowerShell. It needs access to your computer and MCP settings.
3. Review the changes. After reloading your client, ask: “Run `studio_status`. Is Studio installed?”

```text
Install Insta Studio MCP Pro from CaptRauti/InstaStudioMCPPro on this Windows PC. Follow https://github.com/CaptRauti/InstaStudioMCPPro/blob/main/docs/INSTALL.md and use the latest regular Windows release from that repository, not the development branch. Check prerequisites first. Ask before installing missing software or changing my MCP configuration. Preserve existing entries, back up my config locally, and never print secrets. Verify setup and studio_status. Do not edit projects, start an export or upload files. Tell me what passed and whether I need to restart my client.
```

[Manual setup and troubleshooting](docs/INSTALL.md) · [Diagnostics on main](docs/DIAGNOSTICS.md)

**[Windows and macOS 2.3.0 RC 1 downloads](https://github.com/CaptRauti/InstaStudioMCPPro/releases/tag/v2.3.0-rc.1)** · Windows: 106 tools. macOS Developer Preview: 24 tools including offline tracking, scratch edits, GPX and color. No native Studio export or manual Studio validation on macOS. [Mac setup](macos/README.md) · [Report feedback](https://github.com/CaptRauti/InstaStudioMCPPro/issues/new?template=macos-preview.yml).

Work on project copies. Close Studio before offline edits.


## From a folder of clips to a reviewable cut

Start with a question, not an export. Ask your MCP client to inspect a copy of your project, flag missing media and propose a shorter timeline. Review the selection before letting it write. The editor remains Insta360 Studio; the server connects it to your assistant over local stdio.

| Task | Try asking your assistant |
| --- | --- |
| Inspect | “Show me the clips that are missing or shorter than the timeline expects. Do not edit anything.” |
| Assemble | “Plan a travel cut. Keep the walks and night scenes. Give me the proposed shot order first.” |
| Reframe | “Show the 360° keyframes, then suggest a slower pan for this shot.” |
| Listen | “Find the beats in my music and propose cut points. Keep the original audio under dialogue.” |
| Verify | “Check this exported MP4 for black edges and borders. Report the sample count.” |

## Connect your client

After setup, use an absolute path. Adapt the enclosing configuration key to your client. Restart the client after updating the server.

```json
{"mcpServers":{"studio":{"command":"node","args":["C:/Tools/InstaStudioMCPPro/src/server.mjs"]}}}
```

Start with `studio_status`, then `studio_preflight` for missing dependencies and ambiguous movie resources. For a read-only check, pass `file` to `studio_frame_audit` for sampled borders or `studio_verify_export` for a full decode of the first video and audio streams. Increase your client timeout for long jobs. See [2.1 checks and examples](docs/DIAGNOSTICS.md).

## Before editing

- Back up projects and work in a new directory. Close Studio before offline timeline or project-list writes. For GUI export, open the correct project and keep its window available. UI automation is version- and language-sensitive; German Windows is the reference environment.
- Install Studio separately. Advanced workflows can require local models, downloaded resources and compatible media. None are included. Music rights remain with their owners.
- `studio_cut_memory` records explicit genre/style votes locally in `~/.studio-cut-memory`. No automatic uploads or model training. `export` returns aggregate rows after five votes per style. Review before sharing.
- Since 2.1, `studio_camera_caps` inspects streams and optional local rules; `studio_logs` lists metadata and classifies supplied excerpts. No vendor profiles or automatic log body access. `studio_export` rejects gRPC video types 9 and 10 before dispatch. Confirm the editor project before using `studio_ui_export` (verification now defaults to on).
- The server can change files and drive the desktop. Use a trusted client and review write permissions. Your assistant provider may process tool results remotely.

## Troubleshooting and contributions

Use a new folder for setup. If dependencies are already installed, run `npm run doctor` instead. For developers: `npm run check` and `npm test`. Report the Studio version, UI language, media type and a minimal reproduction in [Issues](https://github.com/CaptRauti/InstaStudioMCPPro/issues). Remove personal paths and never attach private footage or logs by default.

Independent MIT-licensed project. Not affiliated with or supported by Insta360. Built with Node.js, the Model Context Protocol SDK, FFmpeg and OpenCV.

## I-Log workflow

Use absolute local paths and FFmpeg with lut3d and 10-bit libx265. No LUTs are redistributed. This is offline processing, not a Studio AI switch. Use flat MP4/MOV only. For X6 INSV, first stitch and reframe without tone mapping or applying a LUT. If you cannot confirm that the result is still I-Log, stop.

1. `studio_ilog_detect` reads ordinary metadata from `file`, not proprietary camera flags. `studio_lut_list` scans Studio or a supplied `directory`. Auto needs explicit I-Log and model tags. Unknown is not Standard. Neither 10-bit nor BT.709 establishes the profile.
2. `studio_lut_preview` takes `file`, a new PNG `output` and `at` in seconds. Original left, processed right. For known I-Log use `mode: manual` with `camera: Luna` or `X6`. `mode: custom` accepts a trusted local `cube` targeting Rec.709. `matrix` overrides YUV decoding (`bt709` default unless tagged bt2020nc, or `bt2020`); this is not a gamut conversion.
3. `studio_lut_apply` uses the same controls without `at`. Choose a new MP4 `output` on a hard-link capable volume. HEVC 10-bit, first audio track as AAC if present. Bypass returns the source. `studio_lut_batch` processes up to 50 `jobs` sequentially; inspect each result. A comment blocks repeat conversion of our own outputs, not files graded elsewhere or stripped of metadata.
4. `studio_color_audit` samples one frame for RGB averages and near-clipping. `studio_color_match` uses a similar SDR `reference` scene and `referenceAt` for a bounded midtone adjustment to a new MP4. This is not calibration. Review visually.
5. Feed reviewed converted files into `studio_director_mode` before scoring. If any selected clip carries our conversion marker, the entire cut skips automatic balancing. Director exports retain their own codec settings. Conversion outputs contain the full clip and may include private audio.

## 2.2.0 · Creative Control

These independent tools work on local flat media, not Studio timelines. Use absolute paths and fresh output names. Inspect every result before sharing.

1. **Privacy**: `studio_privacy` takes `file`, `target` (`faces`, `people`, `both`) and `action` (`detect` or `pixelate` with `output`). Requires Python with opencv-python (set `INSTA360_PYTHON` if needed). The new MP4 is silent and constant-rate. HOG and Haar can miss people, especially in profile or behind objects. No age classification or automatic clearance.
2. **Audio**: `studio_dialogue` estimates speech intervals in `source` (up to ten minutes). `action: rights` hashes `music` and `evidence`. After explicit approval, use `action: mix` with both files, `source`, `output` and `confirmation` containing `confirmed: true`, `musicSha256` and `evidenceSha256`. This lowers music under likely speech and **keeps dialogue** in the stereo WAV. Hashes identify files; they do not prove licensing.
3. **Director**: `studio_director_mode` plans by default. Supply `ranges` with `file`, `in` and `out` in seconds, `review: clear` only after human inspection, plus `seconds` and `output`. `variant: story` uses supplied story roles or order, not semantic recognition. Add up to two `alternates` with their own `variant` and `output`. `render: true` creates muted-camera MP4s and checks decoding, duration, black and frozen frames. Soundtrack confirmation is a separate declaration, not a license lookup. Review failed outputs manually.

Audio and Director require FFmpeg/ffprobe. For full tests use an FFmpeg build with flite, Python with OpenCV and Matplotlib, and set `DIRECTOR_FIXTURE` to a ten-second moving MP4 with sound.

Read-only discovery: `studio_feature_matrix` lists selected routes and limits. `studio_capabilities` accepts an optional saved project (`path`) and an independent video (`file`); it does not assume they match the editor. `studio_session_state` reports window signals without screenshot paths. `studio_deeptrack_read` pages through saved clips, showing up to 20 raw segments each. Auto-cut entries do not prove manual tracking; missing lists are not empty lists.

`studio_media_profile` inspects saved JSON `.insprj` settings. Pass `file` and optional `index`. Changes to `directionLock` or `stitching` (`ai` / `optical`) are previews by default. An existing absolute scratch directory in `outputRoot` creates a new copy for a non-empty change. Never share copies: they retain private project data. `trackingScope` checks the local footage index for shared Deep Track storage; even a copy may still reference the original tracking directory. A path match is not proof of isolation. `autoFrame` checks the saved source frame count and rate against the 10-second threshold, not the timeline length. It does not establish mode eligibility. File verification does not mean Studio imported or rendered the settings.

`localizeEmptyTracking: true` with `outputRoot` redirects the offline copy's empty Deep Track save directory. It rejects saved tracking, cache references, unfamiliar records and multiple projects. Check `outputTrackingScope`: the Studio mapping may still be shared. This does not authorize starting tracking.

`studio_ui_open_media` with `libraryCheckOnly: true` checks card labels and shared mappings without launching, clicking or waiting. A unique caption is not load confirmation. This option takes precedence over wait options. A native hang detected at the wait deadline is reported as `unresponsive`; a helper exhausting the remaining budget is not proof of a hang.

**Offline dashboard and GPS checks** (Python 3 on PATH, standard library only):

- `studio_effect_library` with `dashboards: true` alone lists installed XML styles and web assets. Image groups, fonts and preview stems are matched case-insensitively without guessing aliases. Check `issues` for missing sources. Neither a cover nor a style record proves that Studio offers or renders it.
- `studio_capabilities` with an absolute video `file` and `gpx: {file, videoStart, offsetMs, maxGapMs}` measures temporal coverage, not visual synchronization. Use a local UTF-8 GPX track (up to 8 MiB) and explicit ISO start with zone, e.g. `2026-01-01T12:00:00+01:00`. Positive offset shifts points later (default 0 ms). Only intervals between increasing, timestamped points in the same segment within `maxGapMs` (default 5000) count. Overlaps count once. Use one activity per file. No coordinate output, FIT parsing, Studio import or setting changes.
  - Set `gpx.window: {fromMs: 1250, toMs: 4250}` to analyze only that source interval (exclusive end, default measured EOF, microsecond precision). Keep `videoStart` anchored to the original recording. `durationMs` and coverage/profile totals refer to the cut; `window.sourceDurationMs` retains the full length. Preview times and `window.missingPreview` (first 64 uncovered spans of `missingCount`) stay relative to source start. Point, segment and excluded gap counts describe the entire GPX. Overlaps are covered but not usable for motion. Invalid windows fail rather than clamp.
  - Add `profile:true` inside `gpx` for distance, time-weighted mean and peak interval speed (m/s), elevation range and raw ascent/descent (m). Estimates use horizontal great-circle distances (radius 6371 km), constant interval speed and linear height interpolation at clip edges. `ambiguousMs` counts overlapping time excluded from all motion statistics. `uniqueMs` includes stops. `elevationMs` requires two finite heights within ±1,000,000 m. Missing estimates are `null`; no smoothing or GPS noise correction. `preview` shows the first 64 usable intervals relative to video start; totals include all usable intervals.

For moving composition on a saved track, replace both static controls with `framing: [{frame:0,yaw:0,tilt:0,fov:90},{frame:99,yaw:12,tilt:-4,fov:65}]` for a 100-frame excerpt. Local frames include both endpoints. Yaw and tilt are offsets from the tracked view, FOV is absolute, all in degrees. Smoothstep is sampled before reduction; each requested point is retained. The linear error bound then includes FOV alongside pan and tilt. Pole crossings are refused.

`studio_deeptrack_bake` takes detached copies (`file`: absolute Media .insprj, `database`: absolute deeptrack.db) and produces a standalone editable view-track JSON fragment, not a project or a video. Python 3.11+ with SQLite deserialize. Only the measured single 50 fps, untrimmed type-1 segment with two matching boundary keys and duplicate frame zero is supported. First zero wins; exclusive end omitted. `step` (default 25 frames) bounds spacing; extra keys bound the linear shortest-arc pan/tilt error (`toleranceDegrees`, default 0.25). Optional `yawDegrees` and `fovDegrees` change framing. Studio interpolation and playback are not verified.

Optional `range: {sourceIn: 731, sourceOut: 1031, timelineStart: 4500}` selects tracked frames before simplification (50 fps, exclusive end, two or more frames). `time` starts at zero, `src_time` retains source frames and `mapping.keys` links each view to a timeline position. Timeline start defaults to zero. This does not insert keys into a project.

<details><summary>106 MCP tools · registry</summary>

- `studio_director_mode`
- `studio_dialogue`
- `studio_privacy`

- `studio_adaptive_camera`
- `studio_adaptive_framing`
- `studio_api_services`
- `studio_auto_director`
- `studio_auto_movie`
- `studio_auto_travel`
- `studio_camera_caps`
- `studio_clip_filter`
- `studio_clip_filter_set`
- `studio_clip_keyframe_add`
- `studio_clip_keyframe_remove`
- `studio_clip_keyframes`
- `studio_clip_repoint`
- `studio_clip_set_transform`
- `studio_clip_transform`
- `studio_clip_trim`
- `studio_cover_request`
- `studio_creative_director`
- `studio_cut_memory`
- `studio_dumps`
- `studio_effect_library`
- `studio_exact_export`
- `studio_export`
- `studio_export_cancel`
- `studio_export_heartbeat`
- `studio_export_queue`
- `studio_filters`
- `studio_frame_audit`
- `studio_highlights`
- `studio_install_info`
- `studio_list_projects`
- `studio_logs`
- `studio_media_read`
- `studio_media_write`
- `studio_mixed_cut`
- `studio_montage`
- `studio_montage_status`
- `studio_motion_cut`
- `studio_music_beats`
- `studio_music_draft`
- `studio_music_library`
- `studio_native_auto_edit`
- `studio_native_draft` — `uniqueNames: true` adds the draft folder's random suffix to Tour/Reel and their tracking paths. It does not isolate the Studio profile, media index, inherited asset references or export destination.
- `studio_native_feedback`
- `studio_native_framing`
- `studio_native_music`
- Offline manual colour in `studio_scratch_fork`: `batchGrade: {ids: [a,b], delta: {colorAdjustExposure: 7, colorAdjustContrast: -9}}` adds to each retained clip’s stored values. Alternatively `batchGrade: {ids: [a], from: b, fields: ['colorAdjustContrast']}` copies selected sliders from an enabled retained clip. Both enable manual colour on targets (including previously dormant values), leave LUTs alone and report old/new IDs and slider changes in `edits.batchGrade`. Use original unique IDs; no simultaneous `clips[].grade` on participants. Invalid limits or overflow reject the whole batch before destination creation. No rendered colour match implied.
- Copy a timeline LUT offline with `studio_scratch_fork` → `look: {ids: [target], from: donor, existing: 'replace'}`. Use distinct retained original clip IDs. Omit `existing` to protect existing looks. Each destination receives its own byte-checked copy of the donor payload, display name, filter ID and exact opacity without catalog lookup. Manual colour stays separate. Do not mix `from` with catalog fields or explicit LUT edits on donor or targets. `edits.look.from` identifies the original donor.
- Batch look in `studio_scratch_fork`: `look: {ids: [originalClipId, ...], id, version, opacity, existing: 'preserve'}`. Select unique retained IDs, irrespective of new order. Omit `existing` to reject any existing look; `preserve` skips protected clips, `replace` explicitly replaces their timeline filters. `edits.look` reports applied and preserved original IDs. Refuses all-skipped selections, overlapping `clips[].lut`, internal LUTs and non-neutral or unknown sidecar filters. This cannot detect colour baked into the source pixels.
- `studio_scratch_fork` colour looks: `clips[].lut` takes `{id, version, opacity}` from `studio_filters` (exact installed ID and version strings, integer opacity 0–100), `{opacity}` to retune, or `{clear:true}` to reset. Each retained timeline LUT gets a separate byte-checked `filters/<newClipId>.cube.binary` in the new workspace. No download, sidecar grading, or native rendering implied.
- `studio_scratch_fork` — pass `path` and `scratch: {root, output, sidecars}` as for the scratch audit. Makes a fresh, unregistered offline workspace (Hermes cache/scratch or system temp) with independent media, album, sidecars, tracking folders and empty exports. One unlocked, audible, normal-speed video track. If it already has transitions, specify `existingTransitions`: `preserve` keeps every original directed gap with fresh IDs and independent payloads (rejects lost adjacency or too-short trims), `replace` requires the entire new `transitions` list, `remove` clears all gaps. Only `replace` accepts a new list on such a track. Optional `clips: [{id, audio: {volume: 60, fadeIn: 4, fadeOut: 8}, directionLock: true}]` targets original clip IDs. Optional `media: [{url, directionLock: true, stitching: "optical"}]` targets Media sidecars separately by original URL. Fades are native integers, not seconds. Results are file readbacks, not live Studio settings. No private index is activated.
  - Optional `transitions: [{prevClip, nextClip, resourceId, frames: 14}]`: original IDs in final order, effects enabled, installed `studio_transitions` asset matching the ratio. Each gap once, 6–60 frames, no longer than either trimmed clip. Copies and checks the payload in scratch (16 MiB limit, no license files); returns new IDs and cut frame. No render verification.
  - Clip options also include `denoise: {enabled: true, type: 2}` (only listed native types) and `grade: {enabled: true, reset: true, values: {colorAdjustExposure: 5}}`. Reset zeroes the 13 manual sliders before applying values. Omit reset to preserve unmentioned settings. `grade: {enabled: false}` bypasses manual correction without losing the sliders. Other effects are untouched.
  - `clips[].motion: {mode:'camera-only',file:'C:/scratch/source.insprj',database:'C:/scratch/track.db',sourceIn:731}` transfers a saved Deep Track camera movement, **not** a tracked subject. Same detached 50 fps inputs as `studio_deeptrack_bake`. Replaces manual poses after trim (3–256 frames, stabilized 16:9 INSV, zero roll, empty tracking), inserting one key per missing frame on standard curves. By default `anchor:'donor'` copies the donor view. Set `anchor:'target-start'` inside `motion` to add the donor's pan/tilt changes to the first **post-trim** target key while holding that key's FOV and distance. This is an angular offset, not subject alignment. For a partial transfer use `anchor:'target-both',window:{start:10,end:30}` together: post-trim clip frames [10,30), with existing keys at 10 and 29. The 3–256 frame limit applies to the window. Both endpoint keys and all outside nodes stay intact. A smoothstep correction fits the donor pan/tilt to the exit pose; lens values ease between target endpoints. For `target-both` only, `strength` scales the donor's angular deviation from the direct smoothstep path: `0` follows that path, `0.25` retains one quarter, `1` (default) retains the full fitted movement. Lens interpolation and timing are independent of strength. Even at zero, valid donor data is required. Custom curves cannot be split. Rejects yaw seams (including skipped donor frames) and out-of-range poses rather than wrapping or clipping. Linear sampling at target fps starting at donor frame `sourceIn`; `edits.timeline[].transfer.mapping` distinguishes fractional donor frames, target source frames and timeline frames. No route, sweep or explicit boundary poses alongside motion. No native tracking or playback claim.
  - `clips[].route` sets absolute poses on stabilized 16:9 INSV clips instead of `yawSweep`. Example for a 60-frame clip: `[{frame:0,pan:0,tilt:0,fov:85,distance:0.6},{frame:49,pan:25,tilt:-90,fov:145,distance:1},{frame:59,pan:25,tilt:-90,fov:145,distance:1}]`. Use ordered existing key times after trimming, covering first through last frame. Angles in degrees; smoothstep sampled at intermediate keys. Optional `insertKeys:true` on the same clip creates missing waypoint keys, splitting only standard curves with constant roll and known endpoint fields. Unsplit curves retain their settings. `route.inserted` reports new local frame numbers. No automatic subject detection or render.
  - `order` is a permutation of all retained original video clip IDs with attached audio. `range: {start: 10, end: 70}` sets export markers in the resulting timeline (exclusive end), not destructive trims. Specify the new range explicitly when reordering a marked subset. `clips[].yawSweep: {from: -20, to: 35}` adds eased offsets in degrees to existing INSV pan keys on flat output. Requires three or more view keys covering the entire cut, no seam crossing. Keeps existing curves; exact playback between keys is not verified.
  - `keep: [id]` selects clips in original order before `order`, removing unused media, sidecars and album entries from the copy only. `passages: [{start: 0, end: 90, retainPercent: 45, fadeIn: 7, fadeOut: 9}]` scales each existing camera volume (rounded) across whole clips in the resulting timeline. Bounds are absolute frames, end exclusive, independent of markers. Only outer fades are set, inner fades cleared. No crossfade. Rejects overlap, partial clips and conflicting per-clip audio.
  - `clips[].trim: {start: 10, end: 50}` shortens the copied clip in its current local frames (end exclusive), before reordering and passage mixing. At least two frames must remain and existing fades must fit. Keyed clips require view keys at start and end−1. For missing endpoints only, supply `trim.boundaries` in order, e.g. `{start:4,end:50,boundaries:[{frame:4,pan:10,tilt:0,fov:85,distance:0.6}]}` if key 49 exists. Use pre-trim local frames and degrees, stabilized 16:9 INSV, standard curves with constant roll. No simultaneous route or yawSweep. Retained interior curves and absolute source times are preserved. `edits.cut.clips` reports resulting source intervals. Source files are never trimmed.
- `studio_native_speed`
- `studio_native_speed_draft`
- `studio_portrait_draft`
- `studio_portrait_render`
- `studio_prefs`
- `studio_project_check` — optional `scratch: {root, output, sidecars}` replaces normal preflight with a read-only check for a fresh offline video draft. Pass absolute paths and one single-clip Media sidecar per source. Checks referenced files, embedded JSON paths, empty tracking and output directories, and reports Studio index and preference evidence separately. After index lookup and around A/B comparisons the audit rechecks file identities, document digests and empty directories. `SCRATCH_CHANGED` discards stale evidence. `snapshotRechecked` describes a point-in-time check, not a lock, a sandbox, a live dialog check or permission to launch Studio.
  - For a cloned control, add `scratch.compare: {path, root, output, sidecars, sourceIndex, profile}` for the second draft. Use disjoint roots, fresh project/Media/clip identities, unique filenames matching clip labels, and unchanged track, keyframe and album node IDs. The zero-based album index selects one Media sidecar; `directionOn`, `directionOff`, `ai` or `optical` must change it. Compares normalized documents and media bytes (1 GiB combined limit). This does not test whether Studio applies a Media setting to a timeline.
- `studio_project_open`
- `studio_project_read`
- `studio_project_sources`
- `studio_render_feedback`
- `studio_render_job`
- `studio_rough_cut`
- `studio_scene_detect`
- `studio_sphere_cut`
- `studio_sphere_director`
- `studio_status`
- `studio_preflight`
- `studio_verify_export` — `maxAudioDeltaMs` optionally requires the first audio stream to start and end within the given tolerance of the first video stream. Missing stream timing fails this check. Positive deltas mean later audio. This compares timestamps, not perceptual sync.
- `studio_thumbnail_heartbeat`
- `studio_thumbnail_remove`
- `studio_thumbnail_request`
- `studio_timeline_plan`
- `studio_timeline_thumbnails`
- `studio_tour_preview`
- `studio_track_transition_add`
- `studio_track_transition_remove`
- `studio_track_transitions`
- `studio_transitions`
- `studio_travel_draft`
- `studio_ui_analyze_shot`
- `studio_ui_capture`
- `studio_ui_click`
- `studio_ui_click_text`
- `studio_ui_export`
- `studio_ui_export_set`
- `studio_ui_export_settings`
- `studio_ui_move`
- `studio_ui_ocr`
- `studio_ui_open_media` — default `launched` confirms only process creation (`loaded: null`). `waitForLoad: true` polls for up to `timeoutMs` (default 45000; `pollMs` 1000). `observeOnly: true` waits without launching. `redirected` means a different window PID was observed, not proof of delivery. Check `status`, `phases` and `last`: the library, a splash and a nonblank preview alone are not success. Confirmation requires two observations of the same window with a nonempty player, toolbar, timecode and exact absolute path in the header. Builds showing only short names may time out even when loaded. Never retry a blocked launch automatically.
- `studio_ui_scroll`
- `studio_ui_send_keys`
- `studio_ui_state`
- **Changing outputs:** `studio_verify_export` and the strict `studio_ui_wait_export` check return `OUTPUT_CHANGED` if the file identity, size or timestamps change during verification, even if FFmpeg fails. See `phase` and optional `priorCode` (under `verification` in the strict watcher). The standard GUI export watcher with verification also discards stale settings and frame coverage, returning `sizeBefore` and current `size` (null if unavailable). Recheck the settled file; do not launch another export.
- **Concurrent outputs:** Directory recovery returns `AMBIGUOUS_OUTPUT` if a second candidate appears during verification, even on a decoder error or mismatch. Retry with `file` to verify a known output independently.
- `studio_ui_wait_export` — pass `file` for an existing output. Directory mode only watches new or changed videos after the call begins and rejects ambiguous output. Requires stable metadata, at least 64 KiB and readable video. For trusted local files add `verify: {}` to decode the first video and optional first audio stream within the remaining timeout. Supply expectations such as `verify: {frames: 60, duration: 2, requireAudio: true}` to detect truncation. Without `verify`, this is not a decode. Both modes wait if a declared MP4 box extends beyond the file, returning `OUTPUT_TRUNCATED` with `truncation.box`, `offset` and `missingBytes` on timeout. `studio_verify_export` reports the same condition immediately. This checks up to 4096 top-level boxes starting with `ftyp`; open-ended boxes and cuts at box boundaries still need independent expectations. No export is started or retried.
- **Fragmented MP4:** A complete `moof` can be followed by a playable but unfinished stream. When detected, the GUI watcher and checks without a length target return `EXPECTED_LENGTH_REQUIRED`. Recover the same file with `studio_ui_wait_export` and `verify.frames` (exact decoded count) or `verify.duration` (seconds, tolerance one frame plus 1 ms). Use an independent timeline target, not the file's metadata. A pure shortfall waits for changes without repeatedly decoding identical bytes; `OUTPUT_SHORT` on timeout includes `expected` and `verification`. Other mismatches fail immediately. `studio_verify_export` takes `frames` / `duration` at the top level and never waits for growth.

</details>
