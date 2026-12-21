$ErrorActionPreference = "Stop"

$windowsRoot = Split-Path -Parent $PSScriptRoot
$vcvarsRelativePath = "VC\Auxiliary\Build\vcvars64.bat"
$programFilesX86 = [Environment]::GetFolderPath("ProgramFilesX86")
$vswherePath = Join-Path $programFilesX86 "Microsoft Visual Studio\Installer\vswhere.exe"
$cargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
$cargoExe = Join-Path $cargoBin "cargo.exe"

if (-not (Test-Path $cargoExe)) {
    throw "Windows Cargo was not found at $cargoExe. Install the Windows Rust toolchain before building."
}

$env:Path = "$cargoBin;$env:Path"
Write-Host "Using Windows Rust toolchain: $(& $cargoExe --version)"

Push-Location $windowsRoot
try {
    Write-Host ""
    Write-Host "=== PREPARING BUNDLED RUNTIME ==="
    & pnpm.cmd run prepare:runtime
    if ($LASTEXITCODE -ne 0) {
        throw "Runtime preparation failed."
    }

    Write-Host ""
    Write-Host "=== LOCATING MSVC BUILD TOOLS ==="
    $vcvarsPath = $null

    if (Test-Path $vswherePath) {
        $installationPath = & $vswherePath -latest -products "*" -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if ($LASTEXITCODE -eq 0 -and $installationPath) {
            $candidate = Join-Path $installationPath $vcvarsRelativePath
            if (Test-Path $candidate) {
                $vcvarsPath = $candidate
            }
        }
    }

    if (-not $vcvarsPath) {
        $fallback = Join-Path $programFilesX86 "Microsoft Visual Studio\2022\BuildTools\$vcvarsRelativePath"
        if (Test-Path $fallback) {
            $vcvarsPath = $fallback
        }
    }

    if (-not $vcvarsPath) {
        throw "Could not find vcvars64.bat. Install Visual Studio Build Tools with the C++ build tools workload."
    }

    Write-Host "Using MSVC environment: $vcvarsPath"
    Write-Host ""
    Write-Host "=== BUILDING AIRLING INSTALLERS ==="

    $buildCommand = 'call "' + $vcvarsPath + '" && where cargo && cargo --version && pnpm.cmd exec tauri build'
    & $env:ComSpec /d /c $buildCommand
    if ($LASTEXITCODE -ne 0) {
        throw "Tauri Windows build failed with exit code $LASTEXITCODE."
    }

    $bundleRoot = Join-Path $windowsRoot "src-tauri\target\release\bundle"
    $installers = Get-ChildItem $bundleRoot -Recurse -File -Include "*.exe", "*.msi" -ErrorAction SilentlyContinue

    if (-not $installers) {
        throw "The build completed but no EXE or MSI installers were found under $bundleRoot."
    }

    Write-Host ""
    Write-Host "=== GENERATED INSTALLERS ==="
    $installers | Select-Object FullName, Length | Format-Table -AutoSize
}
finally {
    Pop-Location
}
