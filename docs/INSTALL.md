# Set up Insta Studio MCP Pro on Windows 11

Independent community project by CaptRauti. Not affiliated with or supported by Insta360. The Mac blueprint is not a Windows replacement.

## Let your agent do the setup

Use an assistant **on the PC where you edit**, with permission to run local commands and configure its MCP client. A chat with no access to your computer can only guide you. Install Insta360 Studio separately and open it once. Then paste **one** of these prompts into the agent, not PowerShell.

### English

```text
Install Insta Studio MCP Pro from CaptRauti/InstaStudioMCPPro on this Windows PC. Follow https://github.com/CaptRauti/InstaStudioMCPPro/blob/main/docs/INSTALL.md and use the latest regular Windows release from that repository, not the development branch. Check prerequisites first. Ask before installing missing software or changing my MCP configuration. Preserve existing entries, back up my config locally, and never print secrets. Verify setup and studio_status. Do not edit projects, start an export or upload files. Tell me what passed and whether I need to restart my client.
```

### Deutsch

Installiere zuerst Insta360 Studio und öffne es einmal. Kopiere dann diesen Text in deinen lokalen Agenten, **nicht** in PowerShell:

```text
Richte Insta Studio MCP Pro von CaptRauti/InstaStudioMCPPro auf diesem Windows-PC ein. Nutze https://github.com/CaptRauti/InstaStudioMCPPro/blob/main/docs/INSTALL.md und das neueste reguläre Windows-Release dieses Repos, nicht den Entwicklungsstand. Prüfe zuerst die Voraussetzungen. Frage vor Softwareinstallationen oder Änderungen meiner MCP-Konfiguration. Sichere die Konfiguration lokal, behalte bestehende Einträge und zeige keine Zugangsdaten. Prüfe die Installation und studio_status. Ändere keine Projekte, starte keinen Export und lade nichts hoch. Erkläre mir auf Deutsch, was funktioniert und ob ich meinen Client neu starten muss.
```

## Checklist for agents and manual setup

1. Identify the MCP client and its supported local stdio configuration. If unclear, ask the user. On Windows check `node -v` (20+), `npm.cmd -v`, `python --version` (3), `ffmpeg -version`, `ffprobe -version` and `python -c "import numpy, cv2"`. Check the environment visible to the client, not just a terminal. Ask before installing anything missing. If using a Python virtual environment, put its Scripts directory on the MCP process PATH too.
2. In [Releases](https://github.com/CaptRauti/InstaStudioMCPPro/releases), open the latest non-preview release → **Assets** → the named `InstaStudioMCPPro-<version>.zip`. Check the SHA-256 against the GitHub asset digest if available (`Get-FileHash .\InstaStudioMCPPro-2.1.0.zip` for v2.1.0). Stop on mismatch. Extract into a fresh user-writable folder. Never install over an existing directory.
3. In the folder containing `setup.ps1`, review the script and run the following in PowerShell. Run the first command only for missing Python packages, with approval. Do not change machine-wide security policy.

```powershell
python -m pip install numpy opencv-python
.\setup.ps1
npm.cmd run doctor
node tests/mcp-call.mjs studio_status '{}'
```

4. `setup.ps1` verifies the file manifest, installs Node dependencies and runs diagnostics. If dependencies are already installed, fix the failed check and run `npm.cmd run doctor` instead of repeating setup. Missing optional movie templates are not a basic install failure. A missing project directory may require initial Studio setup. `guiRunning: false` alone means Studio is closed; `studioExeExists: false` needs investigation. Do not restart Studio without approval.
5. With permission, back up the client configuration locally and **merge only** a new stdio server named `studio`. Do not replace existing entries. If `studio` is already taken, ask first. Command: the absolute path from `(Get-Command node.exe).Source`. Single argument: the absolute path from `(Resolve-Path .\src\server.mjs).Path`. Use the client's own configuration format. Keep quiet mode enabled.
6. Reload the client with permission, or ask the user to do it. In a new chat ask: **“Call studio_status and report whether Studio is installed. Do not change anything.”** A successful terminal probe alone does not verify client integration. Report client connection as pending if not tested.

**Undo:** Remove only the new server entry, then reload the client. Keep project files and any pre-existing software intact. Never post raw diagnostics, configuration, tokens, private paths or footage in an issue.

## Versions

Since 2.1, run `.\setup.ps1 -CheckOnly` in the extracted folder before installation to check the manifest and prerequisites without installing packages. After connecting the client, call `studio_preflight` to distinguish basic readiness from optional movie resources. For a strict automatic-movie check run `npm.cmd run doctor -- --movie`. Never install or download a model without the user's approval.

The 2.0.0 ZIP does not support `-CheckOnly` or `studio_preflight`. It also lacks the limited camera and log diagnostics introduced in 2.1.
