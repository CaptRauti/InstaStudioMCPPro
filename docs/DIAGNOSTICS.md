# Insta Studio MCP Pro 2.1 · Setup and export checks

Use a new folder for updates. Keep your previous version until the new client connection has been tested. Restart your MCP client after changing the command path or environment.

## Check the environment first

Call `studio_preflight` with `{}`. `ok` covers Windows, Node, Studio detection, FFmpeg, ffprobe and Python with OpenCV and NumPy. The separate `movieDefaults` flag requires unique template candidates, no unreadable projects and a loadable model pair. Neither flag is proof of a successful render. The scan reads local project files and reports counts, not private paths. Only use trusted models. Set `templateRoot` and `modelDir` to absolute local folders to narrow discovery. No candidate is chosen when several match.

## Video export

The gRPC video types 9 and 10 (including the default) return `VIDEO_REQUIRES_UI` without starting a job. No silent GUI fallback. Confirm the right editor project first. Use a fresh output folder, inspect `studio_ui_export` with `stage: dialog` before a real run, and close the preview dialog before starting a separate full run. Full UI exports now verify settings and sample frame coverage by default. `verify:false` opts out and only checks file stability. If the dialog cannot be read, check language and visibility. Do not retry a timeout until you have checked the queue. Failed pipeline exports leave Studio open for inspection.

Call `studio_verify_export` separately for a trusted completed file. Example: `{"file":"C:/Exports/film.mp4","width":1920,"height":1080,"fps":30,"duration":60,"frames":1800,"requireAudio":true}`. Supply your actual expectations: duration tolerance is one frame and fps tolerance is 0.02. Decode checks the first non-cover video and first audio stream if present. `decodedFrames` counts decoded frames; `media.frames` is an estimate. `decode:false` is metadata-only unless frames are requested. Default decode timeout is 15 minutes; increase `timeoutMs` and the client timeout for long films. A successful decode alone cannot establish intended length, audio sync, perceived quality or source identity. Color transfer and Dolby Vision configuration are stream metadata only, not a certification of HDR rendering.

| Result | Next step |
| --- | --- |
| NO_OUTPUT / OUTPUT_TOO_SMALL / OUTPUT_UNSTABLE | Inspect the actual folder, queue and available disk space. |
| EXPORTER_CRASH / EXPORT_UNREADABLE | Keep the partial file. Check Studio history and ffprobe before retrying. |
| SETTINGS_MISMATCH / COVERAGE_FAILED | Compare actual settings and inspect sampled frames. |
| OUTPUT_CHANGED / AMBIGUOUS_OUTPUT / OUTPUT_DISAPPEARED | Stop competing writes and use an isolated destination. |
| OUTPUT_MISMATCH / DECODE_FAILED | Review failed expectations or damaged media. No file is replaced. |

## Public diagnostics

The following tools replace the unavailable placeholders in v2.0.0.

## Camera and stream information

Call `studio_camera_caps` with `{"file":"C:/Media/example.mp4"}` for first-video-stream dimensions, frame rate, duration and frame count estimates via ffprobe. Use a trusted local file. These measurements do not identify a camera, prove playback compatibility or imply supported fields of view.

For angle checks, set the server environment variable `INSTA360_CAMERA_PROFILE` to a local UTF-8 JSON file containing your own measured rules. No manufacturer database is shipped. Example for a **fictional** camera, not a recommended setting:

```json
[{"camera":"Test","mode":"Flat","videoPhoto":"Video","fov":"Example","aspect":"16:9","min":20,"max":90}]
```

Use `Video` or `Photo`, inclusive degree bounds from 0 to 360, at most 5,000 rows and 1 MiB. Call with `{}` to list profile cameras, or `{"camera":"Test","aspect":"16:9","angle":90}` to check a value. Narrow with `fov`, `videoPhoto` and `mode`. The first 60 rules are shown; validation uses all matches. `valid: null` means unknown or ambiguous, never approval. A measured profile is not a guarantee that another Studio version accepts a setting.

## Log inventory and explanation

- `studio_logs` with `{}` lists area status, top-level log counts and timestamped session folder counts. Missing and unreadable are distinct from empty.
- `{"action":"sessions","area":"studio","limit":5}` returns session start markers without paths or process IDs. These are folder timestamps, not verified session durations.
- `{"action":"explain","text":"[bad_frame]"}` classifies an **already redacted** plain-text excerpt (up to 32,768 characters). No original lines are returned. The client or its model provider may still see what you submit. Never paste secrets or private paths. No matches does not prove a healthy session.

The tool does not read log bodies from disk, decrypt files, or provide unrestricted file search. Full log analysis and vendor camera tables are not included.
