[CmdletBinding()]
param(
    [string]$Version = $env:YELLO_VERSION,
    [string]$InstallDir = $env:YELLO_INSTALL_DIR,
    [switch]$Uninstall,
    [switch]$NonInteractive,
    [switch]$Quiet,
    [switch]$PrintVersion
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

if ([string]::IsNullOrWhiteSpace($Version)) { $Version = "latest" }
$downloadBase = if ([string]::IsNullOrWhiteSpace($env:YELLO_DOWNLOAD_BASE_URL)) {
    "https://downloads.yello.sh/cli"
} else {
    $env:YELLO_DOWNLOAD_BASE_URL.TrimEnd("/")
}
$installRoot = if ([string]::IsNullOrWhiteSpace($env:YELLO_HOME)) {
    Join-Path $env:LOCALAPPDATA "Yello\packages"
} else {
    $env:YELLO_HOME
}
$visibleBinDir = if ([string]::IsNullOrWhiteSpace($InstallDir)) {
    Join-Path $env:LOCALAPPDATA "Programs\Yello\bin"
} else {
    $InstallDir
}
$releasesDir = Join-Path $installRoot "releases"
$currentDir = Join-Path $installRoot "current"
$lockPath = Join-Path $installRoot "install.lock"
$existingCommand = Get-Command yello.exe -ErrorAction SilentlyContinue | Select-Object -First 1

function Write-Step([string]$Message) {
    if (-not $Quiet) { Write-Host "==> $Message" }
}

function Test-PathContains([string]$PathValue, [string]$Entry) {
    if ([string]::IsNullOrWhiteSpace($PathValue)) { return $false }
    $needle = $Entry.TrimEnd("\")
    foreach ($part in $PathValue.Split(";", [System.StringSplitOptions]::RemoveEmptyEntries)) {
        if ($part.TrimEnd("\").Equals($needle, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    }
    return $false
}

function Remove-PathEntry([string]$PathValue, [string]$Entry) {
    if ([string]::IsNullOrWhiteSpace($PathValue)) { return "" }
    $needle = $Entry.TrimEnd("\")
    return (($PathValue.Split(";", [System.StringSplitOptions]::RemoveEmptyEntries) |
        Where-Object { -not $_.TrimEnd("\").Equals($needle, [StringComparison]::OrdinalIgnoreCase) }) -join ";")
}

function Test-IsJunction([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    $item = Get-Item -LiteralPath $Path -Force
    return ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $item.LinkType -eq "Junction"
}

function Get-JunctionTarget([string]$Path) {
    if (-not (Test-IsJunction $Path)) { return $null }
    return [string](Get-Item -LiteralPath $Path -Force).Target
}

function Add-JunctionSupportType {
    if (([System.Management.Automation.PSTypeName]'YelloInstaller.Junction').Type) { return }
    Add-Type -TypeDefinition @"
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
namespace YelloInstaller {
  public static class Junction {
    const uint GENERIC_WRITE = 0x40000000;
    const uint SHARE = 0x00000001 | 0x00000002 | 0x00000004;
    const uint OPEN_EXISTING = 3;
    const uint FLAGS = 0x02000000 | 0x00200000;
    const uint SET_REPARSE = 0x000900A4;
    const uint TAG = 0xA0000003;
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool DeviceIoControl(SafeFileHandle file, uint code, byte[] input, int inputSize, IntPtr output, int outputSize, out int returned, IntPtr overlapped);
    static void U16(byte[] b, int i, ushort v) { b[i]=(byte)v; b[i+1]=(byte)(v>>8); }
    static void U32(byte[] b, int i, uint v) { b[i]=(byte)v; b[i+1]=(byte)(v>>8); b[i+2]=(byte)(v>>16); b[i+3]=(byte)(v>>24); }
    public static void SetTarget(string link, string target) {
      byte[] name = System.Text.Encoding.Unicode.GetBytes("\\??\\" + Path.GetFullPath(target));
      byte[] data = new byte[name.Length + 20];
      U32(data,0,TAG); U16(data,4,checked((ushort)(name.Length+12)));
      U16(data,8,0); U16(data,10,checked((ushort)name.Length)); U16(data,12,checked((ushort)(name.Length+2))); U16(data,14,0);
      Buffer.BlockCopy(name,0,data,16,name.Length);
      using (SafeFileHandle file = CreateFileW(link,GENERIC_WRITE,SHARE,IntPtr.Zero,OPEN_EXISTING,FLAGS,IntPtr.Zero)) {
        if (file.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
        int returned;
        if (!DeviceIoControl(file,SET_REPARSE,data,data.Length,IntPtr.Zero,0,out returned,IntPtr.Zero))
          throw new Win32Exception(Marshal.GetLastWin32Error());
      }
    }
  }
}
"@
}

function Ensure-Junction([string]$LinkPath, [string]$TargetPath, [string]$OwnedTargetPrefix) {
    if (-not (Test-Path -LiteralPath $LinkPath)) {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $LinkPath) | Out-Null
        New-Item -ItemType Junction -Path $LinkPath -Target $TargetPath | Out-Null
        return
    }
    if (-not (Test-IsJunction $LinkPath)) { throw "Refusing to replace unmanaged path at $LinkPath." }
    $existingTarget = Get-JunctionTarget $LinkPath
    if (-not $existingTarget.StartsWith($OwnedTargetPrefix.TrimEnd("\"), [StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing to retarget unmanaged junction at $LinkPath."
    }
    if ($existingTarget.Equals($TargetPath, [StringComparison]::OrdinalIgnoreCase)) { return }
    Add-JunctionSupportType
    [YelloInstaller.Junction]::SetTarget($LinkPath, $TargetPath)
}

$fullRoot = [IO.Path]::GetFullPath($installRoot).TrimEnd("\")
$allowedParents = @([IO.Path]::GetFullPath($env:LOCALAPPDATA).TrimEnd("\"), [IO.Path]::GetFullPath($env:USERPROFILE).TrimEnd("\"))
$isAllowedRoot = $false
foreach ($parent in $allowedParents) {
    if ($fullRoot.StartsWith("$parent\", [StringComparison]::OrdinalIgnoreCase)) { $isAllowedRoot = $true; break }
}
if (-not $isAllowedRoot) {
    throw "Refusing unsafe YELLO_HOME: $installRoot"
}

if ($Uninstall) {
    $ownsBinDir = (Test-IsJunction $visibleBinDir) -and
        (Get-JunctionTarget $visibleBinDir).StartsWith($fullRoot, [StringComparison]::OrdinalIgnoreCase)
    $installPrefixes = @("$fullRoot\")
    if ($ownsBinDir) { $installPrefixes += "$([IO.Path]::GetFullPath($visibleBinDir).TrimEnd("\"))\" }

    # Windows cannot delete a running executable, and Remove-Item would fail partway through the tree.
    # A long-running yello.exe, such as a delivery connector, holds exactly that kind of lock.
    $running = @(Get-CimInstance Win32_Process | Where-Object {
        $executable = $_.ExecutablePath
        $executable -and @($installPrefixes | Where-Object { $executable.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) }).Count -gt 0
    })
    if ($running.Count -gt 0) {
        $processList = ($running | ForEach-Object { "  $($_.ProcessId) $($_.ExecutablePath)" }) -join "`n"
        throw "Close these running Yello processes, then run the uninstaller again:`n$processList"
    }

    # Windows PowerShell 5.1's Remove-Item throws on junctions. Directory.Delete removes only the link.
    if ($ownsBinDir) { [IO.Directory]::Delete($visibleBinDir) }
    if (Test-IsJunction $currentDir) { [IO.Directory]::Delete($currentDir) }
    if (Test-Path -LiteralPath $installRoot) { Remove-Item -LiteralPath $installRoot -Recurse -Force }
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    [Environment]::SetEnvironmentVariable("Path", (Remove-PathEntry $userPath $visibleBinDir), "User")
    Write-Step "Removed the direct Yello installation. User credentials and chat state were preserved."
    exit 0
}

if ($Version -ne "latest" -and $Version -cnotmatch '^\d+\.\d+\.\d+$') {
    throw "Invalid Yello version: $Version (expected X.Y.Z or latest)."
}
if ($Version -eq "latest") {
    $Version = (Invoke-WebRequest -UseBasicParsing -Uri "$downloadBase/latest" -TimeoutSec 30).Content.Trim()
    if ($Version -cnotmatch '^\d+\.\d+\.\d+$') { throw "The Yello release service returned an invalid version." }
}

$architecture = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
switch ($architecture) {
    "x64" { $target = "windows-x64" }
    "arm64" { $target = "windows-arm64" }
    default { throw "Unsupported CPU architecture: $architecture (Yello supports x64 and arm64)." }
}

$artifact = "yello-v$Version-$target.zip"
$releaseUrl = "$downloadBase/releases/$Version"
$tempDir = Join-Path ([IO.Path]::GetTempPath()) ("yello-install-" + [Guid]::NewGuid().ToString("N"))
$archivePath = Join-Path $tempDir $artifact
$checksumsPath = Join-Path $tempDir "SHA256SUMS"
New-Item -ItemType Directory -Force -Path $tempDir | Out-Null

try {
    if ($null -ne $existingCommand -and -not $existingCommand.Source.StartsWith($visibleBinDir, [StringComparison]::OrdinalIgnoreCase)) {
        Write-Warning "An existing Yello command was found at $($existingCommand.Source). The direct installer will take precedence after PATH reloads."
        if ($existingCommand.Source -match '\\node_modules\\|\\.bun\\') {
            Write-Warning "Remove the older package with: bun remove -g @yellobook/cli"
        }
    }
    Write-Step "Downloading Yello $Version for $target"
    Invoke-WebRequest -UseBasicParsing -Uri "$releaseUrl/SHA256SUMS" -OutFile $checksumsPath -TimeoutSec 300
    Invoke-WebRequest -UseBasicParsing -Uri "$releaseUrl/$artifact" -OutFile $archivePath -TimeoutSec 300

    $escapedArtifact = [regex]::Escape($artifact)
    $expected = $null
    foreach ($line in Get-Content -LiteralPath $checksumsPath) {
        $match = [regex]::Match($line, "^([0-9a-fA-F]{64})\s+$escapedArtifact$")
        if ($match.Success) { $expected = $match.Groups[1].Value.ToLowerInvariant(); break }
    }
    if ([string]::IsNullOrWhiteSpace($expected)) { throw "No valid checksum was published for $artifact." }
    $actual = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -cne $expected) { throw "Checksum verification failed for $artifact." }

    $extractDir = Join-Path $tempDir "extract"
    Expand-Archive -LiteralPath $archivePath -DestinationPath $extractDir
    $downloadedBinary = Join-Path $extractDir "yello.exe"
    $reported = (& $downloadedBinary --version 2>$null | Select-Object -Last 1) -replace '^.*\s', '' -replace '^v', ''
    if ($LASTEXITCODE -ne 0 -or $reported -cne $Version) {
        throw "Downloaded binary reported version $reported, expected $Version."
    }

    New-Item -ItemType Directory -Force -Path $installRoot | Out-Null
    $lock = $null
    $lockDeadline = [DateTime]::UtcNow.AddSeconds(60)
    while ($null -eq $lock) {
        try {
            $lock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        } catch [IO.IOException] {
            if ([DateTime]::UtcNow -ge $lockDeadline) { throw "Timed out waiting for another Yello installation." }
            Start-Sleep -Milliseconds 250
        }
    }
    try {
        $releaseDir = Join-Path $releasesDir "$Version-$target"
        $releaseBinary = Join-Path $releaseDir "yello.exe"
        $reuseRelease = $false
        if (Test-Path -LiteralPath $releaseBinary -PathType Leaf) {
            $existingVersion = (& $releaseBinary --version 2>$null | Select-Object -Last 1) -replace '^.*\s', '' -replace '^v', ''
            $reuseRelease = $LASTEXITCODE -eq 0 -and $existingVersion -ceq $Version
            $privacyPayload = Join-Path $extractDir "privacy"
            if (Test-Path -LiteralPath $privacyPayload) {
                $reuseRelease = $reuseRelease -and (Test-Path -LiteralPath (Join-Path $releaseDir "privacy\yello-privacy.exe"))
            }
            $notificationPayload = Join-Path $extractDir "notifications"
            if (Test-Path -LiteralPath $notificationPayload) {
                $reuseRelease = $reuseRelease -and (Test-Path -LiteralPath (Join-Path $releaseDir "notifications\snoretoast.exe"))
            }
        }
        if (-not $reuseRelease) {
            $stagingDir = Join-Path $releasesDir ".staging-$Version-$target-$PID"
            New-Item -ItemType Directory -Force -Path $stagingDir | Out-Null
            Copy-Item -LiteralPath $downloadedBinary -Destination (Join-Path $stagingDir "yello.exe")
            Copy-Item -LiteralPath (Join-Path $extractDir "LICENSE") -Destination (Join-Path $stagingDir "LICENSE")
            $privacyPayload = Join-Path $extractDir "privacy"
            if (Test-Path -LiteralPath $privacyPayload) {
                Copy-Item -LiteralPath $privacyPayload -Destination (Join-Path $stagingDir "privacy") -Recurse
            }
            $notificationPayload = Join-Path $extractDir "notifications"
            if (Test-Path -LiteralPath $notificationPayload) {
                Copy-Item -LiteralPath $notificationPayload -Destination (Join-Path $stagingDir "notifications") -Recurse
            }
            if (Test-Path -LiteralPath $releaseDir) { Remove-Item -LiteralPath $releaseDir -Recurse -Force }
            Move-Item -LiteralPath $stagingDir -Destination $releaseDir
        }

        Ensure-Junction -LinkPath $currentDir -TargetPath $releaseDir -OwnedTargetPrefix $releasesDir
        Ensure-Junction -LinkPath $visibleBinDir -TargetPath $currentDir -OwnedTargetPrefix $installRoot
    } finally {
        $lock.Dispose()
    }

    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if (-not (Test-PathContains $userPath $visibleBinDir)) {
        $newPath = if ([string]::IsNullOrWhiteSpace($userPath)) { $visibleBinDir } else { "$visibleBinDir;$userPath" }
        [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
    }
    if (-not (Test-PathContains $env:Path $visibleBinDir)) { $env:Path = "$visibleBinDir;$env:Path" }
    & (Join-Path $visibleBinDir "yello.exe") --version | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "The installed Yello command did not start successfully." }

    if ($PrintVersion) {
        Write-Output $Version
    } else {
        Write-Step "Yello $Version installed successfully."
        Write-Step "Open a new terminal, then run: yello --help"
    }
} finally {
    if (Test-Path -LiteralPath $tempDir) { Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue }
}
