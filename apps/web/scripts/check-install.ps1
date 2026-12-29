# Runs install.ps1 for real on Windows and checks what it leaves behind.
# Changes the user PATH, so it is meant for a CI machine.
#
#   powershell -File apps/web/scripts/check-install.ps1 [-Url <address of an install.ps1>]
param([string]$Url)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$script:failed = 0
function Check($name, [bool]$ok, $detail) {
  if ($ok) { Write-Host "ok    $name" } else { Write-Host "FAIL  $name"; Write-Host "      $detail"; $script:failed = 1 }
}

$source = if ($Url) { "irm $Url | iex" } else { "& '$(Join-Path $PSScriptRoot '..\public\install.ps1')'" }
$shell = (Get-Process -Id $PID).Path

# Each install gets a process of its own, as a user's terminal would.
function Install([string]$dir, [string]$version, [string]$pathPrefix) {
  $env:VICOA_INSTALL_DIR = $dir
  $env:VICOA_VERSION = $version
  $before = $env:Path
  if ($pathPrefix) { $env:Path = "$pathPrefix;$env:Path" }
  $ErrorActionPreference = 'Continue'
  $out = & $shell -NoProfile -ExecutionPolicy Bypass -Command $source 2>&1 | Out-String
  $code = $LASTEXITCODE
  $env:Path = $before
  return @{ Out = $out; Code = $code }
}
function Version-Of($shim) { return (& cmd.exe /c "`"$shim`"" --version 2>&1 | Out-String).Trim() }

$work = Join-Path ([IO.Path]::GetTempPath()) ('vicoa-check-' + [Guid]::NewGuid().ToString('N'))
$latest = (Invoke-RestMethod -UseBasicParsing 'https://registry.npmjs.org/@vicoa%2Fcli/latest').version
$older = '1.10.15'
Write-Host "PowerShell $($PSVersionTable.PSVersion), latest $latest"

$dir = Join-Path $work 'plain'
$r = Install $dir $older
$shim = Join-Path $dir 'bin\vicoa.cmd'
Check 'installs' ($r.Code -eq 0) $r.Out
Check 'the launcher runs that version' ((Version-Of $shim) -eq "vicoa version $older") (Version-Of $shim)
Check 'the folder is on the user PATH' (([Environment]::GetEnvironmentVariable('Path', 'User') -split ';') -contains (Join-Path $dir 'bin')) ''

# `vicoa mcp` waits on its input, so it stands in for a daemon that is running.
$start = New-Object Diagnostics.ProcessStartInfo
$start.FileName = Join-Path $dir "runtime\$older\vicoa.exe"
$start.Arguments = 'mcp --api-key none'
$start.UseShellExecute = $false
$start.RedirectStandardInput = $true
$running = [Diagnostics.Process]::Start($start)
Start-Sleep -Seconds 8
Check 'a vicoa is running for the next checks' (-not $running.HasExited) "exit code $($running.ExitCode)"
$files = (Get-ChildItem (Join-Path $dir "runtime\$older") -Recurse -File).Count

$r = Install $dir $older
Check 'the version that is running is not reinstalled' ($r.Code -ne 0 -and $r.Out -match 'vicoa stop') $r.Out
$r = Install $dir ''
Check 'upgrades while the older version runs' ($r.Code -eq 0 -and (Version-Of $shim) -eq "vicoa version $latest") $r.Out
$left = @(Get-ChildItem (Join-Path $dir "runtime\$older") -Recurse -File -ErrorAction SilentlyContinue).Count
Check 'and leaves its files whole' ($left -eq $files) "$left of $files files left"

$running.Kill(); $running.WaitForExit()
$r = Install $dir ''
Check 'the next install removes it once it has stopped' (-not (Test-Path (Join-Path $dir "runtime\$older"))) $r.Out

$git = Join-Path $env:ProgramFiles 'Git\usr\bin'
$r = Install (Join-Path $work 'git-bash') '' $git
Check "works with Git's tar first on the PATH" ((Test-Path (Join-Path $git 'tar.exe')) -and $r.Code -eq 0) $r.Out

$npm = Join-Path $work 'npm'
New-Item -ItemType Directory -Force (Join-Path $npm 'node_modules\@vicoa\cli') | Out-Null
'@echo off' | Set-Content (Join-Path $npm 'vicoa.cmd')
$r = Install $dir '' $npm
Check 'an npm copy that comes first is reported' ($r.Out -match 'npm uninstall -g @vicoa/cli') $r.Out

# An accented letter, and Chinese ones, which the code page of this machine lacks.
foreach ($name in ('Jos' + [char]0xE9), ([string][char]0x5F20 + [char]0x4E09)) {
  $there = Join-Path $work $name
  $r = Install $there ''
  # From inside the folder: the path can't be passed through this console either.
  Push-Location (Join-Path $there 'bin')
  $said = (& cmd.exe /c 'vicoa.cmd --version' 2>&1 | Out-String).Trim()
  Pop-Location
  Check "works in a folder named with other letters ($($name.Length))" ($said -eq "vicoa version $latest") "$($r.Out) $said"
}

exit $script:failed
