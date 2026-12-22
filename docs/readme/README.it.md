# Insta360 Studio MCP Pro

[English](../../README.md) · [Deutsch](../../docs/readme/README.de.md) · [Français](../../docs/readme/README.fr.md) · [Español](../../docs/readme/README.es.md) · [Italiano](../../docs/readme/README.it.md) · [Português](../../docs/readme/README.pt.md) · [Nederlands](../../docs/readme/README.nl.md) · [Polski](../../docs/readme/README.pl.md) · [Čeština](../../docs/readme/README.cs.md) · [Slovenčina](../../docs/readme/README.sk.md) · [Slovenščina](../../docs/readme/README.sl.md) · [Hrvatski](../../docs/readme/README.hr.md) · [Română](../../docs/readme/README.ro.md) · [Български](../../docs/readme/README.bg.md) · [Ελληνικά](../../docs/readme/README.el.md) · [Magyar](../../docs/readme/README.hu.md) · [Dansk](../../docs/readme/README.da.md) · [Svenska](../../docs/readme/README.sv.md) · [Suomi](../../docs/readme/README.fi.md) · [Eesti](../../docs/readme/README.et.md) · [Latviešu](../../docs/readme/README.lv.md) · [Lietuvių](../../docs/readme/README.lt.md) · [Gaeilge](../../docs/readme/README.ga.md) · [Malti](../../docs/readme/README.mt.md)

**Pianifica il montaggio di video tradizionali e a 360°, regola le inquadrature e verifica le esportazioni con il tuo assistente MCP.**

[**Scarica ZIP · 2.0.0-beta.30**](https://github.com/CaptRauti/Insta360StudioMCP/releases/tag/v2.0.0-beta.30) · [MIT](../../LICENSE) · Windows 11 · stdio

> Estrai in una nuova cartella. Lavora su copie e chiudi Studio prima delle modifiche offline.

### Windows · PowerShell

Insta360 Studio + Node.js 20+ (npm) + FFmpeg / ffprobe + Python 3

```powershell
python -m pip install numpy opencv-python
.\setup.ps1
npm run doctor
```

MCP → `node C:/Tools/Insta360StudioMCP/src/server.mjs` → `studio_status`

[Configurazione ed esempi → English](../../README.md#connect-your-client)
