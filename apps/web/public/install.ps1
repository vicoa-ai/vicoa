# Vicoa CLI installer - Windows (PowerShell).
#
#   irm https://vicoa.ai/install.ps1 | iex
#
# Downloads the self-contained `vicoa` daemon (a frozen binary - no Python, pip,
# or npm required) from the PUBLIC npm registry, verifies its sha512 against the
# registry's signed integrity metadata, and installs it under %LOCALAPPDATA%\Vicoa
# with a launcher on your PATH. Re-run any time to upgrade.
#
# Env overrides:
#   VICOA_VERSION       pin a version (e.g. 1.7.6); default: the npm `latest` tag
#   VICOA_NPM_REGISTRY  registry base (e.g. https://registry.npmmirror.com);
#                       default: https://registry.npmjs.org
#   VICOA_INSTALL_DIR   install root; default: %LOCALAPPDATA%\Vicoa
#
# Keep this file ASCII: Windows PowerShell 5.1 reads a script without a BOM in the
# system code page, where a UTF-8 dash can decode to a closing quote.
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$ProgressPreference = 'SilentlyContinue'  # IWR's progress bar cripples large-file throughput

function Info($m) { Write-Host $m -ForegroundColor Cyan }
function Warn($m) { Write-Host $m -ForegroundColor Yellow }

# Windows won't rename a folder while a program runs from it, so the rename shows
# whether a runtime is in use before anything in it is deleted.
function Remove-Runtime($dir) {
  $trash = $dir + '.removing-' + [System.Guid]::NewGuid().ToString('N')
  try { [System.IO.Directory]::Move($dir, $trash) } catch { return $false }
  Remove-Item -Recurse -Force $trash -ErrorAction SilentlyContinue
  return $true
}

$registry = $env:VICOA_NPM_REGISTRY
if ([string]::IsNullOrWhiteSpace($registry)) { $registry = 'https://registry.npmjs.org' }
$registry = $registry.TrimEnd('/')
$pkgEnc = '@vicoa%2Fcli'

$installDir = $env:VICOA_INSTALL_DIR
if ([string]::IsNullOrWhiteSpace($installDir)) { $installDir = Join-Path $env:LOCALAPPDATA 'Vicoa' }
$binDir = Join-Path $installDir 'bin'

# Only a win32-x64 binary is published. Windows-on-ARM runs it under x64 emulation.
$key = 'win32-x64'
if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') {
  Warn 'Windows on ARM detected - installing the x64 build (runs under emulation).'
}
# Windows' own tar: in Git Bash the PATH has GNU tar first, which takes the `C:` of
# a path for the name of another computer.
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
if (-not (Test-Path $tar)) { $tar = 'tar.exe' }
if (-not (Get-Command $tar -ErrorAction SilentlyContinue)) {
  throw 'tar.exe not found (needs Windows 10 build 17063+). Update Windows or install a tar.'
}

# --- resolve version + artifact ----------------------------------------------
if (-not [string]::IsNullOrWhiteSpace($env:VICOA_VERSION)) {
  $ver = $env:VICOA_VERSION.TrimStart('v')
} else {
  Info 'Resolving latest Vicoa version...'
  $ver = (Invoke-RestMethod -UseBasicParsing "$registry/$pkgEnc/latest").version
}
if ([string]::IsNullOrWhiteSpace($ver)) { throw "could not resolve a version from $registry" }
Info "Installing Vicoa $ver ($key)..."

$manifest = Invoke-RestMethod -UseBasicParsing "$registry/$pkgEnc/$ver-$key"
$tarball = $manifest.dist.tarball
$integrity = $manifest.dist.integrity
if ([string]::IsNullOrWhiteSpace($tarball)) { throw "registry manifest for $key has no tarball URL" }

# --- download + verify + install ---------------------------------------------
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("vicoa-" + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
try {
  $tgz = Join-Path $tmp 'vicoa.tgz'
  Info 'Downloading...'
  Invoke-WebRequest -UseBasicParsing -Uri $tarball -OutFile $tgz

  if (-not [string]::IsNullOrWhiteSpace($integrity)) {
    $sha = [System.Security.Cryptography.SHA512]::Create()
    $fs = [System.IO.File]::OpenRead($tgz)
    try { $hash = $sha.ComputeHash($fs) } finally { $fs.Dispose() }
    $got = 'sha512-' + [Convert]::ToBase64String($hash)
    if ($got -ne $integrity) { throw "checksum mismatch - refusing to install (expected $integrity, got $got)" }
    Info 'Checksum verified.'
  }

  Info 'Extracting...'
  $extract = Join-Path $tmp 'x'
  New-Item -ItemType Directory -Force -Path $extract | Out-Null
  & $tar -xf $tgz -C $extract
  if ($LASTEXITCODE -ne 0) { throw 'tar extraction failed' }
  $stagedBin = Join-Path $extract 'package\bin'
  if (-not (Test-Path (Join-Path $stagedBin 'vicoa.exe'))) { throw 'archive did not contain bin\vicoa.exe' }

  $runtime = Join-Path (Join-Path $installDir 'runtime') $ver
  if ((Test-Path $runtime) -and -not (Remove-Runtime $runtime)) {
    throw "Vicoa $ver is already installed and running. Run 'vicoa stop' first to install it again."
  }
  New-Item -ItemType Directory -Force -Path (Split-Path $runtime) | Out-Null
  Move-Item $stagedBin $runtime

  # Prune other installed versions to reclaim disk. One that is still running is
  # left for the next install.
  Get-ChildItem (Split-Path $runtime) -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -ne $ver } | ForEach-Object { [void](Remove-Runtime $_.FullName) }

  # Launcher on PATH - a .cmd shim so the onedir exe runs in place next to _internal.
  New-Item -ItemType Directory -Force -Path $binDir | Out-Null
  $shim = Join-Path $binDir 'vicoa.cmd'
  $exe = "$runtime\vicoa.exe"
  # cmd.exe misreads other letters (a user name, say) in a batch file, so the path
  # to such a folder is left for it to work out from where the shim is.
  if ($exe -match '[^\x00-\x7F]') { $exe = "%~dp0..\runtime\$ver\vicoa.exe" }
  "@echo off`r`n`"$exe`" %*" | Set-Content -Path $shim -Encoding ASCII

  Info "Installed vicoa $ver -> $shim"
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}

# --- PATH --------------------------------------------------------------------
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (($userPath -split ';') -notcontains $binDir) {
  [Environment]::SetEnvironmentVariable('Path', ((($userPath, $binDir) -join ';').TrimStart(';')), 'User')
  Warn "Added $binDir to your PATH (persisted for new terminals)."
}
# Always refresh THIS session's PATH too. `irm | iex` runs in-process, so this
# makes `vicoa` resolve immediately - even on a re-install where the persisted
# User PATH already contained $binDir and the block above was skipped.
if (($env:Path -split ';') -notcontains $binDir) {
  $env:Path = ($env:Path.TrimEnd(';') + ';' + $binDir)
}

$found = Get-Command vicoa -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($found -and (Split-Path $found.Source) -ne $binDir) {
  Warn "Another vicoa comes first on your PATH, so 'vicoa' still runs that one: $($found.Source)"
  if (Test-Path (Join-Path (Split-Path $found.Source) 'node_modules\@vicoa\cli')) {
    Warn 'Remove it with: npm uninstall -g @vicoa/cli'
  } else {
    Warn 'Remove it if you no longer need it.'
  }
} else {
  Info "Done. Run 'vicoa daemon' to connect this computer."
}
