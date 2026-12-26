# Insta Studio MCP Pro

> **Nepriklausomas CaptRauti projektas. Insta360 su juo nesusijusi ir neteikia pagalbos.**

[English](../../README.md) · [Deutsch](../../docs/readme/README.de.md) · [Français](../../docs/readme/README.fr.md) · [Español](../../docs/readme/README.es.md) · [Italiano](../../docs/readme/README.it.md) · [Português](../../docs/readme/README.pt.md) · [Nederlands](../../docs/readme/README.nl.md) · [Polski](../../docs/readme/README.pl.md) · [Čeština](../../docs/readme/README.cs.md) · [Slovenčina](../../docs/readme/README.sk.md) · [Slovenščina](../../docs/readme/README.sl.md) · [Hrvatski](../../docs/readme/README.hr.md) · [Română](../../docs/readme/README.ro.md) · [Български](../../docs/readme/README.bg.md) · [Ελληνικά](../../docs/readme/README.el.md) · [Magyar](../../docs/readme/README.hu.md) · [Dansk](../../docs/readme/README.da.md) · [Svenska](../../docs/readme/README.sv.md) · [Suomi](../../docs/readme/README.fi.md) · [Eesti](../../docs/readme/README.et.md) · [Latviešu](../../docs/readme/README.lv.md) · [Lietuvių](../../docs/readme/README.lt.md) · [Gaeilge](../../docs/readme/README.ga.md) · [Malti](../../docs/readme/README.mt.md)

**Su MCP pagalbininku planuokite įprastų ir 360° vaizdo įrašų montažą, keiskite kadravimą ir tikrinkite eksportą.**

[MIT](../../LICENSE) · Windows 11 · stdio

**[AI agent setup · English / Deutsch](../INSTALL.md)**

> Išskleiskite naujame aplanke. Naudokite kopijas ir prieš keisdami projekto failus uždarykite Studio.

### Windows · PowerShell

Insta360 Studio + Node.js 20+ (npm) + FFmpeg / ffprobe + Python 3

```powershell
python -m pip install numpy opencv-python
.\setup.ps1
npm run doctor
```

MCP → `node C:/Tools/InstaStudioMCPPro/src/server.mjs` → `studio_status`

[Nuostatos ir pavyzdžiai → English](../../README.md#connect-your-client)
