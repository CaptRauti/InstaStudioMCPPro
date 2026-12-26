[CmdletBinding()]
param([switch]$Offline, [switch]$Movie, [string]$FilmConfig, [switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
if ($Movie -and $FilmConfig) { throw 'Choose either -Movie for defaults or -FilmConfig for an explicit configuration.' }
if ($PSBoundParameters.ContainsKey('FilmConfig')) {
    if (!(Test-Path -LiteralPath $FilmConfig -PathType Leaf)) { throw 'Expected a film configuration file.' }
    $FilmConfig = (Resolve-Path -LiteralPath $FilmConfig).ProviderPath
}
Push-Location -LiteralPath $PSScriptRoot
try {
    Get-Command node.exe,npm.cmd -ErrorAction Stop | Out-Null
    & node.exe -e 'process.exit(Number(process.versions.node.split(String.fromCharCode(46))[0]) >= 20 ? 0 : 1)'
    if ($LASTEXITCODE) { throw 'Node.js 20+ required.' }
    if (!$CheckOnly -and (Test-Path -LiteralPath 'node_modules')) {
        throw 'Use a fresh directory. Existing node_modules left untouched. Run npm run doctor to check it.'
    }
    foreach ($item in @('package.json','package-lock.json','scripts/doctor.mjs','src/server.mjs','tests/registry-readme.test.mjs')) {
        if (!(Test-Path -LiteralPath $item -PathType Leaf)) { throw "Incomplete extraction: $item" }
    }
    if (Test-Path -LiteralPath 'SHA256SUMS.txt') {
        $entries = @(Get-Content -LiteralPath 'SHA256SUMS.txt' -Encoding UTF8)
        if (!$entries.Count) { throw 'Empty file manifest.' }
        foreach ($entry in $entries) {
            if ($entry -notmatch '^([a-f0-9]{64})  ((?:[a-z0-9_-]+/)*[a-z0-9_-]+(?:\.[a-z0-9_-]+)*)$') { throw 'Invalid file manifest.' }
            $expected = $Matches[1]; $file = $Matches[2]
            if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expected) { throw "Damaged extraction: $file" }
        }
        Write-Output "Verified $($entries.Count) manifest entries."
    }
    if ($CheckOnly) {
        if ($Movie -or $FilmConfig) { throw 'CheckOnly does not run film workflows.' }
        $missing = @()
        foreach ($tool in @('ffmpeg','ffprobe','python')) {
            if (!(Get-Command $tool -CommandType Application -ErrorAction SilentlyContinue)) { $missing += $tool }
        }
        if ($missing -notcontains 'python') {
            & python -c 'import numpy,cv2'
            if ($LASTEXITCODE) { $missing += 'Python: numpy and opencv-python' }
        }
        if ($missing.Count) { throw ('Missing prerequisites: ' + ($missing -join ', ')) }
        Write-Output 'Prerequisites found. No install performed. Studio and MCP connectivity are checked after installation.'
        return
    }
    $flags = @('ci','--ignore-scripts','--no-audit','--no-fund','--no-update-notifier')
    if ($Offline) { $flags += '--offline' }
    & npm.cmd @flags
    if ($LASTEXITCODE) {
        if ($Offline) { throw 'Offline npm ci failed. Check the local npm cache and lockfile. No online retry.' }
        throw 'Dependency installation failed.'
    }
    $checks = @('scripts/doctor.mjs')
    if ($Movie) { $checks += '--movie' }
    & node.exe @checks
    if ($LASTEXITCODE) { throw 'Dependencies installed; fix failed checks, then rerun npm run doctor.' }
    if ($FilmConfig) {
        & node.exe scripts/travel-film.mjs $FilmConfig --check
        if ($LASTEXITCODE) { throw 'Installed, but film analysis failed. Fix the configuration and rerun node scripts/travel-film.mjs config.json --check.' }
    }
} finally { Pop-Location }
