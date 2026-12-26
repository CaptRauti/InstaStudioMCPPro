# Insta Studio MCP Pro

> **Proyecto independiente de CaptRauti, sin afiliación ni soporte de Insta360.**

[English](../../README.md) · [Deutsch](../../docs/readme/README.de.md) · [Français](../../docs/readme/README.fr.md) · [Español](../../docs/readme/README.es.md) · [Italiano](../../docs/readme/README.it.md) · [Português](../../docs/readme/README.pt.md) · [Nederlands](../../docs/readme/README.nl.md) · [Polski](../../docs/readme/README.pl.md) · [Čeština](../../docs/readme/README.cs.md) · [Slovenčina](../../docs/readme/README.sk.md) · [Slovenščina](../../docs/readme/README.sl.md) · [Hrvatski](../../docs/readme/README.hr.md) · [Română](../../docs/readme/README.ro.md) · [Български](../../docs/readme/README.bg.md) · [Ελληνικά](../../docs/readme/README.el.md) · [Magyar](../../docs/readme/README.hu.md) · [Dansk](../../docs/readme/README.da.md) · [Svenska](../../docs/readme/README.sv.md) · [Suomi](../../docs/readme/README.fi.md) · [Eesti](../../docs/readme/README.et.md) · [Latviešu](../../docs/readme/README.lv.md) · [Lietuvių](../../docs/readme/README.lt.md) · [Gaeilge](../../docs/readme/README.ga.md) · [Malti](../../docs/readme/README.mt.md)

**Planifica el montaje de vídeos convencionales y de 360°, ajusta el encuadre y comprueba la exportación con tu asistente MCP.**

[MIT](../../LICENSE) · Windows 11 · stdio

**[AI agent setup · English / Deutsch](../INSTALL.md)**

> Extrae los archivos en una carpeta nueva. Usa copias y cierra Studio antes de editar el proyecto sin conexión.

### Windows · PowerShell

Insta360 Studio + Node.js 20+ (npm) + FFmpeg / ffprobe + Python 3

```powershell
python -m pip install numpy opencv-python
.\setup.ps1
npm run doctor
```

MCP → `node C:/Tools/InstaStudioMCPPro/src/server.mjs` → `studio_status`

[Configuración y ejemplos → English](../../README.md#connect-your-client)
