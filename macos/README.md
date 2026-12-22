# Insta Studio MCP Pro · macOS port blueprint

**Independent project by CaptRauti. Not affiliated with, endorsed by or supported by Insta360.**

This is a read-only developer prototype, not a macOS release. The first contribution we need is a test on a real Mac. No paid developer account, video upload or control of Studio is needed for this check. [Fork the repository](https://github.com/CaptRauti/InstaStudioMCPPro/fork) or [report results](https://github.com/CaptRauti/InstaStudioMCPPro/issues/new).

## Run from the repository root

Keep the entire checkout: the prototype reuses `src/keyframes.mjs`. The root package and PowerShell installer are Windows-only. Use Node.js 20+ and npm. No administrator access needed.

```sh
cd macos
node probe.mjs
npm ci --ignore-scripts
npm test
```

The first command after `cd` needs no npm dependencies. It reports the runtime and checks for `Contents/Info.plist` under candidate app bundles, not the identity or version of Studio. A missing marker does not prove Studio is absent. For a different location use `STUDIO_APP="/absolute/path/to/Studio.app" node probe.mjs`.

## First real-world test

1. In Studio, make a disposable timeline with two clips, one transition and two view keyframes. Save, close Studio and copy the timeline `.insproj` outside the library. Do not use the project index `pro.insproj` or a media `.insprj`.
2. Run `node probe.mjs "/absolute/path/to/copy.insproj"`. Compare the counts with the editor. All tracks count, including audio. A mismatch is useful evidence, not a reason to edit the file. The reader assumes the Windows timeline structure, not a verified Mac schema.
3. Open an issue titled **[macOS] First run — arm64 or x64**. Include macOS and Studio versions, chip, Node version, test results, marker and expected vs observed counts. Note if running under Rosetta. Review output first. Do not upload source files, paths, screenshots, logs or personal footage.

## Connect an MCP client

Replace both paths (`command -v node` gives the executable). Remove the second argument to expose only `blueprint_status`.

```json
{
  "mcpServers": {
    "studio-mac-preview": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/InstaStudioMCPPro/macos/server.mjs", "/absolute/path/to/copy.insproj"]
    }
  }
}
```

`blueprint_timeline_summary` returns only track, clip, transition and view-keyframe counts. The operator selects one snapshot at startup (16 MiB maximum); restart to refresh. Tool calls cannot select files. Neither tool starts Studio, opens linked media, changes projects, sends telemetry or automates the desktop. Client software may send results to its own provider.

## Where to contribute

| Work area | Entry point | Evidence needed before enabling |
| --- | --- | --- |
| App discovery | `inspect.mjs` → `status()` | Real installation on Apple Silicon; Intel separately. Keep manual overrides and distinguish denied access from absence. |
| Timeline reader | `summarize()` → shared `../src/keyframes.mjs` | Minimal synthetic regression fixture for each observed difference. Never commit real projects. |
| Project edits | Future isolated adapter, not the Windows entry point | Backup, closed-Studio check, edit a copy, reopen and save in Studio, compare the persisted result. |
| Studio services | Future Mac adapter | Verify service availability on Mac independently. Do not assume Windows process names or ports. |
| Export | Separate opt-in adapter | Test denied permissions and cancellation. Verify a fresh playable file, frame count and audio. No background input until target isolation is proven. |

Keep the registry explicit: do not import `../src/server.mjs` or expose unsupported tools. Run the tests from this directory. The stdio tests use synthetic data and do not establish native Studio compatibility. Submit small pull requests against `main` under the repository's [MIT license](../LICENSE). A Mac package should only be published after a real installation and project test.
