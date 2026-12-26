# Read-only diagnostics on main

These tools replace the unavailable placeholders in the Windows development build. They are **not included in v2.0.0**. Use a fresh checkout for development. Restart the MCP client after changing server code or environment.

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
