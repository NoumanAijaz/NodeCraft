$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
$output = Join-Path $projectRoot 'NodeCraft Launcher.exe'
$iconPath = Join-Path $PSScriptRoot 'nodecraft.ico'

if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw 'The Windows .NET Framework C# compiler is required to build the launcher.'
}

if (-not (Test-Path -LiteralPath $iconPath -PathType Leaf)) {
    throw "Launcher icon not found at $iconPath."
}

& $compiler /nologo /target:winexe /optimize+ /warnaserror+ `
    "/win32icon:$iconPath" `
    "/resource:$iconPath,nodecraft.ico" `
    "/out:$output" `
    (Join-Path $PSScriptRoot 'Launcher.cs')

if ($LASTEXITCODE -ne 0) {
    throw "Launcher compilation failed with exit code $LASTEXITCODE."
}

# Refresh existing Start Menu shortcut if present so Windows picks up the embedded icon
$startMenuShortcut = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\NodeCraft Launcher.lnk'
if (Test-Path -LiteralPath $startMenuShortcut -PathType Leaf) {
    try {
        $shell = New-Object -ComObject WScript.Shell
        $sc = $shell.CreateShortcut($startMenuShortcut)
        $sc.TargetPath = $output
        $sc.WorkingDirectory = $projectRoot
        $sc.IconLocation = "$output,0"
        $sc.Description = 'Start and manage the NodeCraft local diagram server'
        $sc.Save()
    } catch {
        Write-Warning "Could not update Start Menu shortcut: $_"
    }
}

# Notify Windows Shell to refresh Explorer / Start Menu / Taskbar icon caches
try {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ShellIconRefresh {
    [DllImport("shell32.dll")]
    public static extern void SHChangeNotify(int wEventId, int uFlags, IntPtr dwItem1, IntPtr dwItem2);
}
"@ -ErrorAction SilentlyContinue
    [ShellIconRefresh]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)
    $ie4uinit = Join-Path $env:WINDIR 'System32\ie4uinit.exe'
    if (Test-Path -LiteralPath $ie4uinit -PathType Leaf) {
        & $ie4uinit -show | Out-Null
    }
} catch {
    # Non-fatal cache refresh failure
}

Write-Output $output
