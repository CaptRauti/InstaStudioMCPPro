# Insta Studio MCP Pro

> **Eigenständiges Projekt von CaptRauti. Es besteht keine Verbindung zu Insta360. Insta360 bietet dafür keinen Support.**

[English](../../README.md) · [Deutsch](../../docs/readme/README.de.md) · [Français](../../docs/readme/README.fr.md) · [Español](../../docs/readme/README.es.md) · [Italiano](../../docs/readme/README.it.md) · [Português](../../docs/readme/README.pt.md) · [Nederlands](../../docs/readme/README.nl.md) · [Polski](../../docs/readme/README.pl.md) · [Čeština](../../docs/readme/README.cs.md) · [Slovenčina](../../docs/readme/README.sk.md) · [Slovenščina](../../docs/readme/README.sl.md) · [Hrvatski](../../docs/readme/README.hr.md) · [Română](../../docs/readme/README.ro.md) · [Български](../../docs/readme/README.bg.md) · [Ελληνικά](../../docs/readme/README.el.md) · [Magyar](../../docs/readme/README.hu.md) · [Dansk](../../docs/readme/README.da.md) · [Svenska](../../docs/readme/README.sv.md) · [Suomi](../../docs/readme/README.fi.md) · [Eesti](../../docs/readme/README.et.md) · [Latviešu](../../docs/readme/README.lv.md) · [Lietuvių](../../docs/readme/README.lt.md) · [Gaeilge](../../docs/readme/README.ga.md) · [Malti](../../docs/readme/README.mt.md)

**Vom 360°-Clip zum bearbeitbaren Projekt: Lass deinen MCP-Assistenten Szenen auswählen, Kamerafahrten planen und Exporte prüfen.**

[MIT](../../LICENSE) · Windows 11 · stdio

**Für Mac-Entwickler:** [macOS-Blueprint und Testanleitung](../../macos/README.md). Beiträge und Forks sind willkommen. Der Prototyp liest nur Daten und ist noch kein macOS-Release.

> In einen neuen Ordner entpacken. Nur Kopien bearbeiten. Studio vor direkten Projektänderungen schließen.

### Windows · PowerShell

Insta360 Studio + Node.js 20+ (npm) + FFmpeg / ffprobe + Python 3

```powershell
python -m pip install numpy opencv-python
.\setup.ps1
npm run doctor
```

MCP → `node C:/Tools/InstaStudioMCPPro/src/server.mjs` → `studio_status`

[Einrichtung, Beispiele und Grenzen → English](../../README.md#connect-your-client)
