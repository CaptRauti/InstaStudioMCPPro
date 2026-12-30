# Insta Studio MCP Pro 2.3.0 RC 1 — Windows and macOS

Choose the named ZIP for your platform, not the source archive. Verify its matching SHA-256 file. This is a pre-release. Independent project, not affiliated with or supported by Insta360.

## macOS Developer Preview (12 to 24 tools)

Inspect saved tracking and media settings, bake camera movement into editable keyframes, create temporary scratch variants and check GPX coverage. Seven color tools add I-Log metadata detection, LUT listing, preview, export, batch processing, frame analysis and approximate SDR matching. Provide local cubes explicitly; automatic Studio asset discovery is not verified.

Install Node.js 20+, Python 3.11+ with SQLite deserialize, FFmpeg and ffprobe. Extract the macOS ZIP, read README.txt and run `bash setup.command`. Use disposable copies only. The synthetic test does not run Studio. No manual Mac Studio validation, native Studio export, Windows dialog automation or live tracking on Mac. FFmpeg renders flat footage.

## Changes since Windows 2.3.0 Preview 1

- **Export dialog:** read the filename and folder at two magnifications. An unreadable folder no longer looks like a match just because the caller supplied it. With explicit `outDir`, the server checks the window, folder identity and unused output name before clicking. It also checks the resulting file rather than trusting a status code.
- **Camera motion:** read existing Deep Track data and convert it to editable keyframes. In scratch copies, adjust strength, restrict movement to a section or preserve the initial view.
- **Editing:** copy, replace or remove transitions and LUTs; carry filter intensity between clips; apply relative color changes and protect existing looks.
- **Inspection:** check media profiles, session state, tool availability and GPX timing coverage before editing. Review Direction Lock and stitching settings offline.

### Seven new tools (99 to 106)

`studio_capabilities`, `studio_feature_matrix`, `studio_session_state`, `studio_media_profile`, `studio_deeptrack_read`, `studio_deeptrack_bake`, `studio_scratch_fork`.

## Windows setup

Extract the Windows ZIP into a new directory, follow `docs/INSTALL.md` and restart the MCP server. Back up your Studio projects before editing. Select a short, existing local output folder in Studio. Call `studio_ui_export` with `stage: dialog` and the same `outDir`. Check that the source is `dialog`, the destination matches and the filename is unused before requesting `stage: full` with verification enabled. A shortened path is not reconstructed; choose a shorter folder instead.

## Evidence and limits

A German-language Studio 6.1.2 Windows test produced a 3840 × 2160 HEVC MP4 with AAC. Both streams decoded successfully. Studio wrote 41 video frames from a 40-frame source; exact frame preservation is not established. This was a short media export, not a full timeline acceptance test.

Reading tracking data does not start Deep Track or Auto Frame. Scratch edits are not proof of rendered effects. Direction Lock and stitching still need visual comparisons. I-Log color accuracy has not been validated against confirmed I-Log camera originals. Do not rely on automated detection alone for publication decisions.
