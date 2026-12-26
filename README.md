# Insta Studio MCP Pro

> **Independent project by CaptRauti. Not affiliated with, endorsed by or supported by Insta360.**

[English](README.md) · [Deutsch](docs/readme/README.de.md) · [Français](docs/readme/README.fr.md) · [Español](docs/readme/README.es.md) · [Italiano](docs/readme/README.it.md) · [Português](docs/readme/README.pt.md) · [Nederlands](docs/readme/README.nl.md) · [Polski](docs/readme/README.pl.md) · [Čeština](docs/readme/README.cs.md) · [Slovenčina](docs/readme/README.sk.md) · [Slovenščina](docs/readme/README.sl.md) · [Hrvatski](docs/readme/README.hr.md) · [Română](docs/readme/README.ro.md) · [Български](docs/readme/README.bg.md) · [Ελληνικά](docs/readme/README.el.md) · [Magyar](docs/readme/README.hu.md) · [Dansk](docs/readme/README.da.md) · [Svenska](docs/readme/README.sv.md) · [Suomi](docs/readme/README.fi.md) · [Eesti](docs/readme/README.et.md) · [Latviešu](docs/readme/README.lv.md) · [Lietuvių](docs/readme/README.lt.md) · [Gaeilge](docs/readme/README.ga.md) · [Malti](docs/readme/README.mt.md)

**Turn 360° and flat footage into editable Insta360 Studio projects with your MCP assistant. Plan cuts, adjust framing and check exports on Windows.**

[MIT](LICENSE) · Windows 11 · stdio

Please use GitHub Issues for bug reports and feature requests.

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

**Mac developers:** [Download macOS Preview 1](https://github.com/CaptRauti/InstaStudioMCPPro/releases/tag/v2.2.0-macos-preview.1) · [Build and test](macos/README.md) · [Report feedback](https://github.com/CaptRauti/InstaStudioMCPPro/issues/new?template=macos-preview.yml). **Not tested on a real Mac.** This separate 12-tool preview is not the Windows release.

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

<details><summary>99 MCP tools · registry</summary>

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
- `studio_native_draft`
- `studio_native_feedback`
- `studio_native_framing`
- `studio_native_music`
- `studio_native_speed`
- `studio_native_speed_draft`
- `studio_portrait_draft`
- `studio_portrait_render`
- `studio_prefs`
- `studio_project_check`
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
- `studio_verify_export`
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
- `studio_ui_open_media`
- `studio_ui_scroll`
- `studio_ui_send_keys`
- `studio_ui_state`
- `studio_ui_wait_export`

</details>
